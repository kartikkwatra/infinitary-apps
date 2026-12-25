package com.getinfinitary.app

import android.animation.ValueAnimator
import android.app.ActivityManager
import android.os.Build
import android.os.SystemClock
import android.view.View
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.getinfinitary.app.scene.CrewSceneHost
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneCardDeckOrder
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneNewWalk
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneSwipeBlockReason
import com.getinfinitary.kit.PhoneSwipeBookmark
import com.getinfinitary.kit.PhoneSwipeCardState
import com.getinfinitary.kit.PhoneSwipeCardVersion
import com.getinfinitary.kit.PhoneSwipeDecideMotion
import com.getinfinitary.kit.PhoneSwipeDecision
import com.getinfinitary.kit.PhoneSwipeFlights
import com.getinfinitary.kit.PhoneSwipeHold
import com.getinfinitary.kit.PhoneSwipeMenuRow
import com.getinfinitary.kit.PhoneSwipeOutcome
import com.getinfinitary.kit.PhoneSwipeSide
import com.getinfinitary.kit.PhoneSwipeWait
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.flag
import com.getinfinitary.kit.get
import com.getinfinitary.kit.text
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sign

/** A card's press, built when its button, throw or menu pick asked and sent when called. */
typealias CardSend = suspend () -> Unit

/**
 * How Swipe to decide's deck reaches the shown card's page ([CardPage]), which fills it in while it is the card shown:
 * the card's state a throw reads, the press a throw or a menu pick holds, a menu row's own press, and the step to the
 * first open question when a throw asks for an answer first. `flush` is the deck's, which every button's tap calls first.
 */
class CardDeckBridge {
    var cardId: String? = null
    var state: () -> PhoneSwipeCardState = { PhoneSwipeCardState(canChange = false) }
    var prepare: (PhoneSwipeOutcome) -> CardSend? = { null }
    var press: (JsonElement) -> Unit = {}
    var answerFirst: () -> Unit = {}
    var flush: (() -> Unit)? = null
}

/** The throw's menu, kept with the card version it opened on, so a card that changes under it closes it. */
/**
 * The menu a throw opened. `under` and `stack` are the cards underneath and the deck as they stood at the throw, so a card
 * arriving while the menu is open never changes the card a row brings up (INF-11143).
 */
private class DeckMenu(
    val version: PhoneSwipeCardVersion, val rows: List<PhoneSwipeMenuRow>, val openedAt: Long,
    val under: List<String>, val stack: List<String>,
)

/** What the finger's drag reads now: the side it heads to, what letting go would do, and the words for it. */
private class DeckDrag(val side: PhoneSwipeSide, val outcome: PhoneSwipeOutcome, val words: String?, val past: Boolean, val progress: Float)

/**
 * Swipe to decide's deck (docs/android.md, "Swipe to decide"), which takes the card row's place while the switch is on:
 * the shown card on top, the next one drawn under it and a third card's edge, a sideways throw that presses the main
 * choice or the other side, the reason a throw cannot decide, the menu, and the 4-second hold with Undo and Ctrl+Z.
 *
 * The card follows the finger on screen in both layout directions: its offset is a physical `translationX`, never a
 * mirrored offset, and the side a throw heads to is read from the finger's travel (`PhoneSwipeSide.from`). A drag that
 * starts in Android's edge Back gesture area is left to Back.
 */
@Composable
internal fun CardDeck(
    session: PhoneSession, stage: List<PhoneCard>, bodies: MutableMap<String, Int>, fieldPhotos: CardFieldPhotos, modifier: Modifier, panels: PanelsModel?,
    pagerKeys: PagerKeys?, keeper: CardBodyKeeper?, typing: CardTyping?, pagerAside: Boolean, snug: Boolean, inView: (PhoneCard?) -> Unit,
    onHidePast: () -> Unit, scene: CrewSceneHost,
) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val density = LocalDensity.current
    val view = LocalView.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val scope = rememberCoroutineScope()
    val bridge = remember { CardDeckBridge() }
    val hold = remember { PhoneSwipeHold<CardSend>() }
    val flights = remember { PhoneSwipeFlights() }
    // The hold and the flights are plain objects, so a change to either bumps this for the deck to draw again.
    var held by remember { mutableIntStateOf(0) }
    var selected by remember { mutableStateOf(stage.firstOrNull()?.id) }
    var x by remember { mutableFloatStateOf(0f) }
    var dim by remember { mutableFloatStateOf(0f) }
    var drag by remember { mutableStateOf<DeckDrag?>(null) }
    var menu by remember { mutableStateOf<DeckMenu?>(null) }
    var reason by remember { mutableStateOf<String?>(null) }
    var notSent by remember { mutableStateOf<String?>(null) }
    var heldAt by remember { mutableLongStateOf(0L) }
    var heldDirection by remember { mutableFloatStateOf(1f) }
    var cardWidth by remember { mutableIntStateOf(0) }
    var cardHeight by remember { mutableIntStateOf(0) }
    var deckLeft by remember { mutableFloatStateOf(0f) }
    var stageWidth by remember { mutableIntStateOf(0) }
    val jobs = remember { arrayOfNulls<Job>(3) } // 0: the card's move, 1: the hold's timer, 2: the reason's fade
    val reach by session.reach.collectAsState()
    val changesOff by session.changesOff.collectAsState()
    val inReach = reach == PhoneReach.InReach
    val computer = session.mac.collectAsState().value.name
    val canChange = inReach && changesOff == null
    // Animations removed in the phone's settings: the deck settles with no motion, the card darkens and a chip names the
    // choice where it would have travelled, and cards trade places with a cut.
    val motion = ValueAnimator.areAnimatorsEnabled()
    val stageNow by rememberUpdatedState(stage)
    val canChangeNow by rememberUpdatedState(canChange)
    val hidden = held.let { hold.hidden }
    val ids = stage.map { it.id }
    val previous = remember { arrayOf(ids) }
    val shownId = PhoneCardDeckOrder.keeps(selected, previous = previous[0], ids = ids, hidden = hidden)
    SideEffect { previous[0] = ids; if (selected != shownId) selected = shownId }
    val top = stage.firstOrNull { it.id == shownId }
    val kept = menu?.under.orEmpty().filter { it != shownId && it !in hidden && it in ids }
    val fresh = shownId?.let { PhoneCardDeckOrder.underneath(it, ids, hidden) }.orEmpty()
    val under = (kept + fresh.filter { it !in kept }).take(2).mapNotNull { id -> stage.firstOrNull { it.id == id } }
    val showable = stage.filter { it.id !in hidden }

    // The frame rate the crew scene's level allows (docs/android.md, "The crew scene"), asked of the window while the deck
    // moves; a still scene still lets the deck move at the lean level's 30.
    val level by scene.kept
    val moving = drag != null || flights.flying || x != 0f
    if (Build.VERSION.SDK_INT >= 35) {
        val top = view.display?.refreshRate ?: 60f
        val rate = level.rate(top).takeIf { it > 0f } ?: min(top, 30f)
        DisposableEffect(moving, rate) {
            if (moving) view.requestedFrameRate = rate
            onDispose { view.requestedFrameRate = View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT }
        }
    }

    fun move(to: Float, done: () -> Unit = {}) {
        jobs[0]?.cancel()
        if (!motion) { x = 0f; dim = 0f; done(); return }
        jobs[0] = scope.launch {
            animate(x, to, animationSpec = tween(PhoneSwipeDecideMotion.FLY_MS)) { value, _ -> x = value }
            done()
        }
    }

    fun glideBack() { drag = null; move(0f) }

    fun say(words: String?) {
        reason = words
        jobs[2]?.cancel()
        if (words != null) jobs[2] = scope.launch { delay(2_000); reason = null }
    }

    fun send(entry: PhoneSwipeHold.Entry<CardSend>) {
        held++
        session.launch {
            try { entry.payload() } catch (_: Exception) {
            } finally { hold.settled(entry.version.cardId); held++ }
        }
    }

    fun take(effect: PhoneSwipeHold.Effect<CardSend>) {
        if (effect is PhoneSwipeHold.Effect.Send) send(effect.entry)
        held++
    }

    /** Sends a held choice at once: the next throw, a button's tap, opening the menu, leaving the app or the switch going off. */
    fun flush() { jobs[1]?.cancel(); take(hold.flush()) }
    SideEffect { bridge.flush = ::flush }

    fun undo(): Boolean {
        val effect = hold.undo() as? PhoneSwipeHold.Effect.Undone ?: return false
        jobs[1]?.cancel()
        flights.cancel()
        menu = null
        notSent = null
        held++
        selected = effect.entry.version.cardId
        // The card comes back from the side it went.
        if (motion) { x = heldDirection * (cardWidth + 64 * density.density); move(0f) } else { x = 0f; dim = 0f }
        return true
    }

    fun drop(effect: PhoneSwipeHold.Effect<CardSend>, words: (Boolean) -> String?) {
        val dropped = effect as? PhoneSwipeHold.Effect.Dropped ?: return
        jobs[1]?.cancel()
        val open = stageNow.any { it.id == dropped.entry.version.cardId }
        notSent = words(open)
        if (open) selected = dropped.entry.version.cardId
        held++
    }

    val versions = stage.map(PhoneSwipeCardVersion::of)
    LaunchedEffect(versions) {
        drop(hold.stackChanged(versions)) { open -> if (open) PhoneMessages.`phoneCardsSwipeNotSentChanged`() else PhoneMessages.`phoneCardsSwipeNotSentClosed`() }
        menu?.let { opened -> if (versions.firstOrNull { it.cardId == opened.version.cardId } != opened.version) menu = null }
        held++
    }
    LaunchedEffect(canChange) {
        if (!canChange) menu = null
        drop(hold.reachChanged(canChange)) { if (inReach) null else PhoneMessages.`phoneCardsSwipeNotSentOutOfReach`(`computer` = computer) }
    }
    // Leaving the app and turning the switch off send a held choice at once.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) flush() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); flush(); flights.cancel() }
    }

    fun commit(card: PhoneCard, side: PhoneSwipeSide, outcome: PhoneSwipeOutcome, label: String, from: DeckMenu? = null) {
        if (flights.flying) return
        val send = bridge.takeIf { it.cardId == card.id }?.prepare?.invoke(outcome) ?: run { glideBack(); return }
        val token = flights.begin()
        val version = PhoneSwipeCardVersion.of(card)
        val before = from?.stack ?: stageNow.map { it.id }
        val drawn = from?.under?.firstOrNull() ?: PhoneCardDeckOrder.underneath(card.id, before, hold.hidden).firstOrNull()
        val direction = side.physicalDirection(rtl).toFloat()
        heldDirection = direction
        held++
        val land = {
            val live = stageNow.firstOrNull { it.id == card.id }
            if (!flights.isCurrent(token)) Unit
            else if (!canChangeNow || live == null || PhoneSwipeCardVersion.of(live) != version) {
                flights.cancel(); held++
                if (live != null) glideBack() else { x = 0f; dim = 0f; drag = null }
            } else if (flights.land(token)) {
                val (holding, effect) = hold.hold(version, label, send)
                selected = PhoneCardDeckOrder.comesUp(card.id, drawn, before, stageNow.map { it.id }, hold.hidden)
                x = 0f; dim = 0f; drag = null
                notSent = null
                heldAt = SystemClock.uptimeMillis()
                jobs[1]?.cancel()
                take(effect)
                jobs[1] = scope.launch {
                    delay(PhoneSwipeDecideMotion.UNDO_HOLD_MS)
                    take(hold.timerFired(holding))
                }
            }
        }
        if (motion) move(direction * (cardWidth + 64 * density.density)) { land() }
        else { dim = 1f; jobs[0]?.cancel(); jobs[0] = scope.launch { delay(PhoneSwipeDecideMotion.FADE_MS.toLong()); land() } }
    }

    fun words(card: PhoneCard, outcome: PhoneSwipeOutcome, state: PhoneSwipeCardState): String? = when (outcome) {
        is PhoneSwipeOutcome.PressAction -> outcome.action["label"].text ?: PhoneMessages.`phoneCardsChooseFallback`()
        is PhoneSwipeOutcome.PressNote -> outcome.label
        PhoneSwipeOutcome.PutAside -> card.value["corner"]["label"].text ?: PhoneMessages.`cardLeaveAside`()
        is PhoneSwipeOutcome.OpenMenu -> PhoneMessages.`phoneCardsSwipeChoose`()
        is PhoneSwipeOutcome.Resist -> outcome.reason.words(computer) ?: PhoneSwipeWait.of(card, state, inReach)?.words
    }

    fun pick(row: PhoneSwipeMenuRow) {
        val opened = menu ?: return
        menu = null
        val live = stageNow.firstOrNull { it.id == opened.version.cardId }
        if (live == null || PhoneSwipeCardVersion.of(live) != opened.version || bridge.cardId != live.id) return
        val state = bridge.state()
        // A question must open on the card, not send a choice through the deck’s Undo hold.
        if (row.action["confirmDiscard"].flag || PhoneSwipeDecision.onMac(row.action, live) || PhoneSwipeDecision.isSecretAction(row.action, state.isSecretsApproval)) {
            bridge.press(row.action); return
        }
        commit(live, PhoneSwipeSide.TowardOther, PhoneSwipeOutcome.PressAction(row.action), row.action["label"].text ?: PhoneMessages.`phoneCardsChooseFallback`(), opened)
    }

    val decideLine = { PhoneSwipeDecideMotion.decideDistance(cardWidth / density.density.toDouble()) }

    fun dragged(card: PhoneCard, dx: Float) {
        val start = PhoneSwipeDecideMotion.START_DP.toFloat() * density.density
        val travel = sign(dx) * max(0f, abs(dx) - start)
        val side = PhoneSwipeSide.from(travel.toDouble(), rtl)
        if (side == null || bridge.cardId != card.id) { drag = null; x = 0f; dim = 0f; return }
        val state = bridge.state()
        val outcome = PhoneSwipeDecision.resolve(card, side, state)
        val dp = abs(travel) / density.density
        val line = decideLine()
        val progress = if (line > 0) min(1f, (dp / line).toFloat()) else 0f
        val shown = if (outcome is PhoneSwipeOutcome.Resist) travel * PhoneSwipeDecideMotion.HELD_MOVES_SHARE.toFloat() else travel
        drag = DeckDrag(side, outcome, words(card, outcome, state), dp >= line, progress)
        if (motion) x = shown else dim = progress * 0.4f
    }

    fun released(card: PhoneCard, dx: Float, velocity: Float?) {
        val now = drag ?: run { glideBack(); return }
        val start = PhoneSwipeDecideMotion.START_DP.toFloat() * density.density
        val travel = sign(dx) * max(0f, abs(dx) - start) / density.density
        val decides = PhoneSwipeDecideMotion.decides(travel.toDouble(), velocity?.let { it / density.density.toDouble() }, cardWidth / density.density.toDouble())
        if (!decides) { glideBack(); return }
        when (val outcome = now.outcome) {
            is PhoneSwipeOutcome.Resist -> {
                say(now.words)
                if (outcome.reason == PhoneSwipeBlockReason.AnswerFirst) bridge.answerFirst()
                glideBack()
            }
            is PhoneSwipeOutcome.OpenMenu -> {
                flush()
                glideBack()
                val stack = stageNow.map { it.id }
                menu = DeckMenu(PhoneSwipeCardVersion.of(card), outcome.rows, SystemClock.uptimeMillis(), PhoneCardDeckOrder.underneath(card.id, stack, hold.hidden), stack)
            }
            else -> commit(card, now.side, outcome, now.words ?: PhoneMessages.`phoneCardsChooseFallback`())
        }
    }

    // The deck's turns: chevrons, the count's menu, "N new", Ctrl+Shift+] and [ and a card shown elsewhere each cancel a
    // flight and show their card, going round the cards the deck shows.
    fun show(id: String?) {
        if (id == null) return
        if (flights.flying) { flights.cancel(); held++ }
        jobs[0]?.cancel(); x = 0f; dim = 0f; drag = null; menu = null; notSent = null
        selected = id
    }
    fun turn(by: Int) {
        val round = showable.map { it.id }
        val at = round.indexOf(shownId)
        if (round.size > 1 && at >= 0) show(round[(at + by + round.size) % round.size])
    }
    // The effect below outlives the composition that ran it, so the chords call the turn each composition makes: one kept
    // from the first walked the cards and the shown card the deck first drew. A lambda, never `::turn`, which Compose keeps
    // from the first composition.
    val turnHere: (Int) -> Unit = { by -> turn(by) }
    val turnNow by rememberUpdatedState(turnHere)
    DisposableEffect(pagerKeys) {
        val turns: (Int) -> Unit = { turnNow(it) }
        val undoes: () -> Boolean = { undo() }
        pagerKeys?.turn = turns
        pagerKeys?.undo = undoes
        onDispose {
            if (pagerKeys?.turn === turns) pagerKeys.turn = null
            if (pagerKeys?.undo === undoes) pagerKeys.undo = null
        }
    }
    val shownCard by session.shownCard.collectAsState()
    LaunchedEffect(shownCard) { shownCard?.card?.takeIf { id -> id in ids && id !in hold.hidden }?.let(::show) }
    LaunchedEffect(top?.id) { panels?.shownCard = top?.panelEntryId }
    DisposableEffect(top) {
        inView(top)
        onDispose { inView(null) }
    }
    val neighbours = remember { if (context.getSystemService(ActivityManager::class.java).memoryClass >= 192) 1 else 0 }
    SideEffect { keeper?.keep(only = (listOfNotNull(top?.id) + under.take(neighbours).map { it.id }).toSet()) }
    var walk by remember { mutableStateOf(PhoneNewWalk()) }
    val isNew: (PhoneCard) -> Boolean = { card -> card.panelEntryId?.let { panels?.isNew(it) == true } ?: !card.currentUpdateSeen }
    fun showNew() { walk.press(showable, top, isNew)?.let { press -> walk = press.walk; show(press.card.id) } }
    // A lambda, never `::showNew`, as in Home's row (`CardRow`): that reference kept the cards the deck first drew.
    val pressNew: () -> Unit = { showNew() }
    // Ctrl+Alt+Shift+] shows the next new card, as the row's New does and as ⌥⇧⌘] does on the desktop.
    val freshPress by rememberUpdatedState(pressNew)
    DisposableEffect(pagerKeys) {
        val mine: () -> Unit = { freshPress() }
        pagerKeys?.fresh = mine
        onDispose { if (pagerKeys != null && pagerKeys.fresh === mine) pagerKeys.fresh = null }
    }

    val systemGestures = WindowInsets.systemGestures
    val edgeLeft = systemGestures.getLeft(density, LayoutDirection.Ltr)
    val edgeRight = systemGestures.getRight(density, LayoutDirection.Ltr)
    val keyboardUp = WindowInsets.isImeVisible
    val keyboardNow by rememberUpdatedState(keyboardUp)
    val windowWidth = view.rootView.width
    val shape = RoundedCornerShape(PhoneTheme.cardRadius)
    // The card leans with its travel, up to 8 degrees at the decide line, about the middle of its foot.
    val lean = if (cardWidth > 0) (PhoneSwipeDecideMotion.LEAN_DEG * (x / (decideLine() * density.density)).coerceIn(-1.0, 1.0)).toFloat() else 0f
    val peek = PhoneSwipeDecideMotion.PEEK_DP.dp

    Column(modifier.fillMaxWidth().onSizeChanged { stageWidth = it.width }, horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            Modifier.weight(1f).widthIn(max = 576.dp).fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = peek * 2).testTag("card-deck")
                .onGloballyPositioned { deckLeft = it.localToWindow(Offset.Zero).x },
        ) {
            // The third card shows only its edge under the second, and the second is the card drawn underneath: a real
            // page that takes no touch and no focus, so the card that comes up is already drawn.
            if (under.size > 1) Box(
                Modifier.fillMaxSize().graphicsLayer {
                    translationY = peek.toPx() * 2; scaleX = PhoneSwipeDecideMotion.PEEK_SCALE * PhoneSwipeDecideMotion.PEEK_SCALE
                    scaleY = scaleX; transformOrigin = TransformOrigin(0.5f, 1f)
                }.cardFill(palette, shape),
            )
            under.firstOrNull()?.let { next ->
                Box(Modifier.fillMaxSize().graphicsLayer {
                    translationY = peek.toPx(); scaleX = PhoneSwipeDecideMotion.PEEK_SCALE; scaleY = scaleX; transformOrigin = TransformOrigin(0.5f, 1f)
                }.clearAndSetSemantics {}) {
                    key(next.id) {
                        if (next.panelEntryId != null && panels != null) PanelCardPage(panels, next.id, shown = false)
                        else CardPage(session, next, shown = false, keepsBody = neighbours > 0, bodies, keeper, fieldPhotos, typing, snug, atRest = false, onHidePast = onHidePast)
                    }
                    Box(Modifier.fillMaxSize().pointerInput(Unit) {
                        awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } }
                    })
                }
            }
            // The bookmark: the choice's words on a tab behind the edge the card moves away from.
            val now = drag
            if (motion && now?.words != null && top != null && cardWidth > 0) {
                val direction = sign(x)
                var tabWidth by remember { mutableIntStateOf(0) }
                val slide = PhoneSwipeBookmark.slide(
                    tabWidth / density.density.toDouble(), direction.toDouble(), x / density.density.toDouble(), lean.toDouble(),
                    16.0, cardWidth / density.density.toDouble(), cardHeight / density.density.toDouble(), stageWidth / density.density.toDouble(),
                )
                val slidePx = (slide * density.density).toFloat()
                // The tab's far end shows `slide` past the card's moved and leaned edge at the tab's middle; the rest stays
                // tucked under the card. A point `rise` above the foot moves rise·sin(lean) sideways as the card leans.
                val angle = Math.toRadians(lean.toDouble())
                val rise = cardHeight - (PhoneSwipeBookmark.TOP_DP + PhoneSwipeBookmark.HEIGHT_DP / 2) * density.density
                val edge = cardWidth / 2f + ((x - direction * cardWidth / 2f) * kotlin.math.cos(angle) + rise * kotlin.math.sin(angle)).toFloat()
                val tabLeft = if (direction > 0) edge - slidePx else edge + slidePx - tabWidth
                Text(
                    now.words, style = PhoneFonts.callout.ownDirection(), fontWeight = FontWeight.Medium, maxLines = 1,
                    color = if (now.outcome is PhoneSwipeOutcome.Resist) palette.secondary else palette.onAccent,
                    // Placed on screen's own left and right, as the card's travel is, whatever the layout's direction.
                    modifier = Modifier.align(AbsoluteAlignment.TopLeft)
                        .absoluteOffset { IntOffset(tabLeft.roundToInt(), (PhoneSwipeBookmark.TOP_DP * density.density).roundToInt()) }
                        .graphicsLayer { alpha = min(1f, now.progress / PhoneSwipeBookmark.FADE_IN_SHARE.toFloat()) }
                        .onSizeChanged { tabWidth = it.width }
                        .height(PhoneSwipeBookmark.HEIGHT_DP.dp)
                        .clip(RoundedCornerShape(PhoneTheme.controlRadius))
                        .background(if (now.outcome is PhoneSwipeOutcome.Resist) palette.panel else if (now.side == PhoneSwipeSide.TowardMain) palette.accent else palette.secondary)
                        .padding(horizontal = PhoneSwipeBookmark.PADDING_DP.dp / 2).wrapContentHeight(Alignment.CenterVertically)
                        .testTag("swipe-bookmark"),
                )
            }
            if (top != null) key(top.id) {
                // The gesture outlives a redraw of the same card, such as a plan after its Critique, so it reads the
                // card as it is now: a throw holding the version before would land on a stale card and send nothing.
                val topNow by rememberUpdatedState(top)
                Box(
                    Modifier.fillMaxSize().zIndex(1f).onSizeChanged { cardWidth = it.width; cardHeight = it.height }
                        .pointerInput(top.id, rtl, edgeLeft, edgeRight, windowWidth) {
                            val slop = viewConfiguration.touchSlop
                            awaitEachGesture {
                                val down = awaitFirstDown(requireUnconsumed = false)
                                val atX = deckLeft + down.position.x
                                // Android's edge Back gesture keeps its edges; a drag that starts there is Back's.
                                if (atX < edgeLeft || atX > windowWidth - edgeRight) return@awaitEachGesture
                                if (keyboardNow || flights.flying || menu != null) return@awaitEachGesture
                                val tracker = VelocityTracker()
                                tracker.addPosition(down.uptimeMillis, down.position)
                                var dx = 0f
                                var dy = 0f
                                var claimed = false
                                while (true) {
                                    val event = awaitPointerEvent()
                                    // A second finger ends the throw where it stands.
                                    if (event.changes.count { it.pressed } > 1) { if (claimed) glideBack(); break }
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: run { if (claimed) glideBack(); null } ?: break
                                    if (!change.pressed) { if (claimed) released(topNow, dx, tracker.calculateVelocity().x); break }
                                    // The body's own sideways scroll and the card's scroller keep what they took.
                                    if (!claimed && change.isConsumed) break
                                    val step = change.positionChange()
                                    dx += step.x; dy += step.y
                                    tracker.addPosition(change.uptimeMillis, change.position)
                                    if (!claimed) {
                                        // A drag is a throw once it goes half again as far sideways as up or down.
                                        if (abs(dx) > slop && abs(dx) > 1.5f * abs(dy)) { claimed = true; notSent = null; reason = null }
                                        else if (abs(dy) > slop) break
                                        else continue
                                    }
                                    change.consume()
                                    dragged(topNow, dx)
                                }
                            }
                        },
                ) {
                    Box(Modifier.fillMaxSize().graphicsLayer {
                        translationX = x; rotationZ = lean; transformOrigin = TransformOrigin(0.5f, 1f)
                    }) {
                        if (top.panelEntryId != null && panels != null) PanelCardPage(panels, top.id, shown = true)
                        else CardPage(
                            session, top, shown = true, keepsBody = true, bodies, keeper, fieldPhotos, typing, snug,
                            atRest = x == 0f && drag == null && !flights.flying && menu == null, onRead = { walk = walk.reading(top) },
                            onHidePast = onHidePast, deck = bridge,
                        )
                        if (dim > 0f) Box(Modifier.fillMaxSize().clip(shape).background(palette.background.copy(alpha = dim)))
                        // With animations removed the card stays put and a chip names the choice it would throw toward.
                        if (!motion && now?.words != null) Text(
                            now.words, style = PhoneFonts.callout.ownDirection(), fontWeight = FontWeight.Medium, color = palette.onAccent, maxLines = 1,
                            modifier = Modifier.align(Alignment.Center).clip(RoundedCornerShape(PhoneTheme.controlRadius))
                                .background(if (now.outcome is PhoneSwipeOutcome.Resist) palette.secondary else palette.accent)
                                .padding(horizontal = PhoneTheme.space3, vertical = PhoneTheme.space2).testTag("swipe-chip"),
                        )
                    }
                    // The menu opens at the side the throw went, rows a beat after it opens so the finger's lift picks none.
                    menu?.let { opened ->
                        fun awake() = SystemClock.uptimeMillis() - opened.openedAt >= PhoneSwipeDecideMotion.MENU_WAKE_MS
                        PhoneMotion.Signal(opened) { awake() }
                        Box(Modifier.align(if ((PhoneSwipeSide.TowardOther.physicalDirection(rtl) > 0)) AbsoluteAlignment.CenterRight else AbsoluteAlignment.CenterLeft)) {
                            DropdownMenu(
                                true, onDismissRequest = { menu = null }, containerColor = palette.panel,
                                modifier = Modifier.semantics { testTagsAsResourceId = true; contentDescription = PhoneMessages.`phoneCardsSwipeOtherChoices`() }.testTag("swipe-menu"),
                            ) {
                                opened.rows.forEach { row ->
                                    DropdownMenuItem(
                                        text = {
                                            Text(top.label(row.action) ?: PhoneMessages.`phoneCardsChooseFallback`(), style = PhoneFonts.callout.ownDirectionFromLeading(),
                                                color = if (row.isDanger) palette.danger else palette.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        },
                                        onClick = { if (awake()) pick(row) },
                                        modifier = Modifier.testTag("swipe-menu-row-${row.id}"),
                                    )
                                }
                            }
                        }
                    }
                }
            }
            // The reason a throw cannot decide, over the top of the deck, while the finger holds it there and a moment after.
            val pill = now?.takeIf { it.outcome is PhoneSwipeOutcome.Resist && it.past }?.words ?: reason
            if (pill != null) Text(
                pill, style = PhoneFonts.callout.ownDirection(), fontWeight = FontWeight.Medium, color = palette.text, maxLines = 1,
                modifier = Modifier.align(Alignment.TopCenter).zIndex(2f).padding(top = PhoneTheme.space2)
                    .clip(RoundedCornerShape(50)).background(palette.panel).border(1.dp, palette.lineStrong, RoundedCornerShape(50))
                    .padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2).testTag("swipe-reason"),
            )
        }
        notSent?.let {
            Text(it, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.warning,
                modifier = Modifier.padding(horizontal = PhoneTheme.space4, vertical = 4.dp).testTag("swipe-not-sent"))
        }
        val holding = held.let { hold.current }
        if ((showable.size > 1 || holding != null) && !pagerAside) {
            Row(Modifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically) {
                Spacer(Modifier.weight(1f))
                Row(Modifier.fillMaxHeight().testTag("card-pager"), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = { turn(-1) }) {
                        Icon(PhoneIcons.chevronLeft, contentDescription = null, tint = palette.secondary, modifier = Modifier.size(18.dp))
                    }
                    if (holding != null) UndoCapsule(holding.label, heldAt, motion, level.rate(view.display?.refreshRate ?: 60f)) { undo() }
                    else {
                        var pagerMenu by remember { mutableStateOf(false) }
                        Box {
                            Text(
                                PhoneMessages.`phoneCardsPagerPosition`(`position` = (showable.indexOfFirst { it.id == shownId } + 1).toString(), `total` = showable.size.toString()),
                                style = PhoneFonts.mono, color = palette.secondary,
                                modifier = Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { pagerMenu = true }
                                    .wrapContentHeight().padding(horizontal = PhoneTheme.space2).testTag("card-pager-count"),
                            )
                            DropdownMenu(pagerMenu, onDismissRequest = { pagerMenu = false }, containerColor = palette.panel, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
                                showable.forEach { card ->
                                    DropdownMenuItem(
                                        text = { Text(card.title, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.text, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                        onClick = { pagerMenu = false; show(card.id) },
                                        modifier = Modifier.testTag("card-pager-pick-${card.id}"),
                                    )
                                }
                            }
                        }
                    }
                    IconButton(onClick = { turn(1) }) {
                        Icon(PhoneIcons.chevronRight, contentDescription = null, tint = palette.secondary, modifier = Modifier.size(18.dp))
                    }
                }
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (walk.unshown(showable, top, isNew).isNotEmpty()) NewCards(walk.fresh(showable, top, isNew).size, pressNew)
                }
            }
        }
    }
}

/**
 * The Undo capsule in the count's place while a choice is held: the undo mark, "Undo · <choice>" and a ring that drains
 * over the 4 seconds, drawn again no faster than the crew scene's level allows, and whole and still with animations off.
 */
@Composable
private fun UndoCapsule(label: String, since: Long, motion: Boolean, rate: Float, onUndo: () -> Unit) {
    val palette = LocalPalette.current
    val words = PhoneMessages.`phoneCardsSwipeUndoChoice`(`choice` = label)
    var left by remember(since) { mutableFloatStateOf(1f) }
    if (motion) LaunchedEffect(since, rate) {
        val step = (1000f / rate.coerceIn(1f, 120f)).toLong()
        while (left > 0f) {
            left = max(0f, 1f - (SystemClock.uptimeMillis() - since) / PhoneSwipeDecideMotion.UNDO_HOLD_MS.toFloat())
            delay(step)
        }
    }
    Row(
        // The tag sits outside the cleared words, which would clear it too.
        Modifier.testTag("swipe-undo").heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onUndo)
            .clearAndSetSemantics { contentDescription = words },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.widthIn(max = 220.dp).height(30.dp).clip(RoundedCornerShape(50)).background(palette.raised)
                .border(1.dp, palette.lineStrong, RoundedCornerShape(50)).padding(start = 10.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(PhoneIcons.undo, contentDescription = null, tint = palette.text, modifier = Modifier.size(14.dp))
            Text(words, style = PhoneFonts.caption.ownDirectionFromLeading(), fontWeight = FontWeight.Medium, color = palette.text, maxLines = 1,
                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            val accent = palette.accent
            val track = palette.line
            Canvas(Modifier.size(16.dp)) {
                val stroke = Stroke(width = 2.dp.toPx())
                drawArc(track, 0f, 360f, false, style = stroke)
                drawArc(accent, -90f, 360f * left, false, style = stroke)
            }
        }
    }
}
