import Testing
@testable import InfinitaryKit

/// The approved plan's offer: "The card that shows your finished change also has Share new version", on every phone that
/// shows the card, and nothing on a card whose change touched nothing shared. The Android kit's `PhoneNewVersionTest`
/// states the same facts.
struct PhoneNewVersionTests {
    private func json(_ value: Any) -> PhoneJSON { try! PhoneJSON.read(value) }
    private let panel: [String: Any] = ["kind": "panel", "id": "reading-list", "name": "Reading list", "version": "1.2.0"]

    @Test func offersEachSharedItemTheCardChanged() {
        let runbook: [String: Any] = ["kind": "runbook", "id": "release-checklist", "name": "Release checklist", "version": "2.0.0", "preparing": true]
        let offers = PhoneNewVersion.list(json(["id": "done", "newVersions": [panel, runbook]] as [String: Any]))
        #expect(offers.map(\.line) == [
            "Reading list has changed since you shared version 1.2.0.",
            "A new version of Release checklist is being shared. A card asks you before anything is public.",
        ])
        #expect(offers.map(\.preparing) == [false, true])
        #expect(offers.first?.ask(card: "done") == ["kind": "panel", "id": "reading-list", "card": "done"])
    }

    @Test func offersNothingOnAnOrdinaryCard() {
        #expect(PhoneNewVersion.list(json(["id": "done"])).isEmpty)
    }

    @Test func saysWhyAPressStartedNothing() {
        #expect(PhoneNewVersion.refusal(json(["started": true, "taskId": "t1"] as [String: Any])) == nil)
        #expect(PhoneNewVersion.refusal(json(["started": false, "why": "not-yours"] as [String: Any])) == PhoneMessages.listingShareNotYours())
        #expect(PhoneNewVersion.refusal(json(["started": false, "why": "runbook-off"] as [String: Any]))
            == PhoneMessages.listingShareRunbookOff(runbook: PhoneMessages.settingsRunbookShareName()))
        #expect(PhoneNewVersion.refusal(.null) == PhoneMessages.listingShareFailed())
    }
}
