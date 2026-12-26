import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// INF-17253: the crew summary's side column held its labels to 66 points, so a longer one broke inside its word,
/// FORTSCHRI over TT for FORTSCHRITT. Each row's label now stands whole on one line beside its value in every language
/// the catalog has, and one the row has no room for at a large text size keeps to that line and ends in an ellipsis.
@MainActor final class PhoneFactRowTests: XCTestCase {
    /// The rows of a program's summary, the most a summary shows, by their catalog messages.
    private static let messages = ["crewSummaryParts", "crewSummaryRunning", "uiTaskFactsTask", "uiTaskFactsProject", "uiTaskFactsNow", "uiTaskFactsProgress"]
    /// A row in the long press's preview, the narrowest a summary is drawn: its widest less the summary's side padding.
    private static let row = PhoneCrewSummary.hoverWidth - 40
    private static let gap: CGFloat = 10

    func testEveryLanguagesLabelsStandWholeBesideTheirValues() throws {
        let languages = Bundle.module.localizations.filter { $0 != "Base" }
        XCTAssertGreaterThan(languages.count, 1, "The catalog's languages reach the app")
        for language in languages {
            let labels = try labels(language)
            let rows = try labels.map { try row($0, among: labels, at: .large) }
            for (label, row) in zip(labels, rows) {
                let whole = try alone(label, at: .large)
                XCTAssertEqual(row.label.lines, 1, "\(language): \(label) stands on one line")
                XCTAssertFalse(row.label.ellipsis, "\(language): \(label) is cut")
                XCTAssertGreaterThanOrEqual(row.value, whole.width + Self.gap - 1, "\(language): \(label) runs into its value")
            }
            XCTAssertEqual(Set(rows.map { $0.value.rounded() }).count, 1, "\(language): every value starts at one edge")
        }
    }

    func testALabelWithNoRoomEndsInAnEllipsisShortOfItsValue() throws {
        for language in ["en", "de"] {
            let labels = try labels(language)
            let rows = try labels.map { try row($0, among: labels, at: .accessibility3) }
            XCTAssertTrue(rows.contains { $0.label.ellipsis }, "\(language) has a label wider than its room")
            for (label, row) in zip(labels, rows) {
                let whole = try alone(label, at: .accessibility3)
                XCTAssertEqual(row.label.lines, 1, "\(language): \(label) stands on one line")
                XCTAssertTrue(row.label.ellipsis || row.label.width >= whole.width - 1, "\(language): \(label) is cut with no mark")
                XCTAssertGreaterThanOrEqual(row.value, row.label.width + Self.gap - 1, "\(language): \(label) runs into its value")
            }
        }
    }

    /// The shipped summary of a task whose record was read, since its Progress row waits for that, for a joined computer
    /// that has not answered, so it draws the record it was given.
    func testTheSummarysOwnRowsKeepTheirLabelsWholeAtTheLargestStandardSize() throws {
        let now = Date().timeIntervalSince1970 * 1000
        let row: [String: Any] = [
            "id": "t-1887", "key": "INF-1887", "projectId": "p-inf", "parentId": NSNull(), "kind": "work",
            "title": "Show the crewmate's checks on the phone", "status": "active", "activity": "running",
            "workPosture": ["state": "active", "reason": "turn"], "createdAt": now - 4 * 3_600_000, "blockedBy": [],
            "activityLog": [["id": 1, "at": now - 120_000, "kind": "progress", "text": "Reading the phone's task row."]],
            "plan": ["at": now - 60_000, "items": [["label": "Port the facts", "short": "Port", "state": "done"],
                                                    ["label": "Draw the sheet", "short": "Draw", "state": "current"]]],
        ]
        let task = try JSONDecoder().decode(PhoneTask.self, from: JSONSerialization.data(withJSONObject: row))
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: "labels", deviceID: "labels", name: "Mac"),
                                      phone: try PhoneIdentity.loadOrCreate())
        let drawn = try drawn(PhoneCrewSummary(session: session, task: task, tasks: [task], preview: true)
            .font(PhoneFont.body).environment(\.dynamicTypeSize, .xxxLarge), width: PhoneCrewSummary.hoverWidth)
        for label in [PhoneMessages.uiTaskFactsTask(), PhoneMessages.uiTaskFactsNow(), PhoneMessages.uiTaskFactsProgress()] {
            let whole = try alone(label, at: .xxxLarge)
            XCTAssertTrue(drawn.contains { $0.lines == 1 && !$0.ellipsis && abs($0.width - whole.width) < 0.1 }, "The summary draws \(label) whole on one line")
        }
    }

    private func labels(_ language: String) throws -> [String] {
        let words = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj").flatMap(Bundle.init(path:)), "\(language)'s words")
        return Self.messages.map { words.localizedString(forKey: $0, value: nil, table: nil) }
    }

    /// One of a program's rows: its label as drawn, and where its value starts.
    private func row(_ label: String, among labels: [String], at size: DynamicTypeSize) throws -> (label: DrawnText, value: CGFloat) {
        var value: CGFloat?
        let drawn = try drawn(PhoneFactRow(label: label, among: labels) {
            Text(verbatim: "INF-1887").textRenderer(DrawnTexts())
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("row")).minX } action: { value = $0 }
        }.font(PhoneFont.summary).coordinateSpace(.named("row")).environment(\.dynamicTypeSize, size), width: Self.row)
        return (try XCTUnwrap(drawn.last, "The row draws \(label)"), try XCTUnwrap(value, "The row places \(label)'s value"))
    }

    /// A label drawn with all the room it wants.
    private func alone(_ label: String, at size: DynamicTypeSize) throws -> DrawnText {
        try XCTUnwrap(drawn(PhoneFactLabel(text: label).environment(\.dynamicTypeSize, size), width: 2000).last, "\(label) is drawn")
    }

    /// Every text of `view` as drawn this wide. The renderer first draws a view at its own size, so a text's last drawing
    /// is the one in the picture.
    private func drawn(_ view: some View, width: CGFloat) throws -> [DrawnText] {
        let texts = DrawnTexts()
        let picture = ImageRenderer(content: view.frame(width: width, alignment: .leading).textRenderer(texts))
        XCTAssertNotNil(picture.cgImage)
        return texts.drawn
    }
}

private struct DrawnText {
    let lines: Int
    /// SwiftUI had no room for the whole text and ended it in an ellipsis.
    let ellipsis: Bool
    let width: CGFloat
}

/// Draws each text unchanged and keeps what it drew. Unchecked, since `ImageRenderer` draws on the main actor, where the
/// tests read it.
private final class DrawnTexts: TextRenderer, @unchecked Sendable {
    private(set) var drawn: [DrawnText] = []

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        drawn.append(DrawnText(lines: layout.count, ellipsis: layout.isTruncated, width: layout.map(\.typographicBounds.width).max() ?? 0))
        for line in layout { context.draw(line) }
    }
}
