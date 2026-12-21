package com.irnetfree.vpn.ui

import android.content.Context
import android.content.res.Configuration
import androidx.compose.material3.Typography
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.irnetfree.vpn.R

/** Appearance is local UI state. It never invalidates a tunnel configuration. */
internal object Appearance {
    var dark by mutableStateOf(true)
        private set
    fun load(context: Context) {
        val system = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        dark = context.getSharedPreferences("appearance", 0).getBoolean("dark", system == Configuration.UI_MODE_NIGHT_YES)
    }
    fun set(context: Context, night: Boolean) {
        dark = night
        context.getSharedPreferences("appearance", 0).edit().putBoolean("dark", night).apply()
    }
}

private fun tone(light: Long, dark: Long) = Color(if (Appearance.dark) dark else light)
val BG get() = tone(0xFFF4F7FC, 0xFF081320)
val BG2 get() = CARD
val CARD get() = tone(0xFFFFFFFF, 0xFF101F30)
val CARD2 get() = tone(0xFFEDF2FA, 0xFF182F44)
val STROKE get() = tone(0xFFDFE7F3, 0xFF20354B)
val CARD_SEL get() = tone(0xFFF1F6FF, 0xFF102B39)
val STROKE_SEL get() = tone(0xFF95B6FF, 0xFF296365)
val TILE get() = tone(0xFFF7FAFF, 0xFF091928)
val PRIMARY get() = tone(0xFF1959DA, 0xFF52E6D6)
val ON_PRIMARY get() = tone(0xFFFFFFFF, 0xFF062635)
val PRIMARY_DIM get() = tone(0xFFB4CCFF, 0xFF235260)
val PRIMARY_TINT get() = tone(0xFFE6EEFF, 0xFF12343F)
val AMBER get() = tone(0xFF995209, 0xFFFFBF68)
val BAD get() = tone(0xFFBE2944, 0xFFFF8795)
val TXT get() = tone(0xFF132543, 0xFFF1F7FF)
val TXT2 get() = tone(0xFF30476B, 0xFFDCE9FA)
val MUTED get() = tone(0xFF5C708A, 0xFF96B0C9)
val SUBTLE get() = MUTED
val MUTED2 get() = MUTED
val ALT get() = tone(0xFF724CDE, 0xFF91ACFF)
val GOOD get() = tone(0xFF008665, 0xFF5BE6BB)
val MONO = FontFamily.Monospace

internal fun cityType(rtl: Boolean): Typography {
    val font = if (rtl) FontFamily(
        Font(R.font.vazirmatn_500), Font(R.font.vazirmatn_700,FontWeight.Bold), Font(R.font.vazirmatn_800,FontWeight.ExtraBold)
    ) else FontFamily(
        Font(R.font.manrope_500), Font(R.font.manrope_700,FontWeight.Bold), Font(R.font.manrope_800,FontWeight.ExtraBold)
    )
    return with(Typography()) {
        copy(displayLarge = displayLarge.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            displayMedium = displayMedium.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            displaySmall = displaySmall.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            headlineLarge = headlineLarge.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            headlineMedium = headlineMedium.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            headlineSmall = headlineSmall.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            titleLarge = titleLarge.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            titleMedium = titleMedium.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            titleSmall = titleSmall.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            bodyLarge = bodyLarge.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            bodyMedium = bodyMedium.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            bodySmall = bodySmall.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            labelLarge = labelLarge.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            labelMedium = labelMedium.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified),
            labelSmall = labelSmall.copy(fontFamily = font, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified))
    }
}
