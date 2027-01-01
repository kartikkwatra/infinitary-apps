package com.getinfinitary.app

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.LifecycleStartEffect
import com.getinfinitary.kit.PhoneBrowserFact
import com.getinfinitary.kit.PhoneBrowserGate
import com.getinfinitary.kit.PhoneBrowserInput
import com.getinfinitary.kit.PhoneBrowserPage
import com.getinfinitary.kit.PhoneBrowserWords
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneCardPlace
import com.getinfinitary.kit.PhoneCardRequest
import com.getinfinitary.kit.PhoneError
import com.getinfinitary.kit.PhoneIntent
import com.getinfinitary.kit.PhoneIntentLedger
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneLimits
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSwipeDecision
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.WeakHashMap

/** A task's browser to show over the app: from a request card's press, a card's browser strip or the task's record. */
data class PhoneBrowserOpening(
    val task: String,
    /** The card it was opened from, whose steps and reply sit under the page. */
    val card: String? = null,
    /** The browser that card names, which may no longer be the task's. */
    val from: PhoneBrowserFact.Handle? = null,
) {
    companion object {
        fun of(task: String, card: PhoneCard) = PhoneBrowserOpening(task, card.id, PhoneBrowserFact.Handle.of(card.value["attachment"]))

        val Saved: Saver<PhoneBrowserOpening?, Any> = Saver(
            save = { opening -> opening?.let { arrayListOf(it.task, it.card, it.from?.session, it.from?.generation) } },
            restore = { saved ->
                val (task, card, session, generation) = saved as List<*>
                PhoneBrowserOpening(task as String, card as String?, (session as String?)?.let { PhoneBrowserFact.Handle(it, generation as Int) })
            },
        )
    }
}

/** A fingerprint, a face or the screen lock, asked afresh each time: no earlier answer is reused. */
internal fun browserGate(context: Context): PhoneBrowserGate {
    val app = context.applicationContext
    return PhoneBrowserGate {
        if (app.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return@PhoneBrowserGate PhoneBrowserGate.Answer.NoLock
        val yes = (app as? PhoneApp)?.approvalPrompt?.confirm(PhoneMessages.phoneApprovalPromptTitle(), PhoneMessages.phoneBrowserConfirm(), anyStrength = true)
        if (yes == true) PhoneBrowserGate.Answer.Yes else PhoneBrowserGate.Answer.No
    }
}

/**
 * A press made by a card's body itself. One that opens the task's browser takes control as the card's own button does, so
 * it passes the same check; the rest go as they are.
 */
internal suspend fun pressFromBody(
    session: PhoneSession, card: PhoneCard, id: String, args: List<JsonElement>, context: Context, open: (PhoneBrowserOpening) -> Unit,
): JsonElement {
    if (card.actions.none { it["id"].text == id && PhoneSwipeDecision.opensBrowser(it) }) {
        return session.change(PhoneIntent.Kind.Choose(card.id, card.lifecycleId, card.offerId), PhoneCardRequest.`act`, args)
    }
    if (!session.homePacesBrowsers.value) throw PhoneError.Refused(PhoneMessages.phoneBrowserUpdateThere(computer = session.mac.value.name))
    session.pressOpenBrowser(args, browserGate(context))?.let { open(PhoneBrowserOpening.of(it, card)) }
    return PhoneJson.obj("ok" to JsonPrimitive(true))
}

/**
 * Reads and shows a task's browser while a view of it is in front: `viewer` names the view, since the record's tab and
 * the full screen share one page. It listens to the lifecycle itself, since nothing recomposes once the app has left the
 * front. The person's control stays while the app is away.
 */
@Composable
private fun WatchBrowser(page: PhoneBrowserPage, session: PhoneSession, viewer: String, active: Boolean = true) {
    val inReach = session.reach.collectAsState().value == PhoneReach.InReach
    LifecycleStartEffect(page, active, inReach) {
        val watch = if (active && inReach) session.launch {
            page.show(viewer)
            follow(1_000) { page.refresh() }
        } else null
        onStopOrDispose {
            if (watch != null) {
                watch.cancel()
                session.launch { page.hide(viewer) }
            }
        }
    }
}

private val pagesShown = WeakHashMap<Activity, Int>()

/**
 * Android photographs the app for its app switcher as it leaves the front; while a page shows, that picture holds
 * nothing. Before Android 13 only a secure window does that, which also keeps the page out of screenshots.
 */
@Composable
private fun KeepOutOfAppSwitcher() {
    val context = LocalContext.current
    DisposableEffect(context) {
        val activity = generateSequence(context) { (it as? ContextWrapper)?.baseContext }.filterIsInstance<Activity>().firstOrNull()
        activity?.let { pageShows(it, 1) }
        onDispose { activity?.let { pageShows(it, -1) } }
    }
}

private fun pageShows(activity: Activity, by: Int) {
    val before = pagesShown[activity] ?: 0
    val now = before + by
    pagesShown[activity] = now
    if ((before > 0) == (now > 0)) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) activity.setRecentsScreenshotEnabled(now == 0)
    else if (now > 0) activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
}

/**
 * A task's browser over the whole screen (docs/android/task-browser.md): who drives it, its page, and while the
 * person holds it their touches, keys and answers.
 */
@Composable
internal fun PhoneBrowserScreen(opening: PhoneBrowserOpening, session: PhoneSession, onClose: () -> Unit) {
    val context = LocalContext.current
    val dark = LocalDark.current
    val page = remember(session, opening.task) { session.browserPage(opening.task, browserGate(context)) }
    val state by page.state.collectAsState()
    val cards by session.cards.collectAsState()
    val card = opening.card?.let { id -> cards.firstOrNull { it.id == id } }
    var keyboard by remember(page) { mutableStateOf(false) }
    var zoomed by remember(page) { mutableStateOf(false) }
    var typing by remember(page) { mutableStateOf(false) }
    var returning by remember(page) { mutableStateOf(false) }
    var asking by remember(page) { mutableStateOf(false) }

    WatchBrowser(page, session, viewer = "screen")
    KeepOutOfAppSwitcher()
    DisposableEffect(page) {
        val app = context.applicationContext
        page.onCopied = { keepWords(app, it) }
        onDispose { page.onCopied = null }
    }
    LaunchedEffect(state.held) { if (!state.held) { keyboard = false; typing = false; returning = false } }

    fun move(input: JsonObject) { session.launch { page.move(input) } }
    fun giveBack() {
        val id = card?.id
        val words = id?.let { session.drafts.words.value[it] }.orEmpty().trim()
        session.launch {
            if (!page.returnControl(words)) return@launch
            returning = false
            if (id == null) return@launch
            if (words.isNotEmpty()) drafts.type(id, "")
            // A request's card goes with Return control, so the app under it is what comes next.
            onClose()
        }
    }
    fun keys(event: KeyEvent): Boolean {
        // Back is taken here, since Compose spends one the page's own view leaves on moving the focus out of it.
        if (event.key == Key.Back || (event.key == Key.Escape && (typing || !state.held))) {
            if (event.type == KeyEventType.KeyUp) { if (typing) typing = false else onClose() }
            return true
        }
        if (event.type != KeyEventType.KeyDown || event.isAltPressed || !(event.isCtrlPressed || event.isMetaPressed)) return false
        when (event.key) {
            Key.W -> onClose()
            Key.L -> if (state.held) typing = true else return false
            Key.R -> if (state.held) move(PhoneBrowserInput.go("reload")) else return false
            Key.LeftBracket -> if (state.held) move(PhoneBrowserInput.go("back")) else return false
            Key.RightBracket -> if (state.held) move(PhoneBrowserInput.go("forward")) else return false
            else -> return false
        }
        return true
    }

    Dialog(
        onDismissRequest = onClose,
        properties = DialogProperties(
            usePlatformDefaultWidth = false, decorFitsSystemWindows = false,
            securePolicy = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) SecureFlagPolicy.Inherit else SecureFlagPolicy.SecureOn,
        ),
    ) {
        val palette = LocalPalette.current
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect {
            window?.let {
                WindowCompat.getInsetsController(it, it.decorView).isAppearanceLightStatusBars = !dark
                // The window hears how far the keyboard reaches only in this mode; laid out edge to edge, it does not shrink.
                @Suppress("DEPRECATION") it.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
            }
        }
        val own = remember { FocusRequester() }
        LaunchedEffect(state.held, typing) { if (!state.held) runCatching { own.requestFocus() } }
        Column(
            Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }.background(palette.background)
                // Never the keyboard's inset: the page keeps its size under it, and its picture moves instead.
                .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout))
                .onPreviewKeyEvent(::keys).focusRequester(own).focusable().testTag("browser-screen"),
        ) {
            TopRow(page, state, session, typing, zoomed, onTyping = { typing = it }, onFit = { zoomed = false }, onClose = onClose, move = ::move)
            val fact = state.fact
            if (fact != null && fact.open) {
                DriverRow(page, state, session, keyboard = if (typing) null else keyboard, onKeyboard = { keyboard = it }) {
                    if (fact.own) giveBack() else returning = true
                }
                Lines(page, fact, state, session, opening.from)
                // A hosted view draws past its own edges unless they are cut, and the picture moves up over the keyboard.
                Box(Modifier.weight(1f).fillMaxWidth().clipToBounds().background(palette.surface)) {
                    PhoneBrowserSurface(
                        page, held = state.held && fact.dialog == null && !typing && !returning && !asking, keyboard = keyboard, zoomed = zoomed,
                        modifier = Modifier.fillMaxSize(), onKeyboard = { keyboard = it }, onZoomed = { zoomed = it }, onShortcut = ::keys,
                    )
                    Loading(page, session, Modifier.align(Alignment.Center))
                    val dialog = fact.dialog
                    if (state.held && dialog != null) key(dialog.id) { PageDialog(dialog, page, session) }
                }
            } else {
                state.refusal?.let { Line(it, "browser-refusal") }
                Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
                    BrowserAbsent(page, state, session, Modifier.padding(PhoneTheme.space4))
                }
            }
            if (card != null) CardLine(card) { asking = true }
        }
    }
    if (returning) ReturnSheet(page, state, session, giveBack = ::giveBack) { returning = false }
    if (asking && card != null) BrowserCardSheet(card, session) { asking = false }
}

// MARK: The top

@Composable
private fun TopRow(
    page: PhoneBrowserPage, state: PhoneBrowserPage.State, session: PhoneSession, typing: Boolean, zoomed: Boolean,
    onTyping: (Boolean) -> Unit, onFit: () -> Unit, onClose: () -> Unit, move: (JsonObject) -> Unit,
) {
    val palette = LocalPalette.current
    val fact = state.fact
    Row(Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space2), horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clickable(role = Role.Button, onClick = onClose).testTag("browser-close"),
            contentAlignment = Alignment.Center,
        ) { Text(PhoneMessages.`phoneCommonClose`(), style = PhoneFonts.callout, color = palette.accent, modifier = Modifier.padding(horizontal = PhoneTheme.space2)) }
        if (typing) AddressField(fact?.url.orEmpty(), Modifier.weight(1f), done = { onTyping(false) }) { typed ->
            onTyping(false)
            session.launch { page.open(typed) }
        } else Row(
            Modifier.weight(1f).heightIn(min = 48.dp).clickable(enabled = state.held, role = Role.Button) { onTyping(true) }.testTag("browser-site"),
            horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically,
        ) {
            if (fact?.notSecure == true) {
                Text(PhoneMessages.`cardBrowserNotSecure`(), style = PhoneFonts.caption, color = palette.warning, modifier = Modifier.testTag("browser-not-secure"))
            }
            Text(
                fact?.site ?: PhoneMessages.`phoneCardBrowser`(), style = PhoneFonts.headline.ownDirection(), color = palette.text,
                maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false),
            )
        }
        // A stopped browser has no menu, and its place stays so the site's name keeps the middle.
        if (fact != null && fact.open) PageMenu(page, fact, state, session, zoomed, onFit, move) else Spacer(Modifier.size(48.dp))
    }
}

@Composable
private fun AddressField(url: String, modifier: Modifier, done: () -> Unit, open: (String) -> Unit) {
    var address by remember { mutableStateOf(url) }
    val focus = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    LaunchedEffect(focus) { focus.requestFocus() }
    PhoneField(
        address, { address = it }, PhoneMessages.`cardBrowserAddress`(), tag = "browser-address", singleLine = true, label = PhoneMessages.`cardBrowserAddress`(),
        keyboard = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go), onDone = { open(address) }, selected = true,
        modifier = modifier.focusRequester(focus).onFocusChanged {
            if (focused && !it.isFocused) done()
            focused = it.isFocused
        },
    )
}

@Composable
private fun PageMenu(
    page: PhoneBrowserPage, fact: PhoneBrowserFact, state: PhoneBrowserPage.State, session: PhoneSession, zoomed: Boolean, onFit: () -> Unit, move: (JsonObject) -> Unit,
) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val changesOff by session.changesOff.collectAsState()
    var open by remember { mutableStateOf(false) }
    @Composable
    fun row(words: String, color: Color = palette.text, chosen: Boolean = false, enabled: Boolean = true, press: () -> Unit) = DropdownMenuItem(
        text = { Text(words, style = PhoneFonts.callout, color = if (enabled) color else palette.secondary) },
        onClick = { open = false; press() }, enabled = enabled, modifier = Modifier.semantics { if (chosen) selected = true },
        trailingIcon = if (chosen) ({ Icon(PhoneIcons.check, contentDescription = null, tint = palette.accent, modifier = Modifier.size(18.dp)) }) else null,
    )
    Box {
        IconPress(PhoneIcons.ellipsis, PhoneMessages.`cardBrowserMore`(), "browser-menu", palette.accent) { open = true }
        DropdownMenu(open, onDismissRequest = { open = false }, containerColor = palette.panel, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
            if (state.held) {
                row(PhoneMessages.`cardBrowserBack`()) { move(PhoneBrowserInput.go("back")) }
                row(PhoneMessages.`cardBrowserForward`()) { move(PhoneBrowserInput.go("forward")) }
                row(PhoneMessages.`cardBrowserReload`()) { move(PhoneBrowserInput.go("reload")) }
                if (fact.pages.size > 1) fact.pages.forEachIndexed { at, one ->
                    row(one.title.ifEmpty { one.site }, chosen = fact.page == at + 1) { move(PhoneBrowserInput.page(at + 1)) }
                }
            }
            if (zoomed) row(PhoneMessages.`cardBrowserFit`(), press = onFit)
            row(PhoneMessages.`cardBrowserCopyAddress`()) { keepWords(context, fact.url) }
            row(PhoneMessages.`cardBrowserStop`(), color = palette.danger, enabled = changesOff == null) { session.launch { page.stop() } }
        }
    }
}

@Composable
private fun IconPress(icon: ImageVector, label: String, tag: String, tint: Color, press: () -> Unit) {
    Box(
        Modifier.size(48.dp).clickable(role = Role.Button, onClick = press).semantics { contentDescription = label }.testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp)) }
}

// MARK: Who drives, and the lines under it

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DriverRow(
    page: PhoneBrowserPage, state: PhoneBrowserPage.State, session: PhoneSession,
    /** Whether the software keyboard shows, or null while an address is typed instead. */
    keyboard: Boolean?,
    onKeyboard: (Boolean) -> Unit, giveBack: () -> Unit,
) {
    val palette = LocalPalette.current
    val tint = when (state.driver) {
        "waiting" -> palette.warning.copy(alpha = 0.14f)
        "captain" -> palette.captain.copy(alpha = 0.14f)
        else -> Color.Transparent
    }
    FlowRow(
        Modifier.fillMaxWidth().background(tint).padding(horizontal = PhoneTheme.space4),
        horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        DriverMark(state.driver, Modifier.padding(vertical = PhoneTheme.space2).padding(end = PhoneTheme.space3))
        Row(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically) {
            if (state.held && keyboard != null) {
                IconPress(
                    if (keyboard) PhoneIcons.keyboardDown else PhoneIcons.keyboard,
                    if (keyboard) PhoneMessages.`phoneAppHideKeyboard`() else PhoneMessages.`phoneBrowserShowKeyboard`(),
                    "browser-keyboard", palette.secondary,
                ) { onKeyboard(!keyboard) }
            }
            val changes = session.changesOff.collectAsState().value == null && session.reach.collectAsState().value == PhoneReach.InReach
            if (state.held) PhoneButton(
                if (state.fact?.own == true) PhoneMessages.`cardBrowserClosePage`() else PhoneMessages.`cardBrowserReturnControl`(),
                primary = true, enabled = !state.busy && changes, tag = "browser-return", onClick = giveBack,
            ) else TakeButton(state, changes) { session.launch { page.takeControl() } }
        }
    }
    HorizontalDivider(color = palette.line)
}

@Composable
private fun TakeButton(state: PhoneBrowserPage.State, changes: Boolean, take: () -> Unit) {
    // Filled only while the crewmate waits on the person, as the desktop draws it.
    PhoneButton(PhoneMessages.`cardBrowserTakeControl`(), primary = state.driver == "waiting", enabled = !state.busy && state.driver != "taking" && changes,
        tag = "browser-take", onClick = take)
}

/** Who drives the browser, in the desktop's words and colors. */
@Composable
private fun DriverMark(driver: String, modifier: Modifier = Modifier) {
    val palette = LocalPalette.current
    val dot = when (driver) {
        "crewmate", "taking" -> palette.accent
        "waiting" -> palette.warning
        "captain" -> palette.captain
        else -> palette.idle
    }
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).background(dot, CircleShape))
        Text(PhoneBrowserWords.driver(driver), style = PhoneFonts.subheadline, color = palette.text, modifier = Modifier.testTag("browser-driver"))
    }
}

@Composable
private fun Lines(page: PhoneBrowserPage, fact: PhoneBrowserFact, state: PhoneBrowserPage.State, session: PhoneSession, from: PhoneBrowserFact.Handle?) {
    val reach by session.reach.collectAsState()
    val changes = session.changesOff.collectAsState().value == null && reach == PhoneReach.InReach
    @Composable
    fun line(words: String, tag: String, http: String? = null) = Line(words, tag) {
        if (http != null) PhoneButton(PhoneMessages.`cardBrowserOpenOverHttp`(), enabled = state.held && changes, tag = "browser-http") {
            session.launch { page.open(http, http = true) }
        }
    }
    PhoneBrowserWords.stale(fact, from)?.let { line(it, "browser-stale") }
    if (reach != PhoneReach.InReach) line(PhoneMessages.`phoneBrowserOutOfReach`(`computer` = session.mac.collectAsState().value.name), "browser-reach")
    PhoneBrowserWords.notice(fact, state.driver)?.let { line(it, "browser-notice", http = fact.httpOffer) }
    state.refusal?.let { line(it, "browser-refusal", http = state.overHttp) }
    val question = PhoneBrowserWords.question(fact)
    if (question != null) Line(question.words, "browser-question") {
        val enabled = !state.busy && changes
        fun answer(words: String) { session.launch { page.answer(question.id, words) } }
        if (question.allows || question.declines) Row(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
            if (question.declines) PhoneButton(PhoneMessages.`cardBrowserNotNow`(), enabled = enabled, tag = "browser-not-now") { answer("not-now") }
            if (question.allows) PhoneButton(PhoneMessages.`cardBrowserAllowOnce`(), primary = true, enabled = enabled, tag = "browser-allow") { answer("allow") }
        }
    } else PhoneBrowserWords.told(fact)?.let { line(it, "browser-told") }
    if (fact.heldElsewhere) line(PhoneMessages.`phoneBrowserHeldElsewhere`(), "browser-elsewhere")
    if (fact.held && !fact.own) line(PhoneMessages.`cardBrowserCrewmateCannotSee`(), "browser-hidden")
}

@Composable
private fun Line(words: String, tag: String, under: @Composable ColumnScope.() -> Unit = {}) {
    Column(Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2)) {
        Text(words, style = PhoneFonts.subheadline, color = LocalPalette.current.secondary, modifier = Modifier.testTag(tag))
        under()
    }
}

// MARK: The page

/** The page's picture, which takes the person's touches and keys while [held]. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PhoneBrowserSurface(
    page: PhoneBrowserPage, held: Boolean, keyboard: Boolean, zoomed: Boolean, modifier: Modifier, onKeyboard: (Boolean) -> Unit, onZoomed: (Boolean) -> Unit,
    onShortcut: (KeyEvent) -> Boolean,
) {
    val density = LocalDensity.current
    val ime = WindowInsets.ime
    val keyboardUp = WindowInsets.isImeVisible
    val state by page.state.collectAsState()
    val site = state.fact?.site.orEmpty()
    val label = if (state.held) PhoneMessages.`cardBrowserPageYours`(`site` = site) else PhoneMessages.`cardBrowserPageWatching`(`site` = site)
    var view by remember { mutableStateOf<PhoneBrowserGlassView?>(null) }
    var asked by remember { mutableStateOf(0) }
    AndroidView(
        factory = { PhoneBrowserGlassView(it, page, takesInput = true).also { made -> view = made } },
        update = {
            it.onKeyboard = { wanted -> if (wanted) asked++; onKeyboard(wanted) }; it.onZoomed = onZoomed; it.onShortcut = { event -> onShortcut(KeyEvent(event)) }
            it.contentDescription = label
            it.take(held, keyboard)
            if (!zoomed) it.fit()
        },
        onRelease = { it.stop() },
        modifier = modifier,
    )
    LaunchedEffect(view) { snapshotFlow { ime.getBottom(density) }.collect { view?.keyboardReaches(it) } }
    KeyboardLeaves(up = keyboardUp, wanted = held && keyboard, asked = asked) { onKeyboard(false) }
}

/**
 * How long a wanted keyboard that left may take to come back. The slowest on a hosted tablet emulator took 1.8 s,
 * and one whose keyboard app had been frozen for 3 s took longer.
 */
internal const val KEYBOARD_RETURNS_MS = 2_000L

/**
 * Tells [left] once the person hid the wanted keyboard, with Back or the keyboard's own key: that hide reaches the app
 * only as the keyboard leaving. Two others read the same: the app's own hide, heard after the keyboard was asked for
 * again, and Android calling a keyboard hidden for a moment while it opens. So only one that does not come back left,
 * and [asked], which changes with every ask for the keyboard, gives it the whole wait again.
 */
@Composable
internal fun KeyboardLeaves(up: Boolean, wanted: Boolean, asked: Int, left: () -> Unit) {
    val tell by rememberUpdatedState(left)
    var wasUp by remember { mutableStateOf(false) }
    LaunchedEffect(up, wanted, asked) {
        if (up || !wanted) { wasUp = up; return@LaunchedEffect }
        if (!wasUp) return@LaunchedEffect
        delay(KEYBOARD_RETURNS_MS)
        tell()
    }
}

/** A wait shows only while a picture can come. */
@Composable
private fun Loading(page: PhoneBrowserPage, session: PhoneSession, modifier: Modifier) {
    val none by remember(page) { page.picture.map { it == null }.distinctUntilChanged() }.collectAsState(page.picture.value == null)
    if (none && session.reach.collectAsState().value == PhoneReach.InReach) Spinner(modifier)
}

@Composable
private fun Spinner(modifier: Modifier = Modifier) = CircularProgressIndicator(modifier.size(24.dp), color = LocalPalette.current.secondary, strokeWidth = 2.dp)

/** What stands in the page's place: an older computer's update words, no browser, or why it stopped and Open again. */
@Composable
private fun BrowserAbsent(page: PhoneBrowserPage, state: PhoneBrowserPage.State, session: PhoneSession, modifier: Modifier = Modifier) {
    val palette = LocalPalette.current
    val paces by session.homePacesBrowsers.collectAsState()
    val reach by session.reach.collectAsState()
    val changesOff by session.changesOff.collectAsState()
    val computer = session.mac.collectAsState().value.name
    Column(modifier.widthIn(max = 720.dp), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3)) {
        val fact = state.fact
        when {
            // Which pictures a computer paces is known only once it has answered.
            !paces && reach == PhoneReach.InReach ->
                Text(PhoneMessages.`phoneBrowserUpdateThere`(`computer` = computer), style = PhoneFonts.callout, color = palette.text, modifier = Modifier.testTag("browser-update"))
            fact != null && !fact.open -> {
                val (lead, detail) = PhoneBrowserWords.stopped(fact)
                Text(lead, style = PhoneFonts.callout, color = palette.text, modifier = Modifier.testTag("browser-stopped"))
                Text(detail, style = PhoneFonts.subheadline, color = palette.secondary)
                if (fact.opensAgain) {
                    PhoneButton(PhoneMessages.`cardBrowserOpenAgain`(), primary = true, enabled = !state.busy && changesOff == null && reach == PhoneReach.InReach, tag = "browser-open-again") {
                        session.launch { page.openAgain() }
                    }
                    Text(PhoneMessages.`cardBrowserOpenAgainCaption`(), style = PhoneFonts.caption, color = palette.secondary)
                }
            }
            state.read -> Text(PhoneMessages.`cardBrowserNone`(`place` = page.place), style = PhoneFonts.callout, color = palette.secondary, modifier = Modifier.testTag("browser-none"))
            reach == PhoneReach.InReach -> Spinner()
            else -> Text(PhoneMessages.`phoneBrowserOutOfReach`(`computer` = computer), style = PhoneFonts.callout, color = palette.secondary, modifier = Modifier.testTag("browser-reach"))
        }
    }
}

/** A key's own press: one still down from typing in the page, whose repeats or release land here, answers nothing. */
private val KeyEvent.pressedNow: Boolean get() = type == KeyEventType.KeyDown && nativeKeyEvent.repeatCount == 0

/** A page's dialog over its picture, which takes no touch while it shows. */
@Composable
private fun PageDialog(dialog: PhoneBrowserFact.Dialog, page: PhoneBrowserPage, session: PhoneSession) {
    val palette = LocalPalette.current
    val prompts = dialog.kind == "prompt"
    var text by remember { mutableStateOf(dialog.answer) }
    var answering by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(focus) { runCatching { focus.requestFocus() } }
    fun answer(accept: Boolean) {
        if (answering) return
        answering = true
        session.launch { try { page.answerDialog(dialog.id, accept, text.takeIf { prompts }) } finally { answering = false } }
    }
    Box(
        Modifier.fillMaxSize().background(palette.background.copy(alpha = 0.6f)).pointerInput(Unit) { detectTapGestures {} }.padding(PhoneTheme.space4),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier.widthIn(max = 420.dp).background(palette.panel, RoundedCornerShape(PhoneTheme.cardRadius))
                .onPreviewKeyEvent {
                    if (it.key != Key.Escape) return@onPreviewKeyEvent false
                    if (it.pressedNow) answer(dialog.kind == "alert")
                    true
                }
                .onKeyEvent { (it.key == Key.Enter && it.pressedNow).also { enter -> if (enter) answer(true) } }
                .then(if (prompts) Modifier else Modifier.focusRequester(focus).focusable())
                .padding(PhoneTheme.space4).testTag("browser-dialog"),
            verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
        ) {
            Text(PhoneMessages.`cardBrowserDialogSays`(`site` = dialog.site), style = PhoneFonts.headline, color = palette.text, modifier = Modifier.semantics { heading() })
            Text(
                dialog.message, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.secondary,
                modifier = Modifier.fillMaxWidth().heightIn(max = 220.dp).verticalScroll(rememberScrollState()).testTag("browser-dialog-message"),
            )
            if (prompts) PhoneField(
                text, { text = it }, PhoneMessages.`cardBrowserDialogAnswer`(), tag = "browser-dialog-answer", singleLine = true, label = PhoneMessages.`cardBrowserDialogAnswer`(),
                keyboard = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done), onDone = { answer(true) }, modifier = Modifier.focusRequester(focus),
            )
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                if (dialog.kind != "alert") PhoneButton(PhoneMessages.`cardBrowserDialogCancel`(), enabled = !answering, tag = "browser-dialog-cancel") { answer(false) }
                PhoneButton(PhoneMessages.`cardBrowserDialogOk`(), primary = true, enabled = !answering, tag = "browser-dialog-ok") { answer(true) }
            }
        }
    }
}

// MARK: Giving it back

/** The return question: what later tasks may do with the site's sign-in, and a page kept from the crewmate. */
@Composable
private fun ReturnSheet(page: PhoneBrowserPage, state: PhoneBrowserPage.State, session: PhoneSession, giveBack: () -> Unit, onClose: () -> Unit) {
    val palette = LocalPalette.current
    val fact = state.fact
    val changesOff by session.changesOff.collectAsState()
    val ready = !state.busy && changesOff == null
    PhoneSheet(frosted = false, onClose = onClose, tall = true, onEnter = { if (ready) giveBack() }) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(PhoneTheme.space5),
            verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4),
        ) {
            Text(PhoneMessages.`cardBrowserReturnControl`(), style = PhoneFonts.headline, color = palette.text, modifier = Modifier.semantics { heading() })
            if (fact?.kept == true) Column {
                Text(PhoneMessages.`cardBrowserRuleLegend`(`place` = page.place, `site` = fact.ruleSite), style = PhoneFonts.callout, color = palette.text,
                    modifier = Modifier.padding(bottom = 4.dp).testTag("browser-rule"))
                Rule(PhoneMessages.`cardBrowserRuleAutomatic`(), state.automatic, "browser-rule-automatic") { page.automatic(true) }
                Rule(PhoneMessages.`cardBrowserRuleAsk`(), !state.automatic, "browser-rule-ask") { page.automatic(false) }
            }
            if (fact?.canHide == true) {
                val words = PhoneMessages.`cardBrowserHidePage`()
                SwitchRow(words, words, state.hidePage, "browser-hide-page") { page.hidePage(it) }
            }
            Text(PhoneMessages.`cardBrowserReturnNotice`(), style = PhoneFonts.subheadline, color = palette.secondary)
            state.refusal?.let { Text(it, style = PhoneFonts.subheadline, color = palette.warning, modifier = Modifier.testTag("browser-return-refusal")) }
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                PhoneButton(PhoneMessages.`phoneCommonCancel`(), tag = "browser-return-cancel", onClick = onClose)
                PhoneButton(PhoneMessages.`cardBrowserReturnControl`(), primary = true, enabled = ready, tag = "browser-return-confirm", onClick = giveBack)
            }
        }
    }
}

@Composable
private fun Rule(words: String, chosen: Boolean, tag: String, pick: () -> Unit) {
    val palette = LocalPalette.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.RadioButton, onClick = pick).semantics { selected = chosen }.testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(20.dp).border(2.dp, if (chosen) palette.accent else palette.secondary, CircleShape), contentAlignment = Alignment.Center) {
            if (chosen) Box(Modifier.size(10.dp).background(palette.accent, CircleShape))
        }
        Text(words, style = PhoneFonts.callout, color = palette.text)
    }
}

// MARK: The request's card

/** The card's steps and reply behind one line under the page, as the desktop's narrow window folds them. */
@Composable
private fun CardLine(card: PhoneCard, open: () -> Unit) {
    val palette = LocalPalette.current
    HorizontalDivider(color = palette.line)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(role = Role.Button, onClick = open).padding(horizontal = PhoneTheme.space4).testTag("browser-card"),
        horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(card.title, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.text, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        RowChevron()
    }
}

/** The request card's own steps, thread and reply, over the page. */
@Composable
private fun BrowserCardSheet(card: PhoneCard, session: PhoneSession, onClose: () -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val dark = LocalDark.current
    val colorTheme = LocalColorTheme.current
    val scope = rememberCoroutineScope()
    val drafts = session.drafts
    val typed by drafts.words.collectAsState()
    val threads by session.threads.collectAsState()
    val changesOff by session.changesOff.collectAsState()
    var bodyHeight by remember(card.id) { mutableIntStateOf(48) }
    var stopped by remember(card.id) { mutableStateOf(false) }
    var read by remember(card.id) { mutableStateOf<JsonElement?>(null) }
    var sending by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    val words = typed[card.id].orEmpty()
    val ready = !sending && changesOff == null && words.isNotBlank() && words.trim().length <= PhoneLimits.reply

    LaunchedEffect(session, card.id) { session.follow { runCatching { session.readThread(card.id) } } }
    DisposableEffect(card.id) { onDispose { drafts.typing(card.id, false) } }

    fun send() {
        if (!ready) return
        val text = words.trim()
        val before = PhoneIntentLedger.captainMessages(session.threads.value[card.id])
        val answers = read["answers"].list.filter { it["name"].text != PhoneCardWords.anythingElse }
            .map { if (session.homeReadsSkips || it !is JsonObject) it else JsonObject(it - "skipped") }
        sending = true; problem = null
        drafts.type(card.id, "")
        session.launch {
            try {
                change(
                    PhoneIntent.Kind.Reply(card.id, text, before), PhoneCardRequest.`reply`,
                    listOf(JsonPrimitive(card.id), PhoneJson.obj("text" to JsonPrimitive(text), "answers" to JsonArray(answers)),
                        card.submission(read, fresh = read != null && !stopped), JsonPrimitive(false)),
                    restore = { drafts.type(card.id, text) }, taps = true,
                )
            } catch (refused: PhoneError) { problem = refused.message } finally { sending = false }
        }
    }

    PhoneSheet(frosted = false, onClose = onClose, tall = true) {
        ViewerHead(PhoneCardWords.threadCard, onClose, PhoneMessages.`phoneCommonClose`(), doneTag = "browser-card-close")
        Column(
            Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(rememberScrollState()).padding(PhoneTheme.space4),
            verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4),
        ) {
            Text(card.title, style = PhoneFonts.title.ownDirectionFromLeading(), color = palette.text, modifier = Modifier.semantics { heading() })
            if (CardBody.supported && !stopped) key(card.id, WebRenderer.generation) {
                AndroidView(
                    modifier = Modifier.fillMaxWidth().height(bodyHeight.dp),
                    factory = { viewContext ->
                        val events = object : CardBody.Events {
                            override fun drawn(height: Int) { bodyHeight = height }
                            override fun answers(reading: JsonElement) {
                                read = reading
                                reading["answers"]?.let { drafts.read(card.id, it) }
                            }
                            override fun draft(text: String) { drafts.type(card.id, text) }
                            override fun link(uri: Uri) { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri)) } }
                            override fun notice(words: String) { problem = words }
                            // The card on Home shows these at their full size.
                            override fun present(presentation: JsonElement) {}
                            override fun sound(clip: JsonElement) {}
                            override fun expand(place: PhoneCardPlace) {}
                            // The page is on screen already, so a press that opens it shows nothing new.
                            override suspend fun action(id: String, value: JsonElement): JsonElement = pressFromBody(
                                session, card, id, listOf(JsonPrimitive(card.id), JsonPrimitive(id), JsonPrimitive("frame"), value, card.submission(read)), context,
                            ) {}
                            override fun stopped() { stopped = true }
                        }
                        CardBody(viewContext, card, dark, colorTheme, drafts.fill(card.id), events, scope, CardBody.assets(viewContext, session), session).also { body ->
                            body.front = true
                            body.detach = drafts.attach(card.id) { body.fill(it) }
                        }
                    },
                    onRelease = { body -> body.detach?.invoke(); body.close() },
                )
            }
            for (message in card.messages(threads[card.id])) ThreadLine(session, message, onNote = null)
        }
        if (card.value["replies"] != JsonPrimitive(false)) Column(
            Modifier.fillMaxWidth().padding(PhoneTheme.space4), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
        ) {
            problem?.let { Text(it, style = PhoneFonts.caption, color = palette.warning) }
            Row(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.Bottom) {
                PhoneField(
                    words, { drafts.type(card.id, it) }, PhoneCardWords.replyHint, tag = "browser-card-reply", enabled = changesOff == null,
                    modifier = Modifier.weight(1f).heightIn(max = 160.dp).onFocusChanged { drafts.typing(card.id, it.isFocused) }.onPreviewKeyEvent {
                        val sends = it.key == Key.Enter && (it.isCtrlPressed || it.isMetaPressed)
                        if (sends && it.type == KeyEventType.KeyDown) send()
                        sends
                    },
                )
                PhoneButton(PhoneMessages.`phoneCommonSend`(), primary = true, enabled = ready, tag = "browser-card-send") { send() }
            }
        }
    }
}

// MARK: The record's tab

/** The record's Browser tab: the page as it is now and who drives it. The full screen takes the touches. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PhoneBrowserTab(session: PhoneSession, task: String, covered: Boolean, open: () -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val page = remember(session, task) { session.browserPage(task, browserGate(context)) }
    val state by page.state.collectAsState()
    // The full screen over the record watches instead.
    WatchBrowser(page, session, viewer = "tab", active = !covered)
    KeepOutOfAppSwitcher()
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3)) {
        val fact = state.fact
        val quiet: TextStyle = PhoneFonts.subheadline
        if (fact != null && fact.open) {
            Text(fact.site, style = PhoneFonts.headline.ownDirectionFromLeading(), color = palette.text, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            val changes = session.changesOff.collectAsState().value == null && session.reach.collectAsState().value == PhoneReach.InReach
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
                DriverMark(state.driver, Modifier.padding(end = PhoneTheme.space3))
                if (state.held) PhoneButton(PhoneMessages.`phoneCardOpenBrowser`(), primary = true, tag = "browser-tab-open", onClick = open)
                // The page opens over the record as soon as it is the person's.
                else TakeButton(state, changes) { session.launch { page.takeControl(); if (page.held) open() } }
            }
            PhoneBrowserWords.notice(fact, state.driver)?.let { Text(it, style = quiet, color = palette.secondary) }
            if (fact.heldElsewhere) Text(PhoneMessages.`phoneBrowserHeldElsewhere`(), style = quiet, color = palette.secondary)
            state.refusal?.let { Text(it, style = quiet, color = palette.warning, modifier = Modifier.testTag("browser-refusal")) }
            val shape by remember(page) { page.picture.map { it?.let { shown -> (shown.width / shown.height).toFloat() } }.distinctUntilChanged() }.collectAsState(null)
            val label = if (state.held) PhoneMessages.`cardBrowserPageYours`(`site` = fact.site) else PhoneMessages.`cardBrowserPageWatching`(`site` = fact.site)
            Box(
                Modifier.fillMaxWidth().aspectRatio(shape ?: 1.6f).clip(RoundedCornerShape(PhoneTheme.controlRadius)).background(palette.surface)
                    .clickable(role = Role.Button, onClick = open).semantics { contentDescription = label }.testTag("browser-tab-page"),
                contentAlignment = Alignment.Center,
            ) {
                AndroidView(
                    factory = { PhoneBrowserGlassView(it, page, takesInput = false).apply { importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO } },
                    onRelease = { it.stop() }, modifier = Modifier.fillMaxSize(),
                )
                Loading(page, session, Modifier)
            }
        } else {
            state.refusal?.let { Text(it, style = quiet, color = palette.warning) }
            BrowserAbsent(page, state, session)
        }
    }
}
