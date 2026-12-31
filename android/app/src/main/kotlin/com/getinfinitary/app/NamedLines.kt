package com.getinfinitary.app

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCardLinks
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneNamedLine

/**
 * Sentences that name a few of a list and count the rest, as the Mac's `NamedLines` (docs/named-lists.md): while none
 * leaves a name out they read on as one text, and otherwise each stands on its own line with a button under it that opens
 * every name as a row. `scroll` keeps the open rows inside a short box, for a bar with buttons under it.
 */
@Composable
internal fun NamedLines(lines: List<PhoneNamedLine>, style: TextStyle, color: Color, tag: String, scroll: Boolean = false) {
    if (lines.all { it.rows.isEmpty() }) {
        Text(PhoneNamedLine.text(lines), style = style, color = color, modifier = Modifier.testTag(tag))
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        lines.forEachIndexed { index, line ->
            Text(line.text, style = style, color = color, modifier = Modifier.testTag(if (index == 0) tag else "$tag-$index"))
            if (line.rows.isNotEmpty()) NamesMore(line.rows, "$tag-more-$index", scroll)
        }
    }
}

/** The button under a sentence that leaves names out, and every name once it is pressed. */
@Composable
internal fun NamesMore(rows: List<String>, tag: String, scroll: Boolean = false) {
    var open by rememberSaveable(tag) { mutableStateOf(false) }
    Column {
        NamesToggle(rows.size, open, tag) { open = !open }
        if (open) NameRows(rows, "$tag-rows", if (scroll) Modifier.heightIn(max = 180.dp).verticalScroll(rememberScrollState()) else Modifier)
    }
}

/** Show all N, or Show fewer once open. */
@Composable
private fun NamesToggle(count: Int, open: Boolean, tag: String, toggle: () -> Unit) {
    Row(Modifier.clickable(role = Role.Button, onClick = toggle).heightIn(min = 48.dp).testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Text(if (open) PhoneMessages.`uiListShowFewer`() else PhoneMessages.`uiNamesShowAll`(`count` = count), style = PhoneFonts.callout, color = LocalPalette.current.accent)
    }
}

/** Every name of a list, one to a row. */
@Composable
private fun NameRows(names: List<String>, tag: String, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().testTag(tag), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (name in names) Text(name, style = PhoneFonts.callout.ownDirectionFromLeading(), color = LocalPalette.current.text)
    }
}

/** A few task keys, each its own link, and the rest behind Show all. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun KeyRow(keys: List<String>, tag: String, link: @Composable (String) -> Unit) {
    var open by rememberSaveable(tag) { mutableStateOf(false) }
    val folds = keys.size > PhoneContract.namesInSentence
    Column {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3)) {
            for (key in if (folds && !open) keys.take(PhoneContract.namesInSentence) else keys) link(key)
        }
        if (folds) NamesToggle(keys.size, open, "$tag-more") { open = !open }
    }
}

/**
 * A list of files as one row that says its count and opens to one name a row, as the Mac's `NamesFold`: a list a sentence
 * would name whole starts open.
 */
@Composable
internal fun NamesFold(label: String, names: List<String>, tag: String) {
    val palette = LocalPalette.current
    var open by rememberSaveable(tag) { mutableStateOf(names.size <= PhoneContract.namesInSentence) }
    Column {
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }.heightIn(min = 48.dp)
                .semantics { stateDescription = if (open) PhoneMessages.`phoneTasksGroupExpanded`() else PhoneMessages.`phoneTasksGroupCollapsed`() }.testTag(tag),
            horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, style = PhoneFonts.subheadline, color = palette.secondary, modifier = Modifier.weight(1f))
            Text(PhoneCardLinks.number(names.size), style = PhoneFonts.mono, color = palette.small)
            Text(if (open) "▾" else "▸", style = PhoneFonts.caption, color = palette.small)
        }
        if (open) NameRows(names, "$tag-rows")
    }
}
