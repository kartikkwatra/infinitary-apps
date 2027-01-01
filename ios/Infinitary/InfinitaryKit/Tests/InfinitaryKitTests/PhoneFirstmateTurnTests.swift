import Foundation
import Testing
@testable import InfinitaryKit

/// The approved plan for interrupting the first mate, on the phone: the home says which turn may be interrupted, a press
/// names that turn, and the message it was on "waits, marked Interrupted, with Try again beside it"
/// (docs/composer.md, "Interrupting your first mate"). Android's `PhoneFirstmateTurnTest` holds the same.
@MainActor @Suite struct PhoneFirstmateTurnTests {
    /// Rule: whatever order the home's pushes and the answer to the phone's read arrive in, the phone shows the newest
    /// word the home sent about its first mate. Every order of up to 6 words, the one answer at any place or none.
    @Test func theNewestWordStandsInEveryOrder() throws {
        enum Word: CaseIterable { case working, resting, turnA, turnB, noTurn, answer }
        func turn(_ id: String) throws -> PhoneFirstmateTurn {
            try JSONDecoder().decode(PhoneFirstmateTurn.self, from: Data(#"{"id":"\#(id)","offered":true}"#.utf8))
        }
        let a = try turn("turn-a"), b = try turn("turn-b")
        let read = try JSONDecoder().decode(PhoneConversationState.self,
                                            from: Data(#"{"busy":true,"turn":{"id":"turn-read","offered":true}}"#.utf8))
        var cases = 0
        func check(_ words: [Word]) {
            var told = PhoneFirstmateWords()
            for word in words {
                switch word {
                case .working: told.heard(busy: true)
                case .resting: told.heard(busy: false)
                case .turnA: told.heard(turn: a)
                case .turnB: told.heard(turn: b)
                case .noTurn: told.heard(turn: nil)
                case .answer: told.answered(read)
                }
            }
            let answered = words.contains(.answer)
            let busy: Bool? = switch words.last(where: { $0 == .working || $0 == .resting }) {
            case .working: true
            case .resting: false
            default: answered ? true : nil
            }
            let id: String? = switch words.last(where: { $0 == .turnA || $0 == .turnB || $0 == .noTurn }) {
            case .turnA: "turn-a"
            case .turnB: "turn-b"
            case .noTurn: nil
            default: answered ? "turn-read" : nil
            }
            if told.busy != busy || told.turn?.id != id { Issue.record("\(words): \(String(describing: told))") }
            cases += 1
        }
        func grow(_ words: [Word]) {
            check(words)
            guard words.count < 6 else { return }
            for word in Word.allCases where word != .answer || !words.contains(.answer) { grow(words + [word]) }
        }
        grow([])
        // Each length n: 5^n orders of pushes alone, and n * 5^(n-1) with the answer at one of n places.
        #expect(cases == 19_531 + 22_461)
    }

    /// The sample home's end of one connection, which keeps what the phone sent on the two interrupt channels.
    private final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket, access: String
        private let lock = NSLock()
        private var asked: [String] = [], turns = 0, seq = 0
        /// Each press as "channel id".
        var presses: [String] { lock.withLock { asked } }
        var turnReads: Int { lock.withLock { turns } }
        init(access: String = "full") { self.access = access; socket = home.connect() }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            let channel = frame["channel"] as? String ?? "", named = (frame["args"] as? [[String: Any]])?.first
            if frame["t"] as? String == "hello" {
                say(["t": "welcome", "epoch": "turns", "seq": 0, "catchUp": "reload", "access": access,
                     "protocolVersion": PhoneContract.version, "changes": [String]()])
            } else if channel == "inf:firstmate:interrupt" || channel == "inf:firstmate:try-again" {
                let interrupts = channel == "inf:firstmate:interrupt"
                let id = named?[interrupts ? "turnId" : "askId"] as? String ?? "none"
                lock.withLock { asked.append("\(channel) \(id)") }
                say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": ["outcome": interrupts ? "interrupted" : "trying"]])
            } else {
                if channel == PhoneRequest.lastTurn.rawValue { lock.withLock { turns += 1 } }
                try await socket.send(message)
            }
        }
        func turn(_ payload: Any) {
            seq += 1
            say(["t": "push", "seq": seq, "channel": "inf:firstmate:turn", "payload": ["turn": payload]])
        }
        private func say(_ frame: [String: Any]) {
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    private func reached(_ computer: Computer) async throws -> ReadOnlySession {
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        session.start()
        try await until("contact") { session.contact == "in-reach" && session.board != nil }
        return session
    }

    private func until(_ what: String, _ done: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while !done() {
            try #require(ContinuousClock.now < deadline, "Never saw: \(what)")
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    /// The plan: a press "names the turn shown", and the button rests until the turn ends.
    @Test func aPressNamesTheTurnShownOnce() async throws {
        let computer = Computer(), session = try await reached(computer)
        defer { session.stop() }
        await session.interruptFirstmate()
        #expect(computer.presses.isEmpty, "Nothing runs, so nothing is interrupted")

        computer.turn(["id": "turn-7", "offered": true, "quietMinutes": 3])
        try await until("the turn") { session.firstmateTurn?.id == "turn-7" }
        #expect(session.firstmateTurn?.offered == true && session.firstmateTurn?.quietMinutes == 3)
        await session.interruptFirstmate()
        #expect(computer.presses == ["inf:firstmate:interrupt turn-7"])

        computer.turn(["id": "turn-7", "offered": true, "stopping": true])
        try await until("the turn stopping") { session.firstmateTurn?.isStopping == true }
        await session.interruptFirstmate()
        #expect(computer.presses.count == 1, "A turn already stopping is not interrupted again")

        computer.turn(NSNull())
        try await until("the turn's end") { session.firstmateTurn == nil }
    }

    /// The plan: no control where the phone may change nothing.
    @Test func aPhoneThatMayChangeNothingInterruptsNothing() async throws {
        let computer = Computer(access: "read"), session = try await reached(computer)
        defer { session.stop() }
        computer.turn(["id": "turn-7", "offered": true])
        try await until("the turn") { session.firstmateTurn != nil }
        await session.interruptFirstmate()
        await session.tryAgain(ask: "ask-hung")
        #expect(computer.presses.isEmpty)
    }

    /// Try again names its message, and the line above the box is read again, since no push carries its going.
    @Test func tryAgainNamesItsMessageAndReadsTheLastTurnAgain() async throws {
        let computer = Computer(), session = try await reached(computer)
        defer { session.stop() }
        try await until("the first last turn") { computer.turnReads > 0 }
        let reads = computer.turnReads
        await session.tryAgain(ask: "ask-hung")
        #expect(computer.presses == ["inf:firstmate:try-again ask-hung"])
        try await until("the last turn read again") { computer.turnReads > reads }
    }

    /// The core's own reading of a message whose turn was interrupted (`scripts/generate-phone-conversation.ts`).
    @Test func anInterruptedMessageWaitsForTryAgain() throws {
        struct Reading: Decodable {
            let interrupted: Interrupted
            struct Interrupted: Decodable { let lastTurn: PhoneLastTurn; let strip: PhoneConversationPage }
        }
        let url = try #require(Bundle.module.url(forResource: "PhoneConversation.generated", withExtension: "json", subdirectory: "Fixtures"))
        let reading = try JSONDecoder().decode(Reading.self, from: Data(contentsOf: url)).interrupted
        let round = try #require(PhoneConversation.strip(turn: reading.lastTurn, page: reading.strip.rounds, readAt: reading.lastTurn).first)
        #expect(round.waitsAsk == "ask-hung")
        #expect(round.reply?.shown == "Interrupted")
        // The Conversation reads its pages without the last turn, so a page names the message itself.
        #expect(reading.strip.rounds.first?.waitsAsk == "ask-hung")

        // "none on a taken-back message"
        var turn = reading.lastTurn
        turn.takenBack = true
        let back = try #require(PhoneConversation.strip(turn: turn, page: reading.strip.rounds, readAt: turn).first)
        #expect(back.takenBack && back.waitsAsk == nil)
    }
}
