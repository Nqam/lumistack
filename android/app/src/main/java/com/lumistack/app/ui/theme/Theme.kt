package com.lumistack.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

data class LumiColors(
    val bg: Color,
    val surface: Color,
    val surface2: Color,
    val border: Color,
    val text: Color,
    val muted: Color,
    val accent: Color,
    val accentHover: Color,
    val danger: Color,
    val success: Color,
    val warn: Color,
    val isDark: Boolean,
)

val DarkLumiColors = LumiColors(
    bg = Color(0xFF0F1115),
    surface = Color(0xFF181C22),
    surface2 = Color(0xFF222831),
    border = Color(0xFF2C333F),
    text = Color(0xFFF3F5F8),
    muted = Color(0xFF98A2B3),
    accent = Color(0xFFE25822),
    accentHover = Color(0xFFF26832),
    danger = Color(0xFFEF4444),
    success = Color(0xFF22C55E),
    warn = Color(0xFFF59E0B),
    isDark = true,
)

val LightLumiColors = LumiColors(
    bg = Color(0xFFF4F5F7),
    surface = Color(0xFFFFFFFF),
    surface2 = Color(0xFFECEFF4),
    border = Color(0xFFDDE2EA),
    text = Color(0xFF14181F),
    muted = Color(0xFF5E6775),
    accent = Color(0xFFE25822),
    accentHover = Color(0xFFF26832),
    danger = Color(0xFFEF4444),
    success = Color(0xFF16A34A),
    warn = Color(0xFFD97706),
    isDark = false,
)

val LocalLumiColors = staticCompositionLocalOf { DarkLumiColors }

@Composable
fun LumiStackTheme(
    darkTheme: Boolean,
    content: @Composable () -> Unit,
) {
    val palette = if (darkTheme) DarkLumiColors else LightLumiColors
    val m3Scheme = if (darkTheme) {
        darkColorScheme(
            primary = palette.accent,
            background = palette.bg,
            surface = palette.surface,
            surfaceVariant = palette.surface2,
            onPrimary = Color.White,
            onBackground = palette.text,
            onSurface = palette.text,
            outline = palette.border,
            error = palette.danger,
        )
    } else {
        lightColorScheme(
            primary = palette.accent,
            background = palette.bg,
            surface = palette.surface,
            surfaceVariant = palette.surface2,
            onPrimary = Color.White,
            onBackground = palette.text,
            onSurface = palette.text,
            outline = palette.border,
            error = palette.danger,
        )
    }

    CompositionLocalProvider(LocalLumiColors provides palette) {
        MaterialTheme(
            colorScheme = m3Scheme,
            content = content,
        )
    }
}
