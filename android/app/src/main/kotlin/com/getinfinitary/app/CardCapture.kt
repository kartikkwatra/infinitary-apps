package com.getinfinitary.app

import android.Manifest
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.media.AudioManager
import android.os.SystemClock
import android.os.UserManager
import android.view.WindowManager
import android.view.inspector.WindowInspector
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.getinfinitary.kit.PhoneCall
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.flag
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.numeric
import com.getinfinitary.kit.text
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * One card body's camera and microphone on this device (docs/live-prototype-security.md, "Camera and microphone"), the
 * iPhone's `CardCapture` on Android. The card's page keeps the desk the Mac keeps (`ios/Infinitary/CardRuntime/cardCapture.ts`)
 * and opens the devices; this holds what it says for the row to draw, asks the system, lets WebView open them only while a
 * capture runs, and alone knows a press. Main thread only.
 */
class CardCapture(private val card: String, private val body: CardBody) {
    data class Kinds(val camera: Boolean = false, val microphone: Boolean = false)
    data class Choice(val id: String, val label: String)
    enum class Microphone { On, Offered, Call, Dictation }
    data class On(
        val kinds: Kinds,
        val opening: Boolean,
        /** When the devices came on, on `SystemClock.elapsedRealtime`. */
        val since: Long?,
        val microphone: Microphone,
        val cameras: List<Choice>,
        val microphones: List<Choice>,
        val camera: String,
        val hears: String,
    ) {
        /** The devices open now: a microphone a call took is not. */
        val open: Kinds get() = Kinds(kinds.camera, kinds.microphone && microphone == Microphone.On)
    }
    enum class Shut { Off, Managed }

    var asking by mutableStateOf<Kinds?>(null)
        private set
    var on by mutableStateOf<On?>(null)
        private set
    var shut by mutableStateOf<Shut?>(null)
        private set
    /** How loud the microphone is, 0 to 1, read by the drawn bars on each frame and never observed. */
    var level = 0.0
        private set
    /** The row shows on the card's face; the workspace's chip stands in while it does not. */
    var rowSeen by mutableStateOf(false)
    val shows: Boolean get() = asking != null || on != null || shut != null
    /** A card's sends wait for a press once any page of it had a capture. */
    val used: Boolean get() = card in PhoneCaptures.used

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var gone = false
    /** The card is the shown one and open, as its page says. */
    private var paneFront = false
    private var front = false
    /** WebView's permission ask is granted only while this stands: from the page's `capture-begin` to its end. */
    private var allowed: Pair<Int, Kinds>? = null
    private var begun = 0
    private var pressedAt: Long? = null
    private var looking: Job? = null

    // The page

    /** The page is about to draw the body: it hears how things stand before the body's code can ask. */
    fun pageLoaded() {
        PhoneCaptures.joined(this)
        tell("awake", "awake" to JsonPrimitive(PhoneCaptures.awake))
        tell("call", "on" to JsonPrimitive(PhoneCaptures.calling))
        tell("front", "front" to JsonPrimitive(front))
    }

    /** The body closed, and its page with every device it had open. */
    fun gone() {
        if (gone) return
        gone = true
        scope.cancel()
        looking = null; allowed = null; pressedAt = null; level = 0.0
        asking = null; on = null; shut = null
        PhoneCaptures.left(this)
    }

    /** Gives the page an order and completes once the page has carried it out. */
    private fun tell(order: String, vararg fields: Pair<String, JsonElement>): CompletableDeferred<Unit> {
        val done = CompletableDeferred<Unit>()
        if (gone) return done.also { it.complete(Unit) }
        val words = PhoneJson.write(PhoneJson.obj("do" to JsonPrimitive(order), *fields))
        body.evaluateJavascript("void window.phoneCard?.capture($words)") { done.complete(Unit) }
        return done
    }

    /**
     * An order that ends the devices. A body whose script loops keeps its page from hearing it, since both run on one
     * thread, so a page that does not answer in time goes whole and its devices with it.
     */
    private suspend fun ends(order: String, vararg fields: Pair<String, JsonElement>) {
        allowed = null
        val held = on != null
        val done = tell(order, *fields)
        if (!held || gone) return
        if (withTimeoutOrNull(ENDS_MS) { done.await() } == null && !gone) body.cut()
    }

    // The person's presses on the row and the chip

    fun allow() { pressedAt = null; tell("allow") }
    fun notNow() { tell("not-now") }
    fun turnOnMicrophone() { tell("microphone") }
    fun pick(kind: String, id: String) { tell("pick", "kind" to JsonPrimitive(kind), "id" to JsonPrimitive(id)) }
    fun stop() { scope.launch { ends("stop") } }

    // What turns it off

    fun pane(front: Boolean) { paneFront = front; look() }

    /**
     * Whether the card is in front with nothing over it. A sheet or a full screen over the card has no word of its own to
     * the card under it, so this is read again while the card asks or captures, and until what covers it goes.
     */
    fun look() {
        val now = !gone && paneFront && body.isAttachedToWindow && !PhoneCaptures.covered && !underSheet()
        val changed = now != front
        front = now
        keepLooking()
        if (!changed) return
        scope.launch { if (now) tell("front", "front" to JsonPrimitive(true)) else ends("front", "front" to JsonPrimitive(false)) }
    }

    /** A dialog's window as large as the card's own is a sheet or a full screen; a question or a small menu leaves the card in sight. */
    private fun underSheet(): Boolean {
        val own = body.rootView
        return WindowInspector.getGlobalWindowViews().any { other ->
            other !== own && other.isShown && (other.layoutParams as? WindowManager.LayoutParams)?.type == WindowManager.LayoutParams.TYPE_APPLICATION &&
                other.width >= own.width && other.height >= own.height * SHEET_SHARE
        }
    }

    private fun keepLooking() {
        val needed = asking != null || on != null || (paneFront && !front && PhoneCaptures.awake)
        if (needed == (looking != null)) return
        looking?.cancel(); looking = null
        if (!needed || gone) return
        looking = scope.launch {
            while (true) {
                delay(LOOK_MS)
                look()
                if (on != null && phoneCalls()) ends("stop")
            }
        }
    }

    /**
     * A phone call rings aloud or runs. Without the phone permission Android tells an app of a call by the phone's sound
     * mode alone, and a ring on vibrate or silent leaves that at normal until the call is answered.
     */
    private fun phoneCalls(): Boolean = when (body.context.getSystemService(AudioManager::class.java)?.mode) {
        null, AudioManager.MODE_NORMAL, AudioManager.MODE_IN_COMMUNICATION -> false
        else -> true
    }

    fun awake(awake: Boolean) {
        val field = "awake" to JsonPrimitive(awake)
        scope.launch { if (awake) tell("awake", field) else ends("awake", field) }
        look()
    }

    /** A call with the first mate takes the microphone; returns once the page has let it go. */
    suspend fun call(on: Boolean) {
        val done = tell("call", "on" to JsonPrimitive(on))
        val hears = this.on?.open?.microphone == true
        if (on && hears && withTimeoutOrNull(ENDS_MS) { done.await() } == null && !gone) body.cut()
    }

    // What the page asks

    /** Answers the card page's own messages; false for one it has no word for. */
    suspend fun answer(type: String, payload: JsonElement?): JsonElement = when (type) {
        "capture-begin" -> begin(kinds(payload))
        "capture-end" -> { if (allowed?.first?.toDouble() == payload["id"].numeric) allowed = null; YES }
        "capture-view" -> { drawn(payload["view"]); YES }
        "capture-level" -> { level = (payload["level"].numeric ?: 0.0).coerceIn(0.0, 1.0); YES }
        "press" -> JsonPrimitive(press(payload["take"].flag))
        "capture-sound" -> { soundMayStart(on != null && !payload["started"].flag); YES }
        else -> JsonPrimitive(false)
    }

    private suspend fun begin(kinds: Kinds): JsonElement {
        fun no(why: String) = PhoneJson.obj("ok" to JsonPrimitive(false), "why" to JsonPrimitive(why))
        if (!front || !PhoneCaptures.awake) return no("locked")
        val context = body.context
        if (managed(context, kinds)) return no("managed")
        val wanted = listOfNotNull(Manifest.permission.CAMERA.takeIf { kinds.camera }, Manifest.permission.RECORD_AUDIO.takeIf { kinds.microphone })
            .filter { ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED }
        if (wanted.isNotEmpty() && PhoneCaptures.permits?.invoke(wanted) != true) return no("off")
        look()
        // The system's question may have stood while the person left the card or the app.
        if (!front || !PhoneCaptures.awake) return no("locked")
        begun += 1
        allowed = begun to kinds
        PhoneCaptures.used += card
        return PhoneJson.obj("ok" to JsonPrimitive(true), "id" to JsonPrimitive(begun))
    }

    /** The device's owner, such as a workplace, keeps the camera or microphone off for every app. */
    private fun managed(context: Context, kinds: Kinds): Boolean =
        kinds.camera && context.getSystemService(DevicePolicyManager::class.java)?.getCameraDisabled(null) == true ||
            kinds.microphone && context.getSystemService(UserManager::class.java)?.hasUserRestriction(UserManager.DISALLOW_UNMUTE_MICROPHONE) == true

    /** What WebView may open for this ask: only for the app's own card page, never its frame, and only during a capture the person allowed. */
    fun grants(request: PermissionRequest): Array<String>? {
        val kinds = allowed?.second ?: return null
        if (!front || !PhoneCaptures.awake || request.origin.toString().trimEnd('/') != CardBody.ORIGIN) return null
        val may = setOfNotNull(
            PermissionRequest.RESOURCE_VIDEO_CAPTURE.takeIf { kinds.camera }, PermissionRequest.RESOURCE_AUDIO_CAPTURE.takeIf { kinds.microphone },
        )
        return request.resources.takeIf { asked -> asked.isNotEmpty() && asked.all { it in may } }
    }

    private fun kinds(value: JsonElement?) = Kinds(value["camera"].flag, value["microphone"].flag)

    private fun drawn(view: JsonElement?) {
        fun choices(value: JsonElement?) = value.list.mapNotNull { one -> one["id"].text?.let { Choice(it, one["label"].text ?: "") } }
        val asks = view["asking"]
        val runs = view["on"]
        asking = if (asks["cardId"].text == null) null else kinds(asks)
        on = if (runs["cardId"].text == null) null else On(
            kinds(runs), opening = runs["opening"].flag, since = runs["elapsed"].numeric?.let { SystemClock.elapsedRealtime() - it.toLong() },
            microphone = when (runs["microphoneState"].text) {
                "offered" -> Microphone.Offered; "call" -> Microphone.Call; "dictation" -> Microphone.Dictation; else -> Microphone.On
            },
            cameras = choices(runs["choices"]["camera"]), microphones = choices(runs["choices"]["microphone"]),
            camera = runs["picked"]["camera"].text ?: "", hears = runs["picked"]["microphone"].text ?: "",
        )
        shut = when (view["shut"]["why"].text) { "off" -> Shut.Off; "managed" -> Shut.Managed; else -> null }
        if (on?.open?.microphone != true) level = 0.0
        if (on == null) soundMayStart(false)
        keepLooking()
        PhoneCaptures.changed(this)
    }

    /**
     * As in a browser, a page that holds a device starts its sound with no press of its own. The rule is lifted only while
     * the sound starts: with it gone, Chromium holds a muted video the card made before, such as the camera's own preview.
     */
    private fun soundMayStart(may: Boolean) {
        if (body.settings.mediaPlaybackRequiresUserGesture == may) body.settings.mediaPlaybackRequiresUserGesture = !may
    }

    // A press in the body

    /** The person's own finger, key or TalkBack click on the body, none of which its page can make. */
    fun pressed() { pressedAt = SystemClock.uptimeMillis() }

    private fun press(take: Boolean): Boolean {
        val pressed = pressedAt?.let { SystemClock.uptimeMillis() - it < PRESS_STANDS_MS } == true
        if (take) pressedAt = null
        return pressed
    }

    private companion object {
        val YES = JsonPrimitive(true)
        const val LOOK_MS = 250L
        const val ENDS_MS = 2_000L
        /** How long a press answers for what the body sends after it, as a browser's own user activation does. */
        const val PRESS_STANDS_MS = 5_000L
        /** A sheet's window may stop short of the system bars. */
        const val SHEET_SHARE = 0.8f
    }
}

/** Every card body's camera and microphone in the app: which one is on, for the chip, and what turns them all off. */
object PhoneCaptures {
    /** The card with a device on, or waiting for its microphone back. */
    var running by mutableStateOf<CardCapture?>(null)
        private set
    /** Asks the system for these permissions, true once it has them all; the workspace's window asks. */
    internal var permits: (suspend (List<String>) -> Boolean)? = null
    /** The workspace draws something of its own over Home's cards. */
    var covered = false
        set(value) { if (field != value) { field = value; bodies.toList().forEach { it.look() } } }
    var awake = true
        private set
    var calling = false
        private set
    internal val used = mutableSetOf<String>()
    private val bodies = mutableSetOf<CardCapture>()
    // A call outlives the window that dialed it, as when a new language makes the window again.
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    internal fun joined(capture: CardCapture) { bodies += capture }
    internal fun left(capture: CardCapture) {
        bodies -= capture
        if (running === capture) running = null
    }
    internal fun changed(capture: CardCapture) {
        if (capture.on != null) running = capture else if (running === capture) running = null
    }

    internal fun woke(awake: Boolean) {
        if (awake == this.awake) return
        this.awake = awake
        bodies.toList().forEach { it.awake(awake) }
    }

    /** One owner at a time: a card's microphone is off before the call's opens, and offered again once the call ends. */
    fun dial(call: PhoneCall, start: () -> Unit) {
        if (calling) return
        calling = true
        scope.launch {
            try {
                bodies.toList().forEach { it.call(true) }
                start()
                call.shown.first { !it.on }
            } finally {
                calling = false
                bodies.toList().forEach { it.call(false) }
            }
        }
    }
}

/** What the workspace's window gives every card's capture: the system's question, and whether the app is on screen. */
@Composable
internal fun PhoneCapturesInWorkspace(covered: Boolean) {
    var asked by remember { mutableStateOf<CompletableDeferred<Boolean>?>(null) }
    val asks = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { answers ->
        asked?.complete(answers.isNotEmpty() && answers.values.all { it })
    }
    DisposableEffect(Unit) {
        val permits: suspend (List<String>) -> Boolean = { wanted ->
            asked?.complete(false)
            CompletableDeferred<Boolean>().also { asked = it; asks.launch(wanted.toTypedArray()) }.await()
        }
        PhoneCaptures.permits = permits
        onDispose {
            if (PhoneCaptures.permits === permits) PhoneCaptures.permits = null
            asked?.complete(false)
        }
    }
    // Leaving the app and locking the phone both stop the window; the system's own question only pauses it.
    LifecycleEventEffect(Lifecycle.Event.ON_START) { PhoneCaptures.woke(true) }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { PhoneCaptures.woke(false) }
    DisposableEffect(covered) { PhoneCaptures.covered = covered; onDispose { PhoneCaptures.covered = false } }
}

/** A card page's own window onto the app: it grants a device only through [CardCapture.grants], and shows no dialog of a page's making. */
internal class CardChrome(private val capture: () -> CardCapture?) : WebChromeClient() {
    override fun onPermissionRequest(request: PermissionRequest) {
        val granted = capture()?.grants(request)
        if (granted != null) request.grant(granted) else request.deny()
    }
    // WebView draws a gray play mark in a video with no picture yet, such as one a camera is about to fill. No other browser does.
    override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
    // A WebView with no such client draws no dialogs; one whose client leaves these out does.
    override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult) = refuse(result)
    override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult) = refuse(result)
    override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult) = refuse(result)
    override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult): Boolean { result.confirm(); return true }
    private fun refuse(result: JsResult): Boolean { result.cancel(); return true }
}
