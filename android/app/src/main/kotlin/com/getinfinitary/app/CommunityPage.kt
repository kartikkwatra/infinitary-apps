package com.getinfinitary.app

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCommunity
import com.getinfinitary.kit.PhoneCommunityPage
import kotlinx.coroutines.launch

/**
 * Settings → Community on the phone, the iPhone's `PhoneCommunityView` (docs/android/community.md): a switch between Find,
 * what people share, Added, what this person took, and Mine, what they made, each kind its own section with its rows'
 * presses, and the project's pages under Find. A shared item opens on its own page ([CommunityItemPage]). `press` sends a row's press, whose card its owner shows on Home, and `open` opens an
 * item, which takes this page away before the item's files are read. `changes`
 * is off while this phone may only read or its computer is out of reach.
 */
@Composable
internal fun CommunityPage(
    page: PhoneCommunityPage, community: PhoneCommunity, changes: Boolean, open: (PhoneCommunityPage.Open) -> Unit,
    press: (PhoneCommunityPage.Press, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val palette = LocalPalette.current
    val pressing by community.pressing.collectAsState()
    var words by rememberSaveable { mutableStateOf("") }
    var asking by remember { mutableStateOf<Pair<String, PhoneCommunityPage.Press>?>(null) }
    LaunchedEffect(words) { community.find(words) }
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4)) {
        page.sides?.let { sides ->
            Pills(sides.choices, sides.value, tag = "community-sides") { choice ->
                PhoneCommunity.Side.entries.find { it.word == choice }?.let { scope.launch { community.choose(it) } }
            }
        }
        page.find?.let { find ->
            Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3)) {
                PhoneField(
                    words, { words = it }, find.label, tag = "community-find", singleLine = true, label = find.label,
                    modifier = Modifier.onPreviewKeyEvent { event ->
                        if (event.key != Key.Escape || words.isEmpty()) return@onPreviewKeyEvent false
                        if (event.type == KeyEventType.KeyDown) words = ""
                        true
                    },
                )
                find.kinds?.let { kinds ->
                    Pills(kinds.choices, kinds.value, tag = "community-kinds") { scope.launch { community.chooseKind(it) } }
                }
                find.order?.let { order -> OrderMenu(order) { scope.launch { community.chooseOrder(it) } } }
            }
        }
        page.notice?.let { notice ->
            Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                NoteLine(notice.text, tag = "community-notice")
                notice.retry?.let { label -> PhoneButton(label, tag = "community-retry") { scope.launch { community.read(fresh = true) } } }
            }
        }
        page.none?.let { NoteLine(it, tag = "community-none") }
        for (section in page.sections) CommunitySection(
            section, community, enabled = { changes && it !in pressing }, open = open,
            press = { one, row -> if (one.ask != null) asking = row to one else press(one, row) },
        ) { scope.launch { community.more(section) } }
        page.links?.let { CommunityLinks(it) }
    }
    asking?.let { (row, one) ->
        val ask = one.ask ?: return@let
        AlertDialog(
            modifier = Modifier.semantics { testTagsAsResourceId = true },
            onDismissRequest = { asking = null },
            containerColor = palette.panel,
            title = { Text(ask.question, style = PhoneFonts.headline, color = palette.text) },
            dismissButton = { PhoneButton(ask.keep, tag = "community-remove-keep") { asking = null } },
            confirmButton = {
                PhoneButton(ask.confirm, danger = true, tag = "community-remove-confirm") {
                    asking = null
                    press(one, row)
                }
            },
        )
    }
}

/** The order of Find's rows, opened from the one chosen. */
@Composable
private fun OrderMenu(order: PhoneCommunityPage.Choices, choose: (String) -> Unit) {
    val palette = LocalPalette.current
    var open by remember { mutableStateOf(false) }
    val words = order.choices.firstOrNull { it.value == order.value }?.label.orEmpty()
    Box {
        Row(
            Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(PhoneTheme.controlRadius))
                .clickable(role = Role.DropdownList, onClickLabel = order.name) { open = true }.testTag("community-order"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(words, style = PhoneFonts.callout, color = palette.accent)
            Icon(PhoneIcons.chevronDown, contentDescription = null, tint = palette.accent, modifier = Modifier.size(16.dp))
        }
        DropdownMenu(open, onDismissRequest = { open = false }, containerColor = palette.panel, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
            for (choice in order.choices) DropdownMenuItem(
                text = { Text(choice.label, style = PhoneFonts.callout, color = if (choice.value == order.value) palette.accent else palette.text) },
                onClick = { open = false; choose(choice.value) },
                modifier = Modifier.testTag("community-order-${choice.value}").semantics { selected = choice.value == order.value },
            )
        }
    }
}

/** One kind of item on the side shown: its heading, its rows and the way to those left out. */
@Composable
private fun CommunitySection(
    section: PhoneCommunityPage.Section, community: PhoneCommunity, enabled: (String) -> Boolean, open: (PhoneCommunityPage.Open) -> Unit,
    press: (PhoneCommunityPage.Press, String) -> Unit, more: () -> Unit,
) {
    val palette = LocalPalette.current
    Column(Modifier.testTag("community-section-${section.id}"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        SectionLabel(section.label)
        section.empty?.let { NoteLine(it, palette.muted, tag = "community-empty-${section.id}") }
        // Panels under Find come as pictures.
        if (section.rows.isNotEmpty() && section.rows.all { it.pictures != null }) PanelTiles(section.rows) { row, size ->
            PanelTile(row, community, enabled(row.id), open, press, size)
        } else if (section.rows.isNotEmpty()) Rows(section.rows) { row ->
            @Composable
            fun Presses() {
                for (one in row.presses) PhoneButton(
                    one.label, danger = one.kind == "remove", enabled = enabled(row.id), tag = "community-${one.kind}-${row.id}", spoken = one.name,
                ) { press(one, row.id) }
            }
            // One short button stands beside the row's words. Two, or Mine's long Share new version, would squeeze them, so
            // they go under, and Mine's Share with them to keep its rows alike.
            val beside = row.presses.size == 1 && row.presses[0].kind != "share"
            CommunityRow(
                row.name, row.lines, "community-item-${row.id}", open = row.open?.let { { open(it) } },
                below = {
                    row.facts?.let { facts ->
                        FlowRow(
                            Modifier.semantics(mergeDescendants = true) {}.testTag("community-facts-${row.id}"),
                            horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
                        ) { for (fact in facts) Text(fact, style = PhoneFonts.caption, color = palette.secondary) }
                    }
                    ErrorLine(row)
                    if (!beside && row.presses.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) { Presses() }
                },
            ) {
                StateWord(row)
                if (beside) Presses()
            }
        }
        section.more?.let { PhoneButton(it.label, tag = "community-more-${section.id}", onClick = more) }
    }
}

@Composable
private fun StateWord(row: PhoneCommunityPage.Row) {
    row.state?.let {
        Text(it, style = PhoneFonts.caption, color = LocalPalette.current.secondary, modifier = Modifier.testTag("community-state-${row.id}"))
    }
}

@Composable
private fun ErrorLine(row: PhoneCommunityPage.Row) {
    row.error?.let {
        Text(it, style = PhoneFonts.caption.ownDirectionFromLeading(), color = LocalPalette.current.warning, modifier = Modifier.testTag("community-error-${row.id}"))
    }
}

/**
 * Tiles of one width, each line as tall as its tallest: two beside each other on a phone and more on a tablet, or one where
 * the text is set too large for two.
 */
@Composable
private fun PanelTiles(rows: List<PhoneCommunityPage.Row>, tile: @Composable (PhoneCommunityPage.Row, Modifier) -> Unit) {
    val least = 130.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
    val gap = PhoneTheme.space4
    BoxWithConstraints(Modifier.fillMaxWidth().padding(top = PhoneTheme.space2)) {
        val columns = ((maxWidth + gap) / (least + gap)).toInt().coerceAtLeast(1)
        Column(verticalArrangement = Arrangement.spacedBy(gap)) {
            for (line in rows.chunked(columns)) Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(gap)) {
                for (row in line) tile(row, Modifier.weight(1f).fillMaxHeight())
                repeat(columns - line.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

/** A panel as its picture, with its name and its lines, then its facts and its button at the foot of the line of tiles. */
@Composable
private fun PanelTile(
    row: PhoneCommunityPage.Row, community: PhoneCommunity, enabled: Boolean, open: (PhoneCommunityPage.Open) -> Unit,
    press: (PhoneCommunityPage.Press, String) -> Unit, size: Modifier,
) {
    val palette = LocalPalette.current
    Column(size, verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Column(
            Modifier.clip(RoundedCornerShape(PhoneTheme.controlRadius))
                .then(row.open?.let { item -> Modifier.clickable(role = Role.Button) { open(item) } } ?: Modifier.semantics(mergeDescendants = true) {})
                .testTag("community-item-${row.id}"),
            verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
        ) {
            row.pictures?.let { CommunityPicture(it, row.name, row.id, community) }
            CommunityWords(row.name, row.lines)
        }
        Spacer(Modifier.weight(1f))
        for (fact in row.facts.orEmpty()) Text(
            fact, style = PhoneFonts.caption, color = palette.secondary, modifier = Modifier.testTag("community-facts-${row.id}"),
        )
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3)) {
            StateWord(row)
            for (one in row.presses) PhoneButton(
                one.label, enabled = enabled, tag = "community-${one.kind}-${row.id}", spoken = one.name,
            ) { press(one, row.id) }
        }
        ErrorLine(row)
    }
}

/** The project's own pages, each opened in the phone's browser. */
@Composable
private fun CommunityLinks(links: PhoneCommunityPage.Links) {
    // A phone with no app for https links makes openUri throw; the press then does nothing.
    val browser = LocalUriHandler.current
    Column(Modifier.testTag("community-links"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        SectionLabel(links.label)
        Rows(links.rows) { link ->
            CommunityRow(link.title, listOf(link.line), "community-row-${link.id}") {
                PhoneButton(links.open, tag = "community-${link.id}", spoken = link.name) { runCatching { browser.openUri(link.url) } }
            }
        }
    }
}

/** A name over its lines, with a small chevron after the name of a row that opens. */
@Composable
private fun CommunityWords(title: String, lines: List<String>, opens: Boolean = false) {
    val palette = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = PhoneFonts.body.ownDirectionFromLeading(), color = palette.text, modifier = Modifier.weight(1f, fill = false))
            if (opens) RowChevron()
        }
        for (line in lines) Text(line, style = PhoneFonts.caption.ownDirectionFromLeading(), color = palette.secondary)
    }
}

/** A row's words, read as one and opening its page where it has one, with one control or word after them. */
@Composable
private fun CommunityRow(
    title: String, lines: List<String>, tag: String, open: (() -> Unit)? = null, below: @Composable () -> Unit = {}, trailing: @Composable () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space3),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Box(
                (if (open != null) Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = open)
                else Modifier.semantics(mergeDescendants = true) {}).testTag(tag),
            ) { CommunityWords(title, lines, opens = open != null) }
            below()
        }
        trailing()
    }
}
