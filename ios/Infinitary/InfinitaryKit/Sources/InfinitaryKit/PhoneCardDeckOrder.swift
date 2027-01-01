import Foundation

/// INF-20538: Swipe to decide's one deck order. The cards drawn under the shown card are the new ones in stack order, as
/// "N new" opens them, then the ones after it in stack order, going round, less the hidden ones (a choice held for Undo, a
/// card whose send has not yet left the stack). The card that comes up when the shown card leaves the deck, by a throw, a
/// menu pick, a tapped button, putting it aside or closing on the computer, is the card drawn under it (INF-11143), so one
/// that arrives under the finger waits one more swipe. `fresh` is the set of new cards, the same one for every caller, so
/// the card the deck prepares is the card it draws and the card that comes up. The row, with Swipe to decide off, keeps the
/// Mac's rule (`PhoneCardDeparture`).
public enum PhoneCardDeckOrder {
    /// The cards that come up one after another once `shown` leaves, at most `depth` of them: each is the first new card
    /// left, else the next one going round from the card before it, never `shown`, a hidden card or one already drawn.
    /// A shown card missing from `ids` draws nothing under it.
    public static func underneath(_ shown: String, in ids: [String], fresh: Set<String>, hidden: Set<String> = [],
                                  depth: Int = 2) -> [String] {
        guard ids.contains(shown) else { return [] }
        var left = ids.filter { $0 != shown && !hidden.contains($0) }
        var drawn: [String] = []
        while drawn.count < depth, let next = next(after: drawn.last ?? shown, in: ids, of: left, fresh: fresh) {
            drawn.append(next)
            left.removeAll { $0 == next }
        }
        return drawn
    }

    /// The card that comes up when `left` leaves the deck. `drawn` is the card drawn under it while a finger or a throw
    /// held the deck, which comes up while it is still on the deck; otherwise the first new card, else the next card after
    /// `left` in `previous`, the stack as it stood with `left` shown, that is still in `ids` and not hidden; nil when no
    /// card is left to show. With no card left behind, as when Home opens, nothing was decided: the first card shows.
    public static func comesUp(after left: String?, drawn: String? = nil, previous: [String], ids: [String],
                               fresh: Set<String>, hidden: Set<String>) -> String? {
        let showable = ids.filter { $0 != left && !hidden.contains($0) }
        if let drawn, showable.contains(drawn) { return drawn }
        guard let left else { return showable.first }
        return next(after: left, in: previous, of: showable, fresh: fresh) ?? showable.first
    }

    /// The shown card after the stack changed: `selected` while it is still on the deck, which nothing re-picks, else the
    /// card that comes up after it, `drawn` first.
    public static func keeps(_ selected: String?, drawn: String? = nil, previous: [String], ids: [String],
                             fresh: Set<String>, hidden: Set<String>) -> String? {
        if let selected, ids.contains(selected), !hidden.contains(selected) { return selected }
        return comesUp(after: selected, drawn: drawn, previous: previous, ids: ids, fresh: fresh, hidden: hidden)
    }

    /// The first new card of `cards`, which stand in stack order, else the first of them after `id` in `ids`, going round.
    private static func next(after id: String, in ids: [String], of cards: [String], fresh: Set<String>) -> String? {
        if let new = cards.first(where: fresh.contains) { return new }
        guard let at = ids.firstIndex(of: id) else { return nil }
        return (ids[(at + 1)...] + ids[..<at]).first(where: cards.contains)
    }
}

/// INF-11143: the deck's throws and tapped fly-offs in flight. Each flight carries a token; Undo, a chevron, the count's
/// menu, turning the switch off and the shown card closing cancel it, and a flight that lands with a token that is no
/// longer current does nothing: it never holds or sends its choice.
public struct PhoneSwipeFlights: Equatable, Sendable {
    public private(set) var current: UInt64?
    private var next: UInt64 = 1

    public init() {}

    public var flying: Bool { current != nil }

    /// Starts a flight, replacing any other, and returns its token.
    public mutating func begin() -> UInt64 {
        let token = next
        next &+= 1
        current = token
        return token
    }

    public mutating func cancel() { current = nil }

    /// Whether `token` is still the flight in progress.
    public func isCurrent(_ token: UInt64) -> Bool { current == token }

    /// Ends the flight `token`; false for a flight that was cancelled or replaced, which must do nothing more.
    public mutating func land(_ token: UInt64) -> Bool {
        guard current == token else { return false }
        current = nil
        return true
    }
}

/// INF-11143: why a throw resists on a card that cannot take a press right now, for the reason pill's words.
public enum PhoneSwipeWait: Equatable, Sendable {
    /// The phone cannot send changes to its computer.
    case outOfReach
    /// The card is sending a press already.
    case sending
    /// The card's body has not drawn yet, so its buttons take no press.
    case loading

    /// Why a throw on `card` in `state` resists as `PhoneSwipeBlockReason.unavailable`, in the order
    /// `PhoneSwipeDecision.resolve` checks: nil when it waits on none of these, such as a past card, a panel's card, one
    /// held by photos still being added, or a phone in reach that may only read, which cannot change by waiting.
    public static func of(_ card: PhoneCard, _ state: PhoneSwipeCardState, inReach: Bool) -> PhoneSwipeWait? {
        guard !card.isPast, card.panelEntryID == nil else { return nil }
        if !state.canChange { return inReach ? nil : .outOfReach }
        if state.changing { return .sending }
        if !state.revealed { return .loading }
        return nil
    }
}
