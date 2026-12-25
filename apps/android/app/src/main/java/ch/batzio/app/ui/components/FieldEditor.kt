package ch.batzio.app.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.CalendarToday
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.InputChipDefaults
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import ch.batzio.app.AppModel
import ch.batzio.app.core.FieldDef
import ch.batzio.app.core.Fmt
import ch.batzio.app.core.L
import ch.batzio.app.core.RefOption
import ch.batzio.app.core.arr
import ch.batzio.app.core.bool
import ch.batzio.app.core.display
import ch.batzio.app.core.int
import ch.batzio.app.core.isNull
import ch.batzio.app.core.num
import ch.batzio.app.core.str
import ch.batzio.app.ui.theme.InAppLanguage
import ch.batzio.app.ui.theme.tabular
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** The right control for a field type, bound to a JSON value. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FieldEditor(app: AppModel, field: FieldDef, value: JsonElement?, onChange: (JsonElement) -> Unit, labels: Map<String, String> = emptyMap(), error: String? = null, enabled: Boolean = true) {
    val label = field.label + if (field.required == true) " *" else ""
    val support: (@Composable () -> Unit)? = (error ?: field.description)?.let { { Text(it) } }
    when (field.type) {
        "boolean" -> Row(
            Modifier.fillMaxWidth().toggleable(value.bool == true, enabled = enabled, role = Role.Switch) { onChange(JsonPrimitive(it)) }.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text(label, style = MaterialTheme.typography.bodyLarge)
                (error ?: field.description)?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = if (error != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            rememberHelp(app, field.term)?.invoke()
            Switch(checked = value.bool == true, onCheckedChange = null, enabled = enabled)
        }
        "enum" -> {
            var open by remember { mutableStateOf(false) }
            ExposedDropdownMenuBox(expanded = open, onExpandedChange = { if (enabled) open = it }) {
                OutlinedTextField(
                    value = field.option(value)?.label ?: "",
                    onValueChange = {},
                    readOnly = true,
                    label = { Text(label) },
                    trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(open) },
                    modifier = Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable),
                    enabled = enabled,
                    isError = error != null,
                    supportingText = support,
                )
                ExposedDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    if (field.required != true) DropdownMenuItem(text = { Text("—") }, onClick = { onChange(JsonNull); open = false })
                    field.options.orEmpty().forEach { o -> DropdownMenuItem(text = { Text(o.label) }, onClick = { onChange(JsonPrimitive(o.value)); open = false }) }
                }
            }
        }
        "date", "datetime" -> DateField(field, label, value, onChange, enabled, error != null, support)
        "ref" -> RefField(app, field, label, value, onChange, labels, enabled, error != null, support)
        "tags" -> TagsField(app, field, label, value, onChange, labels, enabled)
        "json" -> Unit
        "int", "decimal", "money", "percent" -> {
            var text by remember(field.name) { mutableStateOf(numberText(field, value)) }
            LaunchedEffect(value) { if (parse(text) != value.num) text = numberText(field, value) }
            OutlinedTextField(
                value = text,
                onValueChange = { t -> text = t; if (t.isBlank()) onChange(JsonNull) else parse(t)?.let { onChange(JsonPrimitive(it)) } },
                label = { Text(label) },
                suffix = if (field.type == "percent") ({ Text("%") }) else null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                textStyle = MaterialTheme.typography.bodyLarge.tabular,
                modifier = Modifier.fillMaxWidth(),
                enabled = enabled,
                isError = error != null,
                supportingText = support,
                singleLine = true,
            )
        }
        else -> OutlinedTextField(
            value = value.display,
            onValueChange = { onChange(if (it.isEmpty()) JsonNull else JsonPrimitive(it)) },
            label = { Text(label) },
            placeholder = field.placeholder?.let { { Text(it) } },
            keyboardOptions = KeyboardOptions(keyboardType = when (field.type) { "email" -> KeyboardType.Email; "url" -> KeyboardType.Uri; "phone" -> KeyboardType.Phone; else -> KeyboardType.Text }),
            modifier = Modifier.fillMaxWidth(),
            singleLine = field.type != "text",
            minLines = if (field.type == "text") 3 else 1,
            enabled = enabled,
            isError = error != null,
            supportingText = support,
        )
    }
}

private fun parse(s: String): Double? = s.replace("’", "").replace("'", "").replace(",", ".").replace(" ", "").toDoubleOrNull()
private fun numberText(field: FieldDef, v: JsonElement?): String {
    val d = v.num ?: return ""
    return if (field.type == "money") "%.2f".format(d) else if (d == Math.rint(d)) d.toLong().toString() else d.toString()
}

/** A text field that opens a picker instead of the keyboard. */
@Composable
private fun PickerField(text: String, label: String, icon: ImageVector, action: String, enabled: Boolean, isError: Boolean, support: (@Composable () -> Unit)?, onOpen: () -> Unit, onClear: (() -> Unit)? = null) {
    val presses = remember { MutableInteractionSource() }
    LaunchedEffect(presses) { presses.interactions.collect { if (it is PressInteraction.Release) onOpen() } }
    OutlinedTextField(
        value = text,
        onValueChange = {},
        readOnly = true,
        enabled = enabled,
        label = { Text(label) },
        isError = isError,
        supportingText = support,
        trailingIcon = {
            if (onClear != null && enabled) IconButton(onClear) { Icon(Icons.Outlined.Close, L("Remove")) }
            else IconButton(onOpen, enabled = enabled) { Icon(icon, action) }
        },
        interactionSource = presses,
        // A tap is a press for sighted users; screen readers need the action spelled out.
        modifier = Modifier.fillMaxWidth().semantics { onClick(action) { onOpen(); true } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DateField(field: FieldDef, label: String, value: JsonElement?, onChange: (JsonElement) -> Unit, enabled: Boolean, isError: Boolean, support: (@Composable () -> Unit)?) {
    var open by remember { mutableStateOf(false) }
    PickerField(
        Fmt.date(value.str), label, Icons.Outlined.CalendarToday, L("Set date"), enabled, isError, support, onOpen = { open = true },
        onClear = if (!value.isNull && field.required != true) ({ onChange(JsonNull) }) else null,
    )
    if (open) {
        val initial = Fmt.parseDate(value.str) ?: LocalDate.now()
        val state = rememberDatePickerState(initialSelectedDateMillis = initial.atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli())
        DatePickerDialog(
            onDismissRequest = { open = false },
            confirmButton = {
                TextButton({
                    state.selectedDateMillis?.let { onChange(JsonPrimitive(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString())) }
                    open = false
                }) { Text("OK") }
            },
            dismissButton = { TextButton({ open = false }) { Text(L("Cancel")) } },
        ) { InAppLanguage { DatePicker(state) } }
    }
}

@Composable
private fun RefField(app: AppModel, field: FieldDef, label: String, value: JsonElement?, onChange: (JsonElement) -> Unit, labels: Map<String, String>, enabled: Boolean, isError: Boolean, support: (@Composable () -> Unit)?) {
    var picking by remember { mutableStateOf(false) }
    var chosen by remember { mutableStateOf<String?>(null) }
    val text = chosen ?: value.str?.let { labels[it] ?: "#$it" } ?: ""
    PickerField(text, label, Icons.Outlined.ArrowDropDown, L("Choose…"), enabled, isError, support, onOpen = { picking = true })
    if (picking) {
        RefPicker(app, field.ref ?: "", field.refFilter.orEmpty(), allowsNone = field.required != true, onDismiss = { picking = false }) { o ->
            onChange(o?.let { JsonPrimitive(it.id) } ?: JsonNull)
            chosen = o?.label
        }
    }
}

@Composable
private fun TagsField(app: AppModel, field: FieldDef, label: String, value: JsonElement?, onChange: (JsonElement) -> Unit, labels: Map<String, String>, enabled: Boolean) {
    var picking by remember { mutableStateOf(false) }
    val known = remember { mutableMapOf<String, String>() }
    val ids = value.arr.orEmpty().mapNotNull { it.int }
    Column {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ids.forEach { id ->
                InputChip(
                    selected = true, enabled = enabled,
                    onClick = { onChange(JsonArray(ids.filter { it != id }.map { JsonPrimitive(it) })) },
                    label = { Text(known["$id"] ?: labels["$id"] ?: "#$id") },
                    trailingIcon = { Icon(Icons.Outlined.Close, L("Remove"), Modifier.size(InputChipDefaults.IconSize)) },
                )
            }
            AssistChip({ picking = true }, enabled = enabled, label = { Text(L("Choose…")) }, leadingIcon = { Icon(Icons.Outlined.Add, null, Modifier.size(InputChipDefaults.IconSize)) })
        }
    }
    if (picking) RefPicker(app, field.ref ?: "", field.refFilter.orEmpty(), allowsNone = false, onDismiss = { picking = false }) { o ->
        if (o != null && o.id !in ids) {
            known["${o.id}"] = o.label
            onChange(JsonArray((ids + o.id).map { JsonPrimitive(it) }))
        }
    }
}

/** Material's search field: a pill without a line. */
@Composable
fun SearchField(query: String, onQuery: (String) -> Unit, modifier: Modifier = Modifier, trailing: (@Composable () -> Unit)? = null) {
    TextField(
        query, onQuery, modifier,
        placeholder = { Text(L("Search")) },
        leadingIcon = { Icon(Icons.Outlined.Search, null) },
        trailingIcon = if (query.isNotEmpty()) ({ IconButton({ onQuery("") }) { Icon(Icons.Outlined.Close, L("Clear search")) } }) else trailing,
        singleLine = true,
        shape = CircleShape,
        colors = TextFieldDefaults.colors(
            focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh, unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
        ),
    )
}

/** Picks a referenced record (contact, account, VAT code…). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RefPicker(app: AppModel, resource: String, filter: Map<String, JsonElement>, allowsNone: Boolean, onDismiss: () -> Unit, onPick: (RefOption?) -> Unit) {
    var query by remember { mutableStateOf("") }
    var options by remember { mutableStateOf<List<RefOption>?>(null) }
    LaunchedEffect(query) {
        if (query.isNotEmpty()) delay(200)
        options = runCatching { app.api.get<List<RefOption>>("/app/options/$resource", mapOf("q" to query) + filter.mapValues { it.value.str }) }.getOrDefault(emptyList())
    }
    fun pick(o: RefOption?) { onPick(o); onDismiss() }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        // A dialog has its own window, which doesn't inherit the colour of the status bar's icons.
        val view = LocalView.current
        val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
        SideEffect { (view.parent as? DialogWindowProvider)?.window?.let { WindowCompat.getInsetsController(it, view).isAppearanceLightStatusBars = light } }
        Scaffold(topBar = {
            TopAppBar(
                title = { Text(app.bootstrap?.resource(resource)?.labelPlural ?: resource) },
                navigationIcon = { IconButton(onDismiss) { Icon(Icons.Outlined.Close, L("Close")) } },
            )
        }) { padding ->
            Column(Modifier.padding(top = padding.calculateTopPadding()).imePadding().fillMaxSize()) {
                SearchField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp))
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 16.dp)) {
                    if (allowsNone) item { ListItem(headlineContent = { Text(L("None"), color = MaterialTheme.colorScheme.onSurfaceVariant) }, modifier = Modifier.clickable { pick(null) }) }
                    items(options.orEmpty(), key = { it.id }) { o -> ListItem(headlineContent = { Text(o.label) }, modifier = Modifier.clickable { pick(o) }) }
                    if (options?.isEmpty() == true) item { EmptyState(L("Nothing found")) }
                }
            }
        }
    }
}
