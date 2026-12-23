package com.getinfinitary.app

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The captain's review of the Android app's readability: grey words on a card must reach 4.5:1 in every light theme.
 * A card is filled with the theme's card surface (`cardFill`), and its grey body text and 12 sp labels use `secondary`.
 */
class CardContrastTest {
    private val lightThemes = mapOf(
        "Light" to PhonePalette.Light,
        "Rose Pine Dawn" to PhonePalette.RosePineDawn,
        "Catppuccin Latte" to PhonePalette.CatppuccinLatte,
        "One Light" to PhonePalette.OneLight,
        "Night Owl Light" to PhonePalette.NightOwlLight,
    )

    private fun ratio(a: Color, b: Color): Float {
        val hi = maxOf(a.luminance(), b.luminance())
        val lo = minOf(a.luminance(), b.luminance())
        return (hi + 0.05f) / (lo + 0.05f)
    }

    @Test
    fun greyBodyTextOnTheCardSurfaceReachesFourPointFiveInEveryLightTheme() {
        for ((name, palette) in lightThemes) {
            val seen = ratio(palette.secondary, cardFillColor(palette))
            assertTrue("$name: secondary on the card surface is $seen:1", seen >= 4.5f)
        }
    }
}
