import UIKit
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// A task's browser on the phone (outside request #1382): words a keyboard still composes, as Japanese, Chinese and Korean
/// ones do, belong to the field they were typed for, so they reach the page before whatever the person does next
/// (docs/ios.md, "A task's browser"). The words wait in the shipped field on screen, through UIKit's own marked text: a
/// hardware keyboard's waiting accent is no fixture for it, since iOS drops or replaces one within seconds in any field.
/// Android's journey composes through its own keyboard connection.
@MainActor final class PhoneBrowserKeysTests: XCTestCase {
    /// A computer whose task `t1` has a page this phone holds, which keeps what the page was sent, in order.
    private final class Computer: PhoneBrowserLink {
        let showsBrowsers = true, homeName = "Mac mini"
        var inputs: [[String: Any]] = []
        func browserDetail(_ task: String) async throws -> PhoneJSON {
            .object(["browser": .object([
                "state": .string("open"), "session": .string("s1"), "generation": .number(1), "page": .number(1), "control": .string("captain"),
                "site": .string("accounts.example.com"), "url": .string("https://accounts.example.com/sign-in"),
            ])])
        }
        func watchBrowser(_ task: String, everyMs: Int, still: Bool) async throws {}
        func unwatchBrowser(_ task: String) async throws {}
        func sizeBrowser(_ task: String, _ room: (width: Int, height: Int)?) async throws {}
        func sendToBrowser(_ task: String, _ input: [String: Any]) async throws -> PhoneJSON { inputs.append(input); return ok }
        func takeBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle) async throws -> PhoneJSON { ok }
        func returnBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, _ answer: [String: Any]) async throws -> PhoneJSON { ok }
        func answerBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, ask: Int, _ answer: String) async throws -> PhoneJSON { ok }
        func stopBrowser(_ task: String) async throws -> PhoneJSON { ok }
        func reopenBrowser(_ task: String) async throws -> PhoneJSON { ok }
        private let ok: PhoneJSON = .object(["ok": .bool(true)])
    }

    /// Says what never came and goes on, so what the page did get is read too.
    private func until(_ what: String, _ done: () -> Bool) async throws {
        var deadline = PhoneWaitDeadline(20)
        while !done() {
            if deadline.expired() { return XCTFail("Never saw: \(what)") }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }

    func testWordsStillBeingComposedReachThePageFirst() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        for way in ["a tap", "Back", "a hidden keyboard"] {
            let computer = Computer(), holds = PhoneBrowserHolds()
            holds.confirm("t1", .init(session: "s1", generation: 1))
            let page = PhoneBrowserPage(taskID: "t1", link: computer, gate: PhoneBrowserGate { .yes }, holds: holds)
            await page.show("screen")
            XCTAssertTrue(page.held, way)
            let window = UIWindow(windowScene: scene), host = UIViewController()
            let view = PhoneBrowserGlassView(page: page, takesInput: true)
            // Not a `defer`: UIKit throws inside itself as the window goes, and XCTest would name that error over this check's own.
            addTeardownBlock { @MainActor in view.stop(); window.isHidden = true; window.rootViewController = nil }
            view.frame = CGRect(x: 0, y: 0, width: 300, height: 400)
            host.view.addSubview(view)
            window.rootViewController = host
            window.makeKeyAndVisible()
            let field = PhoneBrowserField(kind: "text", box: nil)
            view.show(nil, field: field, held: true, keyboard: true)
            let keys = try XCTUnwrap(view.subviews.compactMap { $0 as? PhoneBrowserKeys }.first)
            try await until("the field with the keys before \(way)") { keys.isFirstResponder }

            keys.setMarkedText("とうきょう", selectedRange: NSRange(location: 5, length: 0))
            XCTAssertNotNil(keys.markedTextRange, "The words are still being composed before \(way)")
            XCTAssertTrue(computer.inputs.isEmpty, "Nothing is sent while the words are composed: \(computer.inputs)")
            switch way {
            case "a tap": page.send(PhoneBrowserInput.tap((x: 10, y: 10)))
            case "Back": await page.move(PhoneBrowserInput.go("back"))
            default: view.show(nil, field: field, held: true, keyboard: false)
            }
            // The words are one paste going down and up; a tap is three more, Back one and hiding the keyboard none.
            let expected = ["a tap": ["key", "key", "pointer", "pointer", "pointer"], "Back": ["key", "key", "go"]][way] ?? ["key", "key"]
            try await until("\(expected) after \(way)") { computer.inputs.count >= expected.count }
            XCTAssertEqual(computer.inputs.compactMap { $0["kind"] as? String }, expected, way)
            XCTAssertEqual(computer.inputs.first?["clipboard"] as? String, "とうきょう", way)
            XCTAssertEqual(keys.text, "", "The field keeps nothing after \(way)")
        }
    }
}
