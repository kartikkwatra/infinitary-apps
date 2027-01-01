package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.Base64

private const val PICTURES_KEPT = 60

/** What Community reads and presses through: the session, or a test's stand-in for it. */
interface CommunityHome {
    suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement
    /** Whether a change may go now: in reach, and the computer lets this phone change things. */
    val canChange: Boolean
    val name: String
    fun reach(side: PhoneCommunity.Side): PhoneCommunity.Reach
    /** What stands between this phone and an item's own page. */
    val itemsReach: PhoneCommunity.Reach
    val picturesReach: PhoneCommunity.Reach
}

val PhoneSession.communityHome: CommunityHome
    get() = object : CommunityHome {
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean) =
            this@communityHome.ask(channel, args, waits)
        override val canChange get() = this@communityHome.canChange
        override val name get() = mac.value.name
        override fun reach(side: PhoneCommunity.Side) =
            reach(if (side == PhoneCommunity.Side.Find) homeFindsShared else homeKeepsOwn)
        override val itemsReach get() = reach(homeShowsItems)
        override val picturesReach get() = reach(homeDrawsPictures)
        private fun reach(answers: Boolean) = when {
            isSample -> PhoneCommunity.Reach.Sample
            // A computer out of reach has not said whether it has a side.
            contact != PhoneReach.InReach -> PhoneCommunity.Reach.Away
            answers -> PhoneCommunity.Reach.Ready
            else -> PhoneCommunity.Reach.Older
        }
    }

/**
 * Settings → Community on the phone, the iPhone kit's `PhoneCommunity` (docs/android/community.md): Find, Added and Mine,
 * read from the computer, and the project's own pages, which need no computer, with a shared item's own page over the side
 * it was opened from. The computer's own script answers the page as it answers the others. Unlike them, this page builds out of reach and with no answer at all, so its links always
 * show, and it asks for a side only while that side shows, since the ask may reach the public list on GitHub. Every member
 * is used on one thread, as the session's are.
 */
class PhoneCommunity(
    private val home: CommunityHome,
    private val script: PhoneSettingsScript?,
    private val now: () -> Long = System::currentTimeMillis,
) {
    enum class Side(val word: String) { Find("find"), Added("added"), Mine("mine") }
    enum class Reach(val word: String) { Ready("ready"), Away("away"), Older("older"), Sample("sample") }

    /**
     * What Find is asked: the words typed, and one kind and an order when the person chose them. With no order the newest
     * come first, or the best match while words are typed.
     */
    private data class Question(val words: String = "", val kind: String? = null, val order: String? = null) {
        val json get() = PhoneJson.obj(
            "words" to JsonPrimitive(words), "kind" to kind?.let(::JsonPrimitive), "order" to order?.let(::JsonPrimitive),
        )

        fun ask(after: String?, fresh: Boolean) = PhoneJson.obj(
            // The computer counts the most words it takes in UTF-16 units, as its own field does.
            "words" to JsonPrimitive(words.take(PhoneLimits.listedWords)),
            "kind" to kind?.let(::JsonPrimitive), "each" to JsonPrimitive(true).takeIf { kind == null },
            "order" to order?.let(::JsonPrimitive), "after" to after?.let(::JsonPrimitive), "read" to JsonPrimitive("newest").takeIf { fresh },
        )
    }

    private val _page = MutableStateFlow<PhoneCommunityPage?>(null)
    val page: StateFlow<PhoneCommunityPage?> = _page.asStateFlow()
    private val _side = MutableStateFlow(Side.Find)
    val side: StateFlow<Side> = _side.asStateFlow()
    private val _pressing = MutableStateFlow<Set<String>>(emptySet())
    /** The rows whose press waits for the computer's answer. */
    val pressing: StateFlow<Set<String>> = _pressing.asStateFlow()

    /** A file of the open item's, read as text. */
    data class File(val name: String, val text: String)

    private val _file = MutableStateFlow<File?>(null)
    /** The file open over the item's page. */
    val file: StateFlow<File?> = _file.asStateFlow()
    private val _readings = MutableStateFlow(0)
    /** Rises when a picture that could not be drawn is worth asking for again. */
    val readings: StateFlow<Int> = _readings.asStateFlow()

    /** The item whose page is open, the computer's last answer about it, and what its side said of it as that was asked. */
    private var opened: PhoneCommunityPage.Open? = null
    private var look: JsonElement = JsonNull
    private var stood: JsonElement? = null
    /** The newest look's number: a late answer never covers a newer one, nor an item opened since. */
    private var looked = 0
    /** The pictures read last, by fingerprint, the oldest first. */
    private val pictures = linkedMapOf<String, ByteArray>()

    private var question = Question()
    /** The question last answered and its pages, which trail the one asked by an answer. */
    private var answered = Question()
    private var pages = listOf<JsonElement>()
    /** Find's opening answer, drawn at once when the page opens again. */
    private var opening = listOf<JsonElement>()
    /** How many pages the person asked to see, which a later reading brings back. */
    private var wanted = 1
    private var growing = false
    private var runbooks: JsonElement = JsonNull
    private var panels: JsonElement = JsonNull
    private var mine: JsonElement = JsonNull
    private var starred = false
    private var asking = false
    private val failed = mutableSetOf<Side>()
    /** What each row's last press answered, by the row's id. */
    private val said = mutableMapOf<String, JsonElement>()
    /**
     * The newest read's and the newest build's numbers, Find's newest ask's and the newest one drawn, and Mine's newest
     * ask's: a late answer never covers a newer one.
     */
    private var reading = 0
    private var built = 0
    private var asked = 0
    private var drawn = 0
    private var askedMine = 0

    /**
     * Whether the side shown takes a press now: in reach of a computer that answers the side and lets this phone change
     * things.
     */
    val canPress: Boolean get() = home.canChange && home.reach(_side.value) == Reach.Ready

    suspend fun build() {
        val script = script ?: return
        val turn = ++built
        val input = PhoneJson.obj(
            "side" to JsonPrimitive(_side.value.word),
            "reach" to PhoneJson.obj("find" to JsonPrimitive(home.reach(Side.Find).word), "own" to JsonPrimitive(home.reach(Side.Mine).word), "items" to JsonPrimitive(home.itemsReach.word)),
            "item" to (opened?.let { PhoneJson.obj("opened" to it.json, "look" to look) } ?: JsonNull),
            "asking" to JsonPrimitive(asking), "failed" to JsonObject(Side.entries.associate { it.word to JsonPrimitive(it in failed) }),
            "question" to question.json,
            "answered" to if (pages.isEmpty()) JsonNull else PhoneJson.obj("question" to answered.json, "pages" to PhoneJson.list(pages)),
            "runbooks" to runbooks, "panels" to panels, "mine" to mine, "said" to JsonObject(said.toMap()),
            "starred" to JsonPrimitive(starred), "home" to JsonPrimitive(home.name), "now" to JsonPrimitive(now()),
        )
        val next = try {
            PhoneJson.format.decodeFromString(PhoneCommunityPage.serializer(), script.page("community", PhoneJson.write(input)))
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            return
        }
        if (turn == built) _page.value = next
    }

    // Reading

    /** Reads the side shown. `fresh` has the computer ask for the public list again first rather than read its kept copy. */
    suspend fun read(fresh: Boolean) {
        if (home.reach(_side.value) != Reach.Ready) { build(); return }
        val turn = ++reading
        asking = true
        try {
            coroutineScope {
                val star = if (fresh) async { runCatching { home.ask(PhoneRequest.`star`, emptyList(), true) }.getOrNull() } else null
                build()
                // How a made item stands is read from the public list, so Mine follows a list read again.
                if (fresh || _side.value == Side.Find) look(fresh)
                when (_side.value) {
                    Side.Find -> {}
                    Side.Added -> readAdded()
                    Side.Mine -> readMine()
                }
                if (turn == reading) { asking = false; _readings.update { it + 1 }; build() }
                // The page follows what its side says of the item, and asks again for a look that never came.
                opened?.let { if ((look["state"].text ?: "refused") == "refused" || standing(it) != stood) lookInside() }
                // The star's line changes in place once it is known; no side waits for it.
                star?.await()?.let { starred = it["starred"].flag; build() }
            }
        } finally {
            if (turn == reading) asking = false
        }
    }

    /** Asks Find's question again, down to the page the person had reached. */
    private suspend fun look(fresh: Boolean = false) {
        if (home.reach(Side.Find) != Reach.Ready) return
        val turn = ++asked
        val question = question
        try {
            val pages = mutableListOf(find(question, fresh = fresh))
            while (pages.size < wanted) pages += find(question, after = pages.last()["next"].text ?: break)
            // A newer question was answered while the list was read again: it is asked of the newer list.
            if (turn <= drawn) { if (fresh) look(); return }
            draw(pages, question)
            drawn = turn
        } catch (error: Exception) {
            if (wentAway(error) || turn <= drawn) return
            drawn = turn
            failed += Side.Find
        }
        build()
    }

    private suspend fun find(question: Question, after: String? = null, fresh: Boolean = false) =
        home.ask(PhoneRequest.`listingFind`, listOf(question.ask(after, fresh)), true)

    private fun draw(pages: List<JsonElement>, question: Question) {
        this.pages = pages
        answered = question
        failed -= Side.Find
        if (question == Question()) opening = pages
    }

    private suspend fun readAdded() {
        if (home.reach(Side.Added) != Reach.Ready) return
        try {
            val (books, added) = coroutineScope {
                val books = async { home.ask(PhoneRequest.`runbooks`, emptyList(), true) }
                val added = async { home.ask(PhoneRequest.`addedPanels`, emptyList(), true) }
                books.await() to added.await()
            }
            runbooks = books
            panels = added
            failed -= Side.Added
        } catch (error: Exception) {
            if (!wentAway(error)) failed += Side.Added
        }
    }

    private suspend fun readMine() {
        if (home.reach(Side.Mine) != Reach.Ready) return
        val turn = ++askedMine
        try {
            val answer = home.ask(PhoneRequest.`listingsMine`, emptyList(), true)
            if (turn != askedMine) return
            val closed = open(mine) - open(answer)
            mine = answer
            failed -= Side.Mine
            // A share task that closed may have changed the public list, which was last read before that.
            if (closed.isNotEmpty()) {
                build()
                look(fresh = true)
                readMine()
            }
        } catch (error: Exception) {
            if (!wentAway(error) && turn == askedMine) failed += Side.Mine
        }
    }

    /** The made items whose share task is open. */
    private fun open(mine: JsonElement): Set<Pair<String?, String?>> =
        mine.list.filter { it["open"].text != null }.map { it["kind"].text to it["id"].text }.toSet()

    /** The connection went first, which says nothing of what was asked; a page this phone left ends here instead. */
    private suspend fun wentAway(error: Exception): Boolean {
        if (error is CancellationException) currentCoroutineContext().ensureActive()
        return error is CancellationException || error is PhoneError.Unavailable || error is PhoneError.Unconfirmed
    }

    // Asking

    suspend fun choose(side: Side) {
        if (side == _side.value) return
        _side.value = side
        leaveItem()
        read(fresh = false)
    }

    suspend fun find(words: String) {
        if (words != question.words) askAnew(question.copy(words = words))
    }

    /** Shows one kind alone, or every kind for `all`, as the page's own choices name them. */
    suspend fun chooseKind(kind: String) {
        val next = question.copy(kind = kind.takeIf { it != "all" })
        if (next != question) askAnew(next)
    }

    /** Puts the rows in an order the page offers. */
    suspend fun chooseOrder(order: String) {
        val next = question.copy(order = order.takeIf { it != "newest" })
        if (next != question) askAnew(next)
    }

    private suspend fun askAnew(next: Question) {
        question = next
        wanted = 1
        build()
        look()
    }

    /** The rows a section left out: its kind alone, or that kind's next page. */
    suspend fun more(section: PhoneCommunityPage.Section) {
        val more = section.more ?: return
        if (more.alone) { chooseKind(section.id); return }
        val next = pages.lastOrNull()["next"].text
        if (growing || next == null || home.reach(Side.Find) != Reach.Ready) return
        growing = true
        val was = drawn
        val question = answered
        wanted = pages.size + 1
        try {
            val page = find(question, after = next)
            // Another answer was drawn meanwhile, or the question changed, so these rows may not follow its last.
            if (was != drawn || question != this.question) { look(); return }
            draw(pages + page, question)
        } catch (error: Exception) {
            if (wentAway(error)) return
            failed += Side.Find
        } finally {
            growing = false
        }
        build()
    }

    /** Puts the page back as it opens, once the person comes to it anew. */
    suspend fun restart() {
        _side.value = Side.Find
        question = Question()
        answered = Question()
        pages = opening
        wanted = 1
        said.clear()
        leaveItem()
        // An answer still on its way is of what was asked before.
        drawn = asked
        build()
    }

    // An item's page

    /** Opens an item's page, from its row or from another item's page, and reads what is in it. */
    suspend fun open(item: PhoneCommunityPage.Open) {
        leaveItem()
        opened = item
        build()
        lookInside()
    }

    /** Opens a file of the open item's, as the computer sent it with the page. */
    fun read(file: String) {
        val text = look["files"].list.firstOrNull { it["name"].text == file }?.get("text")?.text ?: return
        _file.value = File(file, text)
    }

    /** Leaves the file for its item, or the item for the row it was first opened from. */
    suspend fun back() {
        if (_file.value != null) _file.value = null else { leaveItem(); build() }
    }

    /** Asks again for the open item's page, from its Try again. */
    suspend fun lookAgain() {
        look = JsonNull
        build()
        lookInside()
    }

    private fun leaveItem() {
        opened = null
        _file.value = null
        look = JsonNull
        looked++
    }

    /** Reads the open item's page. The computer reads its files from GitHub first, which can outlast the wait that ends a connection. */
    private suspend fun lookInside() {
        val item = opened ?: return
        if (home.itemsReach != Reach.Ready) return
        val turn = ++looked
        stood = standing(item)
        try {
            val answer = home.ask(PhoneRequest.`listingLook`, listOf(JsonPrimitive(item.id)), false)
            if (turn != looked) return
            look = answer
        } catch (error: Exception) {
            // What was read before stays when only a later look fails.
            if (wentAway(error) || turn != looked || look != JsonNull) return
            look = PhoneJson.obj("state" to JsonPrimitive("refused"), "why" to JsonPrimitive("unfetched"))
        }
        build()
    }

    /** What the side shown says of an item, which changes as it is added, updated, removed or shared. */
    private fun standing(item: PhoneCommunityPage.Open): JsonElement? = when (_side.value) {
        Side.Find -> pages.flatMap { it["rows"].list }.firstOrNull { it["id"].text == item.id }
        Side.Added -> (if (item.kind == "runbook") runbooks else panels).list.map { it["added"] }.firstOrNull { it["id"].text == item.id }
        // A made item's page opens by its listing's id, which may differ from the item's own.
        Side.Mine -> mine.list.firstOrNull { (it["listing"].text ?: it["id"].text) == item.id && it["kind"].text == item.kind }
    }

    /** A shared panel's picture by its fingerprint, which the computer reads and checks, or null while it has none to show. */
    suspend fun picture(sha256: String, id: String): ByteArray? {
        pictures[sha256]?.let { return it }
        if (home.picturesReach != Reach.Ready) return null
        val read = try {
            val ask = PhoneJson.obj("id" to JsonPrimitive(id), "sha256" to JsonPrimitive(sha256))
            home.ask(PhoneRequest.`listingPicture`, listOf(ask), false)["png"].text?.let(Base64.getDecoder()::decode)
        } catch (error: Exception) {
            if (error is CancellationException) currentCoroutineContext().ensureActive()
            null
        } ?: return null
        pictures[sha256] = read
        if (pictures.size > PICTURES_KEPT) pictures.remove(pictures.keys.first())
        return read
    }

    // Pressing

    /**
     * Sends a row's press, and answers with the card the computer put up for it, if any. Nothing is added or made public
     * here: that card's own choice does.
     */
    suspend fun press(press: PhoneCommunityPage.Press, row: String): String? {
        if (!canPress || row in _pressing.value) return null
        _pressing.update { it + row }
        try {
            said.remove(row)
            build()
            var raised: String? = null
            try {
                val answer = send(press)
                said[row] = PhoneJson.obj("kind" to JsonPrimitive(press.kind), "answer" to answer)
                // An Add names the card it put up `cardId`, and an Update `card`.
                raised = answer["cardId"].text ?: answer["card"].text
            } catch (error: Exception) {
                // The connection went first: what the press did shows once the side is read again.
                if (!wentAway(error)) said[row] = PhoneJson.obj("kind" to JsonPrimitive(press.kind), "answer" to JsonNull, "failed" to PhoneJson.of(error.message))
            }
            build()
            if (raised == null) {
                stood = null
                read(fresh = false)
            }
            return raised
        } finally {
            _pressing.update { it - row }
        }
    }

    private suspend fun send(press: PhoneCommunityPage.Press): JsonElement {
        val id = listOf(JsonPrimitive(press.id))
        val item = arrayOf<Pair<String, JsonElement?>>("kind" to JsonPrimitive(press.item), "id" to JsonPrimitive(press.id))
        return when (press.kind) {
            // The computer fetches the item's files before it answers, which can outlast the wait that ends a connection.
            "add" -> home.ask(PhoneRequest.`listingAdd`, id, false)
            "update" -> home.ask(PhoneRequest.`addedUpdate`, id, false)
            "turn-on" -> home.ask(PhoneRequest.`addedTurnOn`, id, true)
            "remove" -> home.ask(if (press.item == "panel") PhoneRequest.`addedPanelRemove` else PhoneRequest.`runbookRemove`, id, true)
            "share" -> home.ask(PhoneRequest.`share`, listOf(PhoneJson.obj(*item)), true)
            "take-back" -> home.ask(PhoneRequest.`share`, listOf(PhoneJson.obj(*item, "ask" to JsonPrimitive("take-back"))), true)
            else -> JsonNull
        }
    }
}
