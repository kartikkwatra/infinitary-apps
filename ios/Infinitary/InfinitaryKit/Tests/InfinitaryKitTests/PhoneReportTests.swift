import Foundation
import Testing
@testable import InfinitaryKit

/// INF-14415, the captain's choice "Privately to Infinitary Labs, typed facts only, no words" (docs/sharing.md, "A
/// report of a model's words"): the phone names what is reported, the reason and its own kind, in the shapes the
/// computer's `outputReportRequestSchema` and `outputReportPreviewSchema` read, and its sheet sends only when the
/// computer can take a report, says why when it cannot, and sends nothing from the sample.
struct PhoneReportTests {
    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
    }

    @Test func aSendNamesTheTargetTheReasonAndThePhoneKindAndNoWords() throws {
        let card = PhoneReport.sendArguments(.card("card-launch-week"), reason: .violent, device: .ipad)
        #expect(try json(card) == #"[{"device":"ipad","reason":"violent","target":{"cardId":"card-launch-week","place":"card"}}]"#)
        let reply = PhoneReport.sendArguments(.reply, reason: .offensive, device: .iphone)
        #expect(try json(reply) == #"[{"device":"iphone","reason":"offensive","target":{"place":"reply"}}]"#)
        // The four reasons the sheet offers are the computer's `OUTPUT_REPORT_REASONS`.
        #expect(PhoneReportReason.allCases.map(\.rawValue) == ["offensive", "sexual", "violent", "other"])
    }

    /// docs/sharing.md: Report sits on a card the first mate or a crewmate wrote and on the first mate's reply; the app's
    /// own cards have none, and neither has a line the app wrote itself.
    @Test func onlyWordsAModelWroteOfferReport() throws {
        let card = { (author: String) in
            try JSONDecoder().decode(PhoneCard.self, from: Data(#"{"id":"card-7","title":"Ship the April notes","author":"\#(author)","body":"<p>Ready.</p>","actions":[]}"#.utf8))
        }
        #expect(PhoneReportWriter(card: try card("firstmate")) == .firstmate)
        #expect(PhoneReportWriter(card: try card("crewmate")) == .crewmate)
        #expect(PhoneReportWriter(card: try card("host")) == nil)
        #expect(PhoneReportWriter(card: PhoneCard.panelCard(.init(panel: "weather", id: "today", view: "card", title: "Rain at four",
                                                                       width: "medium", height: "content", data: .object([:]),
                                                                       revision: 1, kept: .null))) == nil)

        let reply = { (json: String) in try JSONDecoder().decode(PhoneConversationRound.Reply.self, from: Data(json.utf8)) }
        #expect(PhoneReportWriter.wrote(try reply(#"{"text":"Opened a task for the release notes.","eligibility":"completed"}"#)))
        #expect(!PhoneReportWriter.wrote(try reply(#"{"text":"Claude is signed out on this computer.","problem":true}"#)))
        #expect(!PhoneReportWriter.wrote(try reply(#"{"text":"Taken back before any turn read it","eligibility":"completed","withdrawn":true}"#)))
        #expect(!PhoneReportWriter.wrote(try reply(#"{"text":"Interrupted","interrupted":true}"#)))
        #expect(!PhoneReportWriter.wrote(nil))
    }

    @Test func thePreviewReadsANamedACustomAndAnUnknownModel() throws {
        let decode = { (text: String) in try JSONDecoder().decode(PhoneReportPreview.self, from: Data(text.utf8)) }
        #expect(try decode(#"{"place":"card","writer":"crewmate","model":{"kind":"named","name":"Codex"},"sends":"yes"}"#)
                == PhoneReportPreview(writer: .crewmate, model: .named("Codex"), sends: .yes))
        #expect(try decode(#"{"place":"reply","writer":"firstmate","model":{"kind":"custom"},"sends":"off"}"#)
                == PhoneReportPreview(writer: .firstmate, model: .custom, sends: .off))
        #expect(try decode(#"{"place":"card","writer":"firstmate","model":{"kind":"unknown"},"sends":"nowhere"}"#)
                == PhoneReportPreview(writer: .firstmate, model: .unknown, sends: .nowhere))
    }

    /// A computer in reach that lists `output-report`, with this phone's changes on.
    private let ready = PhoneReportGate(inReach: true, homeTakes: true, canChange: true, sends: .yes)

    @Test func sendWaitsForAReasonAndForAComputerThatCanTakeIt() {
        var gate = ready
        #expect(!gate.canSend && gate.line == nil)
        gate.picked = true
        #expect(gate.canSend)
        gate.sending = true
        #expect(!gate.canSend)

        var away = ready; away.picked = true; away.inReach = false
        #expect(away.line == .outOfReach && !away.canSend)
        var older = ready; older.picked = true; older.homeTakes = false
        #expect(older.line == .update && !older.canSend)
        var reading = ready; reading.picked = true; reading.canChange = false
        #expect(reading.line == .update && !reading.canSend)
        var locked = ready; locked.picked = true; locked.sends = .off
        #expect(locked.line == .off && !locked.canSend)
        var nowhere = ready; nowhere.picked = true; nowhere.sends = .nowhere
        #expect(nowhere.line == .nowhere && !nowhere.canSend)
        // A preview that never answered leaves Send to try.
        var unread = ready; unread.picked = true; unread.sends = nil
        #expect(unread.line == nil && unread.canSend)
    }

    @Test func aSentReportIsDoneAndAFailedOneMayBeSentAgain() {
        var sent = ready; sent.picked = true; sent.outcome = .sent
        #expect(sent.line == .sent && sent.done && !sent.canSend)
        var failed = ready; failed.picked = true; failed.outcome = .failed
        #expect(failed.line == .failed && !failed.done && failed.canSend)
        var refused = ready; refused.picked = true; refused.outcome = .off
        #expect(refused.line == .off && !refused.canSend)
    }

    @Test func theSampleSendsNothingAndSaysSo() {
        // The sample's welcome lists no changes, yet its sheet still sends once a reason is picked.
        var sample = PhoneReportGate(sample: true, inReach: true)
        #expect(!sample.canSend && sample.line == nil)
        sample.picked = true
        #expect(sample.canSend)
        sample.sampleSent = true
        #expect(sample.line == .sample && sample.done && !sample.canSend)
    }
}
