import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// INF-16968: in a right-to-left language Home's card row moved and leaned against the finger, because SwiftUI mirrors
/// the row's offset and lean there, and the card it brought in came from the side the finger moved toward. A row of
/// three solid cards is drawn as a 90-point drag each way places it, in each layout direction, the finger's travel taken
/// in the row's direction as Home takes it, and the window's pixels say where the shown card went, which way it leans
/// and which card shows on the side the finger leaves: the one a release there would turn to.
@MainActor final class PhoneCardRowPlaceTests: XCTestCase {
    func testTheRowMovesAndLeansWithTheFingerInEitherLayoutDirection() async throws {
        for direction in [UITraitEnvironmentLayoutDirection.leftToRight, .rightToLeft] {
            for finger in [CGFloat(90), -90] {
                try await drag(finger, in: direction)
            }
        }
    }

    private func drag(_ finger: CGFloat, in direction: UITraitEnvironmentLayoutDirection) async throws {
        let rightToLeft = direction == .rightToLeft
        let named = "\(rightToLeft ? "right to left" : "left to right"), the finger \(finger > 0 ? "right" : "left")"
        let row = PhoneCardRow()
        let probe = PhoneRowPlaceProbe()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.traitOverrides.layoutDirection = direction
        // Taken out of the scene as well as hidden, as PhoneCardDeckPlaceTests does: a hidden window left in the scene
        // failed a later window test on the iPad simulator.
        defer { window.isHidden = true; window.rootViewController = nil; window.windowScene = nil }
        window.rootViewController = UIHostingController(rootView: PhoneRowPlaceStage(row: row, probe: probe))
        window.makeKeyAndVisible()
        let rest = try await steady("the row at rest, \(named)", in: window) { picture in
            try PhoneRowReading(picture, card: probe.frame, finger: finger)
        }
        XCTAssertEqual(probe.layoutDirection, rightToLeft ? .rightToLeft : .leftToRight, "The row reads the window's direction")
        let upright = probe.frame

        // As Home's swipe writes them (`PhoneCards.swiped`), the first points that decide the swipe aside.
        let moved = PhoneCardRowMotion.along(finger, rightToLeft: rightToLeft)
        row.grabbed = "shown"
        row.offset = moved
        row.lean = PhoneCardRowMotion.leaning(moved, width: row.width)
        let after = try await steady("the row moved, \(named)", in: window) { picture in
            try PhoneRowReading(picture, card: upright, finger: finger)
        }
        let attachment = XCTAttachment(image: window.picture().image)
        attachment.name = "row-\(rightToLeft ? "rtl" : "ltr")-\(finger > 0 ? "right" : "left")"
        attachment.lifetime = .keepAlways
        add(attachment)

        XCTAssertEqual(after.lowerEdge - rest.lowerEdge, finger, accuracy: 5, "\(named): the card's foot moves with the finger")
        XCTAssertGreaterThan((after.upperEdge - after.lowerEdge) * (finger > 0 ? 1 : -1), 3,
                             "\(named): the card's top leans the way the finger moves")
        let toward = PhoneCardRowMotion.heading(moved)
        XCTAssertEqual(after.leaving, PhoneRowPlaceStage.color(slot: toward),
                       "\(named): the card showing on the side the finger leaves is the one a release turns to")
    }

    /// Reads the window until two pictures in a row read the same, so the reading is of a drawing that has settled.
    private func steady(_ what: String, in window: UIWindow,
                        _ read: (PhoneWindowPicture) throws -> PhoneRowReading) async throws -> PhoneRowReading {
        var deadline = PhoneWaitDeadline(20)
        var last: PhoneRowReading?
        while true {
            let reading = try? read(window.picture())
            if let reading, reading == last { return reading }
            last = reading
            if deadline.expired() { throw PhoneError.refused("Never settled: \(what), last read \(String(describing: last))") }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }
}

/// Where the shown card stands upright, and the layout direction the row read.
@MainActor private final class PhoneRowPlaceProbe {
    var frame = CGRect.zero
    var layoutDirection: LayoutDirection?
}

/// Three cards as wide as Home's, each one solid colour so its pixels stand apart from the white stage, placed and
/// leaned by the row as Home's row places and leans them.
private struct PhoneRowPlaceStage: View {
    let row: PhoneCardRow
    let probe: PhoneRowPlaceProbe
    @Environment(\.layoutDirection) private var layoutDirection

    enum Paint: Equatable { case before, shown, after }

    static func color(slot: Int) -> Paint { slot < 0 ? .before : slot > 0 ? .after : .shown }

    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .top) {
                ForEach([-1, 1, 0], id: \.self) { slot in
                    card(slot)
                        .modifier(PhoneCardRowLean(row: row, card: slot == 0 ? "shown" : "beside \(slot)"))
                        .modifier(PhoneCardRowPlace(row: row, slot: slot))
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { row.width = $0 }
            .padding(.horizontal, PhoneTheme.space4)
            .padding(.top, 80)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.white)
        .onAppear { probe.layoutDirection = layoutDirection }
    }

    @ViewBuilder private func card(_ slot: Int) -> some View {
        let fill = switch Self.color(slot: slot) {
        case .before: Color(red: 0, green: 0.8, blue: 0)
        case .shown: Color(red: 1, green: 0, blue: 0)
        case .after: Color(red: 0, green: 0, blue: 1)
        }
        if slot == 0 {
            fill.frame(height: 420)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { probe.frame = $0 }
        } else {
            fill.frame(height: 420)
        }
    }
}

/// The shown card's edge on the side it moves away from, near its top and near its foot, in window points, and which
/// card shows in the margin on that side, halfway down.
private struct PhoneRowReading: Equatable {
    let upperEdge: CGFloat
    let lowerEdge: CGFloat
    let leaving: PhoneRowPlaceStage.Paint?

    /// `card` is where the shown card stands upright, of which only its top, foot and middle are read: the window's
    /// pixels, never SwiftUI's frames, say where it is drawn across.
    init(_ picture: PhoneWindowPicture, card: CGRect, finger: CGFloat) throws {
        guard card.height > 0 else { throw PhoneError.refused("The card has no place yet") }
        let away = finger > 0
        let width = picture.image.size.width
        func paint(_ x: CGFloat, _ y: CGFloat) throws -> PhoneRowPlaceStage.Paint? {
            let pixel = try picture.color(x: x, y: y)
            if pixel.red > 0.8 && pixel.green < 0.25 && pixel.blue < 0.25 { return .shown }
            if pixel.green > 0.6 && pixel.red < 0.25 && pixel.blue < 0.25 { return .before }
            if pixel.blue > 0.8 && pixel.red < 0.25 && pixel.green < 0.25 { return .after }
            return nil
        }
        func edge(at y: CGFloat) throws -> CGFloat {
            let xs = Array(stride(from: 0, to: width, by: 1 / picture.scale))
            guard let x = try (away ? xs : xs.reversed()).first(where: { try paint($0, y) == .shown }) else {
                throw PhoneError.refused("No shown card on the line at \(y)")
            }
            return x
        }
        upperEdge = try edge(at: card.minY + 30)
        lowerEdge = try edge(at: card.maxY - 30)
        let middle = card.midY
        let beside = try edge(at: middle)
        // The margin's middle, between the screen's edge on the side the finger leaves and the shown card.
        leaving = try paint(away ? beside / 2 : (beside + width) / 2, middle)
    }
}
