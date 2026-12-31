package com.getinfinitary.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneNewVersion

/**
 * Share new version on a card that shows a finished change (docs/listing-share.md, "Offered when a change is finished"), as
 * the Mac's `CardNewVersions` and the iPhone's `newVersionRows` draw it: a line for each shared panel or runbook the card's
 * own work changed, with its button under it, between the card and its choices. The button ends where the choices do, and the
 * line starts where the card's words do.
 */
@Composable
internal fun NewVersionRows(offers: List<PhoneNewVersion>, enabled: Boolean, quiet: Boolean, onShare: (PhoneNewVersion) -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space3).padding(top = PhoneTheme.space2),
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
    ) {
        for (offer in offers) {
            Text(
                offer.line, style = PhoneFonts.caption.ownDirectionFromLeading(), color = LocalPalette.current.secondary,
                modifier = Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4 - PhoneTheme.space3).testTag("card-new-version-line-${offer.id}"),
            )
            if (!offer.preparing) Column(Modifier.align(Alignment.End)) {
                PhoneButton(
                    PhoneMessages.`communityShareNewVersion`(), muted = quiet, enabled = enabled, tag = "card-new-version-${offer.id}",
                    spoken = PhoneMessages.`communityShareNewVersionNamed`(`name` = offer.name),
                ) { onShare(offer) }
            }
        }
    }
}
