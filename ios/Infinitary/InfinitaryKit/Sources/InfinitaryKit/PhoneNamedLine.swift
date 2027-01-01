import Foundation

/// One sentence worded around a list and, only when it leaves names out, every name it stands for, as the Mac's
/// `NamedLine` (src/shared/namedList.ts; docs/named-lists.md). `PhoneNamedLines` draws the rows behind a button.
public struct PhoneNamedLine: Equatable, Sendable {
    public let text: String
    public let rows: [String]

    public init(_ text: String, rows: [String] = []) { self.text = text; self.rows = rows }

    /// `namedLine`: `rows` words each name for its row, such as a key with its title.
    public static func naming(_ names: [String], rows: [String]? = nil, _ say: (String) -> String) -> PhoneNamedLine {
        PhoneNamedLine(say(PhoneFormats.fewNames(names)), rows: names.count > PhoneContract.namesInSentence ? rows ?? names : [])
    }

    /// `fewSentences`: whole sentences about one thing, three and then how many more, with `rows` telling every one.
    static func sentences(_ sentences: [String], joined: String) -> PhoneNamedLine {
        let more = sentences.count - PhoneContract.namesInSentence
        let shown = more > 0 ? sentences.prefix(PhoneContract.namesInSentence) + [PhoneMessages.uiNamesMore(count: more)] : sentences[...]
        return PhoneNamedLine(shown.joined(separator: joined), rows: more > 0 ? sentences : [])
    }

    /// `namedLinesText`: the lines as one text, for an alert, which has no rows to open.
    public static func text(_ lines: [PhoneNamedLine]) -> String { lines.map(\.text).joined(separator: " ") }
}
