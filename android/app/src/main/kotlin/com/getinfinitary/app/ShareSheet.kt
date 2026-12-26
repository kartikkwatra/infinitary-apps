package com.getinfinitary.app

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.getinfinitary.kit.PhoneCardLinks
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneSession
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** How the Share sheet stands: the finished page and the choices it was built with, the card's link and the last refusal. */
internal data class ShareSheetState(
    val preview: PhoneCardLinks.Preview?,
    val choices: PhoneCardLinks.Choices?,
    val link: PhoneCardLinks.Link?,
    val refusal: String?,
    val busy: Boolean = false,
    val copied: Boolean = false,
    /** A choice changed since the link's copy was sent, so Update link has something to send. */
    val dirty: Boolean = false,
    /** The computer's live allowance, which follows every create and end; the preview's copy is as it was when built. */
    val allowance: PhoneCardLinks.Allowance? = null,
)

/** What the Share sheet's controls do; every choice but the name builds the page again at once. */
internal class ShareSheetActions(
    val change: (PhoneCardLinks.Choices) -> Unit,
    val name: (String) -> Unit,
    val nameDone: () -> Unit,
    val hideSelection: () -> Unit,
    val showDecision: (Boolean) -> Unit,
    val create: () -> Unit,
    val update: () -> Unit,
    val end: () -> Unit,
    val copy: () -> Unit,
    val close: () -> Unit,
)

/**
 * Share, the Mac's Share panel on the phone (docs/card-links.md, "Sharing from the app"; docs/android.md, "Sharing a
 * card as a link"): the finished page, the words the author hides, the private details found, pictures left out, the
 * name people see, what never leaves the computer and how long the link lasts. Nothing leaves until Create link, or
 * Update link on a card already shared; every other control only builds the page again. Each step is one request to
 * the computer, which seals and sends the copy; the phone's part after Create link is its own share sheet with the link.
 */
@Composable
internal fun ShareSheet(session: PhoneSession, cardId: String, onClose: () -> Unit) {
    val context = LocalContext.current
    val dark = LocalDark.current
    val colorTheme = LocalColorTheme.current
    val scope = rememberCoroutineScope()
    val live by session.cardLinks.collectAsState()
    var preview by remember { mutableStateOf<PhoneCardLinks.Preview?>(null) }
    var choices by remember { mutableStateOf<PhoneCardLinks.Choices?>(null) }
    var link by remember { mutableStateOf<PhoneCardLinks.Link?>(null) }
    var refusal by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    var dirty by remember { mutableStateOf(false) }
    var word by remember { mutableStateOf("") }
    var style by remember { mutableStateOf<String?>(null) }
    var selected by remember { mutableStateOf("") }
    var hideNext by remember { mutableStateOf(false) }
    val language = context.getString(R.string.catalog_language)
    val view = remember(WebRenderer.generation) { SharePreview(context, CardBody.assets(context, session)) }
    DisposableEffect(view) { onDispose { view.close() } }

    fun look(seen: String? = null): JsonObject = PhoneJson.obj(
        "style" to JsonPrimitive(style.orEmpty()),
        "language" to JsonPrimitive(language),
        "seen" to seen?.let(::JsonPrimitive),
    )

    fun build(next: PhoneCardLinks.Choices?) {
        scope.launch {
            when (val answer = session.sharePreview(cardId, next, look())) {
                is PhoneCardLinks.Answer.Done -> {
                    preview = answer.value
                    choices = answer.value.choices
                    link = answer.value.link
                }
                is PhoneCardLinks.Answer.Refused -> refusal = answer.refusal
            }
        }
    }

    fun change(next: PhoneCardLinks.Choices) {
        choices = next
        if (link != null) dirty = true
        build(next)
    }

    fun hide(text: String) {
        val now = choices ?: return
        PhoneCardLinks.hide(now.hide, text)?.let { change(now.copy(hide = it)) }
    }

    // A card revised while the sheet was open: the computer refused to send what the author has not seen, so the page is
    // drawn again from the card as it is now.
    fun refused(answer: String) {
        refusal = answer
        if (answer == "changed") build(choices)
    }

    val scale = PhoneTextSize.scale(context.resources.configuration.fontScale)
    val page = preview?.let { shown ->
        PhoneJson.obj(
            "title" to JsonPrimitive(shown.title),
            "html" to JsonPrimitive(shown.html),
            "theme" to JsonPrimitive(if (dark) "dark" else "light"),
            "colorTheme" to colorTheme,
            "language" to JsonPrimitive(language),
            "textScale" to JsonPrimitive(scale),
        )
    }

    // Keep the old height for layout only. A late message cannot stand for the replacement page.
    var drawn by remember(view) { mutableIntStateOf(0) }
    var ready by remember(view, page) { mutableStateOf(false) }
    LaunchedEffect(view, page) {
        if (page == null) return@LaunchedEffect
        view.onDrawn = { drawn = it; ready = true }
        view.show(page)
    }
    view.onSelection = { text ->
        selected = text
        if (hideNext && text.isNotEmpty()) { hideNext = false; hide(text) }
    }
    LaunchedEffect(view) {
        if (style == null) style = view.stylesheet()
        build(null)
    }

    fun create() {
        val now = choices ?: return
        busy = true
        refusal = null
        scope.launch {
            try {
                when (val made = session.createLink(cardId, now, look(preview?.digest))) {
                    is PhoneCardLinks.Answer.Done -> {
                        link = made.value
                        dirty = false
                        shareOut(context, made.value.url)
                    }
                    is PhoneCardLinks.Answer.Refused -> refused(made.refusal)
                }
            } finally { busy = false }
        }
    }

    fun update() {
        val now = choices ?: return
        val shared = link ?: return
        busy = true
        refusal = null
        scope.launch {
            try {
                when (val sent = session.updateLink(shared.id, now, look(preview?.digest))) {
                    is PhoneCardLinks.Answer.Done -> { link = sent.value; dirty = false }
                    is PhoneCardLinks.Answer.Refused -> {
                        refused(sent.refusal)
                        if (sent.refusal == "gone") link = null
                    }
                }
            } finally { busy = false }
        }
    }

    fun end() {
        val shared = link ?: return
        busy = true
        refusal = null
        scope.launch {
            try {
                when (val ended = session.endLink(shared.id)) {
                    is PhoneCardLinks.Answer.Done -> link = null
                    is PhoneCardLinks.Answer.Refused -> refusal = ended.refusal
                }
            } finally { busy = false }
        }
    }

    fun showDecision(on: Boolean) {
        val shared = link ?: return
        busy = true
        scope.launch {
            try {
                when (val shown = session.showDecision(shared.id, on)) {
                    is PhoneCardLinks.Answer.Done -> link = shown.value
                    is PhoneCardLinks.Answer.Refused -> refusal = shown.refusal
                }
            } finally { busy = false }
        }
    }

    val actions = ShareSheetActions(
        change = ::change,
        name = { typed -> choices = choices?.copy(name = typed.take(PhoneContract.shareName).ifEmpty { null }) },
        nameDone = { build(choices) },
        // The selection the page last reported, or, where the page reported none, the selection the page holds now,
        // which it reports back as its own pick and the sheet then hides.
        hideSelection = {
            if (selected.isNotEmpty()) hide(selected)
            else { hideNext = true; view.evaluateJavascript("window.phoneCard?.annotateSelection()", null) }
        },
        showDecision = ::showDecision,
        create = ::create,
        update = ::update,
        end = ::end,
        copy = { link?.let { copyLink(context, it.url); copied = true } },
        close = onClose,
    )
    val most = (LocalConfiguration.current.screenHeightDp / 2).dp
    PhoneSheet(frosted = false, onClose = onClose, tall = true) {
        // Hide words can stay in view after the preview scrolls away, so publish on the whole sheet.
        Box(Modifier.cardDrawn(ready)) {
            ShareSheetBody(
                ShareSheetState(preview, choices, link, refusal, busy, copied, dirty, live?.allowance),
                word = word, onWord = { word = it.take(PhoneContract.shareHiddenWord) }, actions = actions,
            ) {
                // A page made again after its renderer went is a new view, which the old view's place cannot hold.
                key(view) {
                    AndroidView(
                        factory = { view },
                        modifier = Modifier.fillMaxWidth().height(if (drawn > 0) minOf(drawn.dp, most) else most),
                    )
                }
            }
        }
    }
}

/**
 * The Share sheet's content, drawn from `state` alone, as the sheet shows it and its pictures draw it; `page` is the
 * finished page's view, which shows once the computer built the page.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ShareSheetBody(
    state: ShareSheetState,
    word: String,
    onWord: (String) -> Unit,
    actions: ShareSheetActions,
    page: @Composable () -> Unit,
) {
    val palette = LocalPalette.current
    val preview = state.preview
    val choices = state.choices
    val link = state.link
    val allowance = state.allowance ?: preview?.allowance
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState().also { PhoneMotion.Scroll(it) }).padding(horizontal = PhoneTheme.space4)
            .padding(bottom = PhoneTheme.space5).testTag("share-sheet"),
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(PhoneMessages.`cardShareTitle`(), style = PhoneFonts.headline, color = palette.text,
                modifier = Modifier.padding(top = PhoneTheme.space2).semantics { heading() })
            Text(PhoneMessages.`cardShareLead`(), style = PhoneFonts.subheadline, color = palette.secondary)
        }
        if (preview?.scripts == true) Text(PhoneMessages.`cardShareScripts`(), style = PhoneFonts.subheadline, color = palette.warning)
        if (preview != null) {
            val label = PhoneMessages.`cardSharePreview`()
            Box(
                Modifier.fillMaxWidth().border(1.dp, palette.line, RoundedCornerShape(PhoneTheme.controlRadius))
                    .background(palette.background, RoundedCornerShape(PhoneTheme.controlRadius)).padding(1.dp)
                    .semantics { contentDescription = label }.testTag("share-preview"),
            ) { page() }
        } else if (state.refusal == null) {
            Text(PhoneMessages.`cardShareReading`(), style = PhoneFonts.subheadline, color = palette.secondary)
        }
        if (preview != null && choices != null) {
            Section("share-hide", PhoneMessages.`cardShareHideHeading`(), PhoneMessages.`cardShareHideLead`()) {
                PhoneButton(PhoneMessages.`cardShareHideSelection`(), tag = "share-hide-selection", onClick = actions.hideSelection)
                PhoneField(
                    word, onWord, placeholder = PhoneMessages.`cardShareHideWords`(), tag = "share-hide-field", singleLine = true,
                    label = PhoneMessages.`cardShareHideWords`(), keyboard = KeyboardOptions(imeAction = ImeAction.Done),
                    onDone = { PhoneCardLinks.hide(choices.hide, word)?.let { actions.change(choices.copy(hide = it)) }; onWord("") },
                )
                for (hidden in choices.hide) Row(
                    Modifier.fillMaxWidth().testTag("share-hidden-word"),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
                ) {
                    Text(hidden, style = PhoneFonts.mono.ownDirectionFromLeading(), color = palette.text, modifier = Modifier.weight(1f))
                    PhoneButton(PhoneMessages.`cardShareUnhide`()) { actions.change(choices.copy(hide = choices.hide - hidden)) }
                }
            }
            Section(
                "share-details", PhoneMessages.`cardShareDetailsHeading`(),
                if (preview.details.isEmpty()) PhoneMessages.`cardShareDetailsNone`() else PhoneMessages.`cardShareDetailsLead`(),
            ) {
                for (detail in preview.details) DetailRow(detail) { on ->
                    actions.change(choices.copy(show = if (on) choices.show + detail.id else choices.show - detail.id))
                }
            }
            if (preview.pictures.isNotEmpty()) Section("share-pictures", PhoneMessages.`cardSharePicturesHeading`(), PhoneMessages.`cardSharePicturesLead`()) {
                preview.pictures.forEachIndexed { index, picture ->
                    SwitchRow(
                        picture.alt.ifEmpty { PhoneMessages.`cardSharePictureNumber`(`number` = PhoneCardLinks.number(index + 1)) },
                        PhoneMessages.`cardSharePictureLeaveOut`(), picture.leftOut, tag = "share-picture",
                    ) { out -> actions.change(choices.copy(leaveOut = if (out) choices.leaveOut + picture.file else choices.leaveOut - picture.file)) }
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                Text(PhoneMessages.`cardShareName`(), style = PhoneFonts.headline, color = palette.text)
                Text(PhoneMessages.`cardShareNameLead`(), style = PhoneFonts.subheadline, color = palette.secondary)
                var focused by remember { mutableStateOf(false) }
                PhoneField(
                    choices.name.orEmpty(), actions.name, placeholder = "", tag = "share-name", singleLine = true,
                    label = PhoneMessages.`cardShareName`(), keyboard = KeyboardOptions(imeAction = ImeAction.Done), onDone = actions.nameDone,
                    // The page is built again once the name is left, as the Mac's field does on blur, not at each letter.
                    modifier = Modifier.onFocusChanged { if (focused && !it.isFocused) actions.nameDone(); focused = it.isFocused },
                )
            }
            Section("share-stays", PhoneMessages.`cardShareStaysHeading`(), PhoneMessages.`cardShareStays`()) {
                if (preview.files.isNotEmpty()) Quiet(PhoneMessages.`cardShareStaysFiles`(`names` = preview.files.joinToString(", ")))
                if (preview.recordings) Quiet(PhoneMessages.`cardShareStaysRecordings`())
            }
            if (link == null) ShareDays(allowance ?: preview.allowance, choices.days) { actions.change(choices.copy(days = it)) }
            allowance?.let {
                Text(PhoneCardLinks.allowanceWords(it), style = PhoneFonts.subheadline, color = palette.secondary, modifier = Modifier.testTag("share-allowance"))
            }
        }
        if (link != null) Column(Modifier.testTag("share-link"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
            Text(link.url, style = PhoneFonts.mono, color = palette.text, modifier = Modifier.testTag("share-link-url"))
            Quiet(PhoneCardLinks.linkWords(link))
            SwitchRow(PhoneMessages.`cardShareShowDecision`(), PhoneMessages.`cardShareShowDecision`(), link.showDecision, tag = "share-show-decision",
                enabled = !state.busy, onChange = actions.showDecision)
            Quiet(PhoneMessages.`cardShareShowDecisionLead`())
        }
        state.refusal?.let {
            Text(PhoneCardLinks.refusalWords(it), style = PhoneFonts.subheadline, color = palette.danger,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("share-refusal"))
        }
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2, Alignment.End)) {
            PhoneButton(PhoneMessages.`cardShareClose`(), tag = "share-close", onClick = actions.close)
            if (link != null) {
                PhoneButton(PhoneMessages.`cardShareEnd`(), danger = true, tag = "share-end", enabled = !state.busy, onClick = actions.end)
                PhoneButton(PhoneMessages.`cardShareUpdate`(), tag = "share-update",
                    enabled = !state.busy && preview != null && (link.changed || state.dirty), onClick = actions.update)
                PhoneButton(if (state.copied) PhoneMessages.`cardShareCopied`() else PhoneMessages.`cardShareCopyLink`(), primary = true, tag = "share-copy", onClick = actions.copy)
            } else {
                PhoneButton(PhoneMessages.`cardShareCreate`(), primary = true, tag = "share-create",
                    enabled = !state.busy && preview != null && state.refusal != "disabled", onClick = actions.create)
            }
        }
    }
}

@Composable
private fun Section(tag: String, title: String, lead: String, content: @Composable () -> Unit) {
    val palette = LocalPalette.current
    Column(Modifier.fillMaxWidth().testTag(tag), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(title, style = PhoneFonts.headline, color = palette.text, modifier = Modifier.semantics { heading() })
        Text(lead, style = PhoneFonts.subheadline, color = palette.secondary)
        content()
    }
}

@Composable
private fun Quiet(words: String) {
    Text(words, style = PhoneFonts.subheadline, color = LocalPalette.current.secondary)
}

/** A private detail: its kind and how often it shows, over its words; a key or token is never shown, so it has no switch. */
@Composable
private fun DetailRow(detail: PhoneCardLinks.Detail, onShow: (Boolean) -> Unit) {
    val palette = LocalPalette.current
    val key = detail.kind == "key"
    val words = "${PhoneCardLinks.kindWords(detail.kind)} · ${PhoneMessages.`cardShareDetailCount`(`count` = detail.count)}"
    val label = PhoneMessages.`cardShareDetailShow`(`text` = detail.text.orEmpty())
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .then(if (key) Modifier else Modifier.toggleable(value = detail.shown, role = Role.Switch, onValueChange = onShow).semantics { contentDescription = label })
            .testTag("share-detail"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(words, style = PhoneFonts.caption, color = palette.secondary)
            Text(if (key) PhoneMessages.`cardShareKeyNeverShown`() else detail.text.orEmpty(), style = PhoneFonts.mono.ownDirectionFromLeading(), color = palette.text,
                modifier = Modifier.testTag("share-detail-text"))
        }
        if (!key) ShareSwitch(detail.shown)
    }
}

/** A row the whole of which turns its switch, as Settings' Swipe to decide, so a tap or Enter on its words does too. */
@Composable
private fun SwitchRow(words: String, label: String, on: Boolean, tag: String, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .toggleable(value = on, enabled = enabled, role = Role.Switch, onValueChange = onChange).semantics { contentDescription = label }
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(words, style = PhoneFonts.body, color = LocalPalette.current.text, modifier = Modifier.weight(1f))
        ShareSwitch(on)
    }
}

@Composable
private fun ShareSwitch(on: Boolean) {
    val palette = LocalPalette.current
    Switch(
        checked = on, onCheckedChange = null,
        colors = SwitchDefaults.colors(
            checkedThumbColor = palette.onAccent, checkedTrackColor = palette.accent,
            uncheckedThumbColor = palette.secondary, uncheckedTrackColor = palette.panel, uncheckedBorderColor = palette.lineStrong,
        ),
    )
}

/** Link lasts: every length a link may last, the ones past the allowance held off with the day they open. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ShareDays(allowance: PhoneCardLinks.Allowance, days: Int, pick: (Int) -> Unit) {
    val picked = minOf(days, allowance.days)
    Column(Modifier.testTag("share-days"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(PhoneMessages.`cardShareDays`(), style = PhoneFonts.headline, color = LocalPalette.current.text)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
            for (length in PhoneCardLinks.dayLengths(allowance)) {
                DayChip(length.words, length.days == picked, length.open, "share-day-${length.days}") { pick(length.days) }
            }
        }
    }
}

/**
 * One length the link may last, drawn as Report's reason rows are: the picked one in the accent, and one past the
 * allowance held off as a button is, with the day it opens in its words.
 */
@Composable
private fun DayChip(words: String, picked: Boolean, open: Boolean, tag: String, pick: () -> Unit) {
    val palette = LocalPalette.current
    val shape = RoundedCornerShape(PhoneTheme.controlRadius)
    // The 4 points above and below keep wrapped rows apart once large text makes a chip taller than its 48-point touch height.
    Box(
        Modifier.heightIn(min = 48.dp).clickable(enabled = open, role = Role.RadioButton, onClick = pick).padding(vertical = 4.dp)
            .semantics { selected = picked }.testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            words, style = PhoneFonts.callout, color = if (picked) palette.accent else palette.text,
            modifier = Modifier.alpha(if (open) 1f else 0.45f).background(if (picked) palette.accentDim else palette.raised, shape)
                .border(1.dp, if (picked) palette.accent else palette.line, shape)
                .padding(horizontal = PhoneTheme.space3, vertical = PhoneTheme.space2),
        )
    }
}

/** The link on the clipboard, as Copy link puts it. */
internal fun copyLink(context: Context, url: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(PhoneMessages.`cardShareCopyLink`(), url))
}

/** The phone's own share sheet with the new link, where the Mac leaves the author to copy it. */
private fun shareOut(context: Context, url: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url)
    val chooser = Intent.createChooser(send, null)
    var at: Context? = context
    while (at is ContextWrapper && at !is Activity) at = at.baseContext
    if (at !is Activity) chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { (at ?: context).startActivity(chooser) }
}
