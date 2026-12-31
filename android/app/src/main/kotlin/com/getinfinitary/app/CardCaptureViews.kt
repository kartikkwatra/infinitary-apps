package com.getinfinitary.app

import android.animation.ValueAnimator
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.provider.Settings
import androidx.compose.animation.core.withInfiniteAnimationFrameMillis
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCall
import com.getinfinitary.kit.PhoneMessages
import kotlinx.coroutines.delay
import java.text.NumberFormat
import kotlin.math.min

// A card's camera and microphone as the phone draws them (the iPhone's CardCaptureViews.swift): the row above the card's
// body where the captain allows and stops them, and the chip over the page while the row is out of sight.

private val CardCapture.Kinds.asks: String
    get() = when {
        camera && microphone -> PhoneMessages.`captureAsksBoth`()
        camera -> PhoneMessages.`captureAsksCamera`()
        else -> PhoneMessages.`captureAsksMicrophone`()
    }

private val CardCapture.On.words: String
    get() = when {
        opening -> PhoneMessages.`captureOpening`()
        !kinds.microphone -> PhoneMessages.`captureOnCamera`()
        else -> when (microphone) {
            CardCapture.Microphone.On -> if (kinds.camera) PhoneMessages.`captureOnBoth`() else PhoneMessages.`captureOnMicrophone`()
            CardCapture.Microphone.Call -> if (kinds.camera) PhoneMessages.`captureCallBoth`() else PhoneMessages.`captureCallMicrophone`()
            CardCapture.Microphone.Dictation -> if (kinds.camera) PhoneMessages.`captureDictationBoth`() else PhoneMessages.`captureDictationMicrophone`()
            CardCapture.Microphone.Offered -> if (kinds.camera) PhoneMessages.`captureFreeBoth`() else PhoneMessages.`captureFreeMicrophone`()
        }
    }

@Composable
private fun CaptureMarks(kinds: CardCapture.Kinds) {
    val tint = LocalPalette.current.secondary
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (kinds.camera) Icon(PhoneIcons.video, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp))
        if (kinds.microphone) Icon(PhoneIcons.microphone, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp))
    }
}

@Composable
private fun CaptureDot() = Box(Modifier.size(8.dp).background(LocalPalette.current.accent, CircleShape))

@Composable
private fun CaptureTimer(since: Long?) {
    if (since == null) return
    var lasted by remember(since) { mutableLongStateOf(maxOf(0, SystemClock.elapsedRealtime() - since)) }
    LaunchedEffect(since) {
        while (true) {
            lasted = maxOf(0, SystemClock.elapsedRealtime() - since)
            delay(1_000 - lasted % 1_000)
        }
    }
    Text(PhoneCall.length(lasted), style = PhoneFonts.mono, color = LocalPalette.current.secondary, maxLines = 1, softWrap = false,
        modifier = Modifier.testTag("capture-time"))
}

private val BARS = listOf(0.55, 1.0, 0.8, 0.45)

/** How loud the microphone is, up fast and down slowly. With the phone's animations off the bars rest. */
@Composable
private fun CaptureBars(capture: CardCapture) {
    val color = LocalPalette.current.accent
    val moves = remember { ValueAnimator.areAnimatorsEnabled() }
    var frame by remember { mutableLongStateOf(0L) }
    val drawn = remember { doubleArrayOf(0.0) }
    if (moves) LaunchedEffect(capture) {
        while (true) withInfiniteAnimationFrameMillis {
            drawn[0] += (capture.level - drawn[0]) * (if (capture.level > drawn[0]) 0.35 else 0.1)
            frame = it
        }
    }
    Canvas(Modifier.size(width = 14.dp, height = 14.dp).testTag("capture-level")) {
        frame
        BARS.forEachIndexed { index, weight ->
            val height = (3 + 10 * min(1.0, drawn[0] * weight * 1.6)).dp.toPx()
            drawRoundRect(color, Offset((index * 4).dp.toPx(), (size.height - height) / 2), Size(2.dp.toPx(), height), CornerRadius(1.dp.toPx()))
        }
    }
}

/** Words beside the buttons where both fit, and above them where they do not. */
@Composable
private fun Beside(words: @Composable () -> Unit, buttons: @Composable () -> Unit) {
    Layout(listOf(words, buttons), Modifier.fillMaxWidth()) { (said, pressed), room ->
        val gap = PhoneTheme.space3.roundToPx()
        val wide = room.maxWidth
        val loose = room.copy(minWidth = 0, minHeight = 0)
        val saidWidth = said.maxOf { it.maxIntrinsicWidth(room.maxHeight) }
        val pressedWidth = pressed.maxOf { it.maxIntrinsicWidth(room.maxHeight) }
        val fits = saidWidth + gap + pressedWidth <= wide
        val acts = pressed.map { it.measure(loose) }
        val actsWidth = acts.maxOf { it.width }
        val texts = said.map { it.measure(if (fits) loose.copy(maxWidth = wide - gap - actsWidth) else loose) }
        val top = texts.maxOf { it.height }
        val foot = acts.maxOf { it.height }
        val height = if (fits) maxOf(top, foot) else top + PhoneTheme.space2.roundToPx() + foot
        layout(wide, height) {
            texts.forEach { it.placeRelative(0, if (fits) (height - it.height) / 2 else 0) }
            acts.forEach { it.placeRelative(wide - it.width, if (fits) (height - it.height) / 2 else height - it.height) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Buttons(content: @Composable () -> Unit) =
    FlowRow(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2, Alignment.End), itemVerticalAlignment = Alignment.CenterVertically) { content() }

@Composable
private fun RowWords(words: String, modifier: Modifier = Modifier) =
    Text(words, style = PhoneFonts.callout.ownDirectionFromLeading(), color = LocalPalette.current.text,
        modifier = modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("capture-words"))

/** The row above a card's body for its camera and microphone. `facing`: the card's face shows, so a row on screen is a row in sight. */
@Composable
internal fun CardCaptureRow(capture: CardCapture, facing: Boolean) {
    val context = LocalContext.current
    var inRoom by remember { mutableStateOf(false) }
    val intoView = remember { BringIntoViewRequester() }
    // Read here: a read inside the effect is not observed, so scrolling the row away would never bring the chip.
    val seen = inRoom && facing
    SideEffect { capture.rowSeen = seen }
    DisposableEffect(capture) { onDispose { capture.rowSeen = false } }
    // A card read down its body still shows the ask its code just made, once the row has its place.
    LaunchedEffect(capture.asking) {
        if (capture.asking == null) return@LaunchedEffect
        withFrameNanos {}
        intoView.bringIntoView()
    }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2).bringIntoViewRequester(intoView)
            .onGloballyPositioned { inRoom = it.boundsInWindow().height >= it.size.height / 2f && it.size.height > 0 },
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
    ) {
        capture.on?.let { on -> Edge(on = true) { Running(capture, on) } }
        capture.asking?.let { kinds ->
            Edge(on = false) {
                Beside(
                    words = {
                        Row(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically) {
                            CaptureMarks(kinds)
                            RowWords(kinds.asks)
                        }
                    },
                    buttons = {
                        Buttons {
                            PhoneButton(PhoneMessages.`captureNotNow`(), tag = "capture-not-now", onClick = capture::notNow)
                            PhoneButton(PhoneMessages.`captureAllow`(), primary = true, tag = "capture-allow", onClick = capture::allow)
                        }
                    },
                )
            }
        }
        capture.shut?.let { shut ->
            Edge(on = false) {
                Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                    RowWords(if (shut == CardCapture.Shut.Off) PhoneMessages.`phoneCaptureShutOff`() else PhoneMessages.`phoneCaptureShutManaged`())
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                        Buttons {
                            PhoneButton(PhoneMessages.`captureClose`(), tag = "capture-close", onClick = capture::notNow)
                            if (shut == CardCapture.Shut.Off) PhoneButton(PhoneMessages.`phoneCallOpenSettings`(), primary = true, tag = "capture-settings") {
                                context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Edge(on: Boolean, content: @Composable () -> Unit) {
    val palette = LocalPalette.current
    val shape = RoundedCornerShape(PhoneTheme.controlRadius)
    Box(
        Modifier.fillMaxWidth().clip(shape).background(palette.raised).border(1.dp, if (on) palette.accent else palette.lineStrong, shape)
            .padding(start = PhoneTheme.space3, end = PhoneTheme.space2, top = PhoneTheme.space2, bottom = PhoneTheme.space2)
            .testTag(if (on) "capture-on" else "capture-row").semantics { contentDescription = PhoneMessages.`captureControls`() },
    ) { content() }
}

@Composable
private fun Running(capture: CardCapture, on: CardCapture.On) = Beside(
    words = {
        Row(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically) {
            CaptureDot()
            RowWords(on.words, Modifier.weight(1f, fill = false))
            if (on.open.microphone) CaptureBars(capture)
            CaptureTimer(on.since)
        }
    },
    buttons = {
        Buttons {
            if (on.open.camera && on.cameras.size > 1)
                Picker(PhoneMessages.`capturePickCamera`(), PhoneIcons.switchCamera, "capture-pick-camera", on.cameras, on.camera) { capture.pick("camera", it) }
            if (on.open.microphone && on.microphones.size > 1)
                Picker(PhoneMessages.`capturePickMicrophone`(), PhoneIcons.microphone, "capture-pick-microphone", on.microphones, on.hears) { capture.pick("microphone", it) }
            if (on.microphone == CardCapture.Microphone.Offered)
                PhoneButton(PhoneMessages.`captureTurnOnMicrophone`(), tag = "capture-microphone", onClick = capture::turnOnMicrophone)
            PhoneButton(PhoneMessages.`captureStop`(), tag = "capture-stop-button", onClick = capture::stop)
        }
    },
)

@Composable
private fun Picker(label: String, icon: ImageVector, tag: String, choices: List<CardCapture.Choice>, picked: String, pick: (String) -> Unit) {
    val palette = LocalPalette.current
    var open by remember { mutableStateOf(false) }
    fun name(at: Int) = choices[at].label.ifEmpty { PhoneMessages.`captureUnnamedDevice`(`number` = NumberFormat.getIntegerInstance().format(at + 1)) }
    val now = choices.indexOfFirst { it.id == picked }
    Box {
        Box(
            Modifier.size(48.dp).clickable(role = Role.Button) { open = true }.testTag(tag)
                .semantics { contentDescription = label; if (now >= 0) stateDescription = name(now) },
            contentAlignment = Alignment.Center,
        ) { Icon(icon, contentDescription = null, tint = palette.secondary, modifier = Modifier.size(20.dp)) }
        DropdownMenu(open, onDismissRequest = { open = false }, containerColor = palette.panel, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
            choices.forEachIndexed { at, choice ->
                DropdownMenuItem(
                    text = { Text(name(at), style = PhoneFonts.callout, color = palette.text, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    trailingIcon = { if (at == now) Icon(PhoneIcons.check, contentDescription = null, tint = palette.accent, modifier = Modifier.size(18.dp)) },
                    onClick = { open = false; pick(choice.id) },
                    modifier = Modifier.semantics { selected = at == now }.testTag("$tag-$at"),
                )
            }
        }
    }
}

/** A card's capture over the page while its row is scrolled or turned out of sight. It never steps aside with the top bar. */
@Composable
internal fun CardCaptureChip(capture: CardCapture, on: CardCapture.On, modifier: Modifier = Modifier) {
    val palette = LocalPalette.current
    Row(
        modifier.background(palette.surface, CircleShape).border(1.dp, palette.accent.copy(alpha = 0.5f), CircleShape)
            .padding(start = PhoneTheme.space4).testTag("capture-chip").semantics { contentDescription = on.words },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        CaptureDot()
        CaptureMarks(on.open)
        CaptureTimer(on.since)
        if (on.open.microphone) CaptureBars(capture)
        Box(
            Modifier.size(44.dp).clickable(role = Role.Button, onClick = capture::stop).testTag("capture-chip-stop")
                .semantics { contentDescription = PhoneMessages.`captureStopCard`() },
            contentAlignment = Alignment.Center,
        ) { Box(Modifier.size(12.dp).background(palette.danger, RoundedCornerShape(2.dp))) }
    }
}
