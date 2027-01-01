import WebKit
import XCTest
@testable import Infinitary

/// What counts as a person's own press in a card that used the camera or microphone (docs/live-prototype-security.md,
/// "On a phone"). Dictated words reach a page with no key, as WebKit bug 261764 reports.
@MainActor final class CardPressesTests: XCTestCase {
    /// A card's field in a frame under the page, as an open card has it.
    private static let page = """
    <iframe sandbox="allow-scripts" srcdoc='<input id="tune"><label id="loud"><input type="checkbox">Loud</label>'></iframe>
    """

    private var heard = Heard()
    private var window: UIWindow!
    private var view: WKWebView!

    override func setUp() async throws {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addUserScript(CardPresses.script)
        configuration.userContentController.add(heard, contentWorld: CardPresses.world, name: CardPresses.handler)
        configuration.userContentController.addUserScript(WKUserScript(
            source: "if (window !== top) webkit.messageHandlers.frame.postMessage(document.readyState)",
            injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: .page))
        configuration.userContentController.add(heard, name: "frame")
        view = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 320), configuration: configuration)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.rootViewController = UIViewController()
        window.rootViewController?.view.addSubview(view)
        window.makeKeyAndVisible()
        view.loadHTMLString(Self.page, baseURL: nil)
        try await wait("The frame never loaded") { heard.frame != nil }
        try await run("document.getElementById('tune').focus()")
    }

    override func tearDown() async throws { window.isHidden = true; window = nil; view = nil }

    /// The words go in as the keyboard's dictation puts them in: through the view's text input, with no key.
    func testWordsThatComeWithNoKeyAreAPress() async throws {
        let input = try XCTUnwrap(view.scrollView.subviews.compactMap { $0 as? any UIKeyInput }.first, "WebKit's own text input")
        input.insertText("tide")
        try await wait("The words never reached the field") { try await field() == "tide" }
        try await wait("The app never heard them") { !heard.presses.isEmpty }
        XCTAssertEqual(Set(heard.presses), ["key"])
    }

    /// WebKit calls what these make trusted, so a card's own code could otherwise send what it heard with nobody there.
    func testWhatAScriptPutsInIsNoPress() async throws {
        try await run("document.execCommand('insertText', false, 'made')")
        let made = try await field()
        XCTAssertEqual(made, "made", "The script's words went in")
        try await run("setTimeout(() => document.execCommand('insertText', false, ' later'), 0)")
        try await wait("The later words never went in") { try await field() == "made later" }
        try await run("document.execCommand('undo')")
        try await wait("The script's undo did nothing") { try await field() != "made later" }
        try await run("document.execCommand('redo')")
        try await run("document.getElementById('loud').click()")
        // A press already on its way would have been heard by the time a person's own is.
        try await run("document.getElementById('tune').focus()")
        XCTAssertEqual(heard.presses, [])
        try XCTUnwrap(view.scrollView.subviews.compactMap { $0 as? any UIKeyInput }.first).insertText("!")
        try await wait("The app never heard a person's words") { !heard.presses.isEmpty }
        XCTAssertEqual(heard.presses, ["key"], "Only the person's own words count")
    }

    private func run(_ code: String) async throws {
        _ = try await view.callAsyncJavaScript(code, arguments: [:], in: heard.frame, contentWorld: .page)
    }

    private func field() async throws -> String {
        try await view.callAsyncJavaScript("return document.getElementById('tune').value", arguments: [:], in: heard.frame, contentWorld: .page) as? String ?? ""
    }

    private func wait(_ failure: String, until met: () async throws -> Bool) async throws {
        var deadline = PhoneWaitDeadline(20)
        while try await !met() {
            if deadline.expired() { XCTFail(failure); throw CancellationError() }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }

    private final class Heard: NSObject, WKScriptMessageHandler {
        var frame: WKFrameInfo?
        var presses: [String] = []
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == "frame" { frame = message.frameInfo } else { presses.append(message.body as? String ?? "") }
        }
    }
}
