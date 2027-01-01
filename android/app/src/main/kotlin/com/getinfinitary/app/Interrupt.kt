package com.getinfinitary.app

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession

/*
 * Interrupting the first mate's turn from this phone (docs/composer.md, "Interrupting your first mate"), the iPhone's
 * `PhoneInterrupt.swift`.
 */

private fun PhoneSession.pressInterrupt() = launch { interruptFirstmate() }

/**
 * The message box's Interrupt: a neutral circle the size of send's, since send is the field's one accent. Pressed, it
 * rests dimmed until the turn ends. `after` is the room behind its circle, which stands at the button's start.
 */
@Composable
internal fun InterruptButton(session: PhoneSession, stopping: Boolean, after: Dp, modifier: Modifier = Modifier) {
    val palette = LocalPalette.current
    val label = if (stopping) PhoneMessages.`shellInterrupting`() else PhoneMessages.`commandFirstmateInterrupt`()
    IconButton(
        onClick = { session.pressInterrupt() }, enabled = !stopping,
        modifier = modifier.size(40.dp + after, 40.dp).alpha(if (stopping) 0.4f else 1f).testTag("interrupt-first-mate")
            .semantics { contentDescription = label },
    ) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
            Box(Modifier.size(40.dp).background(palette.line, CircleShape), contentAlignment = Alignment.Center) {
                Box(Modifier.size(14.dp).background(palette.secondary, RoundedCornerShape(3.dp)))
            }
        }
    }
}

/**
 * The line under the message box once the first mate has said nothing for three minutes. It goes by itself at the first
 * mate's next sign of life. The app ends no turn on its own, so the line never says it will.
 */
@Composable
internal fun QuietNotice(session: PhoneSession, canChange: Boolean) {
    val turn by session.firstmateTurn.collectAsState()
    val minutes = turn?.takeUnless { it.stopping }?.quietMinutes ?: return
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(PhoneMessages.`shellFirstmateQuiet`(`count` = minutes), style = PhoneFonts.caption, color = LocalPalette.current.secondary,
            modifier = Modifier.weight(1f).testTag("first-mate-quiet"))
        if (canChange) PhoneButton(PhoneMessages.`shellFirstmateQuietInterrupt`(), tag = "first-mate-quiet-interrupt") { session.pressInterrupt() }
    }
}

/** Beside a reply that says Interrupted: puts that message back to the first mate. A phone that may change nothing draws none. */
@Composable
internal fun TryAgain(session: PhoneSession, ask: String, style: TextStyle, size: Modifier = Modifier) {
    val off by session.changesOff.collectAsState()
    if (off != null) return
    Text(
        PhoneMessages.`shellTryAgain`(), style = style, color = LocalPalette.current.accent, maxLines = 1, softWrap = false,
        modifier = Modifier.clickable(role = Role.Button) { session.launch { tryAgain(ask) } }.then(size).testTag("try-again"),
    )
}

/**
 * Runs Ctrl+C in the message box while a turn runs, before the button shows too; true when the key was spent on it.
 * Words chosen in the field are copied instead. A held key's repeats are spent and press nothing: the next turn can
 * start under them, and one press ends one turn.
 */
internal fun interruptFromField(event: KeyEvent, session: PhoneSession, field: TextFieldState): Boolean {
    if (!PhoneKeyCommand.Stop.matches(event) || !field.selection.collapsed) return false
    if (session.firstmateTurn.value == null || !session.canChange) return false
    if (event.nativeKeyEvent.repeatCount == 0) session.pressInterrupt()
    return true
}

/** The empty box's hint: the first of [hints] that fits whole, or the last, cut, when none does. */
@Composable
internal fun FittingHint(hints: List<String>, least: String? = null) {
    val style = PhoneFonts.body
    val measurer = rememberTextMeasurer()
    BoxWithConstraints {
        fun fits(words: String) = measurer.measure(words, style, maxLines = 1, softWrap = false).size.width <= constraints.maxWidth
        val hint = hints.firstOrNull(::fits) ?: hints.last()
        // Where not even `least` fits, a cut hint would be a letter or two: it is drawn clear, and still names the field to TalkBack.
        val color = if (least != null && !fits(least)) Color.Transparent else LocalPalette.current.muted
        Text(hint, style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
