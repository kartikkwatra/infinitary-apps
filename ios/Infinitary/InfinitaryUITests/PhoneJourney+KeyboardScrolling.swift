import XCTest

/// The keyboard-scrolling part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// INF-2568, the same report and the captain's added ask: "scrolling a card should dismiss the keyboard if keyboard is
    /// up". Data: the merge card, whose facts and required actions make the whole card scroll with its reply inside on
    /// the iPhone; on the iPad it fits whole above the keyboard, so there the drags check a card that fits (INF-2737).
    /// Completion: a reply growing to three lines stays above the card's lower edge, upright and on its side; a drag of
    /// the card with the keyboard up, from the reply or the message box, closes the keyboard. Platform and resources as testKeyboardOverPinnedCard; the merge fixture runs once per home.
    func testKeyboardOverScrollingCard() async throws {
        try await launchJoined()
        _ = try await home("empty-cards")
        let merge = try await home("merge-card")
        XCTAssertTrue(cardHeading(try XCTUnwrap(merge["title"] as? String)).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        XCTAssertTrue(app.webViews["card-facts"].exists, "The merge card must hold its facts strip: \(app.debugDescription)")
        var failures: [String] = []
        let box = keyboardInput("message-box"), reply = keyboardInput("card-reply")
        let scroll = app.scrollViews["card-scroll"].firstMatch
        revealForProbe(reply, in: scroll)
        focusForPhoneTyping(reply, in: app); keyboardViewportProbe("reply, merge card", reply, into: &failures)
        reply.typeText("one\ntwo\nthree")
        keyboardViewportProbe("reply, merge card, three lines", reply, into: &failures)
        keyboardAfterScroll("reply focused, drag the card up", into: &failures) { dragUpForProbe(scroll) }
        // The drag read the card, which stepped Home's bottom row aside; a slow scroll back brings the message box in.
        for _ in 0..<3 where !box.isHittable { scroll.swipeDown(velocity: .slow); waitForSteadyTarget(scroll) }
        focusForPhoneTyping(box, in: app)
        keyboardAfterScroll("message box focused, drag the card up", into: &failures) { dragUpForProbe(scroll) }
        turnForProbe(.landscapeLeft)
        revealForProbe(reply, in: scroll)
        focusForPhoneTyping(reply, in: app); keyboardViewportProbe("reply, merge card, three lines, on its side", reply, into: &failures)
        try await dismissKeyboardForProbe()
        turnForProbe(.portrait)
        finishKeyboardChecks(failures)
    }

    /// The captain's added ask: "scrolling a card should dismiss the keyboard if keyboard is up". Records the scroll that
    /// leaves the keyboard up.
    private func keyboardAfterScroll(_ situation: String, into failures: inout [String], scroll: () -> Void) {
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForPresence(timeout: 10), "\(situation): no keyboard before the scroll")
        scroll()
        let closed = keyboard.waitForAbsence(timeout: 5)
        let settled = app.descendants(matching: .any).matching(identifier: "card-settled").firstMatch
        XCTAssertTrue(settled.waitForPresence(timeout: 10), "\(situation): the card or keyboard is still moving")
        let line = "KEYBOARD SCROLL \(situation): keyboard " + (closed ? "closed" : "stayed up")
        print(line)
        picture("keyboard scroll " + situation)
        if !closed { failures.append(line) }
    }

    /// A slow drag up from the card's lower part, as a person scrolls to read on; it ends above the keyboard. The card
    /// scrolls only once SpringBoard has decided the touch is no system gesture. In phone run 52435829736 SpringBoard
    /// first read the touch 0.47 seconds after it landed, a tenth of a second after a flick over the same distance had
    /// lifted, so the card never scrolled and the keyboard stayed up. At 75 points a second this drag moves for almost
    /// two seconds and rests before the lift, so it is still moving when SpringBoard decides.
    private func dragUpForProbe(_ scroll: XCUIElement) {
        let start = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        start.press(forDuration: 0.05, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)),
                    withVelocity: XCUIGestureVelocity(rawValue: 75), thenHoldForDuration: 0.3)
    }
}
