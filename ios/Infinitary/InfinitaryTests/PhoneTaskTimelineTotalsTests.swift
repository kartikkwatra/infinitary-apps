import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// INF-20150: a lane's total sat in a 64-point column on one line, so a total of an hour or more ended in an ellipsis in
/// the longer languages, French's `1 h 0 min` among them. In every language the catalog has, at every text size, on the
/// narrowest iPhone, every total of the Timeline tab stands whole: under a minute, minutes, hours and days. The wider
/// column leaves the clock's ends less room, and a ten-day task names their dates, so they stand whole too.
@MainActor final class PhoneTaskTimelineTotalsTests: XCTestCase {
    /// A 375-point iPhone, the narrowest the app runs on, less the record's side padding.
    private static let recordRow: CGFloat = 375 - 32
    private static let minute = 60_000.0
    private static let hour = 60 * minute
    /// A task ten days long whose lanes take the lengths a total can say.
    private static let totals = [
        "working": 23 * hour + 59 * minute, "checks": 59 * minute, "review": 30_000, "waiting-in-line": 239 * hour, "merging": hour,
    ]

    func testEveryLanguagesTotalsStandWholeAtEveryTextSize() throws {
        let time = try XCTUnwrap(PhoneTaskTime(.object([
            "from": .number(0), "to": .number(240 * Self.hour), "open": .bool(false),
            "lanes": .array(Self.totals.map { lane, total in
                .object(["lane": .string(lane), "totalMs": .number(total),
                         "spans": .array([.object(["from": .number(0), "to": .number(total)])])])
            }),
        ])))
        let languages = Bundle.module.localizations.filter { $0 != "Base" }
        XCTAssertGreaterThan(languages.count, 1, "The catalog's languages reach the app")
        for language in languages {
            let length = try Self.length(in: language)
            for size in DynamicTypeSize.allCases {
                let texts = DrawnTexts()
                let view = PhoneTaskTimelineView(time: time, length: length).font(PhoneFont.body)
                    .environment(\.dynamicTypeSize, size).frame(width: Self.recordRow).textRenderer(texts)
                XCTAssertNotNil(ImageRenderer(content: view).cgImage)
                XCTAssertFalse(texts.drawn.isEmpty, "\(language) at \(size): the tab is drawn")
                XCTAssertFalse(texts.drawn.contains(where: \.self), "\(language) at \(size): a text ends in an ellipsis")
            }
        }
    }

    /// `PhoneTaskTime.length` worded in `language`, from the catalog's words for it.
    private static func length(in language: String) throws -> (Double) -> String {
        let path = try XCTUnwrap(PhoneWords.Source.phone.strings.path(forResource: language, ofType: "lproj"), "\(language)'s words")
        let source = PhoneWords.Source(strings: try XCTUnwrap(Bundle(path: path)), language: language)
        let locale = Locale(identifier: language)
        func say(_ name: String, _ fills: String...) -> String { PhoneWords.format(name, fills, locale: locale, from: source) }
        // The catalog's names of the four messages `LengthWords.phone` calls.
        let words = PhoneTaskTime.LengthWords(
            underMinute: { say("taskTimeUnderMinute") }, minutes: { say("taskTimeMinutes", $0) },
            hoursMinutes: { say("taskTimeHoursMinutes", $0, $1) }, daysHours: { say("taskTimeDaysHours", $0, $1) })
        return { PhoneTaskTime.length($0, locale: locale, words: words) }
    }
}

/// Draws each text unchanged and keeps whether SwiftUI had no room for it and ended it in an ellipsis. Unchecked, since
/// `ImageRenderer` draws on the main actor, where the test reads it.
private final class DrawnTexts: TextRenderer, @unchecked Sendable {
    private(set) var drawn: [Bool] = []

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        drawn.append(layout.isTruncated)
        for line in layout { context.draw(line) }
    }
}
