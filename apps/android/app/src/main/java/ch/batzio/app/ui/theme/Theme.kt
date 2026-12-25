package ch.batzio.app.ui.theme

import android.content.ContextWrapper
import android.content.res.Configuration
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.text.TextStyle
import ch.batzio.app.core.I18n

/** Batzio's own colours for the current appearance (generated from packages/tokens). */
val LocalBz = staticCompositionLocalOf { BzLight }

/** Figures of equal width, so amounts line up in columns. */
val TextStyle.tabular: TextStyle get() = copy(fontFeatureSettings = "tnum")

@Composable
fun isDark(appearance: String): Boolean = when (appearance) {
    "light" -> false
    "dark" -> true
    else -> isSystemInDarkTheme()
}

/** Stock Material 3 in steel blue: the system font, shapes and motion, no dynamic colour. */
@Composable
fun BatzioTheme(dark: Boolean, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalBz provides if (dark) BzDark else BzLight) {
        MaterialTheme(colorScheme = if (dark) BzMaterialDark else BzMaterialLight) { InAppLanguage(content) }
    }
}

/** Material's own words and calendar in the language chosen in Batzio, not the phone's. Dialogs start over, so they need it again. */
@Composable
fun InAppLanguage(content: @Composable () -> Unit) {
    val context = LocalContext.current
    val phone = LocalConfiguration.current
    val locale = I18n.formattingLocale
    val ours = remember(phone, locale) { Configuration(phone).apply { setLocale(locale) } }
    // Wrapped, not replaced: opening files and asking for the camera still need the activity underneath.
    val local = remember(context, ours) {
        val words = context.createConfigurationContext(ours).resources
        object : ContextWrapper(context) { override fun getResources() = words }
    }
    CompositionLocalProvider(LocalConfiguration provides ours, LocalContext provides local, LocalResources provides local.resources, content = content)
}

/** A status colour for text and icons, with the background it is readable on. */
data class Tone(val color: Color, val soft: Color)

fun BzScheme.tone(name: String?): Tone = when (name) {
    "success" -> Tone(success, successSoft)
    "warning" -> Tone(warning, warningSoft)
    "danger" -> Tone(destructive, destructiveSoft)
    "info" -> Tone(info, infoSoft)
    "primary" -> Tone(accentForeground, accent)
    else -> Tone(neutral, neutralSoft)
}
