package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement

/**
 * The first mate's turn as this phone can interrupt it (docs/composer.md, "Interrupting your first mate"), the iPhone's
 * `PhoneFirstmateTurn`. The home decides all of it, so a phone's own clock never says when the button or the quiet line
 * shows.
 */
data class PhoneFirstmateTurn(
    /** What an interrupt names, so a late press ends no later turn. */
    val id: String,
    /** The Interrupt button stands in the message box; Ctrl+C presses it before that too. */
    val offered: Boolean,
    /** Whole minutes without a word, once the quiet line shows. */
    val quietMinutes: Int? = null,
    /** The person interrupted it and it has not ended yet. */
    val stopping: Boolean = false,
) {
    companion object {
        /** Null while there is nothing to interrupt, and for a home that offers no interrupt. */
        fun read(value: JsonElement?): PhoneFirstmateTurn? = PhoneFirstmateTurn(
            id = value["id"].text ?: return null,
            offered = value["offered"].bool == true,
            quietMinutes = value["quietMinutes"].whole?.toInt(),
            stopping = value["stopping"].bool == true,
        )
    }
}

/**
 * What the home said of its first mate on this connection. A push is newer than the read asked for as the connection
 * opened, whichever arrives first, so the read's answer fills only what no push said: the two halves are pushed apart,
 * and a home from before the turn's push sends no turn at all.
 */
internal data class PhoneFirstmateWords(
    val busy: Boolean? = null,
    val turn: PhoneFirstmateTurn? = null,
    private val turnHeard: Boolean = false,
) {
    /** Every half is said, so the read has nothing left to bring. */
    val whole: Boolean get() = busy != null && turnHeard

    fun heard(busy: Boolean) = copy(busy = busy)
    fun heard(turn: PhoneFirstmateTurn?) = copy(turn = turn, turnHeard = true)
    fun answered(busy: Boolean?, turn: PhoneFirstmateTurn?): PhoneFirstmateWords {
        val told = if (this.busy == null && busy != null) heard(busy) else this
        return if (told.turnHeard) told else told.heard(turn)
    }
}

/**
 * Whether an interrupt set aside a message the strip still shows. No event says another screen tried it again, but the
 * next turn's start does.
 */
internal fun waitsForTryAgain(lastTurn: JsonElement?): Boolean =
    lastTurn["reply"]["interrupted"].bool == true || lastTurn["previous"]["reply"]["interrupted"].bool == true

/** The message Try again puts back while its interrupt still sets it aside; a round's `id` is only its page's. */
val PhoneConversationRound.waitsAsk: String?
    get() = askId.takeIf { reply?.interrupted == true && !takenBack }

/** The same for the reply this round shows: a call's turn may hold several messages. */
val PhoneShownRound.waitsAsk: String? get() = standing.lastOrNull { it.reply != null }?.waitsAsk
