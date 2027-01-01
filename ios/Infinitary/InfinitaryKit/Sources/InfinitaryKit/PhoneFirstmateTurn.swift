import Foundation

/// The first mate's turn as this phone can interrupt it (docs/composer.md, "Interrupting your first mate"). The home
/// decides all of it, so a phone's own clock never says when the button or the quiet line shows.
public struct PhoneFirstmateTurn: Decodable, Sendable, Equatable {
    /// What an interrupt names, so a late press ends no later turn.
    public let id: String
    /// The Interrupt button stands in the message box; Control-C presses it before that too.
    public let offered: Bool
    /// Whole minutes without a word, once the quiet line shows.
    public let quietMinutes: Int?
    /// The person interrupted it and it has not ended yet.
    public let stopping: Bool?
    public var isStopping: Bool { stopping == true }
}

/// `inf:firstmate:turn`: the turn, or none while nothing runs.
struct PhoneFirstmateTurnPush: Decodable { let turn: PhoneFirstmateTurn? }

/// What the home said of its first mate on this connection. A push is newer than the read asked for as the connection
/// opened, whichever arrives first, so the read's answer fills only what no push said: the two halves are pushed apart,
/// and a home from before the turn's push sends no turn at all.
struct PhoneFirstmateWords: Equatable {
    private(set) var busy: Bool?
    private(set) var turn: PhoneFirstmateTurn?
    private var turnHeard = false

    /// Every half is said, so the read has nothing left to bring.
    var whole: Bool { busy != nil && turnHeard }

    mutating func heard(busy: Bool) { self.busy = busy }
    mutating func heard(turn: PhoneFirstmateTurn?) { self.turn = turn; turnHeard = true }
    mutating func answered(_ state: PhoneConversationState) {
        if busy == nil { busy = state.busy }
        if !turnHeard { heard(turn: state.turn) }
    }
}

extension PhoneLastTurn {
    /// An interrupt set aside a message the strip still shows. No event says another screen tried it again, but the
    /// next turn's start does.
    var waitsForTryAgain: Bool { reply?.interrupted == true || previous?.reply?.interrupted == true }
}

extension PhoneConversationRound {
    /// The message Try again puts back while its interrupt still sets it aside; a round's `id` is only its page's.
    public var waitsAsk: String? { reply?.interrupted == true && !takenBack ? askId : nil }
}

extension PhoneShownRound {
    /// The same for the reply this round shows: a call's turn may hold several messages.
    public var waitsAsk: String? { standing.last { $0.reply != nil }?.waitsAsk }
}
