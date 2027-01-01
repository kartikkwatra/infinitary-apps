import UIKit
import WebKit
import XCTest
@testable import Infinitary

/// INF-16689's approved plan, part section-moves-phones: a call's voice brings a section of the card into view "or moves
/// nothing and says why". The review of that part found a card with no room to show its body, whose section never came up,
/// answering that it was in view. The call journey shows a section on a real card.
@MainActor final class PhoneSectionRoomTests: XCTestCase {
    /// Where the section starts in the body, and the body in what its scroller holds.
    private let section: CGFloat = 600, bodyTop: CGFloat = 500

    /// While another tab shows, Home's card is in no window.
    func testACardOutOfTheWindowBringsNothingUp() {
        let (scroller, body) = card()
        XCTAssertFalse(body.bringToTop(section, animated: false))
        XCTAssertEqual(scroller.contentOffset.y, 0)
    }

    func testAKeyboardOverTheWholeCardLeavesNoRoom() async throws {
        let (scroller, body) = card()
        let window = try await show(scroller)
        defer { window.isHidden = true; window.rootViewController = nil }
        XCTAssertTrue(body.bringToTop(section, animated: false))
        XCTAssertEqual(scroller.contentOffset.y, bodyTop + section - CardBodyView.topGap, accuracy: 0.5, "The section stands at the top of the card")

        scroller.contentOffset = .zero
        // UIKit's own notice of a keyboard standing over all of the card.
        let screen = window.screen.bounds
        NotificationCenter.default.post(name: UIResponder.keyboardDidChangeFrameNotification, object: nil, userInfo: [
            UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: 100, width: screen.width, height: screen.height - 100)),
        ])
        XCTAssertFalse(body.bringToTop(section, animated: false))
        XCTAssertEqual(scroller.contentOffset.y, 0)
    }

    /// A long card's scroller and body, as `PhoneTypingRevealTests` lays them out on an iPhone.
    private func card() -> (UIScrollView, CardBodyView) {
        let scroller = UIScrollView(frame: CGRect(x: 16, y: 157, width: 361, height: 497))
        scroller.contentInsetAdjustmentBehavior = .never
        scroller.contentSize = CGSize(width: 361, height: 3000)
        let body = CardBodyView(frame: CGRect(x: 16, y: bodyTop, width: 329, height: 2400), configuration: WKWebViewConfiguration())
        body.revealsTyping = true
        scroller.addSubview(body)
        return (scroller, body)
    }

    private func show(_ scroller: UIScrollView) async throws -> UIWindow {
        var deadline = PhoneWaitDeadline(20)
        var connected: UIWindowScene?
        while connected == nil {
            connected = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
            if connected == nil {
                if deadline.expired() { break }
                try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
            }
        }
        let window = UIWindow(windowScene: try XCTUnwrap(connected, "The app connected no scene"))
        let stage = UIViewController()
        window.rootViewController = stage
        window.makeKeyAndVisible()
        stage.view.addSubview(scroller)
        return window
    }
}
