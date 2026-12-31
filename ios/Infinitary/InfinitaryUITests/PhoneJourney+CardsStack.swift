import XCTest

/// The cards-stack part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// Which cards the phone's stack holds and where a press or an ending leaves it: the asked line and the card it opens,
    /// readiness, what was seen, the pager's ring, ended and closed cards, and a dropped connection under a shown card.
    func testCardStack() async throws {
        // INF-1574: a retried body's drawn height reaches its native frame three seconds late, as on a loaded computer,
        // so each check keeps the card timing it had in testCards.
        app.launchEnvironment["INFINITARY_TEST_RETRIED_CARD_LAG"] = "3"
        try await launchJoined()
        try await verifyAskedLine()
        try await verifyCardReadiness()
        try await verifySharedSeen()
        try await verifyPagerRing()
        try await verifyEndedCard("ended-card")
        try await verifyEndedCard("task-ended-card")
        try await verifyNextAfterClose()
        try await verifyThreadReadAcrossDrop()
    }

    /// INF-1610: a card about the captain's message names it under its title, as on the Mac.
    /// INF-1963: the captain asked to remove Show all and expand on the bubble's own click.
    /// Tapping the bubble opens the paragraphs and tapping again folds them; no separate link remains.
    private func verifyAskedLine() async throws {
        let asked = try await home("asked-card")
        let title = try XCTUnwrap(asked["title"] as? String)
        showCard(title)
        let line = app.otherElements["card-asked"]
        XCTAssertTrue(line.waitForPresence(timeout: 10), app.debugDescription)
        let label = app.staticTexts["card-asked-label"]
        XCTAssertTrue(label.label.hasPrefix("You asked\u{2003}"), label.label)
        let toggle = app.buttons["card-asked-toggle"]
        XCTAssertTrue(toggle.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertFalse(app.buttons["Show all"].exists, "The bubble replaces the separate link")
        let folded = line.frame.height
        picture("card-asked-folded")
        tapOnPhone(toggle)
        let expanded = NSPredicate { _, _ in line.frame.height > folded * 2 }
        XCTAssertEqual(waitForPhonePredicate(expanded, object: nil, timeout: 10), .completed, app.debugDescription)
        XCTAssertGreaterThan(line.frame.height, folded * 2, "The bubble opens the whole message")
        XCTAssertFalse(app.buttons["Show less"].exists, "The open bubble has no separate fold link")
        picture("card-asked-open")
        tapOnPhone(toggle)
        let refolded = NSPredicate { _, _ in abs(line.frame.height - folded) < 1 }
        XCTAssertEqual(waitForPhonePredicate(refolded, object: nil, timeout: 10), .completed, app.debugDescription)
        tapOnPhone(app.buttons["put-aside-card"])
        XCTAssertTrue(cardHeading(title).waitForAbsence(timeout: 10), app.debugDescription)

        // Issue #618: a reply under a card names that source card and tapping either a replied or
        // chose line opens its source card (bringing forward an open card or opening a closed one).
        let origins = try await home("asked-origin-cards")
        let replyTitle = try XCTUnwrap(origins["replyTitle"] as? String)
        let openSourceTitle = try XCTUnwrap(origins["openSourceTitle"] as? String)
        let choseTitle = try XCTUnwrap(origins["choseTitle"] as? String)
        let closedSourceTitle = try XCTUnwrap(origins["closedSourceTitle"] as? String)

        showCard(replyTitle)
        let replyOrigin = app.buttons["card-asked-label"]
        XCTAssertTrue(replyOrigin.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(replyOrigin.label.hasPrefix("You replied on “\(openSourceTitle)”\u{2003}"), replyOrigin.label)
        waitForShownBodyRevealed()
        picture("card-asked-replied")
        tapOnPhone(replyOrigin)
        XCTAssertTrue(cardHeading(openSourceTitle).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        picture("card-asked-replied-opened-live")
        tapOnPhone(app.buttons["put-aside-card"])
        XCTAssertTrue(cardHeading(openSourceTitle).waitForAbsence(timeout: 10), app.debugDescription)
        showCard(replyTitle)
        tapOnPhone(app.buttons["put-aside-card"])
        XCTAssertTrue(cardHeading(replyTitle).waitForAbsence(timeout: 10), app.debugDescription)

        showCard(choseTitle)
        let choseOrigin = app.buttons["card-asked-label"]
        XCTAssertTrue(choseOrigin.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(choseOrigin.label.hasPrefix("You chose on “\(closedSourceTitle)”\u{2003}"), choseOrigin.label)
        tapOnPhone(choseOrigin)
        XCTAssertTrue(cardHeading(closedSourceTitle).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        XCTAssertEqual(app.buttons["card-action-file"].value as? String, "Chosen", "The closed source card opens as a past card with its chosen action marked")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "card-pager").firstMatch.label, "Past card")
        picture("card-asked-chose-opened-past")
        tapOnPhone(app.buttons["put-aside-card"])
        XCTAssertTrue(cardHeading(choseTitle).waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(app.buttons["put-aside-card"])
        XCTAssertTrue(cardHeading(choseTitle).waitForAbsence(timeout: 10), app.debugDescription)
    }

    /// INF-1558 / INF-1557: only cards on the desktop stage reach the phone's stage and pager.
    /// The real home sends the reproduced held/released fields; a ready sibling witnesses the new snapshot.
    private func verifyCardReadiness() async throws {
        let fixture = try await home("held-card-fixture")
        let held = try XCTUnwrap(fixture["held"] as? String)
        let ready = try XCTUnwrap(fixture["ready"] as? String)
        showCard(ready)
        let pager = app.descendants(matching: .any).matching(identifier: "card-pager").firstMatch
        picture("card-readiness-waiting-with-ready-sibling")
        XCTAssertEqual(pager.label, "1 of 1", "A held card is neither a page nor an unread offer")
        tapOnPhone(pager)
        XCTAssertFalse(app.buttons[held].exists, "The held card cannot be chosen from the pager")
        tapOnPhone(app.buttons[ready].firstMatch)
        tapOnPhone(app.buttons["put-aside-card"])
        XCTAssertTrue(app.otherElements["phone-character"].waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertFalse(pager.exists, "Only the waiting card remains, so the stage and pager are empty")
        picture("card-readiness-waiting")

        _ = try await home("release-held-card")
        XCTAssertTrue(cardHeading(held).waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.webViews.staticTexts["The harbour survey is ready for your choice."].waitForPresence(timeout: 10))
        XCTAssertEqual(pager.label, "1 of 1")
        picture("card-readiness-released")
        // A reply leaves its card on the stage while the author answers; awaiting alone is not enough to hide it.
        _ = try await home("replied-under-card")
        XCTAssertTrue(app.webViews.staticTexts["The surveyor is answering your harbour question."].waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(cardHeading(held).exists)
        XCTAssertEqual(pager.label, "1 of 1")
        picture("card-readiness-replied-under")
        _ = try await home("release-held-card")
        XCTAssertTrue(app.webViews.staticTexts["The harbour survey is ready for your choice."].waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(app.buttons["card-action-keep"])
        XCTAssertTrue(cardHeading(held).waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertFalse(app.staticTexts["card-error"].exists)
        let state = try await home("readiness-state", method: "GET")
        let card = try XCTUnwrap(state["card"] as? [String: Any])
        let ending = try XCTUnwrap(card["ending"] as? [String: Any])
        XCTAssertEqual(ending["actionId"] as? String, "keep", "The home accepted the released card's choice")
    }

    /// INF-2022: owner sightings clear native news without selection changes, and phone readings persist at the owner.
    private func verifySharedSeen() async throws {
        let fixture = try await home("shared-seen-fixture")
        let leader = try XCTUnwrap(fixture["leader"] as? String)
        let target = try XCTUnwrap(fixture["target"] as? String)
        showCard(leader)
        XCTAssertTrue(app.buttons["card-new"].waitForPresence(timeout: 10), app.debugDescription)
        picture("shared-seen-new")
        _ = try await home("shared-seen-mark")
        XCTAssertTrue(app.buttons["card-new"].waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertTrue(cardHeading(leader).exists, "Reading elsewhere never moves this phone's selection")
        picture("shared-seen-read-elsewhere")
        _ = try await home("shared-seen-answer")
        XCTAssertTrue(app.buttons["card-new"].waitForPresence(timeout: 10), app.debugDescription)
        showCard(target)
        let read = try await home("shared-seen-wait")
        let card = try XCTUnwrap(read["card"] as? [String: Any])
        XCTAssertEqual(card["currentUpdateSeen"] as? Bool, true)
        XCTAssertEqual(app.buttons["card-pager"].label, "2 of 2")
        picture("shared-seen-phone-read")
        app.terminate(); app.launch()
        showCard(leader)
        XCTAssertTrue(app.buttons["card-new"].waitForAbsence(timeout: 10), app.debugDescription)
        picture("shared-seen-relaunched")
    }

    /// INF-4541, the captain's approved plan: "N new" shows each new card in the stack's order, and the chevrons and a swipe
    /// go round past either end. Data: three new first mate cards on an emptied stack, put up twice. Completion: each press
    /// lands on the next new card, and past the last card comes the first, by chevron and by swipe, and before the first
    /// the last; on the second stack a press made at once after the first still reaches the third card.
    private func verifyPagerRing() async throws {
        let fixture = try await home("pager-ring-fixture")
        let titles = try XCTUnwrap(fixture["titles"] as? [String])
        let pager = app.buttons["card-pager"]
        let fresh = app.buttons["card-new"]
        XCTAssertTrue(cardHeading(titles[0]).waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(fresh.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(fresh.label, "2 new")
        XCTAssertTrue(app.buttons["previous-card"].isEnabled, "The first card's ‹ goes round to the last")
        picture("pager-ring-new")
        // INF-7409: only a card drawn while shown at rest is seen, so the press waits for the first card's body.
        waitForShownBodyRevealed()
        tapOnPhone(fresh)
        XCTAssertTrue(cardHeading(titles[1]).waitForPresence(timeout: 10), app.debugDescription)
        // Once the first card's sighting reaches the computer, only the third is new besides the shown one.
        let one = NSPredicate { _, _ in fresh.exists && fresh.label == "1 new" }
        XCTAssertEqual(waitForPhonePredicate(one, object: nil, timeout: 10), .completed, fresh.label)
        tapOnPhone(fresh)
        XCTAssertTrue(cardHeading(titles[2]).waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(pager.label, "3 of 3")
        XCTAssertTrue(fresh.waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.buttons["next-card"].isEnabled, "The last card's › goes round to the first")
        picture("pager-ring-last")
        tapOnPhone(app.buttons["next-card"])
        XCTAssertTrue(cardHeading(titles[0]).waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(pager.label, "1 of 3")
        tapOnPhone(app.buttons["previous-card"])
        // The row builds the cards beside the shown one while it moves, each with its own title, so the swipe waits
        // until the row rests on the last card alone.
        let headings = app.staticTexts.matching(identifier: "card-title")
        let atRest = { (title: String, place: String) in
            NSPredicate { _, _ in headings.count == 1 && headings.firstMatch.label == title && pager.label == place }
        }
        XCTAssertEqual(waitForPhonePredicate(atRest(titles[2], "3 of 3"), object: nil, timeout: 10), .completed, app.debugDescription)
        waitForShownBodyRevealed()
        swipeRowLeft(from: cardHeading(titles[2]))
        XCTAssertEqual(waitForPhonePredicate(atRest(titles[0], "1 of 3"), object: nil, timeout: 10), .completed,
                       "A swipe past the last card brings the first: \(pager.label)\n\(app.debugDescription)")
        // INF-4547 review, the captain's pick: a press made at once reaches a new card it has not shown, never waiting
        // for the computer's seen mark of the one before.
        _ = try await home("pager-ring-fixture", body: "{\"round\":2}")
        XCTAssertEqual(waitForPhonePredicate(atRest(titles[0], "1 of 3"), object: nil, timeout: 10), .completed, app.debugDescription)
        XCTAssertTrue(fresh.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(fresh)
        XCTAssertTrue(cardHeading(titles[1]).waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(fresh)
        XCTAssertTrue(cardHeading(titles[2]).waitForPresence(timeout: 10), "A quick second press reaches the third card")
        XCTAssertEqual(waitForPhonePredicate(atRest(titles[2], "3 of 3"), object: nil, timeout: 10), .completed,
                       "A quick second press reaches the third card: \(pager.label)\n\(app.debugDescription)")
    }

    /// INF-3071: a card its author ended after the captain saw it stays, as on the Mac, crewmates and the first mate
    /// alike: its chip reads Ended, its thread ends with the computer's line, and its one Close takes it away. INF-18590:
    /// so does a question whose task failed before the captain answered it.
    private func verifyEndedCard(_ ended: String) async throws {
        let fixture = try await home("\(ended)-fixture")
        let id = try XCTUnwrap(fixture["id"] as? String)
        let title = try XCTUnwrap(fixture["title"] as? String)
        showCard(title)
        XCTAssertTrue(app.staticTexts[try XCTUnwrap(fixture["chip"] as? String)].waitForPresence(timeout: 10), app.debugDescription)
        let close = app.buttons["note-done"]
        XCTAssertTrue(close.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(close.label, try XCTUnwrap(fixture["close"] as? String))
        XCTAssertFalse(app.buttons["card-action-build"].exists, "An ended card keeps none of its choices")
        let cue = app.buttons["thread-cue"]
        waitForShownBodyRevealed()
        reveal(cue); tapOnPhone(cue)
        let back = app.descendants(matching: .any).matching(identifier: "card-back").firstMatch
        XCTAssertTrue(back.staticTexts[try XCTUnwrap(fixture["line"] as? String)].waitForPresence(timeout: 10), app.debugDescription)
        picture("\(ended)-thread")
        tapOnPhone(app.buttons["thread-return"])
        XCTAssertTrue(back.waitForAbsence(timeout: 10), app.debugDescription)
        waitUntilEnabled(close)
        picture(ended)
        reveal(close); tapOnPhone(close)
        XCTAssertTrue(cardHeading(title).waitForAbsence(timeout: 10), app.debugDescription)
        let state = try await home("ended-card-state", body: "{\"id\":\"\(id)\"}")
        XCTAssertEqual(state["ended"] as? Bool, false, "Close took the ended card off the stack")
        XCTAssertEqual(state["open"] as? Bool, false)
    }

    /// INF-3155, the captain: "when all the cards are already read, dismissing the current card should reveal the next
    /// one, not going back to the first. this should behave consistently on both desktop and ios". With every card read,
    /// a closed card gives way to the card after it, and the last card to the one before it, as on the Mac.
    private func verifyNextAfterClose() async throws {
        let fixture = try await home("next-card-fixture")
        let titles = try XCTUnwrap(fixture["titles"] as? [String])
        XCTAssertEqual(titles.count, 4)
        for title in titles {
            showCard(title)
            _ = try await home("seen-wait", body: title)
        }
        showCard(titles[1])
        _ = try await home("close-titled", body: titles[1])
        XCTAssertTrue(cardHeading(titles[1]).waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertTrue(cardHeading(titles[2]).waitForPresence(timeout: 10), "A middle close brings up the card after it")
        XCTAssertEqual(app.buttons["card-pager"].label, "2 of 3")
        picture("next-after-middle-close")
        // INF-4241: closing the last card bringing up the one before it is PhoneCardDepartureTests', from the Mac's table.
    }

    /// The captain, under a merge card that said "Your computer is out of reach" while the computer button said In reach:
    /// "i think this is a false alarm. everywhere else in the ios app said it's in reach - need to fix it".
    /// Data: the shown card asks for its thread on every return to reach; the home holds that read while the connection
    /// ends, so the phone fails it, then answers the read the card asks again once back in reach. Completion: the
    /// reconnected card's second thread read reached the home and was answered, the computer is in reach and the card
    /// shows no line. A card that kept the failed read's words would show the out-of-reach line here.
    private func verifyThreadReadAcrossDrop() async throws {
        let title = app.staticTexts["card-title"]
        XCTAssertTrue(title.waitForPresence(timeout: 10), app.debugDescription)
        let line = app.staticTexts["card-error"]
        XCTAssertFalse(line.exists, "No line on the card before the connection drops")
        _ = try await home("hold-card-action", body: #"{"channel":"inf:cards:thread"}"#)
        _ = try await home("offline")
        _ = try await home("online")
        _ = try await home("card-action-held")
        // The connection ends while that thread read is out, so the phone fails it.
        _ = try await home("offline")
        _ = try await home("release-card-action")
        _ = try await home("hold-card-action", body: #"{"channel":"inf:cards:thread"}"#)
        _ = try await home("online")
        // Back in reach, the card asks for its thread again, after the failed read's ending reached the card.
        _ = try await home("card-action-held")
        _ = try await home("release-card-action")
        reach("Live")
        picture("card-thread-read-across-drop")
        XCTAssertFalse(line.exists, "A thread read the drop failed leaves no out-of-reach line once in reach")
    }
}
