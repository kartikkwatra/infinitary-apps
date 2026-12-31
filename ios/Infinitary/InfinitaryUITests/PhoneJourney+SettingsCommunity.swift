import XCTest

/// The settings-community part (scripts/phone-test-plan.ts): its test and the steps only it takes. A part of its own since
/// the settings-pages part, with these steps, used 88% of its time limit on the iPhone.
extension PhoneJourney {
    /// INF-17153's approved plan: Settings' Community lists the runbooks and panels people share, whose Add raises the
    /// computer's consent card here, and the project's own pages, which need no computer. The approved plan for its tabs
    /// adds Added and Mine on both apps: what was added, with Remove, and what the person made, with Share.
    /// Data: this part's computer reads a public list of 41 runbooks and panels from its own loopback address, one of
    /// them added at an older version, and the person made five runbooks, one in each standing the list gives a made
    /// item (tests/helpers/phoneSettings.ts).
    /// Completion: each side shows what the computer holds, and each change asked here is the computer's own afterwards
    /// (`settings-state`).
    /// Resources: this part's own simulator and test home; no account, sign-in or signing material.
    func testSettingsCommunity() async throws {
        try await launchFresh()
        try await join()
        openSettingsCommunity()
        try await settingsCommunity()
        try await settingsCommunityOwn()
    }

    func openSettingsCommunity() {
        tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
        let community = app.buttons["phone-settings-community"]
        XCTAssertTrue(community.waitForPresence(timeout: 20), app.debugDescription)
        settingsShows(community, "Runbooks and panels people share")
        waitForSteadyTarget(community)
        tapOnPhone(community, repeatDiscarded: false)
    }

    private func settingsCommunity() async throws {
        let recap = settingsPart("community-item-evening-recap"), clock = settingsPart("community-item-tokyo-clock")
        let addRecap = app.buttons["community-add-evening-recap"], addLost = app.buttons["community-add-lost-clock"]
        XCTAssertTrue(recap.waitForPresence(timeout: 20), app.debugDescription)
        for words in ["Evening recap", "by ana-r\u{2003}v1.0.0", "Gathers what each task did today into one evening note."] { settingsShows(recap, words) }
        XCTAssertEqual(addRecap.label, "Add Evening recap", "VoiceOver names what Add adds")
        XCTAssertLessThan(recap.frame.minY, clock.frame.minY, "Runbooks come before panels")
        try await appearances("settings-community", showing: recap)

        // One kind at a time, once there is more than fits.
        let kinds = app.segmentedControls["community-kinds"]
        tapOnPhone(kinds.buttons["Panels"], repeatDiscarded: false)
        XCTAssertTrue(recap.waitForAbsence(timeout: 10), "Panels leaves the runbooks out\n\(app.debugDescription)")
        XCTAssertTrue(clock.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(kinds.buttons["All"], repeatDiscarded: false)
        XCTAssertTrue(recap.waitForPresence(timeout: 10), app.debugDescription)

        let field = app.textFields["community-find"]
        tapOnPhone(field, repeatDiscarded: false)
        field.typeText("tokyo clock")
        XCTAssertTrue(recap.waitForAbsence(timeout: 10), "The search leaves out what holds none of its words\n\(app.debugDescription)")
        XCTAssertTrue(clock.waitForPresence(timeout: 10), app.debugDescription)
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "tokyo clock".count) + "abacus")
        settingsShows(settingsPart("community-none"), "Nothing shared matches “abacus”.")
        picture("settings-community-none")
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "abacus".count) + "\n")
        XCTAssertTrue(recap.waitForPresence(timeout: 10), app.debugDescription)

        // An add the computer refuses says why on its row, and no card goes up.
        settingsScroll(to: addLost)
        waitUntilEnabled(addLost)
        tapOnPhone(addLost, repeatDiscarded: false)
        settingsShows(settingsPart("community-error-lost-clock"), "Its files could not be fetched. Try again later.")
        try await settingsKeeps("shared.asks", "0")

        // Out of reach the rows stay, nothing can be added, and the project's own pages still open.
        _ = try await home("offline")
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in !addRecap.isEnabled }, object: nil, timeout: 40), .completed, app.debugDescription)
        settingsShows(settingsPart("community-notice"), "Test Mac mini is out of reach, so nothing can be added now.")
        settingsUp(to: addRecap)
        picture("settings-community-away")
        for link in ["github", "discord", "x"] {
            let page = app.buttons["community-\(link)"]
            settingsScroll(to: page)
            XCTAssertTrue(page.isEnabled, "\(link) opens without the computer")
        }
        _ = try await home("online")
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in addRecap.isEnabled }, object: nil, timeout: 40), .completed, app.debugDescription)

        // Add closes Settings on the computer's own consent card, whose Add it adds the runbook there.
        settingsUp(to: addRecap)
        tapOnPhone(addRecap, repeatDiscarded: false)
        XCTAssertTrue(cardHeading("Add Evening recap?").waitForPresence(timeout: 30), app.debugDescription)
        XCTAssertTrue(app.buttons["close-phone-settings"].waitForAbsence(timeout: 10), "Settings makes way for the card")
        waitForShownBodyRevealed()
        picture("settings-community-card")
        try await settingsKeeps("shared.asks", "1")
        try await settingsKeeps("shared.added.evening-recap", "false")
        let add = app.buttons["card-action-add"]
        reveal(add)
        tapOnPhone(add, repeatDiscarded: false)
        XCTAssertTrue(cardHeading("Add Evening recap?").waitForAbsence(timeout: 30), app.debugDescription)
        try await settingsHolds("shared.added.evening-recap", "true")
    }

    func settingsUp(to element: XCUIElement) {
        for _ in 0..<12 where !(element.exists && element.isHittable) { app.swipeDown(velocity: .slow) }
        waitForSteadyTarget(element)
    }

    /// The approved plan for Community's tabs, "Yes, Find, Added and Mine on both apps": Added shows the runbook just
    /// added over the one added before, whose newer version offers Update, asks once before each Remove, then says
    /// nothing is added; Mine says how each made item stands, and Share starts the computer's own task, whose card asks before anything is public.
    private func settingsCommunityOwn() async throws {
        tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
        let community = app.buttons["phone-settings-community"], sides = app.segmentedControls["community-sides"]
        // Settings opens again on the page the card took it from, or on its list: whichever shows ends the wait, since on a
        // busy Mac a wait for the page alone runs a minute before it says the list is up.
        XCTAssertTrue(app.buttons["close-phone-settings"].waitForPresence(timeout: 20), app.debugDescription)
        let opened = NSPredicate { _, _ in sides.exists || community.exists }
        XCTAssertEqual(waitForPhonePredicate(opened, object: nil, timeout: 15), .completed, app.debugDescription)
        if !sides.exists {
            waitForSteadyTarget(community)
            tapOnPhone(community, repeatDiscarded: false)
        }
        XCTAssertTrue(sides.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(sides.buttons["Find"].isSelected, "Community opens on Find")
        waitForSteadyTarget(sides)
        tapOnPhone(sides.buttons["Added"], repeatDiscarded: false)
        let recap = settingsPart("community-item-added-runbook-evening-recap")
        let remove = app.buttons["community-remove-added-runbook-evening-recap"]
        XCTAssertTrue(recap.waitForPresence(timeout: 20), app.debugDescription)
        settingsShows(recap, "version 1.0.0")
        XCTAssertTrue(app.buttons["community-update-added-runbook-standup-notes"].waitForPresence(timeout: 20), "An older version offers Update\n\(app.debugDescription)")
        XCTAssertFalse(settingsPart("community-links").exists, "The project's pages stay under Find")
        try await appearances("settings-community-added", showing: recap)
        let question = app.alerts.firstMatch
        waitForSteadyTarget(remove)
        tapOnPhone(remove, repeatDiscarded: false)
        XCTAssertTrue(question.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(question.buttons["Keep"], repeatDiscarded: false)
        XCTAssertTrue(question.waitForAbsence(timeout: 10), app.debugDescription)
        try await settingsKeeps("shared.added.evening-recap", "true")
        tapOnPhone(remove, repeatDiscarded: false)
        XCTAssertTrue(question.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(question.buttons["Remove"], repeatDiscarded: false)
        XCTAssertTrue(recap.waitForAbsence(timeout: 20), app.debugDescription)
        try await settingsKeeps("shared.added.evening-recap", "false")
        // The runbook this computer started with goes the same way, which leaves the side empty.
        let notes = settingsPart("community-item-added-runbook-standup-notes")
        let removeNotes = app.buttons["community-remove-added-runbook-standup-notes"]
        waitForSteadyTarget(removeNotes)
        tapOnPhone(removeNotes, repeatDiscarded: false)
        XCTAssertTrue(question.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(question.buttons["Remove"], repeatDiscarded: false)
        XCTAssertTrue(notes.waitForAbsence(timeout: 20), app.debugDescription)
        try await settingsKeeps("runbooks.standup-notes", "nil")
        settingsShows(settingsPart("community-empty-runbook"), "You added no runbooks yet.")
        picture("settings-community-added-none")

        tapOnPhone(sides.buttons["Mine"], repeatDiscarded: false)
        for (id, words) in [
            ("release-checklist", "Shared as version 1.1.0, added 30 times."), ("weekly-budget", "Not shared."),
            ("trip-planner", "You took it back."), ("garden-log", "Its files are gone from your repository"),
            ("inbox-sweeper", "Withdrawn from Community as harmful."),
        ] { settingsShows(settingsPart("community-item-mine-runbook-\(id)"), words) }
        try await appearances("settings-community-mine", showing: settingsPart("community-item-mine-runbook-garden-log"))
        let share = app.buttons["community-share-mine-runbook-weekly-budget"]
        settingsScroll(to: share)
        waitForSteadyTarget(share)
        tapOnPhone(share, repeatDiscarded: false)
        settingsShows(settingsPart("community-item-mine-runbook-weekly-budget"), "Being shared. A card asks you before anything is public.")
        XCTAssertTrue(share.waitForAbsence(timeout: 10), app.debugDescription)
        try await settingsKeeps("shared.sharing.weekly-budget", "share")
        picture("settings-community-mine-sharing")
    }
}
