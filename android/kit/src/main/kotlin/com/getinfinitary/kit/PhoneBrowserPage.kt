package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** What the paired computer answers about a task's browser, as the page's screen asks it. */
interface PhoneBrowserLink {
    /** The computer lists the pictures a phone can pace (`paced-browser-pictures`). */
    val showsBrowsers: Boolean
    val homeName: String
    suspend fun browserDetail(task: String): JsonElement
    suspend fun watchBrowser(task: String, everyMs: Int, still: Boolean)
    suspend fun unwatchBrowser(task: String)
    /** The page is laid out for this room, or at its own size again with none. */
    suspend fun sizeBrowser(task: String, room: PhoneBrowserRoom?)
    suspend fun sendToBrowser(task: String, input: JsonObject): JsonElement
    suspend fun takeBrowser(task: String, handle: PhoneBrowserFact.Handle): JsonElement
    suspend fun returnBrowser(task: String, handle: PhoneBrowserFact.Handle, answer: JsonObject): JsonElement
    suspend fun answerBrowser(task: String, handle: PhoneBrowserFact.Handle, ask: Int, answer: String): JsonElement
    suspend fun stopBrowser(task: String): JsonElement
    suspend fun reopenBrowser(task: String): JsonElement
}

/** The room a held page is laid out for, in the phone's own points. */
data class PhoneBrowserRoom(val width: Int, val height: Int)

/**
 * The person's own check on this phone before any press that takes a page: a fingerprint, a face or the screen lock, each
 * time. The captain chose it for every take, a card's open-browser press among them, since that press itself takes
 * control. The check is this phone's; the computer hears only the take.
 */
class PhoneBrowserGate(private val confirm: suspend () -> Answer) {
    enum class Answer { Yes, No, NoLock }

    /** Runs [take] only after a yes to a check asked for it alone; a no or a phone with no lock sends nothing. */
    suspend fun <T> pass(take: suspend () -> T): T = when (confirm()) {
        Answer.Yes -> take()
        Answer.No -> throw PhoneError.Refused(PhoneMessages.phoneBrowserNotConfirmed())
        Answer.NoLock -> throw PhoneError.Refused(PhoneMessages.phoneBrowserNoLock())
    }

    /**
     * A request card's open-browser press, which is the take itself: [press] runs only after the check. Answers the task
     * whose page to show, or null when that browser was gone and the press answered the card instead.
     */
    internal suspend fun openBrowser(holds: PhoneBrowserHolds, press: suspend () -> JsonElement): String? {
        val answer = pass(press)
        answer["refusal"].text?.let { throw PhoneError.Refused(it) }
        val browser = answer["effect"]["browser"]
        val task = browser["taskId"].text?.takeIf { answer["effect"]["target"].text == "browser" } ?: return null
        PhoneBrowserFact.Handle.of(browser)?.let { holds.confirm(task, it) }
        return task
    }
}

/**
 * The holds the person confirmed on this phone. A page held by a take made on another screen is watched here until they
 * confirm it once; the captain chose that. In memory alone, so closing the app forgets them and leaving it does not.
 */
class PhoneBrowserHolds {
    private val confirmed = mutableMapOf<String, Pair<PhoneBrowserFact.Handle, Int?>>()

    internal fun confirm(task: String, handle: PhoneBrowserFact.Handle) { confirmed[task] = handle to null }

    /**
     * Whether the person confirmed the hold this reading shows. The first reading of it after they did says which hold it
     * is, and one that shows it over forgets it, so a page returned and taken again elsewhere asks again.
     */
    internal fun covers(task: String, fact: PhoneBrowserFact): Boolean {
        val (handle, hold) = confirmed[task] ?: return false
        // The take of a card's press may still wait for the crewmate's action.
        if (fact.control == "taking" && fact.handle == handle) return false
        if (fact.control != "captain" || fact.handle != handle || (hold != null && hold != fact.hold)) {
            confirmed -= task
            return false
        }
        confirmed[task] = handle to fact.hold
        return true
    }
}

/**
 * A task's browser on this phone's screen: its fact, its newest picture, and what the person sends it. Pictures and typed
 * words stay in memory alone, and no picture outlives the screen (docs/android/task-browser.md). Every member is
 * used on [scope]'s one thread, as the session's are. The iPhone's twin is `PhoneBrowserPage`.
 */
class PhoneBrowserPage(
    val taskId: String,
    private val link: PhoneBrowserLink,
    private val gate: PhoneBrowserGate,
    private val holds: PhoneBrowserHolds,
    private val scope: CoroutineScope,
) {
    data class State(
        val fact: PhoneBrowserFact? = null,
        val driver: String = "nobody",
        /** The task's record was read at least once, so a missing browser is said rather than guessed. */
        val read: Boolean = false,
        /** Why the last press did not do what it says, in the computer's words or this phone's. */
        val refusal: String? = null,
        /** A typed address that https did not answer, which Open over http may open. */
        val overHttp: String? = null,
        val busy: Boolean = false,
        val hidePage: Boolean = false,
        val automatic: Boolean = true,
    ) {
        val held: Boolean get() = fact?.held == true
        val open: Boolean get() = fact?.open == true
    }

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()
    private val _picture = MutableStateFlow<PhoneBrowserPicture?>(null)
    /** Apart from [state], since it changes several times a second and only the page's own view draws it. */
    val picture: StateFlow<PhoneBrowserPicture?> = _picture.asStateFlow()
    private val _field = MutableStateFlow<PhoneBrowserField?>(null)
    /** The focused field, kept while a picture says the page did not answer in time. */
    val field: StateFlow<PhoneBrowserField?> = _field.asStateFlow()

    /** Words the page copied, for the phone's own clipboard. */
    var onCopied: ((String) -> Unit)? = null

    /**
     * Asks the keyboard for the words it still composes, which go through [send]. They were typed for what the page shows
     * now, so they go before anything else the person asks of it.
     */
    var onFinishWords: (() -> Unit)? = null

    /**
     * The views that show the page now, the record's tab and the full screen: pictures come only while one does and the
     * app is in front.
     */
    private val viewers = mutableSetOf<String>()
    private val watching: Boolean get() = viewers.isNotEmpty()
    private var watched = false
    /** The address the refusal is about. */
    private var typed: String? = null
    private var room: PhoneBrowserRoom? = null
    private var laidOut: Pair<PhoneBrowserRoom, PhoneBrowserFact.Handle>? = null
    private var wheel: Triple<PhoneBrowserPoint, Double, Double>? = null
    private var wheeling = false
    private var question: Pair<String, Boolean>? = null
    private var ruleFor: String? = null

    private val fact: PhoneBrowserFact? get() = _state.value.fact
    val held: Boolean get() = _state.value.held
    val needsUpdate: String? get() = if (link.showsBrowsers) null else PhoneMessages.phoneBrowserUpdateThere(computer = link.homeName)
    val place: String get() = fact?.value["computer"].text ?: link.homeName

    fun hidePage(on: Boolean) = _state.update { it.copy(hidePage = on) }
    fun automatic(on: Boolean) = _state.update { it.copy(automatic = on) }
    private fun refuse(words: String?) = _state.update { it.copy(refusal = words) }

    /** Null when the computer did not answer, which the reach line says. */
    private suspend fun <T> answered(ask: suspend () -> T): T? = try { ask() } catch (gone: CancellationException) { throw gone } catch (_: PhoneError) { null }

    // MARK: Watching

    /**
     * A view of the page came up, the app came back to the front, or the connection returned: the page is watched again
     * and, while the person holds it, laid out for this phone again.
     */
    suspend fun show(viewer: String) {
        if (!link.showsBrowsers) return forgetPage()
        viewers += viewer
        laidOut = null; watched = false
        refresh()
        if (!watched) watchNow()
    }

    private suspend fun watchNow() {
        if (!watching || !_state.value.open) return
        watched = true
        if (answered { link.watchBrowser(taskId, PICTURE_GAP_MS, still = true) } == null) { watched = false; return }
        // A screen that left while the ask was on its way takes it back, so no picture is sent to nobody.
        if (!watching) { watched = false; answered { link.unwatchBrowser(taskId) }; return }
        layOut()
    }

    /** The last view of the page went, or the app left the front: no picture is kept or sent, and the person's control stays. */
    suspend fun hide(viewer: String) {
        if (!viewers.remove(viewer) || watching) return
        _picture.value = null; _field.value = null
        laidOut = null; wheel = null; watched = false
        answered { link.unwatchBrowser(taskId) }
    }

    /** The room the page has on this phone, in points, with the keyboard down. */
    suspend fun fits(width: Double, height: Double) {
        val next = PhoneBrowserRoom(
            width.toInt().coerceIn(PhoneContract.browserPageMinWidth, PhoneContract.browserPageMaxWidth),
            height.toInt().coerceIn(PhoneContract.browserPageMinHeight, PhoneContract.browserPageMaxHeight),
        )
        if (room == next) return
        room = next
        layOut()
    }

    /** Only the person's own hold lays the page out for the phone: watching keeps the size the crewmate works at. */
    private suspend fun layOut() {
        val next = (room ?: return) to (fact?.handle ?: return)
        if (!watching || !held || laidOut == next) return
        laidOut = next
        if (answered { link.sizeBrowser(taskId, next.first) } == null) laidOut = null
    }

    fun heard(next: PhoneBrowserPicture) {
        if (!watching || next.taskId != taskId || !_state.value.open) return
        _picture.value = next
        when (val focus = next.focus) {
            PhoneBrowserPicture.Focus.Unknown -> Unit
            PhoneBrowserPicture.Focus.None -> _field.value = null
            is PhoneBrowserPicture.Focus.On -> _field.value = focus.field
        }
    }

    /** Reads the task's record again for who holds the page and what it asks. */
    suspend fun refresh() {
        if (!link.showsBrowsers) return forgetPage()
        take(answered { link.browserDetail(taskId) } ?: return)
    }

    /** The computer came back as one from before this change: the page read earlier would stand still in the update words' place. */
    private suspend fun forgetPage() {
        watched = false; laidOut = null
        take(JsonNull)
        _state.update { it.copy(read = false) }
    }

    private suspend fun take(detail: JsonElement) {
        val was = fact
        val now = PhoneBrowserFact.read(detail["browser"])?.let { it.confirmed(holds.covers(taskId, it)) }
        _state.update { it.copy(fact = now, driver = PhoneBrowserFact.driver(detail), read = true) }
        if (was?.url != now?.url) {
            val about = typed
            if (about == null) refuse(null) else if (!PhoneBrowserFact.rests(now?.url ?: "", about)) forgetAddress()
        }
        if (!held) forgetAddress()
        if (now?.open != true) { _picture.value = null; _field.value = null }
        settleQuestion()
        if (!watching || now?.open != true) return
        val another = was?.open != true || was.handle != now.handle
        if (another || !watched) {
            if (another) { _picture.value = null; _field.value = null }
            watchNow()
        } else if (held) layOut()
        else if (laidOut != null) {
            // The crewmate goes on at the page's own size, not the phone's.
            laidOut = null
            answered { link.sizeBrowser(taskId, null) }
        }
    }

    private fun forgetAddress() {
        if (typed == null) return
        typed = null
        _state.update { it.copy(overHttp = null, refusal = null) }
    }

    /** Hide this page unticks on another page and at each hold, and the rule starts from the site's own. */
    private fun settleQuestion() {
        val now = (fact?.pageKey ?: "") to held
        if (question != now) { question = now; hidePage(false) }
        val site = "${fact?.handle?.session ?: ""}:${fact?.handle?.generation ?: 0}:${fact?.site ?: ""}"
        if (ruleFor != site) { ruleFor = site; automatic(fact?.ruleStartsAutomatic ?: true) }
    }

    // MARK: Control

    /**
     * Take control: this phone's check first, then the take of the browser the screen shows. A page the person already
     * holds from another screen takes the same press, which the computer answers yes to.
     */
    suspend fun takeControl() {
        val handle = fact?.takeIf { it.open && !it.held }?.handle ?: return
        run {
            gate.pass {
                holds.confirm(taskId, handle)
                // A reading from before the take may have come meanwhile and forgotten it.
                link.takeBrowser(taskId, handle).also { if (it["ok"].flag) holds.confirm(taskId, handle) }
            }
        }
    }

    /**
     * Return control, or Close page on one the person's own press opened, with the return question's answers and the words
     * left in the request's reply field. True once the computer took it.
     */
    suspend fun returnControl(words: String = ""): Boolean {
        val now = _state.value
        val fact = now.fact?.takeIf { it.held } ?: return false
        val handle = fact.handle ?: return false
        if (!fact.own && words.length > PhoneLimits.reply) { refuse(PhoneMessages.cardBrowserReturnWordsTooLong()); return false }
        val answer = buildMap<String, JsonElement> {
            if (fact.own) return@buildMap
            if (fact.kept) { put("site", JsonPrimitive(fact.ruleSite)); put("automatic", JsonPrimitive(now.automatic)) }
            if (fact.canHide && now.hidePage) put("hidePage", JsonPrimitive(true))
            if (words.isNotEmpty()) put("words", JsonPrimitive(words))
        }
        onFinishWords?.invoke()
        return run { link.returnBrowser(taskId, handle, JsonObject(answer)) }
    }

    suspend fun answer(ask: Int, answer: String) {
        val handle = fact?.takeIf { it.held }?.handle ?: return
        run { link.answerBrowser(taskId, handle, ask, answer) }
    }
    suspend fun stop() { run { link.stopBrowser(taskId) } }
    suspend fun openAgain() { run { link.reopenBrowser(taskId) } }

    private suspend fun run(ask: suspend () -> JsonElement): Boolean {
        if (_state.value.busy) return false
        forgetAddress()
        _state.update { it.copy(busy = true, refusal = null) }
        try {
            val answer = ask()
            val done = answer["ok"].flag
            refresh()
            refuse(if (done) answer["warning"].text else answer["text"].text)
            return done
        } catch (error: PhoneError) {
            refresh()
            refuse(error.message)
            return false
        } finally { _state.update { it.copy(busy = false) } }
    }

    // MARK: The person's input

    /** Every input goes through here, and only while the person holds the page this screen shows. */
    fun send(inputs: List<JsonObject>) {
        if (!watching || !held) return
        onFinishWords?.invoke()
        // Each goes out in its order without waiting on the one before, so a tap is not three round trips: started
        // undispatched, an ask reaches the connection before the next one starts.
        for (input in inputs) scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val copied = answered { link.sendToBrowser(taskId, input) }["copied"].text
            if (!copied.isNullOrEmpty()) onCopied?.invoke(copied)
        }
    }

    /** A finger's scroll: while one wheel is on its way the next ones add up, so a slow link never queues a trail. */
    fun scroll(point: PhoneBrowserPoint, x: Double, y: Double) {
        if (!watching || !held) return
        wheel = Triple(point, (wheel?.second ?: 0.0) + x, (wheel?.third ?: 0.0) + y)
        if (wheeling) return
        wheeling = true
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                while (watching && held) {
                    val (at, dx, dy) = wheel ?: break
                    wheel = null
                    answered { link.sendToBrowser(taskId, PhoneBrowserInput.wheel(at, dx, dy)) }
                }
            } finally { wheel = null; wheeling = false }
        }
    }

    /** Opens a typed address, or says why it did not open and whether plain http may. */
    suspend fun open(address: String, http: Boolean = false) {
        val written = address.trim()
        if (!watching || !held || written.isEmpty()) return
        forgetAddress(); refuse(null)
        onFinishWords?.invoke()
        val answer = answered { link.sendToBrowser(taskId, if (http) PhoneBrowserInput.overHttp(written) else PhoneBrowserInput.open(written)) }
        if (answer == null) { refuse(PhoneMessages.cardBrowserAddressFailed()); return }
        refresh()
        if (answer["ok"].flag) return
        typed = written
        _state.update { it.copy(refusal = answer["text"].text, overHttp = written.takeIf { answer["http"].flag }) }
    }

    /** Back, Forward, Reload or another page: one the browser refused, such as a form sent again, says why. */
    suspend fun move(input: JsonObject) {
        if (!watching || !held) return
        forgetAddress(); refuse(null)
        onFinishWords?.invoke()
        val answer = answered { link.sendToBrowser(taskId, input) } ?: return
        refresh()
        if (!answer["ok"].flag) refuse(answer["text"].text)
    }

    suspend fun answerDialog(id: Int, accept: Boolean, text: String?) {
        if (!watching || !held) return
        val answer = answered { link.sendToBrowser(taskId, PhoneBrowserInput.dialog(id, accept, text)) }
        if (answer == null) { refuse(PhoneMessages.cardBrowserDialogFailed()); return }
        refresh()
        if (!answer["ok"].flag) refuse(answer["text"].text)
    }

    companion object {
        /** Pictures come at most this often: under seven a second reads as live and stays light on a phone's own network. */
        const val PICTURE_GAP_MS = 150
    }
}

/**
 * A task's browser over the paired connection (docs/task-browser.md, "From a phone"). Each ask is the desktop view's own;
 * nothing here is queued, sent again or kept.
 */
internal class PhoneSessionBrowser(private val session: PhoneSession) : PhoneBrowserLink {
    override val showsBrowsers: Boolean get() = session.homePacesBrowsers.value
    override val homeName: String get() = session.mac.value.name

    override suspend fun browserDetail(task: String): JsonElement = session.readDetail(task)
    override suspend fun watchBrowser(task: String, everyMs: Int, still: Boolean) {
        session.ask(PhoneRequest.browserWatch, listOf(JsonPrimitive(task), PhoneJson.obj("everyMs" to JsonPrimitive(everyMs), "still" to JsonPrimitive(still))))
    }
    override suspend fun unwatchBrowser(task: String) { session.ask(PhoneRequest.browserUnwatch, listOf(JsonPrimitive(task))) }
    override suspend fun sizeBrowser(task: String, room: PhoneBrowserRoom?) {
        session.ask(PhoneRequest.browserSize, listOf(JsonPrimitive(task),
            room?.let { PhoneJson.obj("width" to JsonPrimitive(it.width), "height" to JsonPrimitive(it.height)) } ?: JsonNull))
    }

    /** A page may take its time over an input, and a take waits for the crewmate's running action: neither is a computer that stopped answering. */
    private suspend fun slowly(channel: PhoneRequest, vararg args: JsonElement): JsonElement = session.ask(channel, args.toList(), waits = false)

    override suspend fun sendToBrowser(task: String, input: JsonObject): JsonElement = slowly(PhoneRequest.browserInput, JsonPrimitive(task), input)
    override suspend fun takeBrowser(task: String, handle: PhoneBrowserFact.Handle): JsonElement =
        slowly(PhoneRequest.browserTake, JsonPrimitive(task), handle.payload)
    override suspend fun returnBrowser(task: String, handle: PhoneBrowserFact.Handle, answer: JsonObject): JsonElement =
        if (answer.isEmpty()) slowly(PhoneRequest.browserReturn, JsonPrimitive(task), handle.payload)
        else slowly(PhoneRequest.browserReturn, JsonPrimitive(task), handle.payload, answer)
    override suspend fun answerBrowser(task: String, handle: PhoneBrowserFact.Handle, ask: Int, answer: String): JsonElement =
        slowly(PhoneRequest.browserAsk, JsonPrimitive(task), handle.payload, JsonPrimitive(ask), JsonPrimitive(answer))
    override suspend fun stopBrowser(task: String): JsonElement = slowly(PhoneRequest.browserStop, JsonPrimitive(task))
    override suspend fun reopenBrowser(task: String): JsonElement = slowly(PhoneRequest.browserReopen, JsonPrimitive(task))
}
