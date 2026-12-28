package com.getinfinitary.app

import android.content.Intent
import android.view.View
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneCardPlace
import com.getinfinitary.kit.PhoneSession
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement

/**
 * A merge card's status line - its checks, review, pull request, lines, rigor and what merging closes - which the body's
 * page splits off as the Mac and the iPhone do, drawn by a second, read-only host of its own above the card's reply and
 * choices (the iPhone's `PhoneCardFoot`, INF-1524). Its links open as the body's do; it takes no answers, reads nothing
 * live and shows nothing until it has drawn, so a strip that fails leaves the card as it was without it.
 */
/**
 * The status line the card's body split off, kept by the card's page for its foot. The page keeps it in this holder and
 * leaves the strip's state and view to [CardFactsStrip], because R8 compiled `CardPage` into a method Android's verifier
 * rejected once the page held them itself, and the release app crashed at start.
 */
class CardFactsSlot {
    var html by mutableStateOf<String?>(null)
}

/** Draws the slot's status line while the card's page draws its body (`draws`); nothing before the body splits it off. */
@Composable
fun CardFactsStrip(card: PhoneCard, slot: CardFactsSlot, draws: Boolean, session: PhoneSession, front: Boolean, faceUp: Boolean) {
    val facts = slot.html
    if (draws && facts != null) CardFactsStrip(card, facts, session, front, faceUp)
}

@Composable
private fun CardFactsStrip(card: PhoneCard, facts: String, session: PhoneSession, front: Boolean, faceUp: Boolean) {
    val dark = LocalDark.current
    val colorTheme = LocalColorTheme.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val stripCard = remember(card, facts) { card.factsStrip(facts) }
    var height by remember(stripCard, dark, colorTheme) { mutableIntStateOf(0) }
    var stopped by remember(stripCard, dark, colorTheme) { mutableStateOf(false) }
    if (stopped) return
    key(stripCard, dark, colorTheme, WebRenderer.generation) {
        AndroidView(
            // Until it draws, the strip holds the iPhone's 48 dp, the least a drawn body reports, so the WebView lays its page out.
            // The gap under it is the iPhone foot's spacing; the reply field below sets no margin of its own.
            modifier = Modifier.fillMaxWidth().padding(bottom = PhoneTheme.space2).height(if (height > 0) height.dp else 48.dp).padding(horizontal = PhoneTheme.space4).testTag("card-facts"),
            factory = { viewContext ->
                val drew: (Int) -> Unit = { height = it }
                val events = object : CardBody.Events {
                    override fun drawn(height: Int) { drew(height) }
                    override fun answers(reading: JsonElement) {}
                    override fun draft(text: String) {}
                    override fun link(uri: android.net.Uri) { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri)) } }
                    override fun notice(words: String) { session.say(words, card.id) }
                    override fun present(presentation: JsonElement) {}
                    override fun sound(clip: JsonElement) {}
                    override fun expand(place: PhoneCardPlace) {}
                    override suspend fun action(id: String, value: JsonElement): JsonElement = throw IllegalStateException()
                    override fun stopped() { stopped = true }
                }
                CardBody(viewContext, stripCard, dark, colorTheme, JsonArray(emptyList()), events, scope, CardBody.assets(viewContext, session), session, strip = true)
            },
            update = { it.front = front; it.visibility = if (faceUp) View.VISIBLE else View.INVISIBLE },
            onRelease = { it.close() },
        )
    }
}
