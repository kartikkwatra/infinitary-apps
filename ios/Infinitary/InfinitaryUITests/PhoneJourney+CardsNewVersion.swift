import XCTest

/// The cards-new-version part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// The captain's choice on the plan for shared items ("The card that shows your finished change also has Share new
    /// version. It adds a button to a card you already get."; docs/listing-share.md, "Offered when a change is finished").
    /// Data: the settings home's own shared runbook, changed by one crewmate whose note is up (`new-version-card`).
    /// Completion: the note names the runbook, its press starts the runbook's one share task and leaves the note up with
    /// its Got it, the line then says a card asks before anything is public, and Got it still closes the note.
    /// Resources: this part's own simulator and test home; no account, sign-in or signing material.
    func testCardOffersNewVersion() async throws {
        try await launchFresh()
        try await join()
        let fixture = try await home("new-version-card")
        let title = try XCTUnwrap(fixture["title"] as? String)
        let item = try XCTUnwrap(fixture["item"] as? String)
        let changed = try XCTUnwrap(fixture["changed"] as? String)
        let sharing = try XCTUnwrap(fixture["sharing"] as? String)
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 20), app.debugDescription)
        waitForShownBodyRevealed()

        let line = app.staticTexts["card-new-version-line-\(item)"], share = app.buttons["card-new-version-\(item)"]
        XCTAssertTrue(line.waitForPresence(timeout: 20), "The note offers no new version\n\(app.debugDescription)")
        XCTAssertEqual(line.label, changed)
        XCTAssertEqual(share.label, "Share a new version of Release checklist")
        let gotIt = app.buttons["note-done"].firstMatch
        XCTAssertTrue(gotIt.waitForPresence(timeout: 10), app.debugDescription)
        reveal(share)
        try await appearances("card-new-version", showing: share)

        tapOnPhone(share, repeatDiscarded: false)
        let says = NSPredicate { _, _ in line.exists && line.label == sharing }
        XCTAssertEqual(waitForPhonePredicate(says, object: nil, timeout: 20), .completed, app.debugDescription)
        XCTAssertTrue(share.waitForAbsence(timeout: 10), "A second press could start a second share\n\(app.debugDescription)")
        try await settingsHolds("shared.sharing.\(item)", "share")
        XCTAssertTrue(cardHeading(title).exists, "The press must leave the note up\n\(app.debugDescription)")
        picture("card-new-version-sharing")

        reveal(gotIt)
        waitUntilEnabled(gotIt)
        tapOnPhone(gotIt)
        XCTAssertTrue(cardHeading(title).waitForAbsence(timeout: 20), "Got it must still close the note\n\(app.debugDescription)")
    }
}
