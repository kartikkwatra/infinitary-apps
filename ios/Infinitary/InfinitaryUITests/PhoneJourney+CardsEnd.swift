import XCTest

/// The cards-end part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// INF-20685, the captain: "when i scroll a card down, when the scroll reaches near the bottom, there's a weird state
    /// where the UI doesn't look quite right" and "if i just swipe really quickly which causes a big scroll momentum, and the
    /// scroll auto reaches the end, the whole UI will "bounce" a bit".
    /// Data: a first mate's note several screens long whose one button comes after its words (`card-end`), read once with
    /// nothing under the top bar, beside a short neighbour, and once with a focused project's row there, which leaves and returns with the bar.
    /// Completion, each time: wherever a slow scroll near the end rests, the top bar and the bottom row are both back with
    /// the button whole, or both away; and a fast swipe into the end rests on it. Each step's problems are gathered and reported together.
    func testCardEnd() async throws {
        try await launchJoined()
        let raised = try await home("card-end")
        let title = try XCTUnwrap(raised["title"] as? String)
        showCard(title)
        waitForShownBodyRevealed()
        var problems = cardEndProblems("no row under the bar")

        let fixture = try await home("project-filter-fixture")
        let projects = try XCTUnwrap(fixture["projects"] as? [[String: Any]])
        let north = try XCTUnwrap(projects.first?["id"] as? String)
        XCTAssertTrue(app.buttons["project-filter"].waitForPresence(timeout: 20), app.debugDescription)
        pickInFilter(north)
        XCTAssertTrue(app.buttons["project-focus-pill"].waitForPresence(timeout: 20), app.debugDescription)
        showCard(title)
        waitForShownBodyRevealed()
        problems += cardEndProblems("a project's row under the bar")
        XCTAssertTrue(problems.isEmpty, problems.joined(separator: "\n"))
    }

    /// Every distance is the body's foot from where it stands at the words' end, read first after swipes that ran into the
    /// end several times over: the button moved between the words and the card's foot while the fault was there.
    private func cardEndProblems(_ step: String) -> [String] {
        let tabs = app.descendants(matching: .any).matching(identifier: "phone-tabs").firstMatch
        let scroll = app.scrollViews["card-scroll"].firstMatch
        let body = app.webViews.matching(identifier: "card-body").firstMatch
        let done = app.buttons["note-done"]
        var problems: [String] = []
        let say = { (words: String) in problems.append("\(step): \(words)") }

        settleCardScroll(scroll, body: body, up: true)
        XCTAssertTrue(tabs.waitForPresence(timeout: 5), "\(step): the top bar never came back at the end\n\(app.debugDescription)")
        waitForSteadyTarget(scroll)
        let end = body.frame.maxY
        let left = { body.frame.maxY - end }
        // The bars must come back only at a rest inside the end's stretch, so only there is their return waited for: a wait
        // for bars that are rightly away lasts up to 40 seconds on a slow simulator, and ten of them spent the whole test.
        let barsBack = { () -> Bool in
            waitForSteadyTarget(scroll)
            if left() < 75 && !tabs.waitForPresence(timeout: 5) { return false }
            waitForSteadyTarget(scroll)
            return tabs.exists
        }
        /// Drags slowly from the card's top until the bars have stepped aside, and answers whether they did. Near the top
        /// they stand until the words have moved further than the bar's own room, and a swipe from there can stop short of
        /// the end with the bars never gone, so only bars that were away first can be told to have come back.
        let stepsAside = { () -> Bool in
            self.settleCardScroll(scroll, body: body, up: false)
            for _ in 0..<8 {
                self.dragInCardMargin(scroll, from: scroll.frame.minY + scroll.frame.height * 0.8, by: -scroll.frame.height / 4, speed: 300)
                if !barsBack() { return true }
            }
            return false
        }
        /// What a rest with the bars back must hold.
        let standsWhole = { (gesture: String) in
            if abs(left()) > 2 { say("\(gesture) brought the bars back \(left()) points short of the end") }
            if !waitForPhonePress(self.app.textFields["message-box"], timeout: 5) { say("\(gesture) brought the top bar back without the bottom row") }
            if !done.isHittable || done.frame.maxY > scroll.frame.maxY + 0.5 {
                say("after \(gesture) the button stands at \(done.frame), cut by the card's edge at \(scroll.frame.maxY)")
            }
        }

        guard stepsAside() else { return problems + ["\(step): slow drags never moved the bars aside\n\(app.debugDescription)"] }
        // The row rides back in over about the last 90 points; drags of 34 rest inside that stretch at least once.
        var ended = false
        for _ in 0..<30 where !ended {
            let near = left() < 150
            dragInCardMargin(scroll, from: scroll.frame.minY + scroll.frame.height * 0.8,
                             by: near ? -34 : -min(left() - 110, scroll.frame.height * 0.6),
                             speed: near ? phoneNoGlideSpeed : left() > 700 ? 300 : 60)
            ended = barsBack()
            if !ended && left() < 75 { say("a slow drag rested \(left()) points short of the end with the bars away") }
        }
        if ended { standsWhole("a slow drag") } else { say("slow drags never brought the bars back") }
        picture("card-end \(step), slowly")

        guard stepsAside() else { return problems + ["\(step): slow drags never moved the bars aside again\n\(app.debugDescription)"] }
        let start = app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: scroll.frame.minX + 8, dy: scroll.frame.minY + scroll.frame.height * 0.8))
        // The bars come back only at the end, so the first swipe after which they stand is the one that ran into it: a
        // touch after that one would put the words right and hide a slip.
        ended = false
        for _ in 0..<10 where !ended {
            start.press(forDuration: 0.02, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -scroll.frame.height * 0.6)),
                        withVelocity: XCUIGestureVelocity(rawValue: 3500), thenHoldForDuration: 0)
            ended = barsBack()
        }
        if ended { standsWhole("a fast swipe") } else { say("fast swipes never brought the bars back") }
        picture("card-end \(step), fast")
        return problems
    }
}
