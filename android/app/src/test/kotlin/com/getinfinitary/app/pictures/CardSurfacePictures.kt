package com.getinfinitary.app.pictures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.getinfinitary.app.PhoneFonts
import com.getinfinitary.app.PhonePalette
import com.getinfinitary.app.PhoneScheme
import com.getinfinitary.app.PhoneTheme
import com.getinfinitary.app.cardFill
import com.getinfinitary.app.small

/**
 * A card in each light theme (docs/android.md, "Home"): the card surface fill `cardFill` draws on the stage and the
 * deck, its title, its grey body words and its 12 sp label in the darker grey light themes use for small text.
 */
@Composable
fun CardSurfacePicture() {
    val themes = listOf(
        "Light" to PhonePalette.Light, "Rose Pine Dawn" to PhonePalette.RosePineDawn, "Catppuccin Latte" to PhonePalette.CatppuccinLatte,
        "One Light" to PhonePalette.OneLight, "Night Owl Light" to PhonePalette.NightOwlLight,
    )
    Column(Modifier.fillMaxSize()) {
        for ((name, palette) in themes) PhoneScheme(palette, dark = false) {
            Column(Modifier.fillMaxWidth().background(palette.background).padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2)) {
                Column(
                    Modifier.fillMaxWidth().cardFill(palette, RoundedCornerShape(PhoneTheme.cardRadius)).padding(PhoneTheme.space4),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text("Read kWh or MWh?", style = PhoneFonts.title, color = palette.text)
                    Text("The meter page reads kWh today.", style = PhoneFonts.body, color = palette.secondary)
                    Text("$name · crewmate · 2 min ago", style = PhoneFonts.micro, color = palette.small)
                }
            }
        }
    }
}
