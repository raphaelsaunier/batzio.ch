package ch.batzio.app.ui.components

import android.content.Intent
import android.net.Uri
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import ch.batzio.app.core.Fmt
import ch.batzio.app.core.I18n
import ch.batzio.app.core.L
import ch.batzio.app.core.UploadFile
import ch.batzio.app.readUploads
import java.io.File

/** Say, type, photograph or attach something: the bar at the bottom of Today and of the chat with Batzi. */
@Composable
fun TellBar(text: String, onText: (String) -> Unit, onSend: () -> Unit, onFiles: (List<UploadFile>) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, canSend: Boolean = text.isNotBlank()) {
    val pick = rememberFilePicker(onFiles)
    val camera = rememberCamera { onFiles(listOf(it)) }
    val dictate = rememberDictation { onText(if (text.isBlank()) it else "$text $it") }
    Surface(modifier.heightIn(min = 56.dp), shape = RoundedCornerShape(28.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
        Row(Modifier.padding(horizontal = 4.dp), verticalAlignment = Alignment.Bottom) {
            IconButton(pick, Modifier.padding(vertical = 4.dp)) { Icon(Icons.Outlined.Add, L("Choose files")) }
            TextField(
                text, onText,
                placeholder = { Text(L("Tell Batzio…"), maxLines = 1) },
                modifier = Modifier.weight(1f),
                maxLines = 5,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { if (enabled && canSend) onSend() }),
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                    focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                ),
            )
            if (canSend) {
                FilledIconButton(onSend, Modifier.padding(4.dp), enabled = enabled) { Icon(Icons.AutoMirrored.Outlined.Send, L("Send")) }
            } else {
                if (dictate != null) IconButton(dictate, Modifier.padding(vertical = 4.dp)) { Icon(Icons.Outlined.Mic, L("Dictate")) }
                IconButton(camera, Modifier.padding(vertical = 4.dp)) { Icon(Icons.Outlined.PhotoCamera, L("Scan a document")) }
            }
        }
    }
}

@Composable
fun rememberFilePicker(onFiles: (List<UploadFile>) -> Unit): () -> Unit {
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris -> if (uris.isNotEmpty()) onFiles(readUploads(context, uris)) }
    return { launcher.launch(arrayOf("*/*")) }
}

@Composable
fun rememberCamera(onPhoto: (UploadFile) -> Unit): () -> Unit {
    val context = LocalContext.current
    // Saved as text: the camera app may push this process out of memory.
    var target by rememberSaveable { mutableStateOf<String?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        val uri = target?.toUri()
        if (taken && uri != null) context.contentResolver.openInputStream(uri)?.use { onPhoto(UploadFile("scan-${Fmt.today()}.jpg", "image/jpeg", it.readBytes())) }
    }
    return {
        val dir = File(context.cacheDir, "camera").apply { mkdirs() }
        val uri: Uri = FileProvider.getUriForFile(context, "${context.packageName}.files", File(dir, "scan.jpg"))
        target = uri.toString()
        launcher.launch(uri)
    }
}

/** Android's own dictation; null on devices without it. */
@Composable
private fun rememberDictation(onText: (String) -> Unit): (() -> Unit)? {
    val context = LocalContext.current
    val intent = remember(I18n.locale) {
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, I18n.formattingLocale.toLanguageTag())
    }
    val available = remember { intent.resolveActivity(context.packageManager) != null }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let(onText)
    }
    return if (available) ({ launcher.launch(intent) }) else null
}
