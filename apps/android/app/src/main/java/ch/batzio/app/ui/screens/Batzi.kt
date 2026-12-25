package ch.batzio.app.ui.screens

import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CalendarToday
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.Percent
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material3.AssistChip
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.InputChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.batzio.app.AppModel
import ch.batzio.app.BatziModel
import ch.batzio.app.R
import ch.batzio.app.core.FieldDef
import ch.batzio.app.core.FileRef
import ch.batzio.app.core.Fmt
import ch.batzio.app.core.L
import ch.batzio.app.core.ToolOutcome
import ch.batzio.app.core.display
import ch.batzio.app.core.num
import ch.batzio.app.core.str
import ch.batzio.app.ui.components.BigAmount
import ch.batzio.app.ui.components.EmptyState
import ch.batzio.app.ui.components.Fact
import ch.batzio.app.ui.components.FieldText
import ch.batzio.app.ui.components.MainButton
import ch.batzio.app.ui.components.Page
import ch.batzio.app.ui.components.TellBar
import ch.batzio.app.ui.components.TonalButton
import ch.batzio.app.ui.theme.LocalBz
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** Chat lines stay short on tablets. */
private val ChatWidth = 720.dp

@Composable
fun BatziScreen(app: AppModel) {
    val batzi = app.batzi
    var text by rememberSaveable { mutableStateOf("") }
    var menu by remember { mutableStateOf(false) }
    val list = rememberLazyListState()
    LaunchedEffect(Unit) { batzi.loadThreads() }
    LaunchedEffect(batzi.messages.size) { list.animateScrollToItem(0) }
    fun send() {
        if (batzi.working) return
        val t = text.trim()
        text = ""
        batzi.send(t)
    }
    Screen(app, "Batzi", asksBatzi = false, actions = {
        Box {
            IconButton({ menu = true }) { Icon(Icons.Outlined.MoreVert, L("More")) }
            DropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(L("New chat")) }, leadingIcon = { Icon(Icons.Outlined.Add, null) }, onClick = { batzi.reset(); menu = false })
                if (batzi.threads.isNotEmpty()) {
                    HorizontalDivider()
                    Text(L("Recent"), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
                }
                batzi.threads.take(12).forEach { t -> DropdownMenuItem(text = { Text(t.title, maxLines = 1, overflow = TextOverflow.Ellipsis) }, onClick = { batzi.load(t.id); menu = false }) }
            }
        }
    }, bottomBar = {
        Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars)).padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            if (batzi.attachments.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                batzi.attachments.forEach { f ->
                    InputChip(true, { batzi.attachments.remove(f) }, label = { Text(f.name, maxLines = 1) }, trailingIcon = { Icon(Icons.Outlined.Close, L("Remove"), Modifier.size(InputChipDefaults.IconSize)) })
                }
            }
            TellBar(
                text, { text = it }, ::send, { batzi.attach(it) }, Modifier.widthIn(max = ChatWidth).fillMaxWidth().padding(horizontal = 16.dp),
                enabled = !batzi.working, canSend = text.isNotBlank() || batzi.attachments.isNotEmpty(),
            )
        }
    }) { insets ->
        if (batzi.messages.isEmpty()) Page(insets, ChatWidth) { Hello(app) { text = it } }
        // Laid out from the bottom, so the newest message stays in view while it grows or the keyboard opens.
        else LazyColumn(
            Modifier.fillMaxSize(), state = list, reverseLayout = true, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.Top),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = insets.calculateBottomPadding() + 8.dp),
        ) {
            items(batzi.messages.asReversed(), key = { it.id }) { m ->
                Box(Modifier.widthIn(max = ChatWidth).fillMaxWidth()) { if (m.role == "user") Said(m) else Answer(app, m) }
            }
        }
    }
}

@Composable
private fun Hello(app: AppModel, onExample: (String) -> Unit) {
    EmptyState(L("Hi, I’m Batzi."), L("Tell me what happened, drop a receipt or ask about your numbers. I keep the books, you keep your sanity."))
    if (app.bootstrap?.agent != true) Surface(shape = MaterialTheme.shapes.large, color = LocalBz.current.warningSoft, contentColor = LocalBz.current.warning) {
        Text(
            if (app.isOnDevice) L("Batzi needs an internet connection. On this device, quick sentences and file drops still work.") else L("Batzi needs an Anthropic API key on the server before it can chat. Quick sentences and file drops still work."),
            Modifier.fillMaxWidth().padding(16.dp), style = MaterialTheme.typography.bodyMedium,
        )
    }
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
        app.bootstrap?.examples.orEmpty().forEach { e -> SuggestionChip({ onExample(e) }, label = { Text(e) }) }
    }
}

@Composable
private fun Said(m: BatziModel.Message) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Surface(Modifier.padding(start = 56.dp), shape = RoundedCornerShape(20.dp, 20.dp, 4.dp, 20.dp), color = MaterialTheme.colorScheme.primaryContainer) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                m.files.forEach { FileLine(it) }
                if (m.text.isNotEmpty()) Text(m.text, style = MaterialTheme.typography.bodyLarge)
            }
        }
    }
}

@Composable
private fun FileLine(f: FileRef) {
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Surface(shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.surface) { Icon(Icons.Outlined.Description, null, Modifier.padding(10.dp).size(24.dp)) }
        Text(f.name, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Answer(app: AppModel, m: BatziModel.Message) {
    val scheme = MaterialTheme.colorScheme
    val quiet = m.text.isEmpty() && m.tools.isEmpty()
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Image(painterResource(R.drawable.coin_front), null, Modifier.padding(top = 4.dp).size(36.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Surface(shape = RoundedCornerShape(4.dp, 28.dp, 28.dp, 28.dp), color = scheme.surfaceContainer) {
                Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (m.text.isNotEmpty()) Text(m.text, style = MaterialTheme.typography.bodyLarge)
                    m.tools.forEach { if (it.pending == true) Proposal(app, it) else Outcome(it) }
                    if (m.streaming) Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text(m.updates.lastOrNull() ?: L("Batzi is on it…"), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
                    }
                    if (m.refused || quiet && !m.streaming) Text(L("Batzi declined this one."), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
                }
            }
            val records = m.tools.mapNotNull { it.record }
            if (records.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                records.forEach { r -> AssistChip({ app.open(r) }, label = { Text(r.label?.ifEmpty { null } ?: L("Open")) }) }
            }
        }
    }
}

/** Something Batzi did, or tried to. */
@Composable
private fun Outcome(tool: ToolOutcome) {
    val t = LocalBz.current
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(if (tool.ok) Icons.Outlined.CheckCircle else Icons.Outlined.ErrorOutline, null, tint = if (tool.ok) t.success else t.destructive)
        Column {
            Text(tool.title, style = MaterialTheme.typography.bodyLarge)
            tool.summary?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

/** What Batzi wants to do and needs a yes for: the amount, the facts and two buttons. */
@Composable
private fun Proposal(app: AppModel, tool: ToolOutcome) {
    val facts = app.describe(tool.input)
    val amount = facts.firstOrNull { it.amount != null }
    Column {
        amount?.let { BigAmount(Fmt.money(it.amount)) }
        facts.filter { it != amount }.take(6).forEach { Fact(it.label, it.value, icon = it.icon, inset = 0.dp) }
        Text(L("Batzi needs your OK: {action}", "action" to tool.title), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp, bottom = 8.dp))
        tool.summary?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            MainButton(L("Yes, do it"), { app.batzi.confirm(tool, true) }, Modifier.weight(1f).height(48.dp), enabled = !app.batzi.working)
            TonalButton(L("No"), { app.batzi.confirm(tool, false) }, Modifier.height(48.dp), enabled = !app.batzi.working)
        }
    }
}

private class ProposedFact(val label: String, val value: String, val icon: ImageVector, val amount: Double? = null)

/** A tool's input in the words of the record type it concerns; anything unknown keeps its own name. */
private fun AppModel.describe(input: JsonObject?): List<ProposedFact> {
    if (input == null) return emptyList()
    val res = input["resource"].str?.let { bootstrap?.resource(it) }
    val action = input["action"].str?.let { res?.action(it) }
    val fields = action?.input ?: res?.fields.orEmpty()
    fun fact(name: String, value: JsonElement): ProposedFact? {
        val f = fields.firstOrNull { it.name == name }
        val money = f?.type == "money" || name == "amount" || name == "total"
        val text = (if (f != null) FieldText.text(f, value) else value.display).ifEmpty { value.toString() }.take(120)
        if (text.isEmpty() || text == "null") return null
        return ProposedFact(f?.label ?: name.removeSuffix("_id").replace('_', ' ').replaceFirstChar(Char::uppercase), if (money) Fmt.amount(value.num) else text, iconFor(f), if (money) value.num else null)
    }
    val about = res?.let { ProposedFact(it.label, listOfNotNull(input["id"].str?.let { id -> "#$id" }, action?.label).joinToString(" · "), Icons.Outlined.Description) }?.takeIf { it.value.isNotEmpty() }
    val rest = input.filterKeys { !(res != null && it in setOf("resource", "id", "action")) }.flatMap { (k, v) -> if (v is JsonObject) v.entries.map { it.key to it.value } else listOf(k to v) }
    return listOfNotNull(about) + rest.mapNotNull { (k, v) -> fact(k, v) }
}

private fun iconFor(f: FieldDef?): ImageVector = when {
    f?.type == "date" || f?.type == "datetime" -> Icons.Outlined.CalendarToday
    f?.type == "money" -> Icons.Outlined.Payments
    f?.type == "percent" || f?.ref == "taxes" -> Icons.Outlined.Percent
    f?.ref == "contacts" -> Icons.Outlined.Storefront
    f?.ref == "accounts" -> Icons.Outlined.FolderOpen
    else -> Icons.AutoMirrored.Outlined.Notes
}
