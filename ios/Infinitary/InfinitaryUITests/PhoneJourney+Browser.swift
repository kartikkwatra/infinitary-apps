import XCTest

/// The browser part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// Outside request #1382, part phone-browser: a person with only their phone signs in to a site in a task's browser
    /// and gives it back. Data: a scripted crewmate's request on a local site that asks for an email, a password and a
    /// code, in the Google Chrome installed on the computer that runs the part (tests/helpers/phoneBrowser.ts).
    /// Completion: with the phone's question backed out of or an unknown face nothing that takes the page reaches the computer; the page is
    /// laid out for the phone while the person holds it and at 1280 by 800 otherwise; the site was given the right
    /// words; a page taken on another screen is only watched here until the person confirms once; a page's dialog and a site's ask take either answer; a pinch
    /// enlarges the picture alone and Fit fits it again; the app switcher shows none of the page, pictures stop
    /// while the app is away and control stays; no typed word and no picture of the page is in the app's stored files; the crewmate is woken once by Return control; an
    /// older computer says to update.
    func testSignInFromTheTasksBrowser() async throws {
        try await launchJoined()
        let request = try await home("browser-request", budget: 120)
        let words = try (email: XCTUnwrap(request["email"] as? String), password: XCTUnwrap(request["password"] as? String),
                         code: XCTUnwrap(request["code"] as? String))
        let title = try XCTUnwrap(request["title"] as? String), back = try XCTUnwrap(request["back"] as? String)
        XCTAssertTrue(app.staticTexts["card-title"].waitForPresence(timeout: 20), app.debugDescription)
        showCard(title)
        let signIn = app.buttons["card-action-sign-in"]
        waitForShownBodyRevealed()
        reveal(signIn)
        waitUntilEnabled(signIn)
        picture("browser-request")

        // The phone's own question, backed out of: nothing is asked of the computer.
        tapOnPhone(signIn, repeatDiscarded: false)
        backOutOfConfirmation()
        let refused = try await browserState()
        XCTAssertEqual(browserTakes(refused), 0, "\(refused)")
        XCTAssertEqual(refused["held"] as? Bool, false)

        _ = try await home("biometry-enroll")
        waitUntilEnabled(signIn)
        reveal(signIn); tapOnPhone(signIn, repeatDiscarded: false)
        // The system's own question the first time Face ID is used here.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let permitted = springboard.alerts.buttons["OK"]
        if permitted.waitForPresence(timeout: 5) { tapOnPhone(permitted, repeatDiscarded: false) }
        _ = try await home("face-in-view")
        let page = app.descendants(matching: .any).matching(identifier: "browser-page").firstMatch
        // The page is watched at once; it is the person's once the computer has it in the profile that keeps their sign-in.
        XCTAssertTrue(app.buttons["browser-return"].waitForPresence(timeout: 40), app.debugDescription)
        _ = try await home("face-away")
        XCTAssertTrue(page.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.staticTexts["browser-hidden"].exists, app.debugDescription)

        // Held, the page has this phone's room, so a place on the page is that place on the picture.
        // Its sign-in may still be loading at that size, with no field drawn.
        let laidOut = try await browserPage { self.fits($0, page.frame) && self.box("email", $0) != nil }
        XCTAssertTrue(fits(laidOut, page.frame), "\(laidOut) for \(page.frame)")
        _ = waitForRedraw(page, from: nil)
        fillsThePage(page)
        try await bothLooks("browser-held", app.staticTexts["browser-driver"])

        try await tapOnPage("email", page, laidOut)
        XCTAssertTrue(app.keyboards.firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        _ = waitForRedraw(app.keyboards.firstMatch, from: nil)
        picture("browser-keyboard")
        app.typeText(words.email)
        _ = try await browserPage { $0["typed"] as? Int == words.email.count }
        // Hide keyboard puts the whole page back, and the next field brings its own keyboard.
        tapOnPhone(app.buttons["browser-keyboard"])
        XCTAssertTrue(app.keyboards.firstMatch.waitForAbsence(timeout: 10), app.debugDescription)
        try await tapOnPage("password", page, laidOut)
        XCTAssertTrue(app.keyboards.firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        app.typeText(words.password)
        _ = try await browserPage { $0["typed"] as? Int == words.password.count }
        app.typeText("\n")
        let asksCode = try await browserPage { $0["path"] as? String == "/code" && self.box("code", $0) != nil }
        XCTAssertEqual(asksCode["path"] as? String, "/code", "\(asksCode)")
        try await tapOnPage("code", page, asksCode)
        XCTAssertTrue(app.keyboards.firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        app.typeText(words.code)
        _ = try await browserPage { $0["typed"] as? Int == words.code.count }
        _ = waitForRedraw(app.keyboards.firstMatch, from: nil)
        picture("browser-code")
        app.typeText("\n")
        let signedIn = try await browserPage { $0["path"] as? String == "/account" }
        XCTAssertEqual(signedIn["path"] as? String, "/account", "\(signedIn)")
        let heard = try await browserState()["signedIn"] as? [String: Any]
        for word in ["email", "password", "code"] { XCTAssertEqual(heard?[word] as? Bool, true, "The site was given the right \(word): \(heard ?? [:])") }
        XCTAssertEqual(heard?["tries"] as? Int, 1, "One sign-in reached the site")
        XCTAssertTrue(app.keyboards.firstMatch.waitForAbsence(timeout: 10), "No field, no keyboard")

        // One finger scrolls the page itself.
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
            .press(forDuration: 0.05, thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)))
        let scrolled = try await browserPage { ($0["scrolled"] as? Double ?? 0) > 100 }
        XCTAssertGreaterThan(scrolled["scrolled"] as? Double ?? 0, 100, "\(scrolled)")
        picture("browser-signed-in")

        // Every other screen a held page has, in each look.
        for (look, berths) in [("", 3), ("-dark", 4)] {
            if !look.isEmpty { try await self.look(dark: true) }
            // A typed address: by the site's name on a phone, by Command-L with an iPad's keyboard.
            if app.frame.width > 700 { try await pressPhoneKey("l", modifiers: .command, in: app) } else { tapOnPhone(app.buttons["browser-site"]) }
            let address = app.textFields["browser-address"]
            XCTAssertTrue(address.waitForPresence(timeout: 10), app.debugDescription)
            XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "hasKeyboardFocus == true"), object: address, timeout: 10), .completed, app.debugDescription)
            _ = waitForRedraw(app.keyboards.firstMatch, from: nil)
            picture("browser-address" + look)
            // The address starts selected, so a whole one typed over it stands alone.
            let typed = try XCTUnwrap((address.value as? String)?.components(separatedBy: "?").first) + "?berths=\(berths)"
            address.typeText(typed)
            XCTAssertEqual(address.value as? String, typed)
            address.typeText("\n")
            let opened = try await browserPage { $0["search"] as? String == "?berths=\(berths)" && self.box("book", $0) != nil }
            XCTAssertEqual(opened["search"] as? String, "?berths=\(berths)", "\(opened)")
            XCTAssertTrue(app.keyboards.firstMatch.waitForAbsence(timeout: 10), app.debugDescription)

            // The request's own steps and its reply, behind the line under the page.
            tapOnPhone(app.buttons["browser-card"])
            let reply = app.descendants(matching: .any).matching(identifier: "browser-card-reply").firstMatch
            XCTAssertTrue(reply.waitForPresence(timeout: 10), app.debugDescription)
            // The card under the page holds the same words, so only the sheet's own body counts.
            let steps = app.descendants(matching: .any).matching(identifier: "browser-card-body").firstMatch
                .staticTexts["The harbour site asks for your password and the code it texts you."].firstMatch
            XCTAssertTrue(steps.waitForPresence(timeout: 20), app.debugDescription)
            _ = waitForRedraw(steps, from: nil)
            picture("browser-card-sheet" + look)
            tapOnPhone(app.buttons["browser-card-close"])
            XCTAssertTrue(reply.waitForAbsence(timeout: 10), app.debugDescription)

            // A page's dialog and a site's ask, each answered both ways between the two looks.
            try await pressOnPage("book", page)
            let dialog = app.staticTexts["browser-dialog-message"]
            XCTAssertTrue(dialog.waitForPresence(timeout: 20), app.debugDescription)
            XCTAssertEqual(dialog.label, "Book berth 3 for June?")
            _ = waitForRedraw(dialog, from: nil)
            picture("browser-dialog" + look)
            tapOnPhone(app.buttons[look.isEmpty ? "browser-dialog-cancel" : "browser-dialog-ok"])
            let booked = try await browserPage { $0["said"] as? String == (look.isEmpty ? "not booked" : "booked") }
            XCTAssertEqual(booked["said"] as? String, look.isEmpty ? "not booked" : "booked", "\(booked)")
            // The picture takes no finger until the phone hears that its dialog is gone, which the page knew first.
            XCTAssertTrue(dialog.waitForAbsence(timeout: 10), app.debugDescription)
            try await pressOnPage("alerts", page)
            let question = app.staticTexts["browser-question"]
            XCTAssertTrue(question.waitForPresence(timeout: 20), app.debugDescription)
            _ = waitForRedraw(question, from: nil)
            fillsThePage(page, scrolls: true)
            picture("browser-ask" + look)
            tapOnPhone(app.buttons[look.isEmpty ? "browser-not-now" : "browser-allow"])
            let answered = try await browserPage { $0["said"] as? String == (look.isEmpty ? "alerts denied" : "alerts granted") }
            XCTAssertEqual(answered["said"] as? String, look.isEmpty ? "alerts denied" : "alerts granted", "\(answered)")
            XCTAssertTrue(question.waitForAbsence(timeout: 10), app.debugDescription)
        }
        try await look(dark: false)

        // A pinch enlarges the picture alone: the page is asked for no other size, and Fit, there only while the picture is
        // enlarged, fits it again.
        let still = waitForRedraw(page, from: nil)
        let fitted = shown(siteButton, in: page.frame).count
        page.pinch(withScale: 2, velocity: 1)
        _ = waitForRedraw(page, from: still)
        let pinched = try await browserPage { _ in true }
        XCTAssertTrue(fits(pinched, page.frame), "\(pinched) for \(page.frame)")
        picture("browser-zoomed")
        tapOnPhone(app.buttons["browser-menu"])
        let fit = app.buttons["Fit"]
        XCTAssertTrue(fit.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(fit)
        let asBefore = NSPredicate { _, _ in abs(self.shown(self.siteButton, in: page.frame).count - fitted) <= fitted / 50 }
        XCTAssertEqual(waitForPhonePredicate(asBefore, object: page, timeout: 10), .completed, "Fit draws the page's buttons as large as before: \(fitted)")

        // The app switcher's picture holds no page; nothing is sent to an app that is away, and control stays.
        let away = try await leaveAndReturn("browser-app-switcher", page)
        XCTAssertEqual(away["held"] as? Bool, true, "\(away)")
        XCTAssertTrue(app.buttons["browser-return"].waitForPresence(timeout: 10), app.debugDescription)
        try keepsNothing(of: [words.email, words.password])

        // Return control asks what later tasks may do with the sign-in, then the request's card goes and one wake comes.
        tapOnPhone(app.buttons["browser-return"])
        XCTAssertTrue(app.staticTexts["browser-rule"].waitForPresence(timeout: 10), app.debugDescription)
        try await bothLooks("browser-return", app.staticTexts["browser-rule"])
        tapOnPhone(app.buttons["browser-rule-ask"])
        tapOnPhone(app.buttons["browser-return-confirm"])
        XCTAssertTrue(page.waitForAbsence(timeout: 20), app.debugDescription)
        let returned = try await readPhoneUntil(30, read: { try await self.browserState() }, until: { $0["wakes"] as? Int == 1 })
        XCTAssertEqual(returned["wakes"] as? Int, 1, "\(returned)")
        XCTAssertEqual(returned["held"] as? Bool, false, "\(returned)")
        XCTAssertEqual(returned["request"] as? Bool, false, "The request's card goes with Return control")

        // The crewmate's own card shows its page: watched at the size the crewmate works at.
        XCTAssertTrue(app.staticTexts["card-title"].waitForPresence(timeout: 20), app.debugDescription)
        showCard(back)
        let strip = app.buttons["card-browser"]
        waitForShownBodyRevealed()
        reveal(strip)
        waitUntilEnabled(strip)
        picture("browser-card-button")
        tapOnPhone(strip)
        XCTAssertTrue(app.buttons["browser-take"].waitForPresence(timeout: 20), app.debugDescription)
        let own = try await browserPage { $0["width"] as? Int == 1280 && $0["height"] as? Int == 800 }
        XCTAssertEqual([own["width"] as? Int, own["height"] as? Int], [1280, 800], "\(own)")
        _ = waitForRedraw(page, from: nil)
        picture("browser-watching")

        // Each take asks again: a face the phone does not know takes nothing.
        let before = browserTakes(try await browserState())
        tapOnPhone(app.buttons["browser-take"], repeatDiscarded: false)
        _ = try await home("face-unknown")
        backOutOfConfirmation()
        let kept = try await browserState()
        XCTAssertEqual(browserTakes(kept), before, "\(kept)")
        XCTAssertEqual(kept["held"] as? Bool, false, "\(kept)")

        // Taken on another screen, the page is watched until the person confirms here, once.
        let elsewhere = app.staticTexts["browser-elsewhere"]
        _ = try await home("browser-taken-elsewhere")
        XCTAssertTrue(elsewhere.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertFalse(app.buttons["browser-return"].exists, app.debugDescription)
        try await bothLooks("browser-held-elsewhere", elsewhere)
        let watched = try await browserState()
        XCTAssertEqual(watched["held"] as? Bool, true, "\(watched)")
        XCTAssertEqual((watched["page"] as? [String: Any])?["width"] as? Int, 1280, "\(watched)")
        tapOnPhone(app.buttons["browser-take"], repeatDiscarded: false)
        _ = try await home("face-in-view")
        XCTAssertTrue(app.buttons["browser-return"].waitForPresence(timeout: 20), app.debugDescription)
        _ = try await home("face-away")
        let mine = try await browserPage { self.fits($0, page.frame) }
        XCTAssertTrue(fits(mine, page.frame), "\(mine) for \(page.frame)")
        tapOnPhone(app.buttons["browser-close"])
        XCTAssertTrue(page.waitForAbsence(timeout: 10), app.debugDescription)
        reveal(strip); tapOnPhone(strip)
        XCTAssertTrue(app.buttons["browser-return"].waitForPresence(timeout: 20), app.debugDescription)

        // Stopped, it says so and offers to open again.
        tapOnPhone(app.buttons["browser-menu"])
        let stop = app.buttons["Stop browser"]
        XCTAssertTrue(stop.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(stop)
        let again = app.buttons["browser-open-again"]
        XCTAssertTrue(again.waitForPresence(timeout: 20), app.debugDescription)
        try await bothLooks("browser-stopped", app.staticTexts["browser-stopped"])
        tapOnPhone(again)
        XCTAssertTrue(page.waitForPresence(timeout: 30), app.debugDescription)
        tapOnPhone(app.buttons["browser-close"])
        XCTAssertTrue(page.waitForAbsence(timeout: 10), app.debugDescription)

        // The task's record has the page too, from its Browser tab.
        tapOnPhone(app.buttons["card-task-key"])
        let tab = app.buttons["record-tab-browser"]
        XCTAssertTrue(tab.waitForPresence(timeout: 10), app.debugDescription)
        // On an iPhone the tab stands past the strip's end, where it has no drawing to hold still: a tap sent there while
        // the record was still sliding in was dropped. So a tab in sight holds still first, and the strip is slid to its end.
        let near = app.buttons["record-tab-cards"]
        waitForSteadyTarget(near)
        if !app.frame.contains(tab.frame) { near.swipeLeft() }
        tapOnPhone(tab)
        XCTAssertTrue(app.buttons["browser-tab-page"].waitForPresence(timeout: 20), app.debugDescription)
        _ = waitForRedraw(app.buttons["browser-tab-page"], from: nil)
        try await bothLooks("browser-record-tab", app.staticTexts["browser-driver"])
        _ = waitForRedraw(app.buttons["browser-tab-page"], from: nil)
        _ = try await leaveAndReturn("browser-app-switcher-record", app.buttons["browser-tab-page"])

        // A computer without this change says what to update, in the page's place.
        _ = try await home("browser-older-home")
        XCTAssertTrue(app.staticTexts["Update Infinitary on Test Mac mini to show this task's browser here."].waitForPresence(timeout: 40),
                      app.debugDescription)
        picture("browser-older-computer")
    }

    /// Backs out of the phone's own question before a page is taken. A simulator has no passcode, and iOS there asks for
    /// one all the same, so a phone with no lock is seen only on Android and in the package's tests.
    func backOutOfConfirmation() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let cancel = springboard.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForPresence(timeout: 20), springboard.debugDescription)
        tapOnPhone(cancel, repeatDiscarded: false)
        XCTAssertTrue(app.staticTexts["Not confirmed. The browser stays as it was."].waitForPresence(timeout: 15), app.debugDescription)
    }

    /// The site stays light under either look, so `appearances`, which reads the whole screen, never sees it dark: the
    /// app's own words over the page say which look is drawn.
    private func bothLooks(_ name: String, _ words: XCUIElement) async throws {
        let light = waitForRedraw(words, from: nil)
        picture(name)
        try await look(dark: true)
        let dark = waitForRedraw(words, from: light)
        picture(name + "-dark")
        try await look(dark: false)
        _ = waitForRedraw(words, from: dark)
    }

    private func look(dark: Bool) async throws {
        _ = try await home(dark ? "display-dark" : "display-light", budget: displayBudget)
        app.activate()
    }

    /// The screen's pixels inside `frame`, each within what the picture's own compression moves a flat color by.
    private func shown(_ color: UInt32, in frame: CGRect) -> (count: Int, of: Int) {
        let shot = XCUIScreen.main.screenshot().image
        guard let image = shot.cgImage, let raster = SRGBRaster(image) else { return (0, 0) }
        let scale = CGFloat(raster.width) / shot.size.width
        let area = CGRect(x: frame.minX * scale, y: frame.minY * scale, width: frame.width * scale, height: frame.height * scale)
            .integral.intersection(CGRect(x: 0, y: 0, width: raster.width, height: raster.height))
        guard !area.isNull, !area.isEmpty else { return (0, 0) }
        let wanted = [16, 8, 0].map { Int(color >> UInt32($0) & 0xff) }
        var count = 0
        raster.bytes.withUnsafeBufferPointer { pixels in
            for y in Int(area.minY)..<Int(area.maxY) {
                for x in Int(area.minX)..<Int(area.maxX) {
                    let at = (y * raster.width + x) * 4
                    if abs(Int(pixels[at]) - wanted[0]) <= 6, abs(Int(pixels[at + 1]) - wanted[1]) <= 6, abs(Int(pixels[at + 2]) - wanted[2]) <= 6 { count += 1 }
                }
            }
        }
        return (count, Int(area.width) * Int(area.height))
    }

    /// The test site's own colors (tests/helpers/phoneBrowser.ts).
    private var siteBackground: UInt32 { 0xf4f7f9 }
    private var siteButton: UInt32 { 0x14507a }
    /// The same button on the app switcher's card, which iOS draws with its color shifted. Over 100,000 of its pixels show
    /// on an iPhone's card that holds the page; the edges of the app's own blue buttons blend to under 50.
    private var siteButtonInSwitcher: UInt32 { 0x00527e }

    /// The drawn picture has the page's own room: the site's background reaches all four of the glass's edges, where a
    /// picture of another shape leaves bands of the app's. A page that scrolls has its bar on the right and its words above
    /// and below, so only its left edge is read: a picture that keeps its old shape in less room has bands there.
    private func fillsThePage(_ page: XCUIElement, scrolls: Bool = false) {
        let place = page.frame
        let left = CGRect(x: place.minX + 1, y: place.midY, width: 2, height: 2)
        let edges = scrolls ? [left] : [left, CGRect(x: place.maxX - 3, y: place.midY, width: 2, height: 2),
                     CGRect(x: place.midX, y: place.minY + 1, width: 2, height: 2), CGRect(x: place.midX, y: place.maxY - 3, width: 2, height: 2)]
        let fills = NSPredicate { _, _ in edges.allSatisfy { let read = self.shown(self.siteBackground, in: $0); return read.of > 0 && read.count == read.of } }
        XCTAssertEqual(waitForPhonePredicate(fills, object: page, timeout: 15), .completed, "The drawn page leaves part of its room empty: \(place)")
    }

    /// Leaves the app for the app switcher while `drawn` shows the page, and comes back: the app's own card there holds
    /// none of the page, no picture is sent meanwhile, and one watch goes on after. Answers what the computer read while
    /// the app was away.
    private func leaveAndReturn(_ name: String, _ drawn: XCUIElement) async throws -> [String: Any] {
        XCTAssertGreaterThan(shown(siteButton, in: drawn.frame).count, 200, "The page's own buttons show before the app is left")
        XCUIDevice.shared.press(.home)
        let away = try await readPhoneUntil(20, read: { try await self.browserState() }, until: { $0["photographed"] as? Int == 0 })
        XCTAssertEqual(away["photographed"] as? Int, 0, "\(away)")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let floor = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.999))
        floor.press(forDuration: 0.05, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)),
                    withVelocity: .slow, thenHoldForDuration: 1)
        let card = springboard.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'card:' AND identifier CONTAINS[c] 'infinitary'")).firstMatch
        XCTAssertTrue(card.waitForPresence(timeout: 20), springboard.debugDescription)
        waitForSteadyTarget(card)
        picture(name)
        XCTAssertLessThan(shown(siteButtonInSwitcher, in: springboard.frame).count, 200, "The app switcher shows the page")
        app.activate()
        reach("Live", timeout: 30)
        let watched = try await readPhoneUntil(20, read: { try await self.browserState() }, until: { $0["photographed"] as? Int == 1 })
        XCTAssertEqual(watched["photographed"] as? Int, 1, "\(watched)")
        XCTAssertTrue(drawn.waitForPresence(timeout: 20), app.debugDescription)
        return away
    }

    /// None of the app's stored files holds a typed word or a JPEG, the form the page's pictures come in. A simulator's
    /// apps can read each other's folders, and each folder's own record names its app.
    private func keepsNothing(of words: [String]) throws {
        let files = FileManager.default
        let folders = URL(fileURLWithPath: NSHomeDirectory()).deletingLastPathComponent()
        let mine = try files.contentsOfDirectory(at: folders, includingPropertiesForKeys: nil).first { folder in
            let record = NSDictionary(contentsOf: folder.appendingPathComponent(".com.apple.mobile_container_manager.metadata.plist"))
            return record?["MCMMetadataIdentifier"] as? String == "com.getinfinitary.app"
        }
        let folder = try XCTUnwrap(mine, "The app's own folder is among \(folders.path)")
        let kept = words.flatMap { [Data($0.utf8), $0.data(using: .utf16LittleEndian)!] } + [Data([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]) + Data("JFIF".utf8)]
        var read = 0, holding: [String] = []
        for case let file as URL in try XCTUnwrap(files.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey])) {
            guard try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true, let bytes = try? Data(contentsOf: file) else { continue }
            read += 1
            if kept.contains(where: { bytes.range(of: $0) != nil }) { holding.append(file.lastPathComponent) }
        }
        XCTAssertEqual(holding, [], "Files keep a typed word or a picture of the page")
        XCTAssertGreaterThan(read, 0, "The app's stored files were read")
    }

    private func browserState() async throws -> [String: Any] { try await home("browser-state", method: "GET") }

    /// What the page says of itself once `until` holds, or its last answer.
    private func browserPage(until: ([String: Any]) -> Bool) async throws -> [String: Any] {
        try await readPhoneUntil(20, read: { try await self.browserState()["page"] as? [String: Any] ?? [:] }, until: until)
    }

    /// The asks that take a page: a card's press and Take control.
    private func browserTakes(_ state: [String: Any]) -> Int {
        (state["calls"] as? [String] ?? []).filter { ["inf:cards:act", "inf:browser:take"].contains($0) }.count
    }

    private func fits(_ page: [String: Any], _ frame: CGRect) -> Bool {
        guard let width = page["width"] as? Double, let height = page["height"] as? Double else { return false }
        return abs(width - frame.width) <= 1 && abs(height - frame.height) <= 1
    }

    private func box(_ id: String, _ page: [String: Any]) -> CGPoint? {
        guard let box = (page["boxes"] as? [String: Any])?[id] as? [String: Double], let x = box["x"], let y = box["y"] else { return nil }
        return CGPoint(x: x, y: y)
    }

    /// A finger on one of the page's buttons, whose dialog or ask may stop the page from answering what it reads.
    private func pressOnPage(_ id: String, _ page: XCUIElement) async throws {
        let reading = try await browserPage { self.fits($0, page.frame) && self.box(id, $0) != nil }
        let at = try XCTUnwrap(box(id, reading), "\(id) is on the page: \(reading)")
        _ = waitForRedraw(page, from: nil)
        tapOnPhone(page.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.x, dy: at.y)))
    }

    /// A finger on the picture where the page's own control stands.
    private func tapOnPage(_ id: String, _ page: XCUIElement, _ reading: [String: Any]) async throws {
        let at = try XCTUnwrap(box(id, reading), "\(id) is on the page: \(reading)")
        tapOnPhone(page.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.x, dy: at.y)))
        let focused = try await browserPage { $0["focus"] as? String == id }
        XCTAssertEqual(focused["focus"] as? String, id, "The tap reached the page's \(id): \(focused)")
    }
}
