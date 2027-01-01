package com.getinfinitary.app

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneCardLinks
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import kotlinx.coroutines.launch

/**
 * The card's share controls on its bar, open or past, before its size and Report (docs/android.md, "Sharing a card as a
 * link"): the count of what came in from a shared card's links, which opens From the link whenever the computer lists
 * card-link-input, even with sharing turned off, as on the Mac; and the card menu, only while the computer lists sharing
 * cards and has not turned it off (`links`).
 */
@Composable
internal fun CardShareControls(session: PhoneSession, card: PhoneCard, links: PhoneCardLinks.View?, counts: PhoneCardLinks.Counts?) {
    counts?.let { LinkInputCount(session, card, it) }
    if (links != null && !links.disabled) CardMenuButton(session, card)
}

/** The card menu: it asks the computer how the card stands as it opens, then offers Share and, with a link, Copy link. */
@Composable
private fun CardMenuButton(session: PhoneSession, card: PhoneCard) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var open by remember(card.id) { mutableStateOf(false) }
    var state by remember(card.id) { mutableStateOf<PhoneCardLinks.ShareState?>(null) }
    var failed by remember(card.id) { mutableStateOf(false) }
    var sharing by rememberSaveable(card.id) { mutableStateOf(false) }
    val words = PhoneMessages.`cardShareMenu`()
    // The button's press and a tap the card's scroll took (`tapThroughScroll`) can both arrive; the menu opens once.
    fun openMenu() {
        if (open) return
        open = true
        state = null
        failed = false
        scope.launch {
            val read = session.cardShareState(card.id)
            state = read
            failed = read == null
        }
    }
    Box {
        IconButton(
            onClick = ::openMenu,
            modifier = Modifier.size(CARD_BAR).tapThroughScroll(enabled = true, onTap = ::openMenu).testTag("card-menu")
                .semantics { contentDescription = words },
        ) {
            Icon(PhoneIcons.ellipsis, contentDescription = null, tint = palette.secondary, modifier = Modifier.size(18.dp))
        }
        DropdownMenu(open, onDismissRequest = { open = false }, containerColor = palette.panel, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
            for (row in PhoneCardLinks.menuRows(state, failed)) when (row) {
                PhoneCardLinks.MenuRow.Reading -> MenuLine(PhoneMessages.`cardShareReading`(), enabled = false, tag = "card-menu-reading") {}
                PhoneCardLinks.MenuRow.NotOffered -> MenuLine(PhoneMessages.`cardShareNotOffered`(), enabled = false, tag = "card-menu-not-offered") {}
                PhoneCardLinks.MenuRow.Closed -> MenuLine(PhoneMessages.`cardShareClosed`(), enabled = false, tag = "card-menu-closed") {}
                PhoneCardLinks.MenuRow.Share -> MenuLine(PhoneMessages.`cardShareOpen`(), tag = "card-share") { open = false; sharing = true }
                PhoneCardLinks.MenuRow.CopyLink -> MenuLine(PhoneMessages.`cardShareCopyLink`(), tag = "card-copy-link") {
                    open = false
                    state?.link?.let { copyLink(context, it.url) }
                }
            }
        }
    }
    if (sharing) ShareSheet(session, card.id) { sharing = false }
}

@Composable
private fun MenuLine(words: String, tag: String, enabled: Boolean = true, onClick: () -> Unit) {
    val palette = LocalPalette.current
    DropdownMenuItem(
        text = { Text(words, style = PhoneFonts.callout, color = if (enabled) palette.text else palette.secondary) },
        onClick = onClick, enabled = enabled, modifier = Modifier.testTag(tag),
    )
}

/**
 * The count of votes and notes from a shared card's links, which opens From the link. A note's Use in my reply goes into
 * the card's own unsent reply, or, on a past card with no reply of its own, into the message box.
 */
@Composable
private fun LinkInputCount(session: PhoneSession, card: PhoneCard, counts: PhoneCardLinks.Counts) {
    val palette = LocalPalette.current
    val quote = LocalCardOpeners.current?.quote
    var open by rememberSaveable(card.id) { mutableStateOf(false) }
    val words = PhoneCardLinks.countWords(counts.votes, counts.notes)
    val label = PhoneMessages.`cardLinkInputOpen`(`counts` = words)
    Text(
        words, style = PhoneFonts.caption, color = palette.secondary, maxLines = 1,
        modifier = Modifier.heightIn(min = CARD_BAR)
            .clickable(role = Role.Button, onClickLabel = label) { open = true }
            .tapThroughScroll(enabled = true, onTap = { open = true })
            .wrapContentHeight()
            .border(1.dp, palette.line, RoundedCornerShape(PhoneTheme.controlRadius))
            .padding(horizontal = PhoneTheme.space2, vertical = 4.dp)
            .semantics { contentDescription = label }.testTag("card-link-input"),
    )
    if (open) LinkInputSheet(session, card.id, onUse = { said ->
        if (card.isPast) quote?.invoke(said)
        else session.drafts.type(card.id, PhoneCardLinks.putInReply(session.drafts.words.value[card.id].orEmpty(), said))
    }) { open = false }
}
