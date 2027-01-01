import Foundation

/// What a scanned code or a pasted text is, read before anything joins (docs/ios.md, "Joining and trust"): any
/// `infinitary:` text is a `link` for `JoinLink`, whose damaged and unsupported words stay its own; one of Infinitary's
/// own download addresses is a `download`; anything else is `other`. The Android kit's `JoinText` reads every text the same way.
public enum JoinText: Equatable, Sendable {
    case link, download, other

    private static let scheme = Array("infinitary:".unicodeScalars)

    // JoinLink trims the same way, so every text it accepts starts with the scheme here. Only ASCII letters fold, as the
    // Android reader folds them, so a Unicode case rule never sorts a text apart on the two phones.
    public init(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let head = trimmed.unicodeScalars.prefix(Self.scheme.count).map { scalar in
            ("A"..."Z").contains(scalar) ? Unicode.Scalar(scalar.value + 32)! : scalar
        }
        if head == Self.scheme { self = .link; return }
        let address = Self.bare(trimmed)
        let downloads = [PhoneContract.getAppPage, PhoneContract.appStorePage, PhoneContract.googlePlayPage, PhoneContract.downloadsPage]
        self = downloads.contains { Self.bare($0) == address } ? .download : .other
    }

    private static func bare(_ address: String) -> String {
        address.hasSuffix("/") ? String(address.dropLast()) : address
    }
}
