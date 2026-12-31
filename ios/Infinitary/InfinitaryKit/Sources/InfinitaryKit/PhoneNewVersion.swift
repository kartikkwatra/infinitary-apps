/// A shared panel or runbook a card's finished change left ahead of its public copy (docs/listing-share.md, "Offered when a
/// change is finished"), as the computer stamps it on the card's `newVersions`: the line and the button the Mac's
/// `CardNewVersions` draws. The press starts the share task and answers nothing on the card, and that task's own card asks
/// before anything is public.
public struct PhoneNewVersion: Equatable, Sendable, Identifiable {
    public let kind: String
    public let item: String
    public let name: String
    public let line: String
    /// A share of it is already under way, so there is nothing to press.
    public let preparing: Bool

    public var id: String { "\(kind):\(item)" }

    public static func list(_ card: PhoneJSON) -> [PhoneNewVersion] {
        card["newVersions"].list.compactMap { offer in
            guard let kind = offer["kind"].text, let item = offer["id"].text, let name = offer["name"].text,
                  let version = offer["version"].text else { return nil }
            let preparing = offer["preparing"].flag
            let line = preparing ? PhoneMessages.cardNewVersionSharing(name: name)
                : PhoneMessages.cardNewVersionChanged(name: name, version: version)
            return PhoneNewVersion(kind: kind, item: item, name: name, line: line, preparing: preparing)
        }
    }

    /// What the press asks of the computer (`inf:settings:share`).
    public func ask(card: String) -> [String: String] { ["kind": kind, "id": item, "card": card] }

    /// Why a press started nothing, in the Mac's words (`shareRefusal`), or nil once the share began.
    public static func refusal(_ answer: PhoneJSON) -> String? {
        if answer["started"].flag { return nil }
        return switch answer["why"].text {
        case "runbook-off": PhoneMessages.listingShareRunbookOff(runbook: PhoneMessages.settingsRunbookShareName())
        case "not-yours": PhoneMessages.listingShareNotYours()
        default: PhoneMessages.listingShareFailed()
        }
    }
}
