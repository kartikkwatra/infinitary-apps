import Foundation
import Observation

/// Settings → Community on the phone (docs/ios.md, "Community"): Find, Added and Mine, read from the computer, and the
/// project's own pages, which need no computer, with a shared item's own page over the side it was opened from. The
/// computer's own script answers the page as it answers the others.
/// Unlike them, this page builds out of reach and with no answer at all, so its links always show, and it asks for a
/// side only while that side shows, since the ask may reach the public list on GitHub.
@MainActor @Observable public final class PhoneCommunity {
    public enum Side: String, CaseIterable, Sendable { case find, added, mine }
    public enum Reach: String, CaseIterable, Sendable { case ready, away, older, sample }

    /// What Find is asked: the words typed, and one kind and an order when the person chose them.
    private struct Question: Equatable {
        var words = ""
        var kind: String?
        /// Absent, the newest first, or the best match while words are typed.
        var order: String?

        var json: PhoneJSON { .object(["words": .string(words), "kind": kind.map(PhoneJSON.string), "order": order.map(PhoneJSON.string)].compactMapValues { $0 }) }

        func ask(after: String?, fresh: Bool) -> [String: Any] {
            // The computer counts the most words it takes in UTF-16 units, as its own field does.
            var ask: [String: Any] = ["words": String(decoding: words.utf16.prefix(PhoneLimits.listedWords), as: UTF16.self)]
            if let kind { ask["kind"] = kind } else { ask["each"] = true }
            if let order { ask["order"] = order }
            if let after { ask["after"] = after }
            if fresh { ask["read"] = "newest" }
            return ask
        }
    }

    /// A file of the open item's, read as text.
    public struct File: Equatable, Sendable { public let name: String, text: String }

    public private(set) var page: PhoneCommunityPage?
    /// The file open over the item's page.
    public private(set) var file: File?
    /// Rises when a picture that could not be drawn is worth asking for again.
    public private(set) var readings = 0
    public private(set) var side = Side.find
    /// The rows whose press waits for the computer's answer.
    public private(set) var pressing: Set<String> = []
    /// The words in the find field.
    public var words: String { question.words }

    @ObservationIgnored private let session: ReadOnlySession
    @ObservationIgnored private let script: PhoneSettingsWords?
    private var question = Question()
    /// The question last answered and its pages, which trail the one asked by an answer.
    @ObservationIgnored private var answered = Question()
    @ObservationIgnored private var pages: [PhoneJSON] = []
    /// Find's opening answer, drawn at once when the page opens again.
    @ObservationIgnored private var opening: [PhoneJSON] = []
    /// How many pages the person asked to see, which a later reading brings back.
    @ObservationIgnored private var wanted = 1
    @ObservationIgnored private var growing = false
    @ObservationIgnored private var runbooks = PhoneJSON.null
    @ObservationIgnored private var panels = PhoneJSON.null
    @ObservationIgnored private var mine = PhoneJSON.null
    @ObservationIgnored private var starred = false
    @ObservationIgnored private var asking = false
    @ObservationIgnored private var failed: Set<Side> = []
    /// What each row's last press answered, by the row's id.
    @ObservationIgnored private var said: [String: PhoneJSON] = [:]
    /// The newest read's number, Find's newest ask's and the newest one drawn, and Mine's newest ask's: a late answer
    /// never covers a newer one.
    @ObservationIgnored private var reading = 0
    @ObservationIgnored private var asked = 0
    @ObservationIgnored private var drawn = 0
    @ObservationIgnored private var askedMine = 0
    /// The item whose page is open, the computer's last answer about it, and what its side said of it as that was asked.
    @ObservationIgnored private var opened: PhoneCommunityPage.Open?
    @ObservationIgnored private var look = PhoneJSON.null
    @ObservationIgnored private var stood: PhoneJSON?
    /// The newest look's number: a late answer never covers a newer one, nor an item opened since.
    @ObservationIgnored private var looked = 0
    /// The pictures read last, by fingerprint, the oldest first in `kept`.
    @ObservationIgnored private var pictures: [String: Data] = [:]
    @ObservationIgnored private var kept: [String] = []
    private static let picturesKept = 60

    init(session: ReadOnlySession, script: PhoneSettingsWords?) {
        self.session = session
        self.script = script
    }

    /// Whether the side shown takes a press now: in reach of a computer that answers the side and lets this phone change
    /// things.
    public var canPress: Bool { session.canChange && reach(side) == .ready }

    /// What stands between this phone and a side. A computer out of reach has not said whether it has one.
    public func reach(_ side: Side) -> Reach {
        reach(side == .find ? session.homeFindsShared : session.homeKeepsOwn)
    }

    /// What stands between this phone and an item's own page.
    public var itemsReach: Reach { reach(session.homeShowsItems) }

    private func reach(_ answers: Bool) -> Reach {
        if session.isSample { return .sample }
        guard session.contact == "in-reach" else { return .away }
        return answers ? .ready : .older
    }

    public func build() {
        guard let script else { return }
        page = (try? script.page("community", [
            "side": .string(side.rawValue),
            "reach": .object(["find": .string(reach(.find).rawValue), "own": .string(reach(.mine).rawValue), "items": .string(itemsReach.rawValue)]),
            "asking": .bool(asking),
            "failed": .object(Dictionary(uniqueKeysWithValues: Side.allCases.map { ($0.rawValue, .bool(failed.contains($0))) })),
            "question": question.json,
            "answered": pages.isEmpty ? .null : .object(["question": answered.json, "pages": .array(pages)]),
            "runbooks": runbooks, "panels": panels, "mine": mine, "said": .object(said), "starred": .bool(starred),
            "item": opened.map { .object(["opened": $0.json, "look": look]) } ?? .null,
            "home": .string(session.mac.name), "now": .number(Date().timeIntervalSince1970 * 1000),
        ], as: PhoneCommunityPage.self)) ?? page
    }

    // MARK: - Reading

    /// Reads the side shown. `fresh` has the computer ask for the public list again first rather than read its kept copy.
    public func read(fresh: Bool) async {
        guard reach(side) == .ready else { build(); return }
        reading += 1
        let turn = reading
        asking = true
        build()
        async let star = fresh ? try? session.request(.star, as: PhoneJSON.self) : nil
        // How a made item stands is read from the public list, so Mine follows a list read again.
        if fresh || side == .find { await look(fresh: fresh) }
        switch side {
        case .find: break
        case .added: await readAdded()
        case .mine: await readMine()
        }
        if turn == reading { asking = false; readings += 1; build() }
        // The page follows what its side says of the item, and asks again for a look that never came.
        if let opened, look["state"].text ?? "refused" == "refused" || standing(opened) != stood { await lookInside() }
        // The star's line changes in place once it is known; no side waits for it.
        if let answer = await star { starred = answer["starred"].flag; build() }
    }

    /// Asks Find's question again, down to the page the person had reached.
    private func look(fresh: Bool = false) async {
        guard reach(.find) == .ready else { return }
        asked += 1
        let turn = asked, question = question
        do {
            var pages = [try await find(question, fresh: fresh)]
            while pages.count < wanted, let next = pages.last?["next"].text { pages.append(try await find(question, after: next)) }
            // A newer question was answered while the list was read again: it is asked of the newer list.
            guard turn > drawn else { if fresh { await look() }; return }
            draw(pages, of: question)
            drawn = turn
        } catch {
            guard turn > drawn, !Self.wentAway(error) else { return }
            drawn = turn
            failed.insert(.find)
        }
        build()
    }

    private func find(_ question: Question, after: String? = nil, fresh: Bool = false) async throws -> PhoneJSON {
        try await session.request(.listingFind, args: [question.ask(after: after, fresh: fresh)], as: PhoneJSON.self)
    }

    private func draw(_ pages: [PhoneJSON], of question: Question) {
        self.pages = pages
        answered = question
        failed.remove(.find)
        if question == Question() { opening = pages }
    }

    private func readAdded() async {
        guard reach(.added) == .ready else { return }
        do {
            async let books = session.request(.runbooks, as: PhoneJSON.self)
            async let added = session.request(.addedPanels, as: PhoneJSON.self)
            (runbooks, panels) = try await (books, added)
            failed.remove(.added)
        } catch {
            if !Self.wentAway(error) { failed.insert(.added) }
        }
    }

    private func readMine() async {
        guard reach(.mine) == .ready else { return }
        askedMine += 1
        let turn = askedMine
        do {
            let answer = try await session.request(.listingsMine, as: PhoneJSON.self)
            guard turn == askedMine else { return }
            let open = Self.open(mine), stillOpen = Self.open(answer)
            mine = answer
            failed.remove(.mine)
            // A share task that closed may have changed the public list, which was last read before that.
            if !open.subtracting(stillOpen).isEmpty {
                build()
                await look(fresh: true)
                await readMine()
            }
        } catch {
            if turn == askedMine, !Self.wentAway(error) { failed.insert(.mine) }
        }
    }

    /// The made items whose share task is open.
    private static func open(_ mine: PhoneJSON) -> Set<String> {
        Set(mine.list.filter { $0["open"].text != nil }.map { "\($0["kind"].text ?? "")-\($0["id"].text ?? "")" })
    }

    /// The connection or the page went first, which says nothing of what was asked.
    private static func wentAway(_ error: Error) -> Bool {
        switch error {
        case PhoneError.unavailable, PhoneError.unconfirmed, is CancellationError: true
        default: false
        }
    }

    // MARK: - Asking

    public func choose(_ side: Side) async {
        guard side != self.side else { return }
        self.side = side
        leaveItem()
        await read(fresh: false)
    }

    public func find(_ words: String) async {
        guard words != question.words else { return }
        question.words = words
        await askAnew()
    }

    /// Shows one kind alone, or every kind for `all`, as the page's own choices name them.
    public func choose(kind: String) async {
        let kind = kind == "all" ? nil : kind
        guard kind != question.kind else { return }
        question.kind = kind
        await askAnew()
    }

    /// Puts the rows in an order the page offers.
    public func choose(order: String) async {
        let order = order == "newest" ? nil : order
        guard order != question.order else { return }
        question.order = order
        await askAnew()
    }

    private func askAnew() async {
        wanted = 1
        build()
        await look()
    }

    /// The rows a section left out: its kind alone, or that kind's next page.
    public func more(_ section: PhoneCommunityPage.Section) async {
        guard let more = section.more else { return }
        guard !more.alone else { await choose(kind: section.id); return }
        guard !growing, reach(.find) == .ready, let next = pages.last?["next"].text else { return }
        growing = true
        defer { growing = false }
        let was = drawn, question = answered
        wanted = pages.count + 1
        do {
            let page = try await find(question, after: next)
            // Another answer was drawn meanwhile, or the question changed, so these rows may not follow its last.
            guard was == drawn, question == self.question else { await look(); return }
            draw(pages + [page], of: question)
        } catch {
            guard !Self.wentAway(error) else { return }
            failed.insert(.find)
        }
        build()
    }

    /// Puts the page back as it opens, once the person leaves it.
    public func restart() {
        side = .find
        question = Question()
        answered = Question()
        pages = opening
        wanted = 1
        said = [:]
        leaveItem()
        // An answer still on its way is of what was asked before.
        drawn = asked
        build()
    }

    // MARK: - An item's page

    /// Opens an item's page, from its row or from another item's page, and reads what is in it.
    public func open(_ item: PhoneCommunityPage.Open) async {
        leaveItem()
        opened = item
        build()
        await lookInside()
    }

    /// Opens a file of the open item's, as the computer sent it with the page.
    public func read(file name: String) {
        guard let text = look["files"].list.first(where: { $0["name"].text == name })?["text"].text else { return }
        file = File(name: name, text: text)
    }

    /// Leaves the file for its item, or the item for the row it was first opened from.
    public func back() {
        if file != nil { file = nil } else { leaveItem(); build() }
    }

    /// Asks again for the open item's page, from its Try again.
    public func lookAgain() async {
        look = .null
        build()
        await lookInside()
    }

    private func leaveItem() {
        opened = nil
        file = nil
        look = .null
        looked += 1
    }

    /// Reads the open item's page. The computer reads its files from GitHub first, which can outlast the wait that ends a
    /// connection.
    private func lookInside() async {
        guard let opened, itemsReach == .ready else { return }
        looked += 1
        let turn = looked
        stood = standing(opened)
        do {
            let answer = try await session.request(.listingLook, args: [opened.id], as: PhoneJSON.self, waits: false)
            guard turn == looked else { return }
            look = answer
        } catch {
            // What was read before stays when only a later look fails.
            guard turn == looked, look == .null, !Self.wentAway(error) else { return }
            look = .object(["state": .string("refused"), "why": .string("unfetched")])
        }
        build()
    }

    /// What the side shown says of an item, which changes as it is added, updated, removed or shared.
    private func standing(_ item: PhoneCommunityPage.Open) -> PhoneJSON? {
        switch side {
        case .find: pages.flatMap { $0["rows"].list }.first { $0["id"].text == item.id }
        case .added: (item.kind == "runbook" ? runbooks : panels).list.first { $0["added"]["id"].text == item.id }?["added"]
        // A made item's page opens by its listing's id, which may differ from the item's own.
        case .mine: mine.list.first { ($0["listing"].text ?? $0["id"].text) == item.id && $0["kind"].text == item.kind }
        }
    }

    /// A shared panel's picture by its fingerprint, which the computer reads and checks, or nil while it has none to show.
    public func picture(_ sha256: String, of id: String) async -> Data? {
        if let picture = pictures[sha256] { return picture }
        guard reach(session.homeDrawsPictures) == .ready,
              let answer = try? await session.request(.listingPicture, args: [["id": id, "sha256": sha256]], as: PhoneJSON.self, waits: false),
              let picture = answer["png"].text.flatMap({ Data(base64Encoded: $0) }) else { return nil }
        if pictures.updateValue(picture, forKey: sha256) == nil { kept.append(sha256) }
        if kept.count > Self.picturesKept { pictures[kept.removeFirst()] = nil }
        return picture
    }

    /// The picture as it was read before, drawn at once where it shows again.
    public func pictureRead(_ sha256: String) -> Data? { pictures[sha256] }

    // MARK: - Pressing

    /// Sends a row's press, and answers with the card the computer put up for it, if any. Nothing is added or made public
    /// here: that card's own choice does.
    public func press(_ press: PhoneCommunityPage.Press, on row: String) async -> String? {
        guard canPress, !pressing.contains(row) else { return nil }
        pressing.insert(row)
        defer { pressing.remove(row) }
        said[row] = nil
        build()
        var raised: String?
        do {
            let answer = try await send(press)
            said[row] = .object(["kind": .string(press.kind.rawValue), "answer": answer])
            // An Add names the card it put up `cardId`, and an Update `card`.
            raised = answer["cardId"].text ?? answer["card"].text
        } catch {
            // The connection went first: what the press did shows once the side is read again.
            if !Self.wentAway(error) {
                said[row] = .object(["kind": .string(press.kind.rawValue), "answer": .null, "failed": .string(error.localizedDescription)])
            }
        }
        build()
        if raised == nil {
            stood = nil
            await read(fresh: false)
        }
        return raised
    }

    private func send(_ press: PhoneCommunityPage.Press) async throws -> PhoneJSON {
        switch press.kind {
        // The computer fetches the item's files before it answers, which can outlast the wait that ends a connection.
        case .add: try await session.request(.listingAdd, args: [press.id], as: PhoneJSON.self, waits: false)
        case .update: try await session.request(.addedUpdate, args: [press.id], as: PhoneJSON.self, waits: false)
        case .turnOn: try await session.request(.addedTurnOn, args: [press.id], as: PhoneJSON.self)
        case .remove: try await session.request(press.item == "panel" ? .addedPanelRemove : .runbookRemove, args: [press.id], as: PhoneJSON.self)
        case .share: try await session.request(.share, args: [["kind": press.item, "id": press.id]], as: PhoneJSON.self)
        case .takeBack: try await session.request(.share, args: [["kind": press.item, "id": press.id, "ask": "take-back"]], as: PhoneJSON.self)
        }
    }
}

private extension PhoneCommunityPage.Open {
    var json: PhoneJSON {
        .object(["id": .string(id), "kind": .string(kind), "name": .string(name), "author": author.map(PhoneJSON.string)].compactMapValues { $0 })
    }
}
