package com.getinfinitary.app

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.getinfinitary.app.scene.CrewSceneHost
import com.getinfinitary.app.scene.CrewStage
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession

/**
 * The empty stage's first-run greeting, as the iPhone's `PhoneStageGreeting` draws it (docs/first-launch.md): the crew,
 * the desktop greeting's words, the four starters and the quieter line for people moving from kunchenguid/firstmate.
 * A starter puts its words at the front of the message box and sends nothing.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun StageGreeting(
    session: PhoneSession, scene: CrewSceneHost, focus: String?, modifier: Modifier, frosted: Boolean, openTask: (String) -> Unit,
    draft: (String) -> Unit,
) {
    val palette = LocalPalette.current
    val starters = listOf(
        Triple("build", PhoneMessages.`welcomeStarterBuild`(), PhoneMessages.`welcomeStarterBuildWords`()),
        Triple("folder", PhoneMessages.`welcomeStarterFolder`(), PhoneMessages.`welcomeStarterFolderWords`()),
        Triple("clone", PhoneMessages.`welcomeStarterClone`(), PhoneMessages.`welcomeStarterCloneWords`()),
        Triple("find", PhoneMessages.`welcomeStarterFind`(), PhoneMessages.`welcomeStarterFindWords`()),
    )
    Column(
        modifier.verticalScroll(rememberScrollState()).padding(vertical = PhoneTheme.space4).testTag("stage-greeting"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
    ) {
        CrewStage(session, scene, focus, Modifier.fillMaxWidth().height(176.dp), frosted, openTask)
        val centered = Modifier.padding(horizontal = PhoneTheme.space4)
        Text(PhoneMessages.`welcomeGreetingTitle`(), style = PhoneFonts.title, color = palette.text, textAlign = TextAlign.Center,
            modifier = centered.testTag("stage-greeting-title"))
        Text(PhoneMessages.`welcomeGreetingSub`(), style = PhoneFonts.subheadline, color = palette.secondary, textAlign = TextAlign.Center,
            modifier = centered.testTag("stage-greeting-sub"))
        Text(PhoneMessages.`welcomeGreetingStartersLead`(), style = PhoneFonts.caption, color = palette.small, textAlign = TextAlign.Center,
            modifier = centered.padding(top = 4.dp).testTag("stage-greeting-lead"))
        FlowRow(
            centered.widthIn(max = 540.dp),
            horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2, Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
        ) {
            for ((id, label, words) in starters) {
                val shape = RoundedCornerShape(PhoneTheme.controlRadius)
                Box(
                    Modifier.heightIn(min = 44.dp).clip(shape).background(palette.panel, shape).border(BorderStroke(1.dp, palette.lineStrong), shape)
                        .clickable(role = Role.Button) { draft(words) }
                        .padding(horizontal = PhoneTheme.space3, vertical = PhoneTheme.space2).testTag("stage-starter-$id"),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(label, style = PhoneFonts.callout.copy(fontWeight = FontWeight.Medium), color = palette.text)
                }
            }
        }
        Box(centered.padding(top = 4.dp).widthIn(max = 420.dp).fillMaxWidth().height(1.dp).background(palette.line))
        FlowRow(
            centered.widthIn(max = 540.dp),
            horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2, Alignment.CenterHorizontally),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Text(PhoneMessages.`welcomeStarterFirstmateLead`(), style = PhoneFonts.caption, color = palette.small)
            Text(
                PhoneMessages.`welcomeStarterFirstmate`(), style = PhoneFonts.caption.copy(fontWeight = FontWeight.Medium), color = palette.secondary,
                modifier = Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(PhoneTheme.controlRadius))
                    .clickable(role = Role.Button) { draft(PhoneMessages.`welcomeStarterFirstmateWords`()) }
                    .padding(horizontal = PhoneTheme.space2, vertical = 12.dp).testTag("stage-starter-firstmate"),
            )
        }
    }
}
