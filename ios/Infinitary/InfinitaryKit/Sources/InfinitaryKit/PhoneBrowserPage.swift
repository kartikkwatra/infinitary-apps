import Foundation

/// What the paired computer answers about a task's browser, as the page's screen asks it.
@MainActor public protocol PhoneBrowserLink: AnyObject {
    /// The computer lists the pictures a phone can pace (`paced-browser-pictures`).
    var showsBrowsers: Bool { get }
    var homeName: String { get }
    func browserDetail(_ task: String) async throws -> PhoneJSON
    func watchBrowser(_ task: String, everyMs: Int, still: Bool) async throws
    func unwatchBrowser(_ task: String) async throws
    /// The page is laid out for this room, or at its own size again with none.
    func sizeBrowser(_ task: String, _ room: (width: Int, height: Int)?) async throws
    func sendToBrowser(_ task: String, _ input: [String: Any]) async throws -> PhoneJSON
    func takeBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle) async throws -> PhoneJSON
    func returnBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, _ answer: [String: Any]) async throws -> PhoneJSON
    func answerBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, ask: Int, _ answer: String) async throws -> PhoneJSON
    func stopBrowser(_ task: String) async throws -> PhoneJSON
    func reopenBrowser(_ task: String) async throws -> PhoneJSON
}

/// The person's own check on this phone before any press that takes a page: Face ID, a fingerprint or the passcode,
/// each time. The captain chose it for every take, a card's open-browser press among them, since that press itself
/// takes control. The check is this phone's; the computer hears only the take.
@MainActor public struct PhoneBrowserGate {
    public enum Answer: Sendable { case yes, no, noLock }
    let confirm: @MainActor () async -> Answer
    public init(confirm: @escaping @MainActor () async -> Answer) { self.confirm = confirm }

    /// Runs `take` only after a yes to a check asked for it alone; a no or a phone with no lock sends nothing.
    public func pass<T>(_ take: @MainActor () async throws -> T) async throws -> T {
        switch await confirm() {
        case .yes: return try await take()
        case .no: throw PhoneError.refused(PhoneMessages.phoneBrowserNotConfirmed())
        case .noLock: throw PhoneError.refused(PhoneMessages.phoneBrowserNoLock())
        }
    }

    /// A request card's open-browser press, which is the take itself: `press` runs only after the check.
    /// Answers the task whose page to show, or nil when that browser was gone and the press answered the card instead.
    func openBrowser(_ holds: PhoneBrowserHolds, _ press: @MainActor () async throws -> PhoneJSON) async throws -> String? {
        let answer = try await pass(press)
        if let refusal = answer["refusal"].text { throw PhoneRequestError(refusal) }
        let browser = answer["effect"]["browser"]
        guard answer["effect"]["target"].text == "browser", let task = browser["taskId"].text else { return nil }
        if let handle = PhoneBrowserFact.Handle(browser) { holds.confirm(task, handle) }
        return task
    }
}

/// The holds the person confirmed on this phone. A page held by a take made on another screen is watched here until they
/// confirm it once; the captain chose that. In memory alone, so closing the app forgets them and leaving it does not.
@MainActor final class PhoneBrowserHolds {
    private var confirmed: [String: (handle: PhoneBrowserFact.Handle, hold: Int?)] = [:]

    func confirm(_ task: String, _ handle: PhoneBrowserFact.Handle) { confirmed[task] = (handle, nil) }

    /// Whether the person confirmed the hold this reading shows. The first reading of it after they did says which hold it
    /// is, and one that shows it over forgets it, so a page returned and taken again elsewhere asks again.
    func covers(_ task: String, _ fact: PhoneBrowserFact) -> Bool {
        guard let mine = confirmed[task] else { return false }
        // The take of a card's press may still wait for the crewmate's action.
        if fact.control == "taking", fact.handle == mine.handle { return false }
        guard fact.control == "captain", fact.handle == mine.handle, mine.hold == nil || mine.hold == fact.hold else {
            confirmed[task] = nil
            return false
        }
        confirmed[task] = (mine.handle, fact.hold)
        return true
    }
}

/// A task's browser on this phone's screen: its fact, its newest picture, and what the person sends it. Pictures and
/// typed words stay in memory alone, and no picture outlives the screen (docs/ios.md, "A task's browser").
/// Android's twin is `PhoneBrowserPage`.
@MainActor @Observable public final class PhoneBrowserPage {
    /// Pictures come at most this often: under seven a second reads as live and stays light on a phone's own network.
    public static let pictureGapMs = 150

    public let taskID: String
    public private(set) var fact: PhoneBrowserFact?
    public private(set) var driver = "nobody"
    /// The task's record was read at least once, so a missing browser is said rather than guessed.
    public private(set) var read = false
    public private(set) var picture: PhoneBrowserPicture?
    /// The focused field, kept while a picture says the page did not answer in time.
    public private(set) var field: PhoneBrowserField?
    /// Why the last press did not do what it says, in the computer's words or this phone's.
    public private(set) var refusal: String?
    /// A typed address that https did not answer, which Open over http may open.
    public private(set) var overHttp: String?
    public private(set) var busy = false
    public var hidePage = false
    public var automatic = true

    @ObservationIgnored private weak var link: PhoneBrowserLink?
    @ObservationIgnored private let gate: PhoneBrowserGate
    @ObservationIgnored private let holds: PhoneBrowserHolds
    /// The views that show the page now, the record's tab and the full screen: pictures come only while one does and the
    /// app is in front.
    @ObservationIgnored private var viewers = Set<String>()
    private var watching: Bool { !viewers.isEmpty }
    /// The computer was asked for pictures and did not refuse, so a failed ask is made again with the next reading.
    @ObservationIgnored private var watched = false
    /// The address the refusal is about.
    @ObservationIgnored private var typed: String?
    @ObservationIgnored private var room: (width: Int, height: Int)?
    @ObservationIgnored private var laidOut: (width: Int, height: Int, handle: PhoneBrowserFact.Handle)?
    @ObservationIgnored private var wheel: (point: (x: Double, y: Double), x: Double, y: Double)?
    @ObservationIgnored private var wheeling = false
    @ObservationIgnored private var question: (page: String, held: Bool)?
    @ObservationIgnored private var ruleFor: String?
    /// Words the page copied, for the phone's own clipboard.
    @ObservationIgnored public var onCopied: ((String) -> Void)?
    /// Asks the keyboard for the words it still composes, which go through `send`. They were typed for what the page shows
    /// now, so they go before anything else the person asks of it.
    @ObservationIgnored public var onFinishWords: (() -> Void)?

    init(taskID: String, link: PhoneBrowserLink, gate: PhoneBrowserGate, holds: PhoneBrowserHolds) {
        self.taskID = taskID; self.link = link; self.gate = gate; self.holds = holds
    }

    public var held: Bool { fact?.held == true }
    public var needsUpdate: String? {
        guard let link, !link.showsBrowsers else { return nil }
        return PhoneMessages.phoneBrowserUpdateThere(computer: link.homeName)
    }
    public var place: String { fact?.value["computer"].text ?? link?.homeName ?? "" }

    // MARK: Watching

    /// A view of the page came up, the app came back to the front, or the connection returned: the page is watched again
    /// and, while the person holds it, laid out for this phone again.
    public func show(_ viewer: String) async {
        guard let link else { return }
        guard link.showsBrowsers else { return await forgetPage() }
        viewers.insert(viewer); laidOut = nil; watched = false
        await refresh()
        if !watched { await watchNow() }
    }

    private func watchNow() async {
        guard let link, watching, fact?.open == true else { return }
        watched = true
        do { try await link.watchBrowser(taskID, everyMs: Self.pictureGapMs, still: true) } catch { watched = false; return }
        // A screen that left while the ask was on its way takes it back, so no picture is sent to nobody.
        guard watching else { watched = false; try? await link.unwatchBrowser(taskID); return }
        await layOut()
    }

    /// The last view of the page went, or the app left the front: no picture is kept or sent, and the person's control
    /// stays.
    public func hide(_ viewer: String) async {
        guard viewers.remove(viewer) != nil, viewers.isEmpty else { return }
        picture = nil; field = nil; laidOut = nil; wheel = nil; watched = false
        try? await link?.unwatchBrowser(taskID)
    }

    /// The room the page has on this phone, in points, with the keyboard down.
    public func fits(width: Double, height: Double) async {
        let next = (width: min(PhoneContract.browserPageMaxWidth, max(PhoneContract.browserPageMinWidth, Int(width))),
                    height: min(PhoneContract.browserPageMaxHeight, max(PhoneContract.browserPageMinHeight, Int(height))))
        guard room == nil || room! != next else { return }
        room = next
        await layOut()
    }

    /// Only the person's own hold lays the page out for the phone: watching keeps the size the crewmate works at.
    private func layOut() async {
        guard let link, watching, held, let room, let handle = fact?.handle else { return }
        if let laidOut, laidOut.width == room.width, laidOut.height == room.height, laidOut.handle == handle { return }
        laidOut = (room.width, room.height, handle)
        do { try await link.sizeBrowser(taskID, room) } catch { laidOut = nil }
    }

    public func heard(_ next: PhoneBrowserPicture) {
        guard watching, next.taskID == taskID, fact?.open == true else { return }
        picture = next
        switch next.focus {
        case .unknown: break
        case .none: field = nil
        case .field(let now): field = now
        }
    }

    /// Reads the task's record again for who holds the page and what it asks.
    public func refresh() async {
        guard let link else { return }
        guard link.showsBrowsers else { return await forgetPage() }
        guard let detail = try? await link.browserDetail(taskID) else { return }
        await take(detail)
    }

    /// The computer came back as one from before this change: the page read earlier would stand still in the update
    /// words' place.
    private func forgetPage() async {
        watched = false; laidOut = nil
        await take(.null)
        read = false
    }

    func take(_ detail: PhoneJSON) async {
        let was = fact
        var now = PhoneBrowserFact(detail["browser"])
        if let shown = now { now?.confirmed = holds.covers(taskID, shown) }
        fact = now; driver = PhoneBrowserFact.driver(detail); read = true
        if was?.url != fact?.url, let typed, !PhoneBrowserFact.rests(on: fact?.url ?? "", typed: typed) { forgetAddress() }
        else if was?.url != fact?.url, typed == nil { refusal = nil }
        if !held { forgetAddress() }
        if fact?.open != true { picture = nil; field = nil }
        settleQuestion()
        guard watching, fact?.open == true else { return }
        let another = was?.open != true || was?.handle != fact?.handle
        if another || !watched {
            if another { picture = nil; field = nil }
            await watchNow()
        }
        else if held { await layOut() }
        else if laidOut != nil {
            // The crewmate goes on at the page's own size, not the phone's.
            laidOut = nil
            try? await link?.sizeBrowser(taskID, nil)
        }
    }

    private func forgetAddress() {
        guard typed != nil else { return }
        typed = nil; overHttp = nil; refusal = nil
    }

    /// Hide this page unticks on another page and at each hold, and the rule starts from the site's own.
    private func settleQuestion() {
        let now = (page: fact?.pageKey ?? "", held: held)
        if question == nil || question! != now { hidePage = false; question = now }
        let site = "\(fact?.handle?.session ?? ""):\(fact?.handle?.generation ?? 0):\(fact?.site ?? "")"
        if ruleFor != site { automatic = fact?.ruleStartsAutomatic ?? true; ruleFor = site }
    }

    // MARK: Control

    /// Take control: this phone's check first, then the take of the browser the screen shows. A page the person already
    /// holds from another screen takes the same press, which the computer answers yes to.
    public func takeControl() async {
        guard let link, let handle = fact?.handle, fact?.open == true, !held else { return }
        await run { [gate, holds, taskID] in
            try await gate.pass {
                holds.confirm(taskID, handle)
                let answer = try await link.takeBrowser(taskID, handle)
                // A reading from before the take may have come meanwhile and forgotten it.
                if answer["ok"].flag { holds.confirm(taskID, handle) }
                return answer
            }
        }
    }

    /// Return control, or Close page on one the person's own press opened, with the return question's answers and the
    /// words left in the request's reply field.
    @discardableResult public func returnControl(words: String = "") async -> Bool {
        guard let link, let fact, let handle = fact.handle, held else { return false }
        guard fact.own || words.utf16.count <= PhoneLimits.reply else { refusal = PhoneMessages.cardBrowserReturnWordsTooLong(); return false }
        var answer: [String: Any] = [:]
        if !fact.own {
            if fact.kept { answer["site"] = fact.ruleSite; answer["automatic"] = automatic }
            if fact.canHide, hidePage { answer["hidePage"] = true }
            if !words.isEmpty { answer["words"] = words }
        }
        await finishWords()
        return await run { [taskID] in try await link.returnBrowser(taskID, handle, answer) }
    }

    public func answer(_ ask: Int, _ answer: String) async {
        guard let link, let handle = fact?.handle, held else { return }
        await run { [taskID] in try await link.answerBrowser(taskID, handle, ask: ask, answer) }
    }
    public func stop() async { guard let link else { return }; await run { [taskID] in try await link.stopBrowser(taskID) } }
    public func openAgain() async { guard let link else { return }; await run { [taskID] in try await link.reopenBrowser(taskID) } }

    @discardableResult private func run(_ ask: @MainActor () async throws -> PhoneJSON) async -> Bool {
        guard !busy else { return false }
        busy = true; forgetAddress(); refusal = nil
        defer { busy = false }
        var done = false
        do {
            let answer = try await ask()
            done = answer["ok"].flag
            await refresh()
            refusal = done ? answer["warning"].text : answer["text"].text
        } catch { refusal = error.localizedDescription; await refresh() }
        return done
    }

    // MARK: The person's input

    /// Every input goes through here, and only while the person holds the page this screen shows.
    public func send(_ inputs: [[String: Any]]) {
        guard let link, watching, held else { return }
        onFinishWords?()
        // Each goes out in its order without waiting on the one before, so a tap is not three round trips.
        for input in inputs {
            Task { [weak self, taskID] in
                guard let answer = try? await link.sendToBrowser(taskID, input) else { return }
                if let copied = answer["copied"].text, !copied.isEmpty { self?.onCopied?(copied) }
            }
        }
    }

    /// The keyboard's words before an ask that does not go through `send`: each of its sends has started once a task made
    /// after them has run.
    private func finishWords() async {
        guard let onFinishWords else { return }
        onFinishWords()
        await Task {}.value
    }

    /// A finger's scroll: while one wheel is on its way the next ones add up, so a slow link never queues a trail.
    public func scroll(_ point: (x: Double, y: Double), x: Double, y: Double) {
        guard held, watching else { return }
        wheel = (point, (wheel?.x ?? 0) + x, (wheel?.y ?? 0) + y)
        guard !wheeling else { return }
        wheeling = true
        Task { [weak self] in
            while let self, let next = self.wheel, let link = self.link, self.held, self.watching {
                self.wheel = nil
                _ = try? await link.sendToBrowser(self.taskID, PhoneBrowserInput.wheel(next.point, x: next.x, y: next.y))
            }
            self?.wheel = nil; self?.wheeling = false
        }
    }

    /// Opens a typed address, or says why it did not open and whether plain http may.
    public func open(_ address: String, http: Bool = false) async {
        let typed = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let link, watching, held, !typed.isEmpty else { return }
        forgetAddress(); refusal = nil
        await finishWords()
        do {
            let answer = try await link.sendToBrowser(taskID, http ? PhoneBrowserInput.overHttp(typed) : PhoneBrowserInput.open(typed))
            await refresh()
            guard !answer["ok"].flag else { return }
            self.typed = typed; refusal = answer["text"].text
            if answer["http"].flag { overHttp = typed }
        } catch { refusal = PhoneMessages.cardBrowserAddressFailed() }
    }

    /// Back, Forward, Reload or another page: one the browser refused, such as a form sent again, says why.
    public func move(_ input: [String: Any]) async {
        guard let link, watching, held else { return }
        forgetAddress(); refusal = nil
        await finishWords()
        guard let answer = try? await link.sendToBrowser(taskID, input) else { return }
        await refresh()
        if !answer["ok"].flag { refusal = answer["text"].text }
    }

    public func answerDialog(_ id: Int, accept: Bool, text: String?) async {
        guard let link, watching, held else { return }
        do {
            let answer = try await link.sendToBrowser(taskID, PhoneBrowserInput.dialog(id, accept: accept, text: text))
            await refresh()
            if !answer["ok"].flag { refusal = answer["text"].text }
        } catch { refusal = PhoneMessages.cardBrowserDialogFailed() }
    }
}
