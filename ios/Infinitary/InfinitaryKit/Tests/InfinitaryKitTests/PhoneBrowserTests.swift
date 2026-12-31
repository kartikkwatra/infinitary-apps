import Foundation
import Testing
@testable import InfinitaryKit

/// A task's browser on the phone (outside request #1382: sign in to a site from the phone alone, then give control back;
/// docs/ios.md, "A task's browser"). The captain's answer on its plan: "Ask for Face ID, a fingerprint or the passcode
/// each time"; and for a page a take on another screen holds, "Ask once, when this phone opens a page it did not take".
/// Android's twin is `PhoneBrowserTest`.
@MainActor @Suite struct PhoneBrowserTests {
    /// A computer that answers yes to everything and keeps what it was asked, in order.
    final class Computer: PhoneBrowserLink {
        var showsBrowsers = true
        var homeName = "Mac mini"
        var detail: PhoneJSON = .null
        var asked: [String] = []
        var answer: PhoneJSON = .object(["ok": .bool(true)])
        var inputs: [[String: Any]] = []
        func browserDetail(_ task: String) async throws -> PhoneJSON { detail }
        /// The next watch gets no answer, as on a connection that dropped.
        var watchFails = false
        func watchBrowser(_ task: String, everyMs: Int, still: Bool) async throws {
            asked.append("watch")
            if watchFails { watchFails = false; throw PhoneError.unavailable }
        }
        func unwatchBrowser(_ task: String) async throws { asked.append("unwatch") }
        func sizeBrowser(_ task: String, _ room: (width: Int, height: Int)?) async throws {
            asked.append(room.map { "size \($0.width)x\($0.height)" } ?? "size own")
        }
        func sendToBrowser(_ task: String, _ input: [String: Any]) async throws -> PhoneJSON { asked.append("input"); inputs.append(input); return answer }
        func takeBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle) async throws -> PhoneJSON { asked.append("take \(handle.session) \(handle.generation)"); return answer }
        func returnBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, _ answer: [String: Any]) async throws -> PhoneJSON {
            asked.append("return \(answer.keys.sorted().joined(separator: ","))"); returned = answer
            return self.answer
        }
        var returned: [String: Any] = [:]
        func answerBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, ask: Int, _ answer: String) async throws -> PhoneJSON { asked.append("answer \(ask) \(answer)"); return self.answer }
        func stopBrowser(_ task: String) async throws -> PhoneJSON { asked.append("stop"); return answer }
        func reopenBrowser(_ task: String) async throws -> PhoneJSON { asked.append("reopen"); return answer }
    }

    private func fact(_ control: String?, _ more: [String: PhoneJSON] = [:]) -> PhoneJSON {
        var fields: [String: PhoneJSON] = [
            "state": .string("open"), "session": .string("s1"), "generation": .number(1), "page": .number(1),
            "site": .string("accounts.example.com"), "url": .string("https://accounts.example.com/sign-in"),
        ]
        if let control { fields["control"] = .string(control) }
        for (key, value) in more { fields[key] = value }
        return .object(["browser": .object(fields)])
    }
    /// The page on the phone's screen, whose hold the person confirmed here unless `confirmed` is false.
    private func shown(_ computer: Computer, confirmed: Bool = true) async -> PhoneBrowserPage {
        let holds = PhoneBrowserHolds()
        if confirmed { holds.confirm("t1", .init(session: "s1", generation: 1)) }
        let page = PhoneBrowserPage(taskID: "t1", link: computer, gate: PhoneBrowserGate { .yes }, holds: holds)
        await page.show("screen")
        return page
    }
    /// What the page sent itself, once each send it started has run.
    private func settled() async { for _ in 0..<50 { await Task.yield() } }

    // MARK: Who may take and who may type

    /// What a computer answers a request card's open-browser press.
    private static let pressed: PhoneJSON = .object(["effect": .object(["target": .string("browser"), "browser": .object([
        "taskId": .string("t1"), "session": .string("s1"), "generation": .number(1),
    ])])])

    /// The rule: nothing that takes a page is sent before the person confirms on the phone, and one yes covers one take.
    /// Every order of five presses, each Take control or a request card's open-browser button, answered yes, no or with
    /// no lock set.
    @Test func nothingTakesAPageWithoutAFreshConfirmation() async throws {
        for order in 0..<7776 {
            let picks = [1, 6, 36, 216, 1296].map { order / $0 % 6 }
            let answers = picks.map { [PhoneBrowserGate.Answer.yes, .no, .noLock][$0 % 3] }
            let computer = Computer()
            computer.detail = fact("waiting")
            var asks = 0
            let gate = PhoneBrowserGate { asks += 1; return answers[asks - 1] }
            let holds = PhoneBrowserHolds()
            let page = PhoneBrowserPage(taskID: "t1", link: computer, gate: gate, holds: holds)
            await page.show("screen")
            for (at, answer) in answers.enumerated() {
                let before = computer.asked.filter { $0.hasPrefix("take") }.count
                var refusal: String?
                if picks[at] < 3 { await page.takeControl(); refusal = page.refusal } else {
                    do {
                        let opened = try await gate.openBrowser(holds) { computer.asked.append("take by card"); return Self.pressed }
                        #expect(opened == "t1", "press \(at) of \(picks)")
                    } catch { refusal = error.localizedDescription }
                }
                let told: String? = switch answer {
                case .yes: nil
                case .no: "Not confirmed. The browser stays as it was."
                case .noLock: "Set a passcode on this phone or tablet before you take control of a task's browser."
                }
                let sent = computer.asked.filter { $0.hasPrefix("take") }.count - before
                #expect(asks == at + 1 && sent == (answer == .yes ? 1 : 0) && refusal == told, "press \(at) of \(picks)")
            }
        }
    }

    /// The rule: the person's touches, keys, addresses and answers reach a page only while they hold it, confirmed that hold
    /// on this phone, and look at it.
    @Test func onlyAHeldPageOnTheScreenTakesInput() async throws {
        let held = fact("captain", ["ask": .object(["id": .number(4), "kind": .string("camera")])])
        let states: [(String, PhoneJSON, Bool)] = [
            ("held", held, true), ("held elsewhere", held, false), ("crewmate", fact(nil), false), ("waiting", fact("waiting"), false), ("taking", fact("taking"), false),
            ("stopped", .object(["browser": .object(["state": .string("stopped"), "stopped": .string("captain")])]), false),
            ("none", .object([:]), false),
        ]
        for (name, detail, holds) in states {
            for looking in [true, false] {
                for way in 0..<7 {
                    let computer = Computer()
                    computer.detail = detail
                    let page = await shown(computer, confirmed: name != "held elsewhere")
                    if !looking { await page.hide("screen") }
                    computer.asked = []
                    switch way {
                    case 0: page.send(PhoneBrowserInput.tap((x: 10, y: 10)))
                    case 1: page.send(PhoneBrowserInput.typed("secret"))
                    case 2: page.scroll((x: 10, y: 10), x: 0, y: 40)
                    case 3: await page.open("example.com")
                    case 4: await page.move(PhoneBrowserInput.go("back"))
                    case 5: await page.answerDialog(1, accept: true, text: nil)
                    default: await page.answer(4, "allow")
                    }
                    await settled()
                    let reached = computer.asked.contains { $0 == "input" || $0.hasPrefix("answer") }
                    // An answer to a site's question needs the hold alone: its words stand beside the page, not on it.
                    #expect(reached == (holds && (looking || way == 6)), "\(name), looking \(looking), way \(way): \(computer.asked)")
                }
            }
        }
    }

    /// The captain's choice: a page this phone did not take asks once. Until then it is watched at its own size and asks
    /// nothing of the person but to confirm; coming back to it asks nothing more, and another hold asks again.
    @Test func aPageThisPhoneDidNotTakeAsksOnce() async throws {
        let ask: PhoneJSON = .object(["id": .number(4), "kind": .string("camera")])
        for counted in [true, false] {
            func held(_ hold: Int) -> PhoneJSON { fact("captain", counted ? ["ask": ask, "hold": .number(Double(hold))] : ["ask": ask]) }
            let computer = Computer(), holds = PhoneBrowserHolds()
            computer.detail = held(1)
            var asks = 0, answer = PhoneBrowserGate.Answer.no
            func open() async -> PhoneBrowserPage {
                let page = PhoneBrowserPage(taskID: "t1", link: computer, gate: PhoneBrowserGate { asks += 1; return answer }, holds: holds)
                await page.show("screen")
                await page.fits(width: 390, height: 620)
                return page
            }
            func watchedOnly(_ page: PhoneBrowserPage) -> Bool {
                guard let fact = page.fact else { return false }
                return fact.heldElsewhere && !page.held && PhoneBrowserWords.question(fact) == nil && page.driver == "captain"
            }
            let first = await open()
            #expect(watchedOnly(first) && asks == 0 && computer.asked == ["watch"], "\(computer.asked)")
            await first.takeControl()
            #expect(watchedOnly(first) && asks == 1 && computer.asked == ["watch"], "a no changes nothing: \(computer.asked)")
            answer = .yes
            await first.takeControl()
            #expect(first.held && asks == 2 && computer.asked == ["watch", "take s1 1", "size 390x620"], "\(computer.asked)")
            #expect(first.fact.flatMap(PhoneBrowserWords.question)?.id == 4)

            // Its screen closed and opened again, as after leaving for a code.
            await first.hide("screen")
            let again = await open()
            #expect(again.held && asks == 2)

            // Returned and taken again on another screen while this phone showed something else.
            await again.hide("screen")
            if !counted { computer.detail = fact(nil); await again.refresh() }
            computer.detail = held(2)
            #expect(await watchedOnly(open()), "counted \(counted)")

            // A request card's own press is a take of this phone's, read first while the crewmate's action still runs.
            _ = try await PhoneBrowserGate { .yes }.openBrowser(holds) { Self.pressed }
            computer.detail = fact("taking")
            let pressed = await open()
            #expect(!pressed.held)
            computer.detail = held(3)
            await pressed.refresh()
            #expect(pressed.held)
        }
    }

    // MARK: Watching and giving back

    /// The plan: watching keeps the page's own size, control lays it out for the phone, and leaving the app keeps control.
    @Test func onlyAHeldPageIsLaidOutForThePhone() async throws {
        let computer = Computer()
        computer.detail = fact(nil)
        let page = await shown(computer)
        await page.fits(width: 390, height: 620)
        #expect(computer.asked == ["watch"])
        computer.detail = fact("captain")
        await page.takeControl()
        #expect(computer.asked == ["watch", "take s1 1", "size 390x620"])
        await page.hide("screen")
        computer.asked = []
        #expect(page.held && page.picture == nil)
        await page.show("screen")
        #expect(computer.asked == ["watch", "size 390x620"])
        computer.detail = fact("waiting")
        await page.refresh()
        #expect(computer.asked.last == "size own")
    }

    /// The plan: the page shows here again once the computer answers, so a watch it never heard is asked again.
    @Test func aWatchThatGotNoAnswerIsAskedAgain() async throws {
        let computer = Computer()
        computer.detail = fact(nil); computer.watchFails = true
        let page = await shown(computer)
        await page.refresh()
        let heard = computer.asked.count
        #expect(heard >= 2, "\(computer.asked)")
        await page.refresh()
        #expect(computer.asked.count == heard, "a watch that was heard is not asked twice")
    }

    /// The record's tab and the full screen share one page: the first to leave does not take the picture from the other.
    @Test func aPageStaysWatchedWhileAnyViewShowsIt() async throws {
        let computer = Computer()
        computer.detail = fact(nil)
        let page = await shown(computer)
        await page.show("tab")
        await page.hide("tab")
        #expect(!computer.asked.contains("unwatch"))
        await page.hide("screen")
        #expect(computer.asked.last == "unwatch")
        page.heard(PhoneBrowserPicture(taskID: "t1", jpeg: Data([1]), width: 390, height: 620, focus: .none, sharp: false))
        #expect(page.picture == nil, "a picture on its way as the page was hidden is not kept")
    }

    /// The return question's answers go with Return control: the site its rule is for, the rule, a hidden page and the
    /// words left in the request's field. A page the person's own press opened has no crewmate to answer.
    @Test func returningControlCarriesTheQuestionsAnswers() async throws {
        let computer = Computer()
        computer.detail = fact("captain", ["kept": .bool(true), "canHide": .bool(true), "keepAs": .string("example.com"), "rule": .string("ask")])
        let page = await shown(computer)
        #expect(!page.automatic, "a listed site starts from its own rule")
        page.automatic = true; page.hidePage = true
        #expect(await page.returnControl(words: "Signed in"))
        #expect(computer.returned["site"] as? String == "example.com")
        #expect(computer.returned["automatic"] as? Bool == true)
        #expect(computer.returned["hidePage"] as? Bool == true)
        #expect(computer.returned["words"] as? String == "Signed in")

        computer.detail = fact("captain", ["own": .bool(true), "kept": .bool(true)])
        await page.refresh()
        #expect(await page.returnControl(words: "Signed in"))
        #expect(computer.asked.last == "return ")
    }

    /// A tick to hide a page is for that page: another page, or a new hold, starts without it.
    @Test func hidingAPageDoesNotOutliveIt() async throws {
        let computer = Computer()
        computer.detail = fact("captain", ["canHide": .bool(true)])
        let page = await shown(computer)
        page.hidePage = true
        computer.detail = fact("captain", ["canHide": .bool(true), "url": .string("https://accounts.example.com/sign-in#code")])
        await page.refresh()
        #expect(page.hidePage, "an address's part after # is the same page")
        computer.detail = fact("captain", ["canHide": .bool(true), "url": .string("https://accounts.example.com/keys")])
        await page.refresh()
        #expect(!page.hidePage)
        page.hidePage = true
        for control in ["waiting", "captain"] {
            computer.detail = fact(control, ["canHide": .bool(true), "url": .string("https://accounts.example.com/keys")])
            await page.refresh()
        }
        await page.takeControl()
        #expect(page.held && !page.hidePage, "a new hold starts without it")
    }

    /// A computer without the pictures this phone paces is never asked for its browser, and the screen says to update it.
    @Test func anOlderComputerGetsTheUpdateWords() async throws {
        let computer = Computer()
        computer.showsBrowsers = false; computer.detail = fact("captain")
        let page = await shown(computer)
        page.send(PhoneBrowserInput.tap((x: 1, y: 1)))
        await page.takeControl()
        await settled()
        #expect(computer.asked.isEmpty)
        #expect(page.needsUpdate == "Update Infinitary on Mac mini to show this task's browser here.")
    }

    /// The update words stand in the page's place, so a computer that comes back older leaves no page drawn earlier.
    @Test func aComputerThatComesBackOlderLeavesNoPage() async throws {
        let computer = Computer()
        computer.detail = fact("captain")
        let page = await shown(computer)
        #expect(page.fact?.open == true)
        computer.showsBrowsers = false; computer.asked = []
        await page.show("screen")
        #expect(page.fact == nil)
        #expect(!page.held)
        #expect(computer.asked.isEmpty)
        // Updated again, it shows its page as before.
        computer.showsBrowsers = true
        await page.refresh()
        #expect(page.held)
    }

    // MARK: Where a touch lands

    /// The rule: a touch on the drawn page is that same place on the page, at any zoom, move, room or keyboard, and a
    /// touch beside it is nowhere. 2,000 seeded cases; the drawn place is worked out here from the picture's corner.
    @Test func aTouchLandsWhereThePageIsDrawn() {
        var state: UInt64 = 1382
        func next(_ low: Double, _ high: Double) -> Double {
            state = state &* 6364136223846793005 &+ 1442695040888963407
            return low + (high - low) * Double(state >> 33) / Double(UInt64(1) << 31)
        }
        for number in 0..<2000 {
            let pageWidth = next(320, 1600), pageHeight = next(240, 1200), roomWidth = next(320, 1100), roomHeight = next(240, 1100)
            var glass = PhoneBrowserGlass(pageWidth: pageWidth, pageHeight: pageHeight, roomWidth: roomWidth, roomHeight: roomHeight)
            for _ in 0..<Int(next(0, 6)) {
                switch Int(next(0, 4)) {
                case 0: glass.zoom(by: next(0.3, 3), aroundX: next(0, roomWidth), y: next(0, roomHeight))
                case 1: glass.pan(byX: next(-900, 900), y: next(-900, 900))
                case 2: glass.show(.init(x: next(0, pageWidth), y: next(0, pageHeight), width: 200, height: 30), above: next(0, roomHeight * 0.7))
                default: glass.resize(pageWidth: pageWidth, pageHeight: pageHeight, roomWidth: roomHeight, roomHeight: roomWidth)
                         glass.resize(pageWidth: pageWidth, pageHeight: pageHeight, roomWidth: roomWidth, roomHeight: roomHeight)
                }
            }
            let across = next(0, 1), down = next(0, 1)
            let touch = (x: glass.x + across * glass.width, y: glass.y + down * glass.height)
            let point = glass.point(atX: touch.x, y: touch.y)
            #expect(point != nil, "case \(number)")
            #expect(abs((point?.x ?? -1) - across * pageWidth) < 0.01 && abs((point?.y ?? -1) - down * pageHeight) < 0.01, "case \(number)")
            #expect(glass.point(atX: glass.x - 1, y: touch.y) == nil && glass.point(atX: touch.x, y: glass.y + glass.height + 1) == nil, "case \(number)")
            // The page is never dragged out of sight.
            #expect(glass.x < roomWidth && glass.x + glass.width > 0 && glass.y < roomHeight && glass.y + glass.height > 0, "case \(number)")
        }
    }

    /// The plan: the page keeps its size under the keyboard and its picture moves, so the field being typed in stays in sight.
    @Test func theFieldStaysAboveTheKeyboard() {
        var glass = PhoneBrowserGlass(pageWidth: 390, pageHeight: 700, roomWidth: 390, roomHeight: 700)
        glass.show(.init(x: 20, y: 600, width: 350, height: 44), above: 320)
        // The room above the keyboard is 380 tall, so the field's foot, 644 down the page, rests 12 above it.
        #expect(glass.y == -276 && glass.height == 700)
        glass.show(nil, above: 0)
        #expect(glass.y == 0)
    }

    // MARK: What a phone's keyboard sends

    /// Words go whole as the desktop's paste does, so a password's every character reaches the page; Return submits.
    @Test func typedWordsGoWholeAndReturnIsAKey() throws {
        let words = PhoneBrowserInput.typed("pä ss\"1")
        #expect(words.map { $0["type"] as? String } == ["down", "up"])
        #expect(words[0]["command"] as? String == "paste" && words[0]["clipboard"] as? String == "pä ss\"1")
        #expect(PhoneBrowserInput.typed("\n")[0]["key"] as? String == "Enter")
        #expect(PhoneBrowserInput.typed("")[safe: 0] == nil)
        let tap = PhoneBrowserInput.tap((x: 12, y: 30))
        #expect(tap.map { $0["type"] as? String } == ["move", "down", "up"])
    }

    /// The ask: a password typed for one field never lands in another. Words the keyboard still composes go to the page
    /// before the person's next tap, move or address, and before control goes back.
    @Test func composedWordsGoBeforeWhatThePersonAsksNext() async throws {
        for way in 0..<4 {
            let computer = Computer()
            computer.detail = fact("captain")
            let page = await shown(computer)
            var composing = "kaze"
            page.onFinishWords = { [weak page] in
                let words = composing
                composing = ""
                if !words.isEmpty { page?.send(PhoneBrowserInput.typed(words)) }
            }
            switch way {
            case 0: page.send(PhoneBrowserInput.tap((x: 10, y: 10)))
            case 1: await page.move(PhoneBrowserInput.go("back"))
            case 2: await page.open("example.com")
            default: await page.returnControl()
            }
            await settled()
            #expect(computer.inputs.first?["clipboard"] as? String == "kaze", "way \(way): \(computer.asked)")
            // The words are a key going down and up, and what the person asked comes after both.
            let next = way == 3 ? computer.asked.firstIndex { $0.hasPrefix("return") } : computer.inputs.firstIndex { $0["clipboard"] == nil && $0["key"] == nil }
            #expect(next == (way == 3 ? 3 : 2), "way \(way): \(computer.asked)")
        }
    }

    /// A first mate's computer whose connection is slow over a tap's finger-down; the sample home answers the rest.
    private final class SlowDown: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket, lock = NSLock()
        private var kinds: [String] = [], free = false
        init() { socket = home.connect() }
        var heard: [String] { lock.withLock { kinds } }
        func letDownThrough() { lock.withLock { free = true } }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            if frame["t"] as? String == "hello" {
                say(["t": "welcome", "epoch": "taps", "seq": 0, "catchUp": "reload", "access": "full",
                     "protocolVersion": PhoneContract.version, "changes": []])
            } else if frame["channel"] as? String == PhoneRequest.browserInput.rawValue {
                let kind = ((frame["args"] as? [Any])?.last as? [String: Any])?["type"] as? String ?? ""
                while kind == "down", !lock.withLock({ free }) { try await Task.sleep(for: .milliseconds(1)) }
                lock.withLock { kinds.append(kind) }
                say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": ["ok": true]])
            } else { try await socket.send(message) }
        }
        private func say(_ frame: [String: Any]) {
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    /// Outside request #1382, signing in to a site from the phone: on an iPad a tap's finger-up passed its finger-down
    /// on the way out, and the page saw no click.
    @Test func aTapLeavesInItsOrder() async throws {
        let computer = SlowDown()
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        session.start()
        defer { session.stop() }
        var deadline = ContinuousClock.now + .seconds(20)
        while session.contact != "in-reach" || session.access != "full" {
            try #require(ContinuousClock.now < deadline, "The phone never reached the computer")
            try await Task.sleep(for: .milliseconds(1))
        }
        for input in PhoneBrowserInput.tap((x: 204, y: 119)) { Task { _ = try? await session.sendToBrowser("t1", input) } }
        await settled()
        computer.letDownThrough()
        deadline = ContinuousClock.now + .seconds(20)
        while computer.heard.count < 3 {
            try #require(ContinuousClock.now < deadline, "Only \(computer.heard) arrived")
            try await Task.sleep(for: .milliseconds(1))
        }
        #expect(computer.heard == ["move", "down", "up"])
    }

    // MARK: Words

    /// The desktop's words beside the page, for the states a sign-in meets.
    @Test func thePageSaysWhatTheDesktopSays() throws {
        func read(_ control: String?, _ more: [String: PhoneJSON]) throws -> PhoneBrowserFact {
            var read = try #require(PhoneBrowserFact(fact(control, more)["browser"]))
            read.confirmed = true
            return read
        }
        let passkey = try read("captain", ["ask": .object(["id": .number(2), "kind": .string("passkey"), "allowed": .bool(false)])])
        let question = try #require(PhoneBrowserWords.question(passkey))
        #expect(!question.allows && question.declines, "a passkey needs Chrome's window on its computer")
        let camera = try read("captain", ["ask": .object(["id": .number(3), "kind": .string("camera")])])
        #expect(PhoneBrowserWords.question(camera)?.words == "accounts.example.com asks to use your camera.")
        #expect(PhoneBrowserWords.question(camera)?.allows == true)
        #expect(PhoneBrowserWords.question(try read("waiting", ["ask": .object(["id": .number(3), "kind": .string("camera")])])) == nil)
        let insecure = try read("captain", ["blocked": .string("insecure"), "url": .string("http://shop.example.com/")])
        #expect(insecure.httpOffer == "http://shop.example.com/")
        #expect(try read(nil, ["blocked": .string("insecure")]).httpOffer == nil)
        #expect(try read("captain", ["url": .string("http://shop.example.com/")]).notSecure)
        #expect(try !read("captain", ["url": .string("http://localhost:5173/")]).notSecure)
        let first = PhoneBrowserFact.Handle(session: "s1", generation: 1)
        #expect(PhoneBrowserWords.stale(insecure, from: first) == nil)
        #expect(PhoneBrowserWords.stale(insecure, from: .init(session: "s0", generation: 1)) == PhoneMessages.cardBrowserStaleRestarted())
        #expect(PhoneBrowserWords.stale(insecure, from: .init(session: "s1", generation: 0)) == PhoneMessages.cardBrowserStaleReplaced())
    }

    /// An address https did not answer keeps its words and its Open over http until the page moves on.
    @Test func aTypedAddressThatDidNotOpenSaysSoUntilThePageMoves() async throws {
        let computer = Computer()
        computer.detail = fact("captain")
        let page = await shown(computer)
        computer.answer = .object(["ok": .bool(false), "text": .string("shop.example.com did not answer over https."), "http": .bool(true)])
        await page.open(" shop.example.com ")
        #expect(page.overHttp == "shop.example.com" && page.refusal == "shop.example.com did not answer over https.")
        computer.detail = fact("captain", ["url": .string("https://shop.example.com/")])
        await page.refresh()
        #expect(page.overHttp == "shop.example.com")
        computer.detail = fact("captain", ["url": .string("https://accounts.example.com/other")])
        await page.refresh()
        #expect(page.overHttp == nil && page.refusal == nil)
    }
}

private extension Array { subscript(safe at: Int) -> Element? { indices.contains(at) ? self[at] : nil } }
