import Observation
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

    func testABoardUpdateHomeDoesNotShowChangesNoneOfHomesReadings() async throws {
        #if !targetEnvironment(simulator)
        throw PhoneError.refused("This check requires a disposable simulator.")
        #endif
        _ = try await home("remove")
        let invitation = try await home("link")
        let link = try JoinLink(XCTUnwrap(invitation["link"] as? String))
        let phone = try PhoneIdentity.loadOrCreate()
        let transport = PinnedTransport(pin: link.pin, phone: phone, purpose: .pairing)
        let mac = try await transport.pair(link, name: "Home still test phone")
        transport.close()
        let session = ReadOnlySession(mac: mac, phone: phone)
        session.start()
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
