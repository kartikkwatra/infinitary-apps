package com.getinfinitary.app

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneTaskTime
import kotlin.math.max

/** The label column and the totals column's narrowest, as the Mac's grid keeps them, narrowed to a phone's width. */
private val LABEL = 116.dp
private val TOTAL = 64.dp

/** The text scale past which a lane's name and total move above its track. */
private const val STACK_SCALE = 1.3f

/**
 * A task record's Timeline tab, the iPhone's `PhoneTaskTimelineView` and the Mac's `TaskTimelineView`
 * (src/renderer/src/cards/TaskTimelineView.tsx), drawn from the detail read's `time` (`PhoneTaskTime`): the whole's
 * length, the clock's two ends, then one row per lane on one shared track with its total in mono, the picked lane's
 * stretches under the lanes, and the line saying lanes can overlap. A press on a lane picks it, as resting the pointer
 * on it or focusing it does on the Mac; each lane is a button, so the keyboard reaches it too.
 */
@Composable
internal fun TimelineContent(time: PhoneTaskTime) {
    val palette = LocalPalette.current
    var picked by rememberSaveable { mutableStateOf<String?>(null) }
    val (before, length, after) = time.wholeWords
    Column(Modifier.fillMaxWidth().testTag("task-timeline"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(
            buildAnnotatedString {
                append(before)
                withStyle(SpanStyle(fontFamily = PhoneFonts.data, color = palette.text)) { append(length) }
                append(after)
            },
            style = PhoneFonts.subheadline, color = palette.secondary, modifier = Modifier.testTag("task-time-whole"),
        )
        // Large text leaves no room beside the track, so each lane's name and total sit on a line above its track.
        val stacked = LocalDensity.current.fontScale > STACK_SCALE
        val trackStart = if (stacked) 4.dp else LABEL + PhoneTheme.space2 + 4.dp
        val column = totalsColumn(time)
        val trackEnd = if (stacked) 4.dp else column + PhoneTheme.space2 + 4.dp
        // The clock's end sits over the track's end. Where the two ends do not fit over the track, as a long language's
        // Now beside a small phone's narrow track, or a ten-day task's two dates, the end reaches over the totals' column
        // rather than break a word, and a date that is still too long wraps between its words. `ClockEnds` is the iPhone's.
        Layout(
            content = {
                Text(time.moment(time.from), style = PhoneFonts.mono, color = palette.small)
                Text(time.end(), style = PhoneFonts.mono, color = palette.small, textAlign = TextAlign.End)
            },
            modifier = Modifier.fillMaxWidth().padding(start = trackStart, end = 4.dp).clearAndSetSemantics {},
        ) { (from, end), constraints ->
            val reach = constraints.maxWidth
            val gap = PhoneTheme.space2.roundToPx()
            val track = reach - (trackEnd - 4.dp).roundToPx()
            val loose = constraints.copy(minWidth = 0)
            // Each end keeps at least half the room, so a date wraps between its words before a word breaks.
            val last = end.measure(loose.copy(maxWidth = max(reach / 2, reach - gap - from.maxIntrinsicWidth(constraints.maxHeight)).coerceIn(0, reach)))
            val first = from.measure(loose.copy(maxWidth = (reach - gap - last.width).coerceAtLeast(0)))
            val right = if (first.width + gap + last.width <= track) track else reach
            layout(reach, max(first.height, last.height)) {
                first.placeRelative(0, 0)
                last.placeRelative(right - last.width, 0)
            }
        }
        Column(Modifier.fillMaxWidth().semantics { contentDescription = PhoneMessages.taskTimeTitle() }) {
            for (lane in time.lanes) {
                val on = picked == lane.lane.raw
                val row = Modifier.fillMaxWidth().heightIn(min = 44.dp).clip(RoundedCornerShape(6.dp))
                    .background(if (on) palette.raised else Color.Transparent)
                    .clickable(role = Role.Button) { picked = if (on) null else lane.lane.raw }
                    .semantics { contentDescription = PhoneTaskTime.laneRead(lane); selected = on }
                    .testTag("task-time-lane-${lane.lane.raw}").padding(horizontal = 4.dp)
                val name = @Composable { modifier: Modifier ->
                    Text(lane.lane.words, style = PhoneFonts.subheadline, color = palette.secondary, modifier = modifier.clearAndSetSemantics {})
                }
                val total = @Composable { modifier: Modifier ->
                    Text(PhoneTaskTime.length(lane.totalMs), style = PhoneFonts.mono, color = palette.secondary, maxLines = 1,
                        textAlign = TextAlign.End, modifier = modifier.clearAndSetSemantics { testTag = "task-time-total" })
                }
                if (stacked) {
                    Column(row.padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                            name(Modifier.weight(1f))
                            total(Modifier)
                        }
                        Track(time, lane, Modifier.fillMaxWidth())
                    }
                } else {
                    Row(row.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                        name(Modifier.width(LABEL))
                        Track(time, lane, Modifier.weight(1f))
                        total(Modifier.width(column))
                    }
                }
            }
        }
        time.lanes.firstOrNull { it.lane.raw == picked }?.let { lane ->
            Text(time.stretches(lane), style = PhoneFonts.mono, color = palette.small,
                modifier = Modifier.padding(start = trackStart).testTag("task-time-stretches"))
        }
        Text(PhoneMessages.taskTimeOverlap(), style = PhoneFonts.caption, color = palette.small)
    }
}

/**
 * The totals' column: as wide as the widest total and never narrower than [TOTAL], so every total stands whole, a long
 * language's `23 godz. 59 min` too, and every row's track ends at one edge.
 */
@Composable
private fun totalsColumn(time: PhoneTaskTime): Dp {
    val measurer = rememberTextMeasurer()
    val style = LocalTextStyle.current.merge(PhoneFonts.mono)
    val widest = time.lanes.maxOf { measurer.measure(PhoneTaskTime.length(it.totalMs), style, maxLines = 1, softWrap = false).size.width }
    return maxOf(TOTAL, with(LocalDensity.current) { widest.toDp() })
}

/** The lane's stretches as bars on the shared track, each at its place in the whole, from the reading side's start. */
@Composable
private fun Track(time: PhoneTaskTime, lane: PhoneTaskTime.LaneRead, modifier: Modifier) {
    val palette = LocalPalette.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Canvas(modifier.height(10.dp).clip(RoundedCornerShape(3.dp)).background(palette.surface)) {
        for (span in lane.spans) {
            val (start, width) = time.place(span)
            val w = max(2.dp.toPx(), (width * size.width).toFloat())
            val x = (start * size.width).toFloat().let { if (rtl) size.width - it - w else it }
            bar(lane.lane, Offset(x, 0f), Size(w, size.height), palette)
        }
    }
}

/** Each lane's mark, the Mac's colors: Working the accent, Merging outlined in it, Nothing recorded dashed. */
private fun DrawScope.bar(lane: PhoneTaskTime.Lane, at: Offset, size: Size, palette: PhonePalette) {
    val line = 1.dp.toPx()
    val inside = Offset(at.x + line / 2, at.y + line / 2)
    val insideSize = Size(max(0f, size.width - line), max(0f, size.height - line))
    when (lane) {
        PhoneTaskTime.Lane.working -> drawRect(palette.accent, at, size)
        PhoneTaskTime.Lane.checks -> drawRect(palette.secondary, at, size)
        PhoneTaskTime.Lane.review -> drawRect(palette.idle, at, size)
        PhoneTaskTime.Lane.waitingOnYou -> drawRect(palette.warning, at, size)
        PhoneTaskTime.Lane.waitingOnWork, PhoneTaskTime.Lane.waitingForStart, PhoneTaskTime.Lane.waitingInLine ->
            drawRect(palette.muted, at, size)
        PhoneTaskTime.Lane.merging -> {
            drawRect(palette.accentDim, at, size)
            drawRect(palette.accent, inside, insideSize, style = Stroke(line))
        }
        PhoneTaskTime.Lane.nothingRecorded ->
            drawRect(palette.lineStrong, inside, insideSize, style = Stroke(line, pathEffect = PathEffect.dashPathEffect(floatArrayOf(3 * line, 2 * line))))
    }
}
