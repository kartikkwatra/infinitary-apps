package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.Base64
import kotlin.math.max
import kotlin.math.min

/**
 * A task's browser as its record's read carries it (`taskBrowserFactSchema`, src/shared/taskBrowser.ts). A field this
 * phone does not know changes nothing; the iPhone's twin is `PhoneBrowserFact`.
 */
class PhoneBrowserFact private constructor(
    val value: JsonElement,
    /** The person confirmed the hold it shows on this phone ([PhoneBrowserHolds]). */
    private val confirmed: Boolean = false,
) {
    internal fun confirmed(on: Boolean) = PhoneBrowserFact(value, on)
    override fun equals(other: Any?): Boolean = other is PhoneBrowserFact && other.value == value && other.confirmed == confirmed
    override fun hashCode(): Int = value.hashCode()

    /** Which browser a take, an answer or a return is about, so a stale screen never moves a newer one. */
    data class Handle(val session: String, val generation: Int) {
        val payload: JsonObject get() = PhoneJson.obj("session" to JsonPrimitive(session), "generation" to JsonPrimitive(generation))

        companion object {
            /** The browser a fact or a card's attachment names. */
            fun of(value: JsonElement?): Handle? {
                val session = value["session"].text ?: return null
                val generation = value["generation"].whole ?: return null
                return Handle(session, generation)
            }
        }
    }
    data class Page(val site: String, val title: String)
    data class Ask(val id: Int, val kind: String, val site: String, val allowed: Boolean)
    data class Dialog(val id: Int, val kind: String, val site: String, val message: String, val answer: String)
    data class Reach(val id: Int, val site: String, val port: String?, val app: String?, val allowed: Boolean)

    val open: Boolean get() = value["state"].text == "open"
    val site: String get() = value["site"].text ?: ""
    val url: String get() = value["url"].text ?: ""
    val control: String? get() = if (open) value["control"].text else null
    /** The person's, to use on this phone. */
    val held: Boolean get() = control == "captain" && confirmed
    /** The person's, by a take this phone has not confirmed. */
    val heldElsewhere: Boolean get() = control == "captain" && !confirmed
    /** Which of the person's holds of this browser it shows, from 1; null on a computer from before the count. */
    internal val hold: Int? get() = value["hold"].whole
    /** The person's own click opened it on a page from the project, so there is no crewmate to hand it to. */
    val own: Boolean get() = value["own"].flag
    val kept: Boolean get() = value["kept"].flag
    val canHide: Boolean get() = value["canHide"].flag
    val page: Int get() = value["page"].whole ?: 1
    val pages: List<Page> get() = value["pages"].list.map { Page(it["site"].text ?: "", it["title"].text ?: "") }
    val stopped: String? get() = if (open) null else value["stopped"].text ?: "gone"
    val handle: Handle? get() = Handle.of(value)
    /** The site the return question names: the wider one its sign-in is kept under, else the page's own. */
    val ruleSite: String get() = value["keepAs"].text ?: site
    /** The rule the return question starts at: a listed site's own, and Use it without asking for a new one. */
    val ruleStartsAutomatic: Boolean get() = value["rule"].text != "ask"
    val ask: Ask?
        get() {
            val ask = value["ask"]
            return Ask(ask["id"].whole ?: return null, ask["kind"].text ?: return null, ask["site"].text ?: site, ask["allowed"].flag)
        }
    val dialog: Dialog?
        get() {
            val dialog = value["dialog"]
            return Dialog(dialog["id"].whole ?: return null, dialog["kind"].text ?: return null, dialog["site"].text ?: site,
                dialog["message"].text ?: "", dialog["text"].text ?: "")
        }
    val reach: Reach?
        get() {
            val reach = value["reach"]
            val id = reach["id"].whole ?: return null
            if (reach["port"].text == null && reach["app"].text == null) return null
            return Reach(id, reach["site"].text ?: site, reach["port"].text, reach["app"].text, reach["allowed"].flag)
        }

    /** Whether the page moved to another one, which unticks Hide this page; an address's part after # does not. */
    val pageKey: String get() = "${value["session"].text ?: ""}:${value["generation"].whole ?: 0}:$page:${url.substringBefore('#')}"

    /** The plain-http address its page rests on, for Open over http (the desktop's `heldHttpOffer`). */
    val httpOffer: String?
        get() = url.takeIf { held && !value["unanswered"].flag && value["blocked"].text == "insecure" && !value["httpLocked"].flag }

    /**
     * A plain-http address off the browser's own computer, which anyone on the network between can read (the desktop's
     * `notSecureAddress`).
     */
    val notSecure: Boolean
        get() {
            if (value["blocked"].text != null) return false
            val (scheme, host) = addressOf(url) ?: return false
            if (scheme != "http") return false
            return !(host == "localhost" || host.endsWith(".localhost") || host == "[::1]" || LOOPBACK.matches(host))
        }

    /** Open again is offered, never once the task has closed. */
    val opensAgain: Boolean get() = !open && stopped != "task-closed"

    companion object {
        private val LOOPBACK = Regex("""127\.\d{1,3}\.\d{1,3}\.\d{1,3}""")
        private val SCHEMED = Regex("^[A-Za-z][A-Za-z0-9+.-]*://")
        // java.net.URI refuses addresses a browser opens, such as one with a | in its query, so the two parts are read here.
        private val ADDRESS = Regex("""^([A-Za-z][A-Za-z0-9+.-]*)://(?:[^/?#@]*@)?(\[[^\]/?#]*]|[^:/?#]*)""")

        fun read(value: JsonElement?): PhoneBrowserFact? =
            value?.takeIf { it["state"].text == "open" || it["state"].text == "stopped" }?.let { PhoneBrowserFact(it) }

        /** An address's scheme and host, in small letters. */
        private fun addressOf(url: String): Pair<String, String>? =
            ADDRESS.find(url)?.let { it.groupValues[1].lowercase() to it.groupValues[2].lowercase() }?.takeIf { it.second.isNotEmpty() }

        /** Who drives it (the desktop's `browserDriverOf`): who holds it first, then the crewmate while its turn runs. */
        fun driver(detail: JsonElement?): String {
            read(detail["browser"])?.control?.let { return it }
            val posture = detail["workPosture"]
            if (!posture.isNull) return if (posture["state"].text == "active" && posture["reason"].text == "turn") "crewmate" else "nobody"
            return if (detail["activity"].text == "running" || detail["activity"].text == "starting") "crewmate" else "nobody"
        }

        /**
         * Whether a page rests on the https form of an address the person typed, where one that did not open leaves it:
         * what was said of that address then stays until the page moves on (the desktop's `onTypedHttps`).
         */
        fun rests(on: String, typed: String): Boolean {
            val (scheme, host) = addressOf(on) ?: return false
            return scheme == "https" && addressOf(if (SCHEMED.containsMatchIn(typed)) typed else "http://$typed")?.second == host
        }
    }
}

/** The words beside the page, in the order the desktop's view picks them (`TaskBrowserView`). */
object PhoneBrowserWords {
    fun driver(driver: String): String = when (driver) {
        "crewmate" -> PhoneMessages.taskBrowserDriverCrewmate()
        "waiting" -> PhoneMessages.taskBrowserDriverWaiting()
        "taking" -> PhoneMessages.cardBrowserTaking()
        "captain" -> PhoneMessages.taskBrowserDriverCaptain()
        else -> PhoneMessages.taskBrowserDriverNobody()
    }

    /** The one line under the row: nothing answers there, an address the browser refuses, or Google's own refusal. */
    fun notice(fact: PhoneBrowserFact, driver: String): String? {
        if (!fact.open) return null
        val site = fact.site
        val held = fact.held
        if (fact.value["unanswered"].flag) return when {
            fact.value["starting"].flag -> PhoneMessages.cardBrowserUnansweredStarting(site = site)
            driver == "crewmate" -> PhoneMessages.cardBrowserUnansweredWorking(site = site)
            else -> PhoneMessages.cardBrowserUnansweredAsked(site = site)
        }
        if (fact.value["policyBlocked"].flag) return PhoneMessages.cardBrowserBlockedPolicy(site = site)
        when (fact.value["blocked"].text) {
            "local" -> return if (held) PhoneMessages.cardBrowserBlockedLocalHeld(site = site) else PhoneMessages.cardBrowserBlockedLocal(site = site)
            "private" -> return PhoneMessages.cardBrowserBlockedPrivate(site = site)
            "insecure" -> return if (held) PhoneMessages.cardBrowserBlockedInsecureHeld(site = site) else PhoneMessages.cardBrowserBlockedInsecure(site = site)
        }
        if (!fact.value["googleRefused"].flag) return null
        return if (held) PhoneMessages.cardBrowserGoogleRefusedHeld() else PhoneMessages.cardBrowserGoogleRefused()
    }

    /**
     * What a passkey request, a move to another app or an allowed program came to: only while its site is on the page the
     * person holds, and never beside an ask that still waits.
     */
    fun told(fact: PhoneBrowserFact): String? {
        if (!fact.held || fact.ask != null) return null
        val told = fact.value["told"]
        val reach = fact.reach?.takeIf { it.site == fact.site }
        if (told["site"].text == fact.site) {
            return if (told["where"].text == "engine") PhoneMessages.cardBrowserToldEngine(site = fact.site)
            else PhoneMessages.cardBrowserToldElsewhere(site = fact.site)
        }
        if (reach != null) return if (reach.allowed && reach.port != null) reach(reach) else null
        return if (fact.value["toldApp"]["site"].text == fact.site) PhoneMessages.cardBrowserToldApp(site = fact.site) else null
    }

    /**
     * The question the page waits on, with its number and whether this phone can say yes: a passkey needs Chrome's own
     * window on the browser's computer, so from here it takes only Not now, and none once that window shows it.
     */
    data class Question(val id: Int, val words: String, val allows: Boolean, val declines: Boolean)

    fun question(fact: PhoneBrowserFact): Question? {
        if (!fact.held) return null
        fact.ask?.let {
            val passkey = it.kind == "passkey"
            return Question(it.id, ask(it), allows = !passkey, declines = !(passkey && it.allowed))
        }
        val reach = fact.reach?.takeIf { it.site == fact.site && !it.allowed } ?: return null
        return Question(reach.id, reach(reach), allows = true, declines = true)
    }

    /** The line for a card whose browser is no longer the task's (the desktop's `attachmentStanding`). */
    fun stale(fact: PhoneBrowserFact?, from: PhoneBrowserFact.Handle?): String? {
        val handle = fact?.handle
        if (from == null || handle == null) return null
        if (handle.session != from.session) return PhoneMessages.cardBrowserStaleRestarted()
        return if (handle.generation == from.generation) null else PhoneMessages.cardBrowserStaleReplaced()
    }

    fun ask(ask: PhoneBrowserFact.Ask): String = when (ask.kind) {
        "camera" -> PhoneMessages.cardBrowserAskCamera(site = ask.site)
        "microphone" -> PhoneMessages.cardBrowserAskMicrophone(site = ask.site)
        "camera-microphone" -> PhoneMessages.cardBrowserAskCameraMicrophone(site = ask.site)
        "notifications" -> PhoneMessages.cardBrowserAskNotifications(site = ask.site)
        "clipboard" -> PhoneMessages.cardBrowserAskClipboard(site = ask.site)
        else -> if (ask.allowed) PhoneMessages.cardBrowserAskPasskeyShown(site = ask.site) else PhoneMessages.cardBrowserAskPasskey(site = ask.site)
    }

    fun reach(reach: PhoneBrowserFact.Reach): String {
        reach.app?.let { return PhoneMessages.cardBrowserReachApp(app = it, site = reach.site) }
        val port = reach.port ?: ""
        return if (reach.allowed) PhoneMessages.cardBrowserReachAllowed(port = port, site = reach.site)
        else PhoneMessages.cardBrowserReachPort(port = port, site = reach.site)
    }

    /** The stopped view's sentence and the line under it. */
    fun stopped(fact: PhoneBrowserFact): Pair<String, String> {
        val kept = PhoneMessages.cardBrowserStoppedKept()
        if (fact.value["quit"].flag) return PhoneMessages.cardBrowserQuitLead() to kept
        return when (fact.stopped) {
            "captain" -> PhoneMessages.cardBrowserStoppedCaptain() to kept
            "crewmate" -> PhoneMessages.cardBrowserStoppedCrewmate() to kept
            "idle" -> PhoneMessages.cardBrowserStoppedIdle() to kept
            "task-closed" -> PhoneMessages.cardBrowserStoppedTaskClosed() to PhoneMessages.cardBrowserStoppedTaskClosedDetail()
            else -> PhoneMessages.cardBrowserStoppedGone() to kept
        }
    }
}

/** The page's focused editable field: its kind picks the keyboard, its box keeps it in sight. */
data class PhoneBrowserField(val kind: String, val box: Box?) {
    data class Box(val x: Double, val y: Double, val width: Double, val height: Double)
}

/** One picture of the page, kept in memory alone and only until the next one. */
class PhoneBrowserPicture(
    val taskId: String,
    val jpeg: ByteArray,
    /** The page's own points, whatever the picture's pixels are. */
    val width: Double,
    val height: Double,
    val focus: Focus,
    val sharp: Boolean,
) {
    /** What a picture says of the page's focus: the page did not answer in time, no field, or a field. */
    sealed interface Focus {
        data object Unknown : Focus
        data object None : Focus
        data class On(val field: PhoneBrowserField) : Focus
    }

    companion object {
        /** Reads a frame's payload, or null for a shape this phone does not know. Called off the main thread. */
        internal fun read(payload: JsonElement?): PhoneBrowserPicture? {
            val id = payload["taskId"].text ?: return null
            val jpeg = try { Base64.getDecoder().decode(payload["data"].text ?: return null) } catch (_: IllegalArgumentException) { return null }
            val width = payload["width"].numeric?.takeIf { it > 0 } ?: return null
            val height = payload["height"].numeric?.takeIf { it > 0 } ?: return null
            val field = payload["field"]
            val kind = field["kind"].text
            val focus = when {
                kind != null -> Focus.On(PhoneBrowserField(kind, box(field["box"])))
                // A picture that names no field says so; one that leaves it out had no answer from the page.
                field is JsonNull -> Focus.None
                else -> Focus.Unknown
            }
            return PhoneBrowserPicture(id, jpeg, width, height, focus, payload["sharp"].flag)
        }

        private fun box(value: JsonElement?): PhoneBrowserField.Box? = PhoneBrowserField.Box(
            value["x"].numeric ?: return null, value["y"].numeric ?: return null,
            value["width"].numeric ?: return null, value["height"].numeric ?: return null,
        )
    }
}

/** A place on the page, in the page's own points. */
data class PhoneBrowserPoint(val x: Double, val y: Double)

/**
 * Where the page's picture sits in its room, and which point of the page a touch is on. The page keeps its own size; a
 * pinch zooms the picture alone. The room may be in any unit, such as the screen's pixels. The iPhone's twin is
 * `PhoneBrowserGlass`.
 */
class PhoneBrowserGlass(pageWidth: Double, pageHeight: Double, roomWidth: Double, roomHeight: Double) {
    var pageWidth = max(1.0, pageWidth); private set
    var pageHeight = max(1.0, pageHeight); private set
    var roomWidth = max(1.0, roomWidth); private set
    var roomHeight = max(1.0, roomHeight); private set
    /** 1 fits the whole page in the room. */
    var zoom = 1.0; private set
    /** The picture's top left corner in the room. */
    var x = 0.0; private set
    var y = 0.0; private set
    /** How much of the room's foot the keyboard covers. */
    var covered = 0.0; private set

    init { settle() }

    val scale: Double get() = min(roomWidth / pageWidth, roomHeight / pageHeight) * zoom
    val width: Double get() = pageWidth * scale
    val height: Double get() = pageHeight * scale

    /** The page's point under a touch, or null off the page's picture. */
    fun point(touchX: Double, touchY: Double): PhoneBrowserPoint? {
        val px = (touchX - x) / scale
        val py = (touchY - y) / scale
        return if (px >= 0 && py >= 0 && px <= pageWidth && py <= pageHeight) PhoneBrowserPoint(px, py) else null
    }

    /** A page or a room of another size keeps the zoom and puts the picture back in sight. */
    fun resize(pageWidth: Double, pageHeight: Double, roomWidth: Double, roomHeight: Double) {
        this.pageWidth = max(1.0, pageWidth); this.pageHeight = max(1.0, pageHeight)
        this.roomWidth = max(1.0, roomWidth); this.roomHeight = max(1.0, roomHeight)
        covered = min(covered, this.roomHeight)
        settle()
    }

    /** Zooms by [factor] around a point of the room, which stays on the same point of the page while the page's edges allow. */
    fun zoom(factor: Double, aroundX: Double, aroundY: Double) {
        if (!factor.isFinite() || factor <= 0) return
        val px = (aroundX - x) / scale
        val py = (aroundY - y) / scale
        zoom = min(LONGEST_ZOOM, max(1.0, zoom * factor))
        x = aroundX - px * scale; y = aroundY - py * scale
        settle()
    }

    /** Moves a zoomed picture as far as its edges allow. */
    fun pan(dx: Double, dy: Double) { x += dx; y += dy; settle() }

    fun fit() { zoom = 1.0; settle() }

    /**
     * The keyboard covers the room's foot: the page keeps its size and the picture moves so the focused field stays above
     * it, [margin] clear of it. With no box the picture stays where it is.
     */
    fun show(box: PhoneBrowserField.Box?, covered: Double, margin: Double = 12.0) {
        this.covered = max(0.0, min(covered, roomHeight))
        settle()
        if (this.covered <= 0 || box == null) return
        val free = roomHeight - this.covered
        val clear = min(margin, free / 4)
        val top = y + box.y * scale
        val bottom = top + box.height * scale
        // A field taller than what is left shows its top, where its first line is.
        if (bottom - top > free - 2 * clear || top < clear) y += clear - top
        else if (bottom > free - clear) y -= bottom - (free - clear)
        settle()
        if (width <= roomWidth) return
        val left = x + box.x * scale
        val right = left + min(box.width * scale, roomWidth - 2 * clear)
        if (left < clear) x += clear - left else if (right > roomWidth - clear) x -= right - (roomWidth - clear)
        settle()
    }

    /**
     * A picture smaller than its room sits in its middle; a larger one never leaves the room empty at an edge, but for the
     * keyboard's part of the foot.
     */
    private fun settle() {
        val free = roomHeight - covered
        x = if (width <= roomWidth) (roomWidth - width) / 2 else min(0.0, max(roomWidth - width, x))
        y = if (height <= free) (free - height) / 2 else min(max(0.0, (roomHeight - height) / 2), max(free - height, y))
    }

    companion object {
        const val LONGEST_ZOOM = 5.0
    }
}

/** What the phone sends the page, as the desktop's view does (`taskBrowserInputSchema`). */
object PhoneBrowserInput {
    const val ALT = 1
    const val CONTROL = 2
    const val META = 4
    const val SHIFT = 8

    private fun pointer(type: String, point: PhoneBrowserPoint, clicks: Int): JsonObject = PhoneJson.obj(
        "kind" to JsonPrimitive("pointer"), "type" to JsonPrimitive(type), "x" to JsonPrimitive(point.x), "y" to JsonPrimitive(point.y),
        "button" to JsonPrimitive(if (type == "move") "none" else "left"), "clickCount" to JsonPrimitive(clicks), "modifiers" to JsonPrimitive(0),
    )

    /** A tap: the pointer comes, presses and lets go, so a page that reads the hover first sees one. */
    fun tap(point: PhoneBrowserPoint, clicks: Int = 1): List<JsonObject> {
        val count = clicks.coerceIn(1, 3)
        return listOf(pointer("move", point, 0), pointer("down", point, count), pointer("up", point, count))
    }

    fun wheel(point: PhoneBrowserPoint, x: Double, y: Double): JsonObject = PhoneJson.obj(
        "kind" to JsonPrimitive("wheel"), "x" to JsonPrimitive(point.x), "y" to JsonPrimitive(point.y),
        "deltaX" to JsonPrimitive(x.coerceIn(-10_000.0, 10_000.0)), "deltaY" to JsonPrimitive(y.coerceIn(-10_000.0, 10_000.0)),
        "modifiers" to JsonPrimitive(0),
    )

    /** A key the person pressed, down and up. */
    fun key(
        key: String, code: String, keyCode: Int, text: String? = null, modifiers: Int = 0, command: String? = null, clipboard: String? = null,
    ): List<JsonObject> {
        val pressed = arrayOf(
            "kind" to JsonPrimitive("key"), "key" to JsonPrimitive(key.take(32)), "code" to JsonPrimitive(code.take(32)),
            "keyCode" to JsonPrimitive(keyCode.coerceIn(0, 255)), "modifiers" to JsonPrimitive(modifiers),
        )
        return listOf(
            PhoneJson.obj(*pressed, "type" to JsonPrimitive("down"), "text" to text?.let(::JsonPrimitive),
                "command" to command?.let(::JsonPrimitive), "clipboard" to clipboard?.let(::JsonPrimitive)),
            PhoneJson.obj(*pressed, "type" to JsonPrimitive("up")),
        )
    }

    /** The keys that type no words, by the name a page knows them under. */
    private val NAMED = mapOf(
        "Backspace" to 8, "Tab" to 9, "Enter" to 13, "Escape" to 27, "PageUp" to 33, "PageDown" to 34, "End" to 35, "Home" to 36,
        "ArrowLeft" to 37, "ArrowUp" to 38, "ArrowRight" to 39, "ArrowDown" to 40, "Delete" to 46,
    )

    fun press(name: String, modifiers: Int = 0): List<JsonObject> {
        val keyCode = NAMED[name] ?: return emptyList()
        return key(name, name, keyCode, text = if (name == "Enter") "\r" else null, modifiers = modifiers)
    }

    /** The editing keys as the page gets them, whatever system its computer or this device runs. */
    fun editing(command: String): List<JsonObject> {
        val (letter, keyCode) = when (command) {
            "selectAll" -> "a" to 65
            "copy" -> "c" to 67
            "cut" -> "x" to 88
            "undo", "redo" -> "z" to 90
            else -> return emptyList()
        }
        return key(letter, "Key${letter.uppercase()}", keyCode, modifiers = if (command == "redo") META or SHIFT else META, command = command)
    }

    /**
     * Words the phone's keyboard, its password manager or its clipboard gave, whole, as the desktop's paste carries them,
     * so a password's every character reaches the page.
     */
    fun words(text: String): List<JsonObject> =
        if (text.isEmpty() || text.length > PhoneContract.browserPasteMax) emptyList()
        else key("v", "KeyV", 86, modifiers = META, command = "paste", clipboard = text)

    /** A line's end typed alone is the Return key instead, so a form goes as it does on a keyboard. */
    fun typed(text: String): List<JsonObject> = when (text) {
        "\n" -> press("Enter")
        "\t" -> press("Tab")
        else -> words(text)
    }

    fun go(way: String): JsonObject = PhoneJson.obj("kind" to JsonPrimitive("go"), "go" to JsonPrimitive(way))
    fun page(number: Int): JsonObject = PhoneJson.obj("kind" to JsonPrimitive("page"), "page" to JsonPrimitive(number))
    fun open(address: String): JsonObject = PhoneJson.obj("kind" to JsonPrimitive("open"), "url" to JsonPrimitive(address))
    fun overHttp(address: String): JsonObject = PhoneJson.obj("kind" to JsonPrimitive("http"), "url" to JsonPrimitive(address))
    fun dialog(id: Int, accept: Boolean, text: String?): JsonObject = PhoneJson.obj(
        "kind" to JsonPrimitive("dialog"), "id" to JsonPrimitive(id), "accept" to JsonPrimitive(accept),
        "text" to text?.takeIf { accept }?.let { JsonPrimitive(it.take(PhoneContract.browserDialogTextMax)) },
    )
}
