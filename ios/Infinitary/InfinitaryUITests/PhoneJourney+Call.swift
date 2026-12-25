import XCTest

/// The call part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// Calls on the phone, from the approved call plan: the person's phone and tablet "start the same call with the home
    /// computer's first mate, using the live voice model picked on the home computer", and it "should feel like a phone
    /// call with the first mate", which knows "what card I'm looking at".
    /// Data: the disposable home with Grok Voice picked, whose voice is the stand-in for xAI's realtime address
    /// (tests/helpers/phoneCall.ts), and two first mate cards. The simulator has no microphone to speak into, so the app
    /// sends its own steady test tone as the captain's speech (PhoneCallSound.swift); what the voice says is fixed, so
    /// this shows what the phone and its computer send and draw, never what a real voice says or how a room sounds.
    /// Completion: the voice hears the tone and reads the card in front; the words, the mute, the spoken message and
    /// each end show on the phone; and no call is left open at the voice.
    func testCallTheFirstMate() async throws {
        app.launchEnvironment["INFINITARY_TEST_CALL_SPEECH"] = "tone"
        try await launchJoined()
        let added = try await home("call-card")
        let other = try XCTUnwrap(added["title"] as? String)
        let first = "Your phone is reading your Mac"
        showCard(first)

        // With no voice picked on the computer, the line says where to pick one and nothing is opened.
        _ = try await home("call-voice-unpicked")
        try await appearances("call-start", showing: callStart)
        tapOnPhone(callStart)
        callProblem("Pick a live voice model on Test Mac mini first, in Settings → Intelligence.")
        picture("call-no-voice")
        _ = try await home("call-voice-picked")

        // The call comes on with the card in front, and the voice hears the phone.
        tapOnPhone(app.buttons["call-problem-action"])
        callIsOn()
        XCTAssertFalse(app.staticTexts["call-problem"].exists, "Trying again takes the line away")
        XCTAssertFalse(callStart.exists, "One call at a time: the Call button is gone while one is on")
        try await callReads("The voice knows the card in front and hears the phone") {
            $0.opened == 1 && $0.instructions.contains(first) && $0.loud > 0
        }

        // What is said shows as the newest lines above the box.
        _ = try await home("call-heard", body: "Which card needs me first?")
        let heard = app.descendants(matching: .any).matching(identifier: "call-caption-you").firstMatch
        XCTAssertTrue(heard.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(heard.label.contains("Which card needs me first?"), heard.label)
        _ = try await home("call-say", body: "The harbour card does.")
        let said = app.staticTexts["call-caption-mate"]
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label == %@", "The harbour card does."), object: said, timeout: 10), .completed, app.debugDescription)
        try await appearances("call-live", showing: app.staticTexts["card-title"])

        // Another card in front is the one the voice knows now.
        showCard(other)
        try await callReads("The voice knows the card now in front") { $0.instructions.contains(other) && !$0.instructions.contains(first) }

        try await muteAndOpen()
        try await callElsewhere()

        // A request said aloud becomes a message marked as spoken.
        _ = try await home("call-ask", body: "Name it North Harbour")
        let message = app.descendants(matching: .any).matching(identifier: "last-turn-you").firstMatch
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label CONTAINS %@", "Name it North Harbour"), object: message, timeout: 30), .completed, app.debugDescription)
        XCTAssertTrue(message.label.contains("Said on a call"), "The message says it was spoken: \(message.label)")
        picture("call-spoken-message")

        // End closes the phone's sound and the voice, and says nothing about it.
        tapOnPhone(app.buttons["call-end"])
        callIsOver()
        XCTAssertFalse(app.staticTexts["call-problem"].exists, "Ending a call is no problem to report")
        try await callReads("The voice is closed") { $0.closed == 1 }

        try await callEndsItself()
        try await callFromKeys()
        try await callFromAnEmptyHome()
        try await callWithoutTheMicrophone()
        try await callNotOffered()
    }

    private var callStart: XCUIElement { app.buttons["call-start"] }
    /// Mute reads as a switch, on while the microphone is shut.
    private var callMute: XCUIElement { app.switches["call-mute"] }
    private var callRow: XCUIElement { app.descendants(matching: .any).matching(identifier: "call-row").firstMatch }

    /// The row in the message box counts the call's time, so the voice has answered and the sound is open.
    private func callIsOn() {
        XCTAssertTrue(app.staticTexts["call-time"].waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(callRow.exists, app.debugDescription)
    }

    /// The phone is connected, so Call is there. Settings reads Live through a short drop, so it does not show this.
    private func callIsOffered() {
        XCTAssertTrue(callStart.waitForPresence(timeout: 30), app.debugDescription)
    }

    private func callIsOver() {
        XCTAssertTrue(callRow.waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertTrue(callStart.waitForPresence(timeout: 10), "The Call button is back")
    }

    private func callProblem(_ words: String) {
        let line = app.staticTexts["call-problem"]
        XCTAssertTrue(line.waitForPresence(timeout: 35), app.debugDescription)
        XCTAssertEqual(line.label, words)
        XCTAssertTrue(callRow.waitForAbsence(timeout: 10), "A call is still on under \(words)")
    }

    /// Mute sends the voice no more speech until the microphone is opened again.
    private func muteAndOpen() async throws {
        let mute = callMute
        tapOnPhone(mute)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "value == '1'"), object: mute, timeout: 10), .completed, "Mute reads as on")
        XCTAssertEqual(app.staticTexts["call-words"].label, "Muted")
        picture("call-muted")
        // A second of silence follows the last speech, then nothing: two looks a second apart read the same count.
        var before = -1
        try await callReads("A muted phone stops sending") { now in
            defer { before = now.pieces }
            return now.pieces == before
        }
        let muted = try await callState()
        tapOnPhone(mute)
        try await callReads("The voice hears the phone again") { $0.loud > muted.loud }
    }

    /// Where the message box is out of sight, the chip carries the call.
    private func callElsewhere() async throws {
        tab("Tasks")
        let chip = app.descendants(matching: .any).matching(identifier: "call-chip").firstMatch
        XCTAssertTrue(chip.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.staticTexts["call-time"].exists, "The chip counts the call's time")
        XCTAssertTrue(app.buttons["call-end"].isHittable && callMute.isHittable, "The chip ends and mutes the call")
        try await appearances("call-elsewhere", showing: app.buttons["tab-tasks"])
        tab("Home")
        XCTAssertTrue(chip.waitForAbsence(timeout: 10), "Home's own row stands for the call")
        XCTAssertTrue(callRow.waitForPresence(timeout: 10), app.debugDescription)
    }

    /// Each end the captain did not ask for says so, and closes the voice: the voice's own, leaving the app, and a lost
    /// connection.
    private func callEndsItself() async throws {
        tapOnPhone(callStart)
        callIsOn()
        _ = try await home("call-hang-up")
        callProblem("The call dropped.")
        picture("call-dropped")

        tapOnPhone(app.buttons["call-problem-action"])
        callIsOn()
        XCUIDevice.shared.press(.home)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in self.app.state != .runningForeground }, object: nil, timeout: 10), .completed, "Home leaves the app")
        try await callReads("Leaving the app closes the voice") { $0.opened == 3 && $0.closed == 3 }
        app.activate()
        callProblem("The call ended when you left the app.")
        callIsOffered()

        tapOnPhone(app.buttons["call-problem-action"])
        callIsOn()
        _ = try await home("offline")
        callProblem("The call dropped.")
        _ = try await home("online")
        callIsOffered()
        try await callReads("A lost phone closes the voice") { $0.opened == 4 && $0.closed == 4 }

        // The captain's ask of the dropped call's line: "this banner should have a dismiss button, right?"
        tapOnPhone(app.buttons["call-problem-dismiss"])
        XCTAssertTrue(app.staticTexts["call-problem"].waitForAbsence(timeout: 10), "Dismiss takes the line away")
        callIsOver()
        try await callReads("Dismiss calls nobody") { $0.opened == 4 && $0.closed == 4 }
    }

    /// A keyboard's keys start, mute and end a call (docs/keyboard.md), with focus in no field, from any tab while one is on.
    private func callFromKeys() async throws {
        try await pressPhoneKey("c", modifiers: [.command, .option], in: app)
        callIsOn()
        tab("Tasks")
        try await pressPhoneKey("u", modifiers: [.command, .option], in: app)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "value == '1'"), object: callMute, timeout: 10), .completed, app.debugDescription)
        try await pressPhoneKey("c", modifiers: [.command, .option], in: app)
        XCTAssertTrue(app.staticTexts["call-time"].waitForAbsence(timeout: 10), app.debugDescription)
        tab("Home")
        callIsOver()
        try await callReads("The voice is closed") { $0.opened == 5 && $0.closed == 5 }
    }

    /// With no card up the first mate is in sight, and listens for as long as the call is on, as on the desktop.
    private func callFromAnEmptyHome() async throws {
        _ = try await home("character-fixture")
        let character = app.otherElements["phone-character"]
        func reads(_ state: String) {
            XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "value == %@", state), object: character, timeout: 20), .completed, "The first mate reads \(character.value ?? ""), not \(state)")
        }
        reads("idle")
        tapOnPhone(callStart)
        callIsOn()
        reads("listening")
        try await appearances("call-home", showing: app.buttons["call-end"])
        tapOnPhone(app.buttons["call-end"])
        callIsOver()
        reads("idle")
        try await callReads("The voice is closed") { $0.opened == 6 && $0.closed == 6 }
    }

    /// A phone that keeps its microphone shut opens no call.
    private func callWithoutTheMicrophone() async throws {
        app.terminate()
        app.launchEnvironment["INFINITARY_TEST_CALL_REFUSED"] = "1"
        try await launchPhoneApp(app)
        reach("Live", timeout: 20)
        XCTAssertTrue(callStart.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(callStart)
        callProblem("Infinitary can’t use the microphone. Allow Microphone for Infinitary in Settings.")
        XCTAssertEqual(app.buttons["call-problem-action"].label, "Open Settings")
        picture("call-no-microphone")
        let state = try await callState()
        XCTAssertEqual(state.opened, 6, "No call reached the voice")
    }

    /// Send turning on for words in the box shows the phone takes changes by now, so Call is not missing only because the
    /// phone is still dialing. Call takes Send's place in an empty box, so Send standing there shows no call is offered.
    private func noCallInTheBox(_ computer: String) {
        let input = app.textFields["message-box"], send = app.buttons["send-message"], words = "Hi"
        focusForPhoneTyping(input, in: app); input.typeText(words)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in send.exists && send.isEnabled }, object: nil, timeout: 20), .completed, app.debugDescription)
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: words.count))
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in send.exists && !send.isEnabled }, object: nil, timeout: 10), .completed, "\(computer) offers none once it takes changes")
        XCTAssertFalse(callStart.exists, "\(computer) offers none once it takes changes")
    }

    /// A computer from before calls, and one that only lets this phone read, offer no call; a computer that takes changes
    /// again offers it again. A phone that is still redialing offers no call either, so each step first waits for what only
    /// that computer's own welcome brings: Send turning on for words in the box, and the line for a phone that only reads.
    private func callNotOffered() async throws {
        _ = try await home("carried-older-home")
        XCTAssertTrue(callStart.waitForAbsence(timeout: 20), "A computer from before calls offers none")
        noCallInTheBox("A computer from before calls")
        try await dismissKeyboardForProbe()
        _ = try await home("read-only")
        let reading = "Your first mate still hears your messages. Buttons come back once Infinitary on this phone is updated."
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in self.app.staticTexts[reading].exists }, object: nil, timeout: 20), .completed, app.debugDescription)
        XCTAssertFalse(callStart.exists, "Reading only, the phone offers no call")
        picture("call-read-only")
        _ = try await home("within-floor")
        callIsOffered()
    }

    private struct CallState {
        let opened: Int, closed: Int, pieces: Int, loud: Int
        let instructions: String
    }

    private func callState() async throws -> CallState {
        let state = try await home("call-state", method: "GET")
        func count(_ key: String) throws -> Int { try XCTUnwrap(state[key] as? Int, "\(state)") }
        return CallState(opened: try count("opened"), closed: try count("closed"), pieces: try count("pieces"), loud: try count("loud"),
                         instructions: try XCTUnwrap(state["instructions"] as? String))
    }

    /// Reads the computer's side of the call once a second until it holds.
    private func callReads(_ what: String, _ holds: (CallState) -> Bool) async throws {
        let state = try await readPhoneUntil(20, interval: 1, read: { try await callState() }, until: holds)
        XCTAssertTrue(holds(state), "\(what): \(state)")
    }
}
