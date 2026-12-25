package ch.batzio.app.ui.components

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemColors
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import ch.batzio.app.AppModel
import ch.batzio.app.R
import ch.batzio.app.core.Api
import ch.batzio.app.core.FieldDef
import ch.batzio.app.core.L
import ch.batzio.app.ui.theme.LocalBz
import ch.batzio.app.ui.theme.tabular
import ch.batzio.app.ui.theme.tone
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import java.io.File

/** Content stays this narrow on tablets, so lines remain readable. */
val PageWidth = 840.dp

/** Loads a value and shows loading, error and content states; reloads when the app changes. */
@Composable
fun <T> Loader(app: AppModel, key: Any, load: suspend (Api) -> T, content: @Composable (T, refresh: () -> Unit) -> Unit) {
    var value by remember(key) { mutableStateOf<T?>(null) }
    var error by remember(key) { mutableStateOf<String?>(null) }
    var nonce by remember { mutableStateOf(0) }
    LaunchedEffect(key, app.revision, app.locale, nonce) {
        try {
            value = load(app.api)
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (value == null) error = e.message else app.report(e)
        }
    }
    val current = value
    when {
        current != null -> content(current) { nonce++ }
        error != null -> ErrorState(error!!) { nonce++ }
        else -> Loading()
    }
}

@Composable
fun Loading() {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
}

/** The coin mascot with a message, for empty and error states. */
@Composable
fun EmptyState(title: String, text: String? = null, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Image(painterResource(R.drawable.coin_front), contentDescription = null, modifier = Modifier.padding(bottom = 8.dp).size(88.dp))
        Text(title, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        if (text != null) Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 440.dp))
    }
}

@Composable
fun ErrorState(message: String, retry: (() -> Unit)? = null) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        EmptyState(L("Something went wrong"), message)
        if (retry != null) MainButton(L("Try again"), retry)
    }
}

/** A scrolling page of sections. `insets` is what the screen's bars leave free. */
@Composable
fun Page(insets: PaddingValues, maxWidth: Dp = PageWidth, spacing: Dp = 24.dp, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(insets), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = maxWidth).fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(spacing), content = content)
    }
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.titleMedium, modifier = modifier.semantics { heading() })
}

/** A titled group of rows on one tonal surface. */
@Composable
fun Section(title: String? = null, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth()) {
        if (title != null) Row(Modifier.fillMaxWidth().heightIn(min = if (action == null) 32.dp else 48.dp).padding(start = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            SectionTitle(title, Modifier.weight(1f))
            action?.invoke()
        }
        Card(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), content = content)
        }
    }
}

/** Free-form content inside a [Section], next to its rows. */
@Composable
fun SectionBody(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
}

/** Rows take the colour of the surface they lie on. */
@Composable
fun clearRow(): ListItemColors = ListItemDefaults.colors(containerColor = Color.Transparent)

@Composable
fun ListRow(title: String, text: String? = null, icon: ImageVector? = null, onClick: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null) {
    ListItem(
        headlineContent = { Text(title) },
        supportingContent = text?.let { { Text(it) } },
        leadingContent = icon?.let { { Icon(it, null) } },
        trailingContent = trailing,
        colors = clearRow(),
        modifier = if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier,
    )
}

/** A setting that is on or off; the whole row switches it. */
@Composable
fun SwitchRow(title: String, checked: Boolean, onChange: (Boolean) -> Unit, text: String? = null, enabled: Boolean = true) {
    ListItem(
        headlineContent = { Text(title) },
        supportingContent = text?.let { { Text(it) } },
        trailingContent = { Switch(checked, onCheckedChange = null, enabled = enabled) },
        colors = clearRow(),
        modifier = Modifier.toggleable(checked, enabled = enabled, role = Role.Switch, onValueChange = onChange),
    )
}

/** One fact about a record: a small label over its value, with an explanation when the term is jargon. */
@Composable
fun Fact(label: String, value: String, modifier: Modifier = Modifier, icon: ImageVector? = null, inset: Dp = 16.dp, help: (@Composable () -> Unit)? = null, onClick: (() -> Unit)? = null) {
    val scheme = MaterialTheme.colorScheme
    Row(
        modifier.then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier).heightIn(min = 56.dp).padding(horizontal = inset, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (icon != null) Icon(icon, null, tint = scheme.onSurfaceVariant, modifier = Modifier.size(22.dp))
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
            Text(value, style = MaterialTheme.typography.bodyLarge.tabular, color = if (onClick != null) scheme.primary else scheme.onSurface)
        }
        help?.invoke()
    }
}

/** Explains a term from the glossary in a dialog; nothing when the glossary does not have it. */
@Composable
fun rememberHelp(app: AppModel, term: String?): (@Composable () -> Unit)? {
    val entry = app.bootstrap?.explain(term) ?: return null
    var open by remember { mutableStateOf(false) }
    if (open) AlertDialog(
        onDismissRequest = { open = false },
        confirmButton = { TextButton({ open = false }) { Text(L("Close")) } },
        title = { Text(entry.term) },
        text = { Text(entry.text) },
    )
    return {
        IconButton({ open = true }) {
            Icon(Icons.AutoMirrored.Outlined.HelpOutline, contentDescription = L("What does this mean?"), modifier = Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** The main action. A screen or group has at most one. */
@Composable
fun MainButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, enabled: Boolean = true) {
    Button(onClick, modifier, enabled = enabled, contentPadding = buttonPadding(icon)) { ButtonLabel(text, icon) }
}

@Composable
fun TonalButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, enabled: Boolean = true) {
    FilledTonalButton(onClick, modifier, enabled = enabled, contentPadding = buttonPadding(icon)) { ButtonLabel(text, icon) }
}

private fun buttonPadding(icon: ImageVector?) = if (icon == null) ButtonDefaults.ContentPadding else ButtonDefaults.ButtonWithIconContentPadding

@Composable
private fun ButtonLabel(text: String, icon: ImageVector?) {
    if (icon != null) Icon(icon, null, Modifier.padding(end = ButtonDefaults.IconSpacing).size(ButtonDefaults.IconSize))
    Text(text, textAlign = TextAlign.Center)
}

/** The one amount a screen is about, as large as its width allows. */
@Composable
fun BigAmount(text: String, modifier: Modifier = Modifier, style: TextStyle = MaterialTheme.typography.displayMedium, color: Color = Color.Unspecified) {
    Text(text, modifier, color = color, style = style.tabular, maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis, autoSize = TextAutoSize.StepBased(minFontSize = 24.sp, maxFontSize = style.fontSize))
}

/** A small status label, in its tone. */
@Composable
fun StatusLabel(text: String, tone: String?, modifier: Modifier = Modifier) {
    val c = LocalBz.current.tone(tone)
    Surface(modifier, shape = MaterialTheme.shapes.small, color = c.soft, contentColor = c.color) {
        Text(text, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
    }
}

@Composable
fun StatusLabel(field: FieldDef?, value: JsonElement?) {
    val option = field?.option(value) ?: return
    StatusLabel(option.label, option.tone)
}

/** Downloads a server file (PDF, XLSX, attachment) and hands it to a viewer app. */
@Composable
fun rememberOpener(app: AppModel, context: Context): (path: String, query: Map<String, String?>) -> Unit {
    val scope = rememberCoroutineScope()
    return { path, query ->
        scope.launch {
            try {
                val d = app.api.download(path, query)
                openFile(context, d.bytes, d.filename, d.mimeType.substringBefore(';'))
            } catch (e: Exception) {
                app.report(e)
            }
        }
    }
}

fun openFile(context: Context, bytes: ByteArray, name: String, mime: String) {
    val dir = File(context.cacheDir, "downloads").apply { mkdirs() }
    val file = File(dir, name.replace('/', '-')).apply { writeBytes(bytes) }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
    val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    try {
        context.startActivity(Intent.createChooser(view, name))
    } catch (_: ActivityNotFoundException) {
        context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), name))
    }
}

/** Copies text to the clipboard (the platform clipboard API is asynchronous). */
@Composable
fun rememberCopy(): (String) -> Unit {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    return { text -> scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Batzio", text))) } }
}
