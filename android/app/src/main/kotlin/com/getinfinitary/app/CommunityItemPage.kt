package com.getinfinitary.app

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCommunity
import com.getinfinitary.kit.PhoneCommunityPage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * A shared item's own page, over the side of Community it was opened from, the iPhone's `PhoneCommunityItemPage`
 * (docs/android/community.md): its picture, what is in it, its versions and addresses, Report, and what else the same person
 * shares. `whole` names the lists a press opened whole, which the page's owner keeps while a file of it shows.
 */
@Composable
internal fun CommunityItemPage(
    item: PhoneCommunityPage.Item, community: PhoneCommunity, changes: Boolean, whole: List<String>, openWhole: (String) -> Unit,
    open: (PhoneCommunityPage.Open) -> Unit, press: (PhoneCommunityPage.Press, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val palette = LocalPalette.current
    val pressing by community.pressing.collectAsState()
    // A phone with no app for https links makes openUri throw; the press then does nothing.
    val browser = LocalUriHandler.current
    fun visit(url: String) { runCatching { browser.openUri(url) } }
    fun enter(door: PhoneCommunityPage.Door) {
        door.file?.let { community.read(file = it); return }
        door.open?.let(open)
    }
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4)) {
        Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
            PageName(item.name)
            item.by?.let { NoteLine(it, tag = "community-item-by") }
            item.line?.let {
                Text(it, style = PhoneFonts.body.ownDirectionFromLeading(), color = palette.text, modifier = Modifier.testTag("community-item-line"))
            }
            // The item's button or the word in place of one, then its adds, and why the last press came to nothing.
            if (item.adds != null || item.state != null || item.presses.isNotEmpty()) FlowRow(
                horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                for (one in item.presses) PhoneButton(
                    one.label, primary = true, enabled = changes && item.id !in pressing, tag = "community-${one.kind}-${item.id}", spoken = one.name,
                ) { press(one, item.id) }
                item.state?.let { NoteLine(it, tag = "community-item-state") }
                item.adds?.let { NoteLine(it, tag = "community-item-adds") }
            }
            item.error?.let { NoteLine(it, palette.warning, tag = "community-item-error") }
        }
        item.pictures?.let { CommunityPicture(it, item.name, item.id, community, whole = true) }
        item.notice?.let { notice ->
            Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                NoteLine(notice.text, tag = "community-item-notice")
                notice.retry?.let { label -> PhoneButton(label, tag = "community-item-retry") { scope.launch { community.lookAgain() } } }
            }
        }
        for (part in item.parts) Column(
            Modifier.testTag("community-part-${part.id}"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
        ) {
            SectionLabel(part.label)
            Rows(part.facts) { fact -> CommunityFact(fact, whole = fact.id in whole, { openWhole(fact.id) }, ::enter, ::visit) }
            part.note?.let { NoteLine(it, tag = "community-item-note") }
        }
        item.report?.let { report -> PhoneButton(report.label, tag = "community-report", spoken = report.name) { visit(report.url) } }
        item.more?.let { more ->
            val rest = more.rest.takeIf { "more" !in whole }
            Column(Modifier.testTag("community-more-by"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                SectionLabel(more.label)
                Rows(more.doors.upTo(rest)) { DoorRow(it, PhoneTheme.space4, ::enter) }
                rest?.let { PhoneButton(it.label, tag = "community-show-more-by") { openWhole("more") } }
            }
        }
    }
}

private fun <T> List<T>.upTo(rest: PhoneCommunityPage.Rest?) = if (rest == null) this else take(rest.shown)

/** One fact: its term over its lines, the files it opens, its address, and what opens the rest of it. */
@Composable
private fun CommunityFact(
    fact: PhoneCommunityPage.Fact, whole: Boolean, openWhole: () -> Unit, open: (PhoneCommunityPage.Door) -> Unit, visit: (String) -> Unit,
) {
    val palette = LocalPalette.current
    val rest = fact.rest.takeIf { !whole }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space3),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Column(
            Modifier.semantics(mergeDescendants = true) {}.testTag("community-says-${fact.id}"),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(fact.term, style = PhoneFonts.caption, color = palette.secondary)
            // The rest of a list of files is counted among its files, never among the line that names the others.
            for (line in fact.lines.orEmpty().upTo(rest.takeIf { fact.doors == null })) {
                Text(line, style = PhoneFonts.body.ownDirectionFromLeading(), color = palette.text)
            }
        }
        for (door in fact.doors.orEmpty().upTo(rest)) DoorRow(door, 0.dp, open)
        fact.link?.let { link ->
            Text(
                link.label, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.accent,
                modifier = Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { visit(link.url) }
                    .padding(vertical = PhoneTheme.space3).testTag("community-fact-${fact.id}"),
            )
        }
        rest?.let { PhoneButton(it.label, tag = "community-fact-${fact.id}", onClick = openWhole) }
    }
}

/** A line that opens something: its name, what it is for, and a chevron. A file's path is set as a path. */
@Composable
private fun DoorRow(door: PhoneCommunityPage.Door, inset: Dp, open: (PhoneCommunityPage.Door) -> Unit) {
    val palette = LocalPalette.current
    val path = door.file != null && door.name == door.file
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) { open(door) }
            .testTag(door.file?.let { "community-file-$it" } ?: "community-open-${door.id}")
            .padding(horizontal = inset, vertical = PhoneTheme.space2),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(door.name, style = (if (path) PhoneFonts.mono else PhoneFonts.body).ownDirectionFromLeading(), color = palette.text)
            door.line?.let { Text(it, style = PhoneFonts.caption.ownDirectionFromLeading(), color = palette.secondary) }
        }
        RowChevron()
    }
}

/** A file of a shared item, as it was read: plain words that can be selected and never run. */
@Composable
internal fun CommunityFilePage(file: PhoneCommunity.File) {
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4)) {
        PageName(file.name)
        SelectionContainer {
            Text(
                file.text, style = PhoneFonts.mono.ownDirection(), color = LocalPalette.current.text,
                modifier = Modifier.fillMaxWidth().testTag("community-file-text"),
            )
        }
    }
}

/**
 * A shared panel's picture in the phone's theme, asked for as it comes into view. Until it is read, and for good where there
 * is none, the panel's name stands in its place. Its own page shows the `whole` of it and what it shows; a tile, its top.
 */
@Composable
internal fun CommunityPicture(
    pictures: PhoneCommunityPage.Pictures, name: String, id: String, community: PhoneCommunity, whole: Boolean = false,
) {
    val palette = LocalPalette.current
    val dark = LocalDark.current
    val theme = pictures.themes.firstOrNull { it.theme == if (dark) "dark" else "light" }
    val readings by community.readings.collectAsState()
    var seen by remember { mutableStateOf(false) }
    var drawn by remember { mutableStateOf<Pair<String, ImageBitmap>?>(null) }
    val image = drawn?.takeIf { it.first == theme?.sha256 }?.second
    LaunchedEffect(theme?.sha256, seen, if (image == null) readings else null) {
        if (theme == null || !seen || image != null) return@LaunchedEffect
        val bytes = community.picture(theme.sha256, id) ?: return@LaunchedEffect
        val read = withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() }
        if (read != null) drawn = theme.sha256 to read
    }
    val ratio = if (whole && theme != null && theme.width > 0 && theme.height > 0) theme.width.toFloat() / theme.height else 4f / 3f
    val shape = RoundedCornerShape(PhoneTheme.controlRadius)
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Box(
            Modifier.then(if (whole) Modifier.widthIn(max = 440.dp) else Modifier).fillMaxWidth().aspectRatio(ratio).clip(shape)
                .background(palette.surface).border(1.dp, palette.line, shape)
                .onGloballyPositioned { if (!seen) seen = it.boundsInWindow().run { width > 0 && height > 0 } },
            contentAlignment = Alignment.Center,
        ) {
            if (image != null) Image(
                image, contentDescription = pictures.alt.takeIf { whole }, contentScale = ContentScale.Crop, alignment = Alignment.TopCenter,
                modifier = Modifier.fillMaxSize().testTag("community-picture-$id"),
            ) else Text(
                name, style = PhoneFonts.callout.ownDirection(), color = palette.secondary, textAlign = TextAlign.Center,
                // The name is read beside it already.
                modifier = Modifier.padding(PhoneTheme.space3).clearAndSetSemantics { testTag = "community-plain-$id" },
            )
        }
        if (whole && image != null) pictures.caption?.let { NoteLine(it, tag = "community-picture-caption") }
    }
}
