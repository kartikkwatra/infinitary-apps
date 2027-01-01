package com.getinfinitary.kit

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * One frame from the computer, parsed and its heavy payloads decoded off the main thread, so a large card list or board
 * never holds the screens (the iPhone's `PhoneFrame`). The session reads it on its own thread in arrival order; a payload
 * whose decoding failed throws only where the session reads it, so a payload the session ignores fails nothing.
 */
class PhoneFrame private constructor(
    val frame: JsonObject,
    private val cards: Result<List<PhoneCard>>?,
    private val board: Result<PhoneBoard>? = null,
    private val delta: Result<PhoneBoardDelta>? = null,
    /** A picture of a task's browser, read here so its bytes never cross the session's thread as text. */
    val browserPicture: PhoneBrowserPicture? = null,
    /** The card list as of this frame, when it is a card push: what the connection's next changed cards are read against. */
    val cardBase: PhoneCardBase? = null,
) {
    val kind: String? get() = frame["t"].text

    fun cards(): List<PhoneCard> = cards?.getOrThrow() ?: throw PhoneError.InvalidReply

    /** A board the kit refuses fails the frame, so the phone reads it again rather than showing Tasks empty. */
    fun board(): PhoneBoard = board?.getOrNull() ?: throw PhoneError.InvalidReply

    fun delta(): PhoneBoardDelta = delta?.getOrNull() ?: throw PhoneError.InvalidReply

    companion object {
        /** Parses `text` on a worker thread, so a long frame never stalls a swipe; `reads` maps each read the session waits for to its channel. */
        suspend fun decode(text: String, reads: Map<Int, String>, on: CoroutineDispatcher = Dispatchers.Default, home: String? = null, held: List<PhoneCard> = emptyList(), base: PhoneCardBase? = null): PhoneFrame =
            withContext(on) { read(text, reads, home, held, base) }

        /**
         * `home` is the computer's name, which the board's activity lines and the cards it wrote itself say in the phone's words.
         * `held` is the card list the session holds: a card the computer sent again unchanged stays the one held, with the
         * words worked out for it, so a page drawing it has nothing to draw again.
         * `base` is the list the connection's card pushes added up to so far: changed cards alone (`cards-delta`) read as
         * the whole list they make of it, and throw when they do not follow from it.
         */
        fun read(text: String, reads: Map<Int, String>, home: String? = null, held: List<PhoneCard> = emptyList(), base: PhoneCardBase? = null): PhoneFrame {
            val parsed = try { PhoneJson.parse(text) } catch (_: Exception) { throw PhoneError.InvalidReply }
            val obj = parsed as? JsonObject ?: throw PhoneError.InvalidReply
            val channel = when (obj["t"].text) {
                "push" -> obj["channel"].text?.takeIf { obj.containsKey("payload") }
                "result" -> obj["id"].whole?.let { reads[it] }?.takeIf { obj["ok"].flag && obj.containsKey("value") }
                else -> null
            }
            val value: JsonElement? = if (obj["t"].text == "push") obj["payload"] else obj["value"]
            fun read(cards: JsonElement): List<PhoneCard> {
                val known = held.associateBy { it.id }
                return PhoneCard.list(cards, home).map { card -> known[card.id]?.takeIf { it == card } ?: card.also { it.wordAhead() } }
            }
            if (value != null && channel == PhoneContract.changedCards) {
                val change = value as? JsonObject ?: throw PhoneError.InvalidReply
                val upserts = change["upserts"] as? JsonArray ?: throw PhoneError.InvalidReply
                val ids = (change["ids"] as? JsonArray)?.map { it.text ?: throw PhoneError.InvalidReply }
                val next = if (ids != null && base != null && change["baseSeq"].whole == base.seq) {
                    PhoneCardBase.of(obj["seq"].whole, upserts, read(upserts))?.let { base.applying(it, ids) }
                } else null
                if (next == null) throw PhoneError.InvalidReply
                // Read on as the whole list's own push.
                val whole = JsonObject(obj + mapOf("channel" to JsonPrimitive("inf:cards"), "payload" to next.raw))
                return PhoneFrame(whole, Result.success(next.cards), cardBase = next)
            }
            val cards = if (value != null && (channel == "inf:cards" || channel == PhoneContract.cards)) runCatching { read(value) } else null
            val cardBase = if (channel == "inf:cards") cards?.getOrNull()?.let { PhoneCardBase.of(obj["seq"].whole, value, it) } else null
            val board = if (value != null && (channel == "inf:tasks" || channel == PhoneRequest.`board`.raw)) {
                runCatching { PhoneBoard.read(value, home) }
            } else null
            val delta = if (value != null && channel == "inf:tasks:delta") runCatching { PhoneBoardDelta.read(value, home) } else null
            val picture = if (obj["t"].text == "live" && obj["channel"].text == PhoneContract.browserFrame) PhoneBrowserPicture.read(obj["payload"]) else null
            return PhoneFrame(obj, cards, board, delta, picture, cardBase)
        }
    }
}

/** The card list one connection's card pushes add up to, each card as the computer wrote it and as it was read. */
class PhoneCardBase private constructor(
    /** The number of the push it is the list of. */
    val seq: Int,
    private val written: LinkedHashMap<String, JsonElement>,
    private val read: Map<String, PhoneCard>,
) {
    val cards: List<PhoneCard> get() = written.keys.mapNotNull(read::get)

    /** Each card's own JSON, which the panels are handed. */
    val raw: JsonArray get() = JsonArray(written.values.toList())

    /** The list `ids` names, each card from `changed` or from this one; null when neither holds one of them. */
    fun applying(changed: PhoneCardBase, ids: List<String>): PhoneCardBase? {
        val written = LinkedHashMap<String, JsonElement>()
        val read = HashMap<String, PhoneCard>()
        for (id in ids) {
            written[id] = changed.written[id] ?: this.written[id] ?: return null
            read[id] = changed.read[id] ?: this.read[id] ?: return null
        }
        return PhoneCardBase(changed.seq, written, read)
    }

    companion object {
        /** Null when the push has no number, or its cards are not each named once. */
        fun of(seq: Int?, raw: JsonElement?, cards: List<PhoneCard>): PhoneCardBase? {
            if (seq == null || raw !is JsonArray || raw.size != cards.size) return null
            val written = LinkedHashMap<String, JsonElement>()
            cards.forEachIndexed { n, card -> written[card.id] = raw[n] }
            return if (written.size == cards.size) PhoneCardBase(seq, written, cards.associateBy { it.id }) else null
        }
    }
}

/**
 * `frame-parts`: a frame longer than one piece comes as `{"t":"parts","bytes":N}`, then whole text messages that add up
 * to its N UTF-8 bytes. Only a call's frame comes between them (`call-between-parts`): whole, and starting with a line
 * feed, which no part does. Each part is heard as it arrives, so an answer still arriving is never
 * taken for one that is stuck.
 */
class PhoneParts {
    private var owed = 0
    private var have = 0
    private val gathered = StringBuilder()

    /** The frame `text` is or completes, a call's between another's parts included, or null while a frame's parts are still arriving. */
    fun read(text: String): String? {
        if (owed == 0) {
            owed = header(text) ?: return text
            return null
        }
        if (isCall(text)) return text
        gathered.append(text)
        have += text.toByteArray(Charsets.UTF_8).size
        if (have < owed) return null
        val whole = gathered.toString()
        val exact = have == owed
        owed = 0; have = 0; gathered.setLength(0)
        if (!exact) throw PhoneError.InvalidReply
        return whole
    }

    private fun header(text: String): Int? {
        if (text.toByteArray(Charsets.UTF_8).size > 64) return null
        val obj = runCatching { PhoneJson.parse(text) }.getOrNull() as? JsonObject ?: return null
        if (obj["t"].text != "parts") return null
        val bytes = obj["bytes"].whole
        if (bytes == null || bytes <= 0 || bytes > PhoneContract.maxFrameBytes) throw PhoneError.InvalidReply
        return bytes
    }

    companion object {
        /** Whether `text` is a frame of a call, which the computer sends ahead of everything else it has for this phone. */
        fun isCall(text: String): Boolean = text.startsWith('\n')
    }
}
