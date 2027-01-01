import Observation
import SwiftUI
import WebKit
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// INF-8811, the captain: "the ios app i’m running right now jitters slightly almost every couple of seconds. this is
/// most obvious when scrolling a card body up and down, but also noticeable when panning center animation left and right
/// too." Each task board the computer pushed while its crew worked drew Home again from its root, because Home's
/// readings of the session read the whole board. A board update that changes nothing Home shows changes none of them
/// (`docs/ios.md`, "Smooth while the crew works"). Runs against the disposable real-core home, as `PhoneReopenTests` does.
///
/// INF-16763, the captain: "my ios app is quite jittery - it feels like something is frequently competing on UI thread
/// causing short freezes all the time." The widget's watch, always on screen, read the board too, and worked out the
/// widget's record over every task at each push on the main thread; a board update the widget does not show now changes
/// nothing the watch reads either. Each push also wrote the session's changes still on their way, which Home's root
/// reads, so all of Home drew again at every push; a push that settles none of them leaves them unwritten.
///
/// INF-17652's approved plan, from the captain's "when something new arrives in the background": every arrival drew the
/// shown card again, 4 or 5 times for a new one; what arrives now draws it only when it changes it. From its "whenever i
/// "swipe to decide", and when the decision is committed": a swipe makes one pane and one web view, both once the deck
/// rests, a finger's step draws nothing around the card, and no card change is applied while a card moves.
///
/// INF-20538, the person's words: "make sure we don't break any preloading optimizations we have that relies on knowing
/// which card comes next". New cards come up before read ones, so the card the deck prepares can stand anywhere in the
/// stack: it is the card that comes up all the same, and the right arrow's card is loaded too.
@MainActor final class PhoneHomeStillTests: XCTestCase {
    private func home(_ command: String, body: String? = nil) async throws -> [String: Any] {
        let control = try XCTUnwrap(ProcessInfo.processInfo.environment["PHONE_TEST_HOME"])
        var request = URLRequest(url: try XCTUnwrap(URL(string: control + "/" + command)))
        request.httpMethod = "POST"
        request.httpBody = body.map { Data($0.utf8) }
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func until(_ what: String, _ done: () -> Bool) async throws {
        var deadline = PhoneWaitDeadline(30)
        while !done() {
            if deadline.expired() { throw PhoneError.refused("Never saw: \(what)") }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }

    /// Every reading of the session Home's screens make: the card row, the project filter, the shown card's task and
    /// whether a message is still sending.
    private func watchHome(_ session: ReadOnlySession, task: String, changed: @escaping @Sendable () -> Void) {
        withObservationTracking {
            _ = session.messageSending
            _ = session.stack
            _ = session.projectFocus
            _ = session.projectFilterShown
            _ = session.projectPills
            _ = session.cardTask(task)
        } onChange: { changed() }
    }

    /// A session joined to the test home.
    private func joined() async throws -> ReadOnlySession {
        _ = try await home("remove")
        let invitation = try await home("link")
        let link = try JoinLink(XCTUnwrap(invitation["link"] as? String))
        let phone = try PhoneIdentity.loadOrCreate()
        let transport = PinnedTransport(pin: link.pin, phone: phone, purpose: .pairing)
        let mac = try await transport.pair(link, name: "Home still test phone")
        transport.close()
        let session = ReadOnlySession(mac: mac, phone: phone)
        session.start()
        return session
    }

    func testAnArrivalDrawsTheShownCardOnlyWhenItChangesIt() async throws {
        #if !targetEnvironment(simulator)
        throw PhoneError.refused("This check requires a disposable simulator.")
        #endif
        let session = try await joined()
        defer { session.stop() }
        let list = try await home("full-list")
        let count = try XCTUnwrap(list["cards"] as? Int)
        var failure: Error?
        do { try await arrivals(session, over: count) } catch { failure = error }
        let cleared = try await home("full-list-clear")
        XCTAssertEqual(cleared["left"] as? Int, 0, "The list stayed on the stack for the checks that share this home")
        _ = try await home("remove")
        if let failure { throw failure }
    }

    func testASwipeMakesOnePaneAndItsChoiceGoesToTheSwipedCard() async throws {
        #if targetEnvironment(simulator)
        try await onTheFullList(swipes)
        #else
        throw PhoneError.refused("This check requires a disposable simulator.")
        #endif
    }

    func testTheCardPreparedAtRestIsTheNewCardThatComesUp() async throws {
        #if targetEnvironment(simulator)
        try await onTheFullList(newCardsFirst)
        #else
        throw PhoneError.refused("This check requires a disposable simulator.")
        #endif
    }

    func testANewCardArrivingAtRestLeavesNoWebViewToTheLanding() async throws {
        #if targetEnvironment(simulator)
        try await onTheFullList(arrivalAtRest)
        #else
        throw PhoneError.refused("This check requires a disposable simulator.")
        #endif
    }

    func testACardThisPhoneShowedStaysReadWhenTheComputerRefusesItsSighting() async throws {
        #if targetEnvironment(simulator)
        try await onTheFullList(refusedSighting)
        #else
        throw PhoneError.refused("This check requires a disposable simulator.")
        #endif
    }

    #if targetEnvironment(simulator)
    /// Runs `check` on a session joined to the long card list, and leaves the shared home as it was.
    private func onTheFullList(_ check: (ReadOnlySession, Int) async throws -> Void) async throws {
        let session = try await joined()
        defer { session.stop() }
        let list = try await home("full-list")
        let count = try XCTUnwrap(list["cards"] as? Int)
        var failure: Error?
        do { try await check(session, count) } catch { failure = error }
        _ = try await home("full-list-clear")
        _ = try await home("remove")
        if let failure { throw failure }
    }

    /// The stack with only the cards at `new` new, as on a phone whose person has gone round before.
    private func marked(_ session: ReadOnlySession, over count: Int, new: [Int]) async throws -> [PhoneCard] {
        // The cards can come before the phone is in reach, and a sighting then goes nowhere.
        try await until("the long card list in reach") { session.cards.count == count && session.contact == "in-reach" }
        let stack = session.stack
        for (place, card) in stack.enumerated() where !new.contains(place) { session.markSeen(card) }
        try await until("the read cards, as the computer has them") {
            session.stack.enumerated().allSatisfy { session.hasSeen($1) != new.contains($0) } && session.ledger.isEmpty
        }
        return stack
    }

    /// Runs `check` with the deck on screen. With `reads`, Home stands in an active scene, so the shown card reads itself.
    private func onTheDeck(_ session: ReadOnlySession, reads: Bool = false, _ check: (PhoneDeckHand) async throws -> Void) async throws {
        let appearance = PhoneAppearance()
        let before = appearance.swipeToDecide
        appearance.swipeToDecide = true
        defer { PhoneSwipeToDecide.save(before) }
        let window = try onScreen(session, appearance, reads: reads)
        defer { offScreen(window) }
        try await until("the deck") { PhoneDeckHand.taken?.shown() != nil }
        try await check(XCTUnwrap(PhoneDeckHand.taken))
    }

    /// The deck rests with `next` built and drawn underneath, and the body of the right arrow's card loaded.
    private func ready(_ hand: PhoneDeckHand, _ next: PhoneCard, arrow: PhoneCard?) async throws {
        try await until("\(next.title) prepared, and \(arrow?.title ?? "none besides") for the arrow") {
            hand.prepared() == next.id && hand.loaded() && hand.arrow() == arrow?.id && hand.takes()
        }
        XCTAssertEqual(hand.underneath().first, next.id, "The card prepared is not the card drawn underneath")
        try await still()
    }

    /// Throws the shown card, and checks that `up` comes up with nothing made by the touch or the landing.
    private func throwCard(_ hand: PhoneDeckHand, up: PhoneCard) async throws {
        drawn = [:]
        await hand.throwCard()
        try await until("the landing") { hand.held() != nil && hand.rests() }
        XCTAssertEqual(hand.shown(), up.id, "Another card came up than the one prepared")
        XCTAssertNil(drawn["made"], "The touch or the landing made a pane")
        XCTAssertNil(drawn["web"], "The touch or the landing made a web view")
    }

    /// Two new cards are loaded when a third arrives ahead of them, so the last one's body is closed.
    private func arrivalAtRest(_ session: ReadOnlySession, over count: Int) async throws {
        let stack = try await marked(session, over: count, new: [0, 12, 14])
        try await onTheDeck(session) { hand in
            try await self.ready(hand, stack[12], arrow: stack[1])
            // The list's last card put aside is newer than the front cards and older than the rest, and takes that place
            // back. The home's own cards are put aside too.
            let back = try XCTUnwrap(session.cards.last { $0.minimized && $0.title.hasPrefix("Harbour approach") })
            _ = try await session.change(.bringBack(card: back.id), .minimize, [.string(back.id), .bool(false)])
            try await self.until("the arrival ahead of the loaded cards") { hand.underneath() == [back.id, stack[12].id] }
            try await self.ready(hand, back, arrow: stack[1])
            try await self.throwCard(hand, up: back)
        }
    }

    /// The bug: a card whose sighting the computer did not take came up after every swipe. "N new" is pressed before the
    /// refusal comes, while the card still counts as seen.
    private func refusedSighting(_ session: ReadOnlySession, over count: Int) async throws {
        let stack = try await marked(session, over: count, new: [0, 4])
        _ = try await home("refuse-next-change", body: #"{"channel":"inf:cards:seen-update","words":"The harbour log is busy"}"#)
        _ = try await home("hold-card-action", body: #"{"channel":"inf:cards:seen-update"}"#)
        try await onTheDeck(session, reads: true) { hand in
            _ = try await self.home("card-action-held")
            hand.pressNew()
            try await self.until("the new card") { hand.shown() == stack[4].id }
            _ = try await self.home("release-card-action")
            try await self.until("the refusal") { session.owedSightings.map(\.card) == [stack[0].id] && !session.hasSeen(stack[0]) }
            try await self.ready(hand, stack[5], arrow: nil)
            try await self.throwCard(hand, up: stack[5])
        }
    }

    /// The stack's cards 0, 4, 8 and 12 are new and the others read.
    private func newCardsFirst(_ session: ReadOnlySession, over count: Int) async throws {
        let stack = try await marked(session, over: count, new: [0, 4, 8, 12])
        try await onTheDeck(session) { hand in try await self.newCardsFirst(session, stack, hand) }
    }

    private func newCardsFirst(_ session: ReadOnlySession, _ stack: [PhoneCard], _ hand: PhoneDeckHand) async throws {
        func ready(_ next: Int, arrow: Int?) async throws { try await self.ready(hand, stack[next], arrow: arrow.map { stack[$0] }) }
        try await ready(4, arrow: 1)

        // Read on the computer meanwhile: the stack stays as it was, and the card underneath changes.
        session.markSeen(stack[4])
        try await ready(8, arrow: 1)

        // Home's window here is in no active scene, so the shown card does not say it was read by itself.
        session.markSeen(stack[0])
        try await until("the shown card read") { session.stack.first.map(session.hasSeen) == true }
        drawn = [:]
        hand.pressArrow()
        try await until("the arrow's card") { hand.shown() == stack[1].id && hand.rests() }
        XCTAssertNil(drawn["web"], "The arrow's card was not loaded ahead")
        try await ready(8, arrow: 2)

        // Twice in a row, then with nothing new left the next card in the stack, which is the arrow's card too.
        for (up, next, arrow, webs) in [(8, 12, 9, 2), (12, 13, nil, 1)] as [(Int, Int, Int?, Int)] {
            try await throwCard(hand, up: stack[up])
            try await ready(next, arrow: arrow)
            // The second web view is the arrow's, whose card is not one of the two underneath.
            XCTAssertEqual([drawn["made"], drawn["web"]], [1, webs], "What the swipe to card \(up) made")
            try await until("the choice sent") { hand.held() == nil }
        }
    }

    private func swipes(_ session: ReadOnlySession, over count: Int) async throws {
        try await until("the long card list") { session.cards.count == count }
        let appearance = PhoneAppearance()
        let before = appearance.swipeToDecide
        appearance.swipeToDecide = true
        defer { PhoneSwipeToDecide.save(before) }
        let window = try onScreen(session, appearance)
        defer { offScreen(window) }
        try await until("the deck") { PhoneDeckHand.taken?.shown() != nil }
        let hand = try XCTUnwrap(PhoneDeckHand.taken)
        /// The deck rests with its next card's pane built and two cards' bodies loaded ahead, so that a second quick throw
        /// meets a card that takes it.
        func ready(_ times: Int = 1) async throws {
            try await until("the next card prepared") { self.drawn["prepared", default: 0] >= times }
            try await until("two bodies loaded ahead") { hand.loaded() && hand.takes() }
            try await still()
        }
        try await ready()

        // One throw, step by step: the pane and the web view it needs are made once the deck rests, and only then.
        var first = try XCTUnwrap(hand.shown())
        drawn = [:]
        hand.began()
        for step in 1...4 { hand.moved(CGFloat(step) * 45); try await Task.sleep(for: .milliseconds(20)) }
        let held = drawn
        XCTAssertNil(held["made"], "The touch made a pane")
        // Past the decide line, so the words and what letting go does stay the same from here on.
        drawn = [:]
        for step in 1...10 { hand.moved(180 + CGFloat(step)); try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(drawn, [:], "A finger's step drew Home again")
        hand.lifted(190, 1400)
        try await until("the landing") { hand.held() == first && hand.rests() }
        XCTAssertNil(drawn["made"], "The landing made a pane")
        XCTAssertNil(drawn["web"], "The landing made a web view")
        XCTAssertNil(drawn["workspace"], "The landing drew the whole workspace again, as it does when Undo takes the pager off the bottom row")
        try await ready()
        XCTAssertEqual([drawn["made"], drawn["web"]], [1, 1], "A swipe makes one pane and one web view")

        // A card arriving under the finger waits until the next card is in place, and the choice stays the swiped card's.
        try await until("the first choice sent") { hand.held() == nil }
        try await ready()
        var swiped = [first]
        first = try XCTUnwrap(hand.shown())
        var arrived: String?
        await hand.throwCard {
            do {
                arrived = try await self.home("full-list-card")["card"] as? String
                try await self.until("the arrival at the phone") { !session.moving.waiting.isEmpty }
            } catch { XCTFail("\(error)") }
            XCTAssertFalse(session.cards.contains { $0.id == arrived }, "A card change was applied mid-swipe")
        }
        try await until("the second landing") { hand.held() != nil && hand.rests() }
        XCTAssertEqual(hand.held(), first, "The choice went to another card than the swiped one")
        try await until("the arrival shown") { session.cards.contains { $0.id == arrived } }
        swiped.append(first)

        // Two quick throws in a row, each before the next card is prepared, then one that Undo takes back.
        try await ready()
        for _ in 0..<2 {
            try await until("a card that takes a choice") { hand.takes() }
            let next = try XCTUnwrap(hand.shown())
            await hand.throwCard()
            try await until("a quick landing") { hand.held() == next && hand.rests() }
            swiped.append(next)
        }
        try await until("the last choice sent") { hand.held() == nil && hand.takes() }
        let undone = try XCTUnwrap(hand.shown())
        await hand.throwCard()
        try await until("the undone landing") { hand.held() == undone && hand.rests() }
        hand.undo()
        try await until("the card back") { hand.shown() == undone && hand.rests() }
        XCTAssertNil(hand.held())

        // What the computer closed is what was swiped, and nothing else.
        var closed: [String] = []
        for _ in 0..<20 where closed.count < swiped.count {
            closed = try await choices()
            try await Task.sleep(for: .milliseconds(250))
        }
        XCTAssertEqual(Set(closed), Set(swiped), "The computer closed other cards than the swiped ones")
    }

    private func choices() async throws -> [String] {
        let control = try XCTUnwrap(ProcessInfo.processInfo.environment["PHONE_TEST_HOME"])
        var request = URLRequest(url: try XCTUnwrap(URL(string: control + "/full-list-choices")))
        request.httpMethod = "POST"
        let (data, _) = try await URLSession.shared.data(for: request)
        let closed = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: String]])
        XCTAssertEqual(Set(closed.compactMap { $0["action"] }).subtracting(["start"]), [], "A choice other than the main one")
        return closed.compactMap { $0["card"] }
    }
    #endif

    private var drawn: [String: Int] = [:]

    /// Home in a window of its own, whose draws are counted from here.
    private func onScreen(_ session: ReadOnlySession, _ appearance: PhoneAppearance? = nil, reads: Bool = false) throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        drawn = [:]
        PhoneDraws.heard = { self.drawn[$0, default: 0] += 1 }
        #if targetEnvironment(simulator)
        // The deck an earlier test in this launch drew is off the screen, and its hand would still answer.
        PhoneDeckHand.taken = nil
        #endif
        let home = NavigationStack {
            PhoneWorkspace(session: session, tasks: PhoneTasks(session: session), composer: MessageComposer(session: session))
        }.environment(appearance)
        // A hosting controller's own scene phase never says active, and only a card in the app in front reads.
        window.rootViewController = reads ? UIHostingController(rootView: AnyView(home.environment(\.scenePhase, .active)))
            : UIHostingController(rootView: home)
        window.makeKeyAndVisible()
        return window
    }

    private func offScreen(_ window: UIWindow) {
        #if targetEnvironment(simulator)
        // A choice a throw sent has the deck prepare its next cards once it is answered, from a Home off the screen too,
        // where the next test would count it. A finger that never lifts keeps the deck from preparing any. The switch is
        // put back only where it is saved: a Home still leaving that saw it go off would let the deck go again.
        PhoneDeckHand.taken?.began()
        #endif
        window.isHidden = true; window.rootViewController = nil; PhoneDraws.heard = nil
    }

    /// Home has drawn nothing for a second, so what draws next draws for what arrives next.
    private func still() async throws {
        var seen = -1, calm = 0
        try await until("Home coming to rest") {
            let now = self.drawn.values.reduce(0, +)
            calm = now == seen ? calm + 1 : 0
            seen = now
            return Double(calm) * PhoneWaitDeadline.tick >= 1
        }
    }

    private func arrivals(_ session: ReadOnlySession, over count: Int) async throws {
        try await until("the long card list") { session.cards.count == count }
        let window = try onScreen(session)
        defer { offScreen(window) }

        /// How often the shown card, the stage around it and the workspace around that drew for what `command` had the
        /// computer send.
        func draws(_ command: String, _ landed: ([String: Any]) -> Bool) async throws -> (card: Int, stage: Int, all: Int) {
            try await still()
            drawn = [:]
            let reply = try await home(command)
            try await until("\(command) landing") { landed(reply) }
            try await still()
            return (drawn["card"] ?? 0, drawn["cards"] ?? 0, drawn["workspace"] ?? 0)
        }

        // The shown card draws as its body loads, and takes taps only after the last of those draws: the first web page
        // after a simulator starts can take longer than Home's second of rest.
        try await until("the shown card's body taking taps") { Self.shownBody(in: window)?.isUserInteractionEnabled == true }
        // The pane's own state still draws: the scroller takes the height its body grew to, past half the window here, where
        // one left at the height it had before the body loaded stays under it.
        try await still()
        let body = try XCTUnwrap(Self.shownBody(in: window))
        let scroller = try XCTUnwrap(sequence(first: body as UIView, next: \.superview).first { $0 is UIScrollView })
        XCTAssertGreaterThan(scroller.bounds.height, window.bounds.height / 2, "The card kept the height it had before its body loaded")

        // The message goes to a card put aside, which Home does not show.
        let aside = try XCTUnwrap(session.cards.first { $0.minimized }?.id)
        let elsewhere = try await draws("full-list-thread:\(aside)") { _ in session.threads[aside] != nil }
        XCTAssertEqual([elsewhere.card, elsewhere.stage], [0, 0], "A message on another card drew Home's stage again")
        let line = try await draws("full-list-line") { _ in session.activity.contains { $0.text.contains("Compared the pier's tide table") } }
        XCTAssertEqual([line.card, line.stage], [0, 0], "An activity line drew Home's stage again")
        let task = try await draws("board-task") { reply in session.board?.tasks.contains { $0.id == reply["id"] as? String } == true }
        XCTAssertEqual([task.card, task.stage], [0, 0], "A task update drew Home's stage again")
        // Every other card is read, as on a phone in use, so the new one also brings "1 new" and widens the pager, which
        // shares Home's bottom row with the message box.
        for card in session.stack { session.markSeen(card) }
        try await until("every card read") { session.stack.allSatisfy { session.hasSeen($0) } }
        let new = try await draws("full-list-card") { reply in session.cards.contains { $0.id == reply["card"] as? String } }
        XCTAssertEqual(new.stage, 1, "The stage draws once, to count the new card")
        XCTAssertEqual(new.all, 0, "A new card drew the whole workspace again")
        XCTAssertEqual(new.card, 0, "A new card drew the card on screen again")

        // The other side of the rule: a message on the shown card draws it.
        let shown = try XCTUnwrap(session.stack.first?.id)
        let mine = try await draws("full-list-thread:\(shown)") { _ in session.threads[shown] != nil }
        XCTAssertGreaterThan(mine.card, 0, "A message on the card on screen never drew it")

        // And so does a change of the card itself. Its task is sorted as a quick answer, which adds a mark to the card's
        // head and keeps its offer: a new offer makes a new pane, which draws whatever the panes' comparison says.
        let offer = try XCTUnwrap(session.stack.first?.offerID)
        try await still()
        let head = try Self.head(of: window)
        XCTAssertTrue(try Self.head(of: window) == head, "The card's head at rest reads the same twice")
        let sorted = try await draws("full-list-sort") { reply in
            reply["card"] as? String == shown && session.stack.first?.value["quick"].flag == true
        }
        XCTAssertEqual(session.stack.first?.offerID, offer)
        XCTAssertGreaterThan(sorted.card, 0, "A change to the card on screen never drew it")
        XCTAssertTrue(try Self.head(of: window) != head, "The card on screen still shows the old card")
    }

    /// The shown card's head as drawn, point by point: the 180 points above its body, where the bar and a title of up to
    /// four lines are.
    private static func head(of window: UIWindow) throws -> [Double] {
        let body = try XCTUnwrap(shownBody(in: window))
        let frame = body.convert(body.bounds, to: window)
        let picture = window.picture()
        return try stride(from: frame.minY - 180, to: frame.minY, by: 1).flatMap { y in
            try stride(from: frame.minX, to: frame.maxX, by: 1).map { x in try picture.brightness(x: x, y: y) }
        }
    }

    private static func shownBody(in view: UIView) -> WKWebView? {
        if let web = view as? WKWebView, web.accessibilityIdentifier == "card-body" { return web }
        return view.subviews.lazy.compactMap(shownBody).first
    }

    func testABoardUpdateHomeDoesNotShowChangesNoneOfHomesReadings() async throws {
        #if !targetEnvironment(simulator)
        throw PhoneError.refused("This check requires a disposable simulator.")
        #endif
        let session = try await joined()
        defer { session.stop() }

        // A crewmate's card about its own task, so Home's card reads that task's row of the board.
        let fixture = try await home("answer-note-fixture")
        let task = try XCTUnwrap(fixture["taskId"] as? String)
        var failure: Error?
        do { try await boardUpdates(session, task: task) } catch { failure = error }

        // The note's own Done, as the phone sends it, answers the task and takes its card off Home, so the same watch
        // sees it. The other checks share this home and read its open cards and waiting tasks, so the task is answered
        // whatever the checks above found.
        let answered = Changed()
        watchHome(session, task: task) { answered.mark() }
        do {
            let card = try XCTUnwrap(session.stack.first { $0.value["taskId"].text == task })
            _ = try await session.change(.close(card: card.id, lifecycle: card.lifecycleID, offer: card.offerID), .noteDone,
                                         [.string(card.id), card.submission()])
            let state = try await home("answer-note-state", body: #"{"taskId":"\#(task)","expectedStatus":"done"}"#)
            XCTAssertEqual(state["status"] as? String, "done")
            try await until("Home's readings changing as the card leaves") { answered.seen }
        } catch { failure = failure ?? error }
        _ = try await home("remove")
        if let failure { throw failure }
    }

    private func boardUpdates(_ session: ReadOnlySession, task: String) async throws {
        try await until("the crewmate's card on Home with its task") {
            session.stack.contains { $0.value["taskId"].text == task } && session.cardTask(task)?.key.isEmpty == false
        }
        // One board update the phone took after the card's own pushes, which arrive in order before it.
        let firstReply = try await home("board-task")
        let first = try XCTUnwrap(firstReply["id"] as? String)
        try await until("the first added task") { session.board?.tasks.contains { $0.id == first } == true }

        let changed = Changed()
        watchHome(session, task: task) { changed.mark() }
        let widget = Changed()
        withObservationTracking { _ = PhoneGlanceWatch.facts(session, colors: nil) } onChange: { widget.mark() }
        let seq = session.board?.seq
        var added: [String] = []
        for _ in 0..<3 {
            let reply = try await home("board-task")
            added.append(try XCTUnwrap(reply["id"] as? String))
        }
        try await until("the board with the added tasks") {
            let ids = Set(session.board?.tasks.map(\.id) ?? [])
            return added.allSatisfy(ids.contains)
        }
        XCTAssertNotEqual(session.board?.seq, seq)
        XCTAssertFalse(changed.seen, "A board update Home does not show changed one of Home's readings")
        XCTAssertFalse(widget.seen, "A board update the widget does not show changed what the widget's watch reads")
        // What Home kept is still what the newest board says.
        let board = try XCTUnwrap(session.board)
        XCTAssertEqual(session.cardTask(task), board.tasks.first { $0.id == task }.map(PhoneCardTask.init))
        XCTAssertEqual(session.projectPills, PhoneProjectFocus.pills(board))
        XCTAssertEqual(session.projectFocus, PhoneProjectFocus.held(session.savedProjectFocus, board: board))
        XCTAssertEqual(PhoneGlanceWatch.facts(session, colors: nil),
                       PhoneGlance.of(computer: .init(pin: session.mac.pin, name: session.mac.name), board: board,
                                      stack: session.openStack, at: .distantPast, colors: nil))
    }
}

/// Set from the observation's change handler, which may run on any thread.
private final class Changed: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false
    var seen: Bool { lock.withLock { value } }
    func mark() { lock.withLock { value = true } }
}
