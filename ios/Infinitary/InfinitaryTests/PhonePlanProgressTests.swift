import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// INF-17890: the Progress fact kept its count, dot and age whole and gave the step's name what was left on one line. At
/// the third accessibility size that was less than the name's ellipsis, and the name was drawn through its first letter,
/// so the R of "Read the work" read as an F. At every text size the iPhone offers, the name now shows at least its first
/// letters and an ellipsis, or the whole of a shorter name, clear of the count and the age and inside the row.
@MainActor final class PhonePlanProgressTests: XCTestCase {
    /// The value column beside the fact labels: on the widest summary with the narrowest and the widest label column, and
    /// on the narrowest iPhone's.
    private static let widths: [CGFloat] = [182, 231, 286]
    private static let steps = ["Read the work and photograph the change", "Port", "Photograph", "Read"]

    func testTheStepsNameNeverLosesItsFirstLetters() throws {
        for size in DynamicTypeSize.allCases {
            for width in Self.widths {
                for step in Self.steps {
                    for skipped in [nil, "1 skipped"] as [String?] {
                        let at = "\(size), \(width) points, \(step)\(skipped == nil ? "" : ", skipped")"
                        let row = try drawn(step: step, skipped: skipped, width: width, at: size)
                        let least = try measured(PhonePlanProgressRow.least(step), at: size)
                        // A tail-truncated name draws its ellipsis up to a point closer than the same words set whole
                        // (0.63 points at the fourth accessibility size), while a lost or cut letter costs several points.
                        XCTAssertGreaterThanOrEqual(row.step.width, least - 1,"\(at): the name is drawn narrower than its first letters and an ellipsis")
                        for text in row.shown {
                            XCTAssertGreaterThanOrEqual(text.minX, -0.5, "\(at): a part starts before the row")
                            XCTAssertLessThanOrEqual(text.maxX, width + 0.5, "\(at): a part runs past the row")
                        }
                        for (index, one) in row.shown.enumerated() {
                            for other in row.shown[(index + 1)...] {
                                let overlap = one.intersection(other)
                                XCTAssertTrue(overlap.isNull || overlap.width < 0.5 || overlap.height < 0.5, "\(at): two parts overlap at \(overlap)")
                            }
                        }
                    }
                }
            }
        }
    }

    func testTheNameStandsBesideTheCountWhileItKeepsItsFirstLetters() throws {
        let row = try drawn(step: Self.steps[0], skipped: nil, width: 231, at: .large)
        XCTAssertEqual(row.step.midY, row.count.midY, accuracy: 4, "at the default size the name stands beside the count")
        let large = try drawn(step: Self.steps[0], skipped: nil, width: 231, at: .accessibility3)
        XCTAssertGreaterThan(large.step.minY, large.count.maxY - 0.5, "at the third accessibility size the name goes under the count")
    }

    /// The drawn parts of the row: the count first, the name, and every part on screen.
    private func drawn(step: String, skipped: String?, width: CGFloat, at size: DynamicTypeSize) throws -> (count: CGRect, step: CGRect, shown: [CGRect]) {
        let view = PhonePlanProgress(count: "1 of 10", skipped: skipped, step: step, age: "56d")
        // The summary sets its words in `PhoneFont.summary`, as the sheet does around its rows.
        let texts = try layouts(view.font(PhoneFont.summary).frame(width: width, alignment: .leading), at: size)
        // In the order the view lists them: the count, the skipped words, the name, the measuring words, the age.
        // The measuring words are placed far off screen.
        XCTAssertEqual(texts.count, skipped == nil ? 4 : 5, "\(size): the row's words")
        let stepIndex = skipped == nil ? 1 : 2
        guard texts.count > stepIndex else { throw XCTSkip("the row's words were not read") }
        return (texts[0], texts[stepIndex], texts.filter { $0.minX > -1000 })
    }

    private func measured(_ words: String, at size: DynamicTypeSize) throws -> CGFloat {
        try layouts(Text(words).font(PhoneFont.summary).fixedSize(), at: size).first?.width ?? 0
    }

    /// Each text's drawn glyphs, in the view's own space.
    private func layouts(_ content: some View, at size: DynamicTypeSize) throws -> [CGRect] {
        var rects: [CGRect] = []
        let picture = ImageRenderer(content: content.overlayPreferenceValue(Text.LayoutKey.self) { texts in
            GeometryReader { space in
                // Read as the picture is laid out: `ImageRenderer` never makes a view appear.
                let _ = rects = texts.map { text in
                    let origin = space[text.origin]
                    return text.layout.map(\.typographicBounds.rect).reduce(CGRect.null) { $0.union($1) }.offsetBy(dx: origin.x, dy: origin.y)
                }
                Color.clear
            }
        }.environment(\.dynamicTypeSize, size))
        XCTAssertNotNil(picture.cgImage)
        return rects
    }
}
