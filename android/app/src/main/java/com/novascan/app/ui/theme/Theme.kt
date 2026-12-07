package com.novascan.app.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

// Luminous Crimson-Ember to Burnt-Amber Hero Gradient & Obsidian/Alabaster Tokens
val CrimsonDeep = Color(0xFF3D0404)
val CrimsonMid = Color(0xFF861108)
val EmberCore = Color(0xFFD4471A)
val AmberGlow = Color(0xFFF2913D)

val ObsidianInk = Color(0xFF0B0B0D)
val AlabasterCanvas = Color(0xFFF4F4F6)
val CardWhite = Color(0xFFFFFFFF)
val DarkCanvas = Color(0xFF0D0B0B)
val DarkSurfaceCard = Color(0xFF171414)
val DarkSurfaceElevated = Color(0xFF211C1B)

val EmberHeroBrush = Brush.linearGradient(
    colors = listOf(CrimsonDeep, CrimsonMid, EmberCore, AmberGlow)
)

private val LightColors = lightColorScheme(
    primary = ObsidianInk,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFFCE9E2),
    onPrimaryContainer = CrimsonMid,
    secondary = EmberCore,
    onSecondary = Color.White,
    tertiary = AmberGlow,
    onTertiary = ObsidianInk,
    background = AlabasterCanvas,
    onBackground = ObsidianInk,
    surface = CardWhite,
    onSurface = ObsidianInk,
    surfaceVariant = Color(0xFFEBEBEE),
    onSurfaceVariant = Color(0xFF5C5C66),
    outline = Color(0x14000000),
    error = Color(0xFFB91C1C),
    onError = Color.White,
)

private val DarkColors = darkColorScheme(
    primary = EmberCore,
    onPrimary = Color.White,
    primaryContainer = Color(0xFF42180D),
    onPrimaryContainer = Color(0xFFFFD8C8),
    secondary = AmberGlow,
    onSecondary = ObsidianInk,
    background = DarkCanvas,
    onBackground = Color(0xFFF5F5F7),
    surface = DarkSurfaceCard,
    onSurface = Color(0xFFF5F5F7),
    surfaceVariant = DarkSurfaceElevated,
    onSurfaceVariant = Color(0xFFA8A3A3),
    outline = Color(0x1FFFFFFF),
    error = Color(0xFFF87171),
    onError = DarkCanvas,
)

private val NovaTypography = Typography(
    displaySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Bold,
        fontSize = 36.sp,
        lineHeight = 40.sp,
        letterSpacing = (-0.8).sp
    ),
    headlineMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 24.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.4).sp
    ),
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 15.sp,
        lineHeight = 20.sp
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp
    )
)

@Composable
fun NovaScanTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        typography = NovaTypography,
        content = content
    )
}
