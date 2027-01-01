package com.getinfinitary.app.pictures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import com.getinfinitary.app.CardBar
import com.getinfinitary.app.LocalPalette
import com.getinfinitary.app.PhoneLook
import com.getinfinitary.app.PhoneTheme
import com.getinfinitary.kit.JoinedMac
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneCardLinks
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.StandInComputer
import kotlinx.serialization.json.Json

/** A crewmate's open decision on a task, as the phone test home's `top-bar-card` fixture raises one. */
internal val LAUNCH_CARD: PhoneCard = PhoneCard.read(Json.parseToJsonElement(
    """
    {"id":"card-launch","kind":"decision","author":"crewmate","title":"Which launch window should the harbour take?",
     "state":"open","at":1764600300000,"taskKey":"INF-42","place":"Studio",
     "body":"<p>Pick the window.</p>","actions":[{"id":"go","label":"Go","default":true}]}
    """.trimIndent(),
))

/** A computer that shares cards, with one link of its ten free ones open. */
private val SHARING = PhoneCardLinks.View(false, emptyList(), PhoneCardLinks.Allowance(1, 10, 30, null))

/**
 * The bar at the top of a card: its kind, task key and place, then the controls at its end, the minus last. Under it,
 * the same card's bar once shared as a link, with the count of what came in and the card menu before its size.
 */
@Composable
fun CardBarPicture() = PhoneLook {
    val scope = rememberCoroutineScope()
    val session = remember { PhoneSession(JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"), { StandInComputer() }, scope, "1.0.0") }
    Column(
        Modifier.fillMaxSize().background(LocalPalette.current.background).padding(vertical = PhoneTheme.space4),
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4),
    ) {
        Column(Modifier.background(LocalPalette.current.raised)) {
            CardBar(session, LAUNCH_CARD, enabled = true, onPutAside = {}, minusLabel = PhoneMessages.`phoneRecordCardAside`(), links = null, counts = null)
        }
        Column(Modifier.background(LocalPalette.current.raised)) {
            CardBar(session, LAUNCH_CARD, enabled = true, onPutAside = {}, minusLabel = PhoneMessages.`phoneRecordCardAside`(), links = SHARING, counts = PhoneCardLinks.Counts(votes = 1, notes = 1, revision = 2))
        }
    }
}
