package com.getinfinitary.app

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.color.ColorProvider as DayAndNight
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontFamily
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.getinfinitary.kit.FACT_GAP
import com.getinfinitary.kit.PhoneFormats
import com.getinfinitary.kit.PhoneGlance
import com.getinfinitary.kit.PhoneGlanceLink
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSampleHome
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import android.icu.text.NumberFormat
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/**
 * The home screen widget (docs/android.md, "The home screen widget"), drawn as the iPhone's Home Screen widget draws it:
 * while cards wait each size lists them; with none waiting it shows the first mate with its working crew; a phone that
 * shows no computer says to open Infinitary. Every size names the time its facts were true. It reads the record the app
 * and sealed pushes write (`PhoneGlanceStore.shown`) and holds nothing of its own.
 */
class InfinitaryWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(SMALL, MEDIUM, LARGE))
    override val previewSizeMode = SizeMode.Responsive(setOf(SMALL, MEDIUM, LARGE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val store = PhoneGlanceStore(context.noBackupFilesDir)
        val first = withContext(Dispatchers.IO) { store.shown() }
        provideContent {
            // Glance keeps a session open for a while and `updateAll` only recomposes it, never calling provideGlance
            // again, so the record is read again inside the composition each time the app writes it.
            val writes by written.collectAsState()
            val glance by produceState(first, writes) { value = withContext(Dispatchers.IO) { store.shown() } }
            GlanceContent(glance, System.currentTimeMillis().toDouble())
        }
    }

    /** The widget picker's preview, from the sample's made-up work, so it shows no title of the person's own. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        val glance = PhoneSampleHome().glance()
        provideContent { GlanceContent(glance, glance.at) }
    }

    companion object {
        val SMALL = DpSize(110.dp, 110.dp)
        val MEDIUM = DpSize(250.dp, 110.dp)
        val LARGE = DpSize(250.dp, 250.dp)

        /** Counts the app's writes, which an open session reads the record again on. */
        private val written = MutableStateFlow(0)

        /** Draws every placed widget again from the record; the app calls it after each write. */
        suspend fun redraw(context: Context) {
            written.update { it + 1 }
            InfinitaryWidget().updateAll(context)
        }

        /**
         * Hands the widget picker its preview on Android 15 and later, once per install of a version: Android limits how
         * often an app may set it.
         */
        suspend fun publishPreview(context: Context, version: String?) {
            if (android.os.Build.VERSION.SDK_INT < 35) return
            val saved = context.getSharedPreferences("widget", Context.MODE_PRIVATE)
            if (saved.getString(PREVIEW, null) == version) return
            val set = runCatching { GlanceAppWidgetManager(context).setWidgetPreviews(InfinitaryWidgetReceiver::class) }.getOrNull()
            if (set == GlanceAppWidgetManager.SET_WIDGET_PREVIEWS_RESULT_SUCCESS) saved.edit().putString(PREVIEW, version).apply()
        }

        private const val PREVIEW = "preview"
    }
}

class InfinitaryWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = InfinitaryWidget()
}

/** The colors the widget draws with: the record's palette for each base, or the app's built-in Dark and Light. */
class GlanceColors(colors: PhoneGlance.Colors?) {
    private val dark = colors?.dark
    private val light = colors?.light
    val background = pick(dark?.background, light?.background, PhoneGlanceColors.dark.background, PhoneGlanceColors.light.background)
    val surface = pick(dark?.surface, light?.surface, PhoneGlanceColors.dark.surface, PhoneGlanceColors.light.surface)
    val line = pick(dark?.line, light?.line, PhoneGlanceColors.dark.line, PhoneGlanceColors.light.line)
    val text = pick(dark?.text, light?.text, PhoneGlanceColors.dark.text, PhoneGlanceColors.light.text)
    val secondary = pick(dark?.secondary, light?.secondary, PhoneGlanceColors.dark.secondary, PhoneGlanceColors.light.secondary)
    val muted = pick(dark?.muted, light?.muted, PhoneGlanceColors.dark.muted, PhoneGlanceColors.light.muted)
    val accent = pick(dark?.accent, light?.accent, PhoneGlanceColors.dark.accent, PhoneGlanceColors.light.accent)
    val hot = pick(dark?.hot, light?.hot, PhoneGlanceColors.dark.hot, PhoneGlanceColors.light.hot)
    val wire = pick(dark?.wire, light?.wire, PhoneGlanceColors.dark.wire, PhoneGlanceColors.light.wire)
    val wireDim = pick(dark?.wireDim, light?.wireDim, PhoneGlanceColors.dark.wireDim, PhoneGlanceColors.light.wireDim)

    companion object {
        /** The launcher picks the night color under the phone's dark theme, so the widget follows it without a redraw. */
        private fun pick(dark: String?, light: String?, shippedDark: String, shippedLight: String): ColorProvider =
            DayAndNight(
                day = light?.let(::color) ?: color(shippedLight) ?: Color.Gray,
                night = dark?.let(::color) ?: color(shippedDark) ?: Color.Gray,
            )

        /** `#rrggbbaa` as the app writes it; a color written differently, as a later app might, reads as none. */
        fun color(hex: String): Color? {
            if (hex.length != 9 || hex[0] != '#') return null
            val value = hex.drop(1).toLongOrNull(16) ?: return null
            fun part(shift: Int) = ((value shr shift) and 0xff).toInt() / 255f
            return Color(part(24), part(16), part(8), part(0))
        }
    }
}

/**
 * The record read for drawing: its counts, rows and links, and the time its facts were true. `roomy` is false at Android's
 * largest text sizes, where each size draws fewer rows and lines so every word it draws stays whole and the time stays.
 */
private class GlanceFacts(val glance: PhoneGlance, val computer: PhoneGlance.Computer, now: Double, val roomy: Boolean) {
    val time: String = PhoneFormats.since(glance.at, now)
    /** The large widget's corner: the computer's name and the time. */
    val place: String = if (computer.name.isEmpty()) time else "${computer.name}${FACT_GAP}$time"
    /** Cards are listed while any task waits or any card is open, such as a first mate's note that waits with no task. */
    val waiting: Boolean = glance.waiting > 0 || glance.cards.isNotEmpty()
    /** The headline is the Filter's total of tasks waiting on you, never the cards listed: one task can wait with several cards. */
    val count: String = NumberFormat.getIntegerInstance(PhoneFormats.locale).format(glance.waiting)

    fun link(card: PhoneGlance.Card) = PhoneGlanceLink.Card(card.id, computer.pin)
    fun link(task: PhoneGlance.Task) = PhoneGlanceLink.Task(task.id, computer.pin)

    /** The cards a size shows and how many more Home holds open beyond them. */
    fun cards(limit: Int): Pair<List<PhoneGlance.Card>, Int> {
        val shown = glance.cards.take(limit)
        return shown to maxOf(0, glance.open - shown.size)
    }
}

private object GlanceType {
    val count = 34.sp
    val headline = 17.sp
    val body = 14.sp
    val caption = 13.sp
    val micro = 10.sp
}

@Composable
fun GlanceContent(glance: PhoneGlance?, now: Double) {
    val colors = GlanceColors(glance?.colors)
    val size = LocalSize.current
    val roomy = LocalContext.current.resources.configuration.fontScale < CROWDED_TEXT
    val computer = glance?.computer
    Box(
        GlanceModifier.fillMaxSize().appWidgetBackground().cornerRadius(20.dp).background(colors.background).padding(14.dp),
    ) {
        when {
            glance == null || computer == null -> GlanceJoin(colors, large = size.height >= InfinitaryWidget.LARGE.height, small = size.width < InfinitaryWidget.MEDIUM.width, roomy)
            size.width >= InfinitaryWidget.LARGE.width && size.height >= InfinitaryWidget.LARGE.height ->
                GlanceLarge(GlanceFacts(glance, computer, now, roomy), colors)
            size.width >= InfinitaryWidget.MEDIUM.width -> GlanceMedium(GlanceFacts(glance, computer, now, roomy), colors)
            else -> GlanceSmall(GlanceFacts(glance, computer, now, roomy), colors)
        }
    }
}

/** The text size from which the widget draws fewer rows: 130% and above, where Android 14 and later reach 200%. */
private const val CROWDED_TEXT = 1.3f

/** Small: one tap target, the first waiting card or Home. At the largest text sizes the count stands alone above the time. */
@Composable
private fun GlanceSmall(facts: GlanceFacts, colors: GlanceColors) {
    val first = facts.glance.cards.firstOrNull()
    Column(GlanceModifier.fillMaxSize().clickable(opens(first?.let(facts::link) ?: PhoneGlanceLink.Home))) {
        if (facts.waiting) {
            GlanceCount(facts.count, colors, labelLines = if (facts.roomy) 2 else 1)
            first?.takeIf { facts.roomy }?.let {
                Spacer(GlanceModifier.height(6.dp))
                // Glance text takes one style, so the key cannot run into the title as it does on iOS. A key line of its
                // own, or a third title line, pushes the working row past the bottom edge in Arabic's taller lines; the
                // medium and large sizes show the key.
                Text(it.title, style = TextStyle(color = colors.text, fontSize = GlanceType.body), maxLines = 2)
            }
        } else {
            GlanceFirstMate(facts.glance.working, colors, GlanceModifier.fillMaxWidth().height(if (facts.roomy) 64.dp else 44.dp))
            Text(
                PhoneMessages.`cardOverlayNothing`(), GlanceModifier.fillMaxWidth().padding(top = 4.dp),
                style = TextStyle(color = colors.secondary, fontSize = GlanceType.caption, textAlign = TextAlign.Center),
                maxLines = if (facts.roomy) 2 else 1,
            )
        }
        Spacer(GlanceModifier.defaultWeight())
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            GlanceWorking(facts.glance.working, colors, GlanceModifier.defaultWeight())
            Text(facts.time, style = micro(colors.muted), maxLines = 1)
        }
    }
}

/**
 * Medium: the count on the start side, up to two waiting cards beside it; with none waiting, the first mate beside the
 * working tasks. At the largest text sizes one card of one line, and the count without the working line.
 */
@Composable
private fun GlanceMedium(facts: GlanceFacts, colors: GlanceColors) {
    Row(GlanceModifier.fillMaxSize().clickable(opens(PhoneGlanceLink.Home))) {
        Column(GlanceModifier.width(104.dp).fillMaxHeight()) {
            if (facts.waiting) GlanceCount(facts.count, colors, labelLines = if (facts.roomy) 2 else 1)
            else GlanceFirstMate(facts.glance.working, colors, GlanceModifier.fillMaxWidth().defaultWeight())
            if (facts.waiting) Spacer(GlanceModifier.defaultWeight())
            if (facts.waiting && facts.roomy) GlanceWorking(facts.glance.working, colors, GlanceModifier.padding(bottom = 4.dp))
            Text(facts.time, style = micro(colors.muted), maxLines = 1)
        }
        Spacer(GlanceModifier.width(12.dp))
        Box(GlanceModifier.width(1.dp).fillMaxHeight().background(colors.line)) {}
        Spacer(GlanceModifier.width(12.dp))
        Column(GlanceModifier.defaultWeight().fillMaxHeight()) {
            if (facts.waiting) {
                val (shown, more) = facts.cards(if (facts.roomy) 2 else 1)
                shown.forEach { card -> GlanceCardRow(card, lines = if (facts.roomy) 2 else 1, colors, GlanceModifier.clickable(opens(facts.link(card)))) }
                if (more > 0) Text(PhoneMessages.`phoneWidgetMore`(more), style = micro(colors.muted), maxLines = 1)
            } else {
                Text(PhoneMessages.`cardOverlayNothing`(), style = TextStyle(color = colors.text, fontSize = GlanceType.body), maxLines = 1)
                GlanceWorking(facts.glance.working, colors, GlanceModifier.padding(vertical = 4.dp))
                facts.glance.tasks.take(2).forEach { task -> GlanceTaskRow(task, colors, GlanceModifier.clickable(opens(facts.link(task)))) }
            }
        }
    }
}

/**
 * Large: up to three waiting cards, the working tasks and the message box; at the largest text sizes one card and one task
 * while cards wait, and the computer and the time on a line under the count.
 */
@Composable
private fun GlanceLarge(facts: GlanceFacts, colors: GlanceColors) {
    Column(GlanceModifier.fillMaxSize().clickable(opens(PhoneGlanceLink.Home))) {
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            if (facts.waiting) {
                Text(facts.count, style = TextStyle(color = colors.text, fontSize = GlanceType.count, fontWeight = FontWeight.Normal), maxLines = 1)
                Spacer(GlanceModifier.width(8.dp))
                Text(
                    PhoneMessages.`phoneWorkStateWaitingOnYou`(), GlanceModifier.padding(bottom = 6.dp),
                    style = TextStyle(color = colors.secondary, fontSize = GlanceType.body), maxLines = 1,
                )
            } else {
                Text(
                    PhoneMessages.`cardOverlayNothing`(),
                    style = TextStyle(color = colors.text, fontSize = GlanceType.headline, fontWeight = FontWeight.Medium), maxLines = 1,
                )
            }
            if (facts.roomy) {
                Spacer(GlanceModifier.width(8.dp))
                Text(
                    facts.place, GlanceModifier.defaultWeight().padding(bottom = 6.dp),
                    style = TextStyle(color = colors.muted, fontSize = GlanceType.micro, fontFamily = FontFamily.Monospace, textAlign = TextAlign.End),
                    maxLines = 1,
                )
            }
        }
        // At the largest text sizes the corner has no room beside the count, so the computer and the time take a line of their own.
        if (!facts.roomy) Text(facts.place, style = micro(colors.muted), maxLines = 1)
        // Glance draws at most ten children in one row or column, so each group of rows is a column of its own.
        Column(GlanceModifier.fillMaxWidth().padding(top = 4.dp, bottom = 4.dp)) {
            if (facts.waiting) {
                val (shown, more) = facts.cards(if (facts.roomy) 3 else 1)
                shown.forEach { card -> GlanceCardRow(card, lines = 1, colors, GlanceModifier.clickable(opens(facts.link(card)))) }
                if (more > 0) Text(PhoneMessages.`phoneWidgetMore`(more), style = micro(colors.muted), maxLines = 1)
            } else {
                GlanceFirstMate(facts.glance.working, colors, GlanceModifier.fillMaxWidth().height(if (facts.roomy) 88.dp else 64.dp))
            }
        }
        Box(GlanceModifier.fillMaxWidth().height(1.dp).background(colors.line)) {}
        Column(GlanceModifier.fillMaxWidth()) {
            GlanceWorking(facts.glance.working, colors, GlanceModifier.padding(vertical = 4.dp))
            facts.glance.tasks.take(if (facts.roomy || !facts.waiting) PhoneGlance.TASK_LIMIT else 1).forEach { task -> GlanceTaskRow(task, colors, GlanceModifier.clickable(opens(facts.link(task)))) }
        }
        Spacer(GlanceModifier.defaultWeight())
        GlanceMessageBox(colors, GlanceModifier.clickable(opens(PhoneGlanceLink.Message)))
    }
}

/**
 * No computer shown: the first mate and a line saying to open Infinitary. At the largest text sizes the line may take
 * four lines, and the small size draws it without the first mate.
 */
@Composable
private fun GlanceJoin(colors: GlanceColors, large: Boolean, small: Boolean, roomy: Boolean) {
    Column(
        GlanceModifier.fillMaxSize().clickable(opens(PhoneGlanceLink.Home)),
        verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // At the largest text sizes the small size's join line runs to four lines, which leave no room for the first mate.
        if (roomy || !small) GlanceFirstMate(0, colors, GlanceModifier.fillMaxWidth().height(if (large) 140.dp else 64.dp))
        Text(
            PhoneMessages.`phoneWidgetJoin`(), GlanceModifier.fillMaxWidth().padding(top = 6.dp),
            style = TextStyle(color = colors.secondary, fontSize = GlanceType.caption, textAlign = TextAlign.Center), maxLines = if (roomy) 3 else 4,
        )
    }
}

@Composable
private fun GlanceCount(count: String, colors: GlanceColors, labelLines: Int) {
    Column {
        Text(count, style = TextStyle(color = colors.text, fontSize = GlanceType.count, fontWeight = FontWeight.Normal), maxLines = 1)
        Text(PhoneMessages.`phoneWorkStateWaitingOnYou`(), style = TextStyle(color = colors.secondary, fontSize = GlanceType.caption), maxLines = labelLines)
    }
}

/** The working count beside the crew's ember dot, as Home's crew summary marks working. */
@Composable
private fun GlanceWorking(count: Int, colors: GlanceColors, modifier: GlanceModifier = GlanceModifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Image(ImageProvider(R.drawable.glance_dot), null, GlanceModifier.size(6.dp), colorFilter = ColorFilter.tint(colors.hot))
        Spacer(GlanceModifier.width(5.dp))
        Text(PhoneMessages.`phoneWidgetWorking`(count), style = micro(colors.secondary), maxLines = 1)
    }
}

/** A waiting card: its accent ring, its title, and its key, what it asks and its project on the line below. */
@Composable
private fun GlanceCardRow(card: PhoneGlance.Card, lines: Int, colors: GlanceColors, modifier: GlanceModifier) {
    Row(modifier.fillMaxWidth().padding(vertical = 2.dp)) {
        // The ring sits beside the title's first line.
        Box(GlanceModifier.padding(top = 6.dp)) {
            Image(ImageProvider(R.drawable.glance_ring), null, GlanceModifier.size(7.dp), colorFilter = ColorFilter.tint(colors.accent))
        }
        Spacer(GlanceModifier.width(6.dp))
        Column(GlanceModifier.defaultWeight()) {
            Text(card.title, style = TextStyle(color = colors.text, fontSize = GlanceType.body), maxLines = lines)
            Text(asked(card), style = micro(colors.muted), maxLines = 1)
        }
    }
}

private fun asked(card: PhoneGlance.Card): String {
    val ask = when (card.ask) {
        PhoneGlance.Ask.Merge -> PhoneMessages.`noticeReadyToMerge`()
        PhoneGlance.Ask.Decision -> PhoneMessages.`phoneRecordCardDecision`()
        PhoneGlance.Ask.Note -> PhoneMessages.`phoneRecordCardNote`()
    }
    return listOfNotNull(card.key, ask, card.project).joinToString(FACT_GAP)
}

@Composable
private fun GlanceTaskRow(task: PhoneGlance.Task, colors: GlanceColors, modifier: GlanceModifier) {
    Row(modifier.fillMaxWidth().padding(vertical = 1.dp), verticalAlignment = Alignment.CenterVertically) {
        Image(ImageProvider(R.drawable.glance_dot), null, GlanceModifier.size(6.dp), colorFilter = ColorFilter.tint(colors.hot))
        Spacer(GlanceModifier.width(6.dp))
        Text(task.key, style = micro(colors.muted), maxLines = 1)
        Spacer(GlanceModifier.width(4.dp))
        Text(task.title, GlanceModifier.defaultWeight(), style = TextStyle(color = colors.text, fontSize = GlanceType.body), maxLines = 1)
    }
}

/** The message box as Home draws it; a tap opens Home ready to type, and the widget itself takes no words. */
@Composable
private fun GlanceMessageBox(colors: GlanceColors, modifier: GlanceModifier) {
    // Glance draws no outline, so the line color shows through a 1 dp gap around the box's own fill.
    Box(modifier.fillMaxWidth().height(40.dp).cornerRadius(20.dp).background(colors.line).padding(1.dp)) {
    Row(
        GlanceModifier.fillMaxSize().cornerRadius(19.dp).background(colors.background).padding(start = 13.dp, end = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(PhoneMessages.`phoneComposerPlaceholder`(), GlanceModifier.defaultWeight(), style = TextStyle(color = colors.muted, fontSize = GlanceType.body), maxLines = 1)
        Box(
            GlanceModifier.size(26.dp).cornerRadius(13.dp).background(colors.surface),
            contentAlignment = Alignment.Center,
        ) {
            Image(ImageProvider(R.drawable.glance_send), null, GlanceModifier.size(12.dp), colorFilter = ColorFilter.tint(colors.secondary))
        }
    }
    }
}

/**
 * The first mate as Home draws it at rest, a tesseract in its settled pose, still: a widget plays no motion. Each working
 * task stands beside it as one ember dot, at most six. Glance draws no canvas, so each color is a white picture the
 * widget tints, which keeps the launcher's own day and night switch.
 */
@Composable
private fun GlanceFirstMate(working: Int, colors: GlanceColors, modifier: GlanceModifier) {
    val density = LocalContext.current.resources.displayMetrics.density
    val side = (88 * density).toInt().coerceAtLeast(1)
    val layers = GlanceTesseract.layers(side, minOf(working, 6))
    Box(modifier.semantics { contentDescription = PhoneMessages.`phoneCharacterFirstMate`() }, contentAlignment = Alignment.Center) {
        Image(ImageProvider(layers.far), null, GlanceModifier.fillMaxSize(), colorFilter = ColorFilter.tint(colors.wireDim))
        Image(ImageProvider(layers.near), null, GlanceModifier.fillMaxSize(), colorFilter = ColorFilter.tint(colors.wire))
        if (working > 0) Image(ImageProvider(layers.crew), null, GlanceModifier.fillMaxSize(), colorFilter = ColorFilter.tint(colors.hot))
    }
}

/** The tesseract's pictures, as the iPhone's `GlanceFirstMate` projects it. */
internal object GlanceTesseract {
    class Layers(val far: Bitmap, val near: Bitmap, val crew: Bitmap)

    private const val FIT = 0.8

    /** The sixteen corners of the unit tesseract, each coordinate ±1; bit k of the index sets axis k (x, y, z, w). */
    private val vertices: List<DoubleArray> = (0 until 16).map { i -> DoubleArray(4) { k -> if ((i shr k) and 1 == 1) 1.0 else -1.0 } }

    /** Home's settled pose (a 0.4 turn in x–w, 0.9 in y–z), seen in perspective from w and then from z. */
    fun project(p: DoubleArray, cx: Double, cy: Double, radius: Double): Pair<Double, Double> {
        val a = 0.4; val b = 0.9
        val x1 = p[0] * cos(a) - p[3] * sin(a); val w1 = p[0] * sin(a) + p[3] * cos(a)
        val y1 = p[1] * cos(b) - p[2] * sin(b); val z1 = p[1] * sin(b) + p[2] * cos(b)
        val k4 = 2.6 / (2.6 - w1 * 0.55); val k3 = 3.4 / (3.4 - z1 * k4 * 0.5)
        return (cx + x1 * k4 * k3 * radius) to (cy + y1 * k4 * k3 * radius)
    }

    fun layers(side: Int, crew: Int): Layers {
        val center = side / 2.0
        // Home draws the tesseract at 0.27 of its side in a frame that does not clip; a picture does, so the figure and
        // its crew are drawn four fifths as large to stay whole inside it.
        val points = vertices.map { project(it, center, center, side * 0.27 * FIT) }
        val unit = side / 88f
        fun edges(fourth: Boolean, width: Float): Bitmap {
            val bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ALPHA_8)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = width * unit; color = android.graphics.Color.WHITE }
            val canvas = Canvas(bitmap)
            for (i in 0 until 16) for (j in i + 1 until 16) {
                if (Integer.bitCount(i xor j) != 1) continue
                // Edges along the fourth axis join the inner cube to the outer one and draw dim, as on Home.
                if (((i xor j) == 8) != fourth) continue
                canvas.drawLine(points[i].first.toFloat(), points[i].second.toFloat(), points[j].first.toFloat(), points[j].second.toFloat(), paint)
            }
            return bitmap
        }
        val dots = Bitmap.createBitmap(side, side, Bitmap.Config.ALPHA_8)
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = android.graphics.Color.WHITE }
        val canvas = Canvas(dots)
        for (n in 0 until min(crew, 6)) {
            val angle = -Math.PI / 2 + n * 2 * Math.PI / 6 + Math.PI / 6
            canvas.drawCircle((center + cos(angle) * side * 0.46 * FIT).toFloat(), (center + sin(angle) * side * 0.42 * FIT).toFloat(), 2.5f * unit, fill)
        }
        return Layers(far = edges(fourth = true, width = 0.8f), near = edges(fourth = false, width = 1f), crew = dots)
    }
}

/** A tap that opens `link` in the app's one window, which reads it (`MainActivity.read`); the link carries ids only. */
@Composable
private fun opens(link: PhoneGlanceLink): Action {
    val context = LocalContext.current
    return actionStartActivity(
        Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW).setData(Uri.parse(link.url))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
}

private fun micro(color: ColorProvider) = TextStyle(color = color, fontSize = GlanceType.micro, fontFamily = FontFamily.Monospace)
