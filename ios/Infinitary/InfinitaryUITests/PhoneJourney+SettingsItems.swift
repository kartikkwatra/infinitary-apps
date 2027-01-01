import XCTest

/// The settings-items part (scripts/phone-test-plan.ts): its test and the steps only it takes. A part of its own since the
/// settings-community part, with these steps, used 93% of its time limit on the iPhone.
extension PhoneJourney {
    /// INF-19745's approved plan, part phone-pages: Find opens on Newest and takes another order, each panel shows its
    /// picture or its name in its place, and an item opens on its own page with what is in it, Report and what else its author
    /// shares. A computer too old to answer says so in place of what is in it.
    /// Data: the settings-community part's public list, whose panels hold pictures but one, on a home that then restarts as
    /// one that answers no item pages (`community-older-home`).
    /// Completion: every page shows its own item's contents, and the older home's says to update it in their place.
    /// Resources: this part's own simulator and test home; no account, sign-in or signing material.
    func testSettingsItems() async throws {
        try await launchFresh()
        try await join()
        openSettingsCommunity()
        let recap = settingsPart("community-item-evening-recap"), notes = settingsPart("community-item-standup-notes")
        let clock = settingsPart("community-item-tokyo-clock"), lost = settingsPart("community-item-lost-clock")
        let order = app.buttons["community-order"], back = app.buttons["phone-settings-back"], name = settingsPart("phone-settings-page-name")
        XCTAssertTrue(recap.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertEqual(order.value as? String, "Newest", "Find opens on Newest")
        XCTAssertLessThan(recap.frame.minY, notes.frame.minY, "The newest comes first")
        for (choice, first, second) in [("Most added", notes, recap), ("Recently updated", recap, notes), ("Newest", recap, notes)] {
            waitForSteadyTarget(order)
            tapOnPhone(order, repeatDiscarded: false)
            let one = app.buttons[choice]
            XCTAssertTrue(one.waitForPresence(timeout: 10), app.debugDescription)
            waitForSteadyTarget(one)
            tapOnPhone(one, repeatDiscarded: false)
            let ordered = NSPredicate { _, _ in
                order.value as? String == choice && first.exists && second.exists && first.frame.minY < second.frame.minY
            }
            XCTAssertEqual(waitForPhonePredicate(ordered, object: nil, timeout: 20), .completed, "\(choice)\n\(app.debugDescription)")
            if choice == "Most added" { picture("settings-community-most-added") }
        }

        settingsScroll(to: clock)
        picture("settings-community-panels")
        waitForSteadyTarget(clock)
        tapOnPhone(clock, repeatDiscarded: false)
        settingsShows(name, "Tokyo clock")
        let drawn = settingsPart("community-picture-tokyo-clock")
        XCTAssertTrue(drawn.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertEqual(drawn.label, "Picture of Tokyo clock")
        settingsShows(settingsPart("community-picture-caption"), "Made-up data, as this panel draws it.")
        settingsShows(settingsPart("community-item-adds"), "1,200 adds")
        XCTAssertTrue(settingsPart("community-part-inside").waitForPresence(timeout: 20), app.debugDescription)
        try await appearances("settings-community-panel", showing: drawn)
        XCTAssertEqual(back.label, "Back to Find", "Back names the side the page was opened from")
        tapOnPhone(back, repeatDiscarded: false)

        // Its files cannot be fetched and it has no picture: its name stands there, and the page offers another try.
        settingsScroll(to: lost)
        waitForSteadyTarget(lost)
        tapOnPhone(lost, repeatDiscarded: false)
        settingsShows(name, "World clocks")
        settingsShows(settingsPart("community-item-notice"), "Its files could not be fetched. Try again later.")
        XCTAssertTrue(app.buttons["community-item-retry"].exists, app.debugDescription)
        XCTAssertFalse(settingsPart("community-picture-lost-clock").exists)
        picture("settings-community-panel-plain")
        tapOnPhone(back, repeatDiscarded: false)

        settingsUp(to: recap)
        tapOnPhone(recap, repeatDiscarded: false)
        settingsShows(name, "Evening recap")
        settingsShows(settingsPart("community-says-guide"), "When the day's tasks are done.")
        try await appearances("settings-community-item", showing: settingsPart("community-says-guide"))
        let skill = app.buttons["community-file-skills/write-recap/SKILL.md"]
        settingsScroll(to: skill)
        settingsShows(skill, "Write the evening note from the day's tasks.")
        waitForSteadyTarget(skill)
        tapOnPhone(skill, repeatDiscarded: false)
        settingsShows(settingsPart("community-file-text"), "List what moved today, then what waits for an answer.")
        XCTAssertEqual(back.label, "Back to Evening recap", "Back names the page the file was opened from")
        picture("settings-community-file")
        tapOnPhone(back, repeatDiscarded: false)
        settingsShows(name, "Evening recap")
        let report = app.buttons["community-report"]
        settingsScroll(to: report)
        XCTAssertEqual(report.label, "Report Evening recap")
        settingsShows(settingsPart("community-says-versions"), "1.0.0")
        // What else its author shares opens in this page's place, and Back still names the side.
        let other = app.buttons["community-open-tokyo-clock"]
        settingsScroll(to: other)
        picture("settings-community-item-foot")
        waitForSteadyTarget(other)
        tapOnPhone(other, repeatDiscarded: false)
        settingsShows(name, "Tokyo clock")
        XCTAssertEqual(back.label, "Back to Find")
        tapOnPhone(back, repeatDiscarded: false)

        _ = try await home("community-older-home")
        settingsUp(to: recap)
        tapOnPhone(recap, repeatDiscarded: false)
        settingsShows(settingsPart("community-item-notice"), "Update Infinitary on Test Mac mini to see what is in it.")
        XCTAssertFalse(settingsPart("community-part-inside").exists, app.debugDescription)
        picture("settings-community-item-older")
        tapOnPhone(back, repeatDiscarded: false)
        XCTAssertTrue(recap.waitForPresence(timeout: 10), app.debugDescription)
    }
}
