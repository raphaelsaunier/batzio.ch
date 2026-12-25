package ch.batzio.app.ui.screens

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.FileDownload
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.batzio.app.AppModel
import ch.batzio.app.BatziRoute
import ch.batzio.app.FileRoute
import ch.batzio.app.FormRoute
import ch.batzio.app.RecordRoute
import ch.batzio.app.core.ActionDef
import ch.batzio.app.core.ActionResponse
import ch.batzio.app.core.ApiException
import ch.batzio.app.core.AppTarget
import ch.batzio.app.core.BzJson
import ch.batzio.app.core.ChildDef
import ch.batzio.app.core.DocumentTotals
import ch.batzio.app.core.FieldDef
import ch.batzio.app.core.Fmt
import ch.batzio.app.core.HistoryEntry
import ch.batzio.app.core.ItemDefaults
import ch.batzio.app.core.L
import ch.batzio.app.core.NavTab
import ch.batzio.app.core.NewRecord
import ch.batzio.app.core.RecordList
import ch.batzio.app.core.RecordScreen
import ch.batzio.app.core.ResourceSchema
import ch.batzio.app.core.arr
import ch.batzio.app.core.int
import ch.batzio.app.core.num
import ch.batzio.app.core.obj
import ch.batzio.app.core.str
import ch.batzio.app.ui.components.BigAmount
import ch.batzio.app.ui.components.EmptyState
import ch.batzio.app.ui.components.Fact
import ch.batzio.app.ui.components.FieldEditor
import ch.batzio.app.ui.components.FieldText
import ch.batzio.app.ui.components.Labels
import ch.batzio.app.ui.components.ListRow
import ch.batzio.app.ui.components.Loader
import ch.batzio.app.ui.components.Loading
import ch.batzio.app.ui.components.MainButton
import ch.batzio.app.ui.components.Page
import ch.batzio.app.ui.components.PageWidth
import ch.batzio.app.ui.components.SearchField
import ch.batzio.app.ui.components.Section
import ch.batzio.app.ui.components.SectionBody
import ch.batzio.app.ui.components.SectionTitle
import ch.batzio.app.ui.components.StatusLabel
import ch.batzio.app.ui.components.TonalButton
import ch.batzio.app.ui.components.clearRow
import ch.batzio.app.ui.components.rememberFilePicker
import ch.batzio.app.ui.components.rememberHelp
import ch.batzio.app.ui.components.rememberOpener
import ch.batzio.app.ui.theme.bzIcon
import ch.batzio.app.ui.theme.tabular
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// ---------------------------------------------------------------- lists

/** The members of a family of screens (invoices, quotes…) as tabs under the top bar. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FamilyTabs(app: AppModel, tabs: List<NavTab>, current: AppTarget, onResource: ((String) -> Unit)? = null) {
    val index = tabs.indexOfFirst { it.target == current }.coerceAtLeast(0)
    PrimaryScrollableTabRow(index, edgePadding = 8.dp) {
        tabs.forEachIndexed { i, tab ->
            val resource = tab.target.resource
            Tab(i == index, { if (resource != null && onResource != null) onResource(resource) else app.go(tab.target) }, text = { Text(tab.title) }, unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** Any module's list: search, status filter, paging, totals, export. */
@Composable
fun ResourceListScreen(app: AppModel, initial: String, title: String? = null, tabs: List<NavTab> = emptyList()) {
    var current by rememberSaveable(initial) { mutableStateOf(initial) }
    val res = app.bootstrap?.resource(current)
    Screen(
        app, title ?: res?.labelPlural ?: current,
        tabs = if (tabs.size > 1) ({ FamilyTabs(app, tabs, AppTarget("resource", resource = current)) { current = it } }) else null,
        fab = { if (res?.canCreate == true) FloatingActionButton({ app.push(FormRoute(res.name)) }) { Icon(Icons.Outlined.Add, L("New {label}", "label" to res.label)) } },
    ) { insets ->
        if (res == null) EmptyState(L("This module is not available to your role.")) else ResourceList(app, res, insets)
    }
}

@Composable
private fun ResourceList(app: AppModel, res: ResourceSchema, insets: PaddingValues) {
    var query by rememberSaveable(res.name) { mutableStateOf("") }
    var status by rememberSaveable(res.name) { mutableStateOf<String?>(null) }
    val rows = remember(res.name) { mutableStateListOf<JsonObject>() }
    val labels = remember(res.name) { mutableStateMapOf<String, Map<String, String>>() }
    val titles = remember(res.name) { mutableStateMapOf<String, String>() }
    var total by remember(res.name) { mutableStateOf(0) }
    var totals by remember(res.name) { mutableStateOf<Map<String, Double>>(emptyMap()) }
    var loading by remember(res.name) { mutableStateOf(true) }
    val opener = rememberOpener(app, LocalContext.current)
    fun params() = buildMap<String, String?> {
        put("limit", "40")
        if (query.isNotBlank()) put("q", query)
        status?.let { s -> res.statusField?.let { put(it, s) } }
    }
    suspend fun load(reset: Boolean) {
        loading = true
        try {
            val page: RecordList = app.api.get("/app/records/${res.name}", params() + ("offset" to if (reset) "0" else rows.size.toString()))
            if (reset) { rows.clear(); labels.clear(); titles.clear() }
            rows.addAll(page.rows); labels.putAll(page.labels); titles.putAll(page.titles)
            total = page.total; totals = page.totals
        } catch (e: Exception) { app.report(e) } finally { loading = false }
    }
    LaunchedEffect(res.name, query, status, app.revision) { if (query.isNotEmpty()) delay(250); load(true) }
    LazyColumn(
        Modifier.fillMaxSize(),
        // Room below the last row, so the create button never covers an amount.
        contentPadding = PaddingValues(top = 8.dp, bottom = insets.calculateBottomPadding() + if (res.canCreate) 96.dp else 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        item {
            Column(Modifier.widthIn(max = PageWidth).padding(bottom = 4.dp)) {
                SearchField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                    IconButton({ opener("/${res.name}", params() + ("format" to "xlsx") + ("limit" to null)) }) { Icon(Icons.Outlined.FileDownload, L("Export to Excel")) }
                }
                res.statusDef?.options?.let { options ->
                    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(status == null, { status = null }, label = { Text(L("All")) })
                        options.forEach { o -> FilterChip(status == o.value, { status = if (status == o.value) null else o.value }, label = { Text(o.label) }) }
                    }
                }
                val money = res.listFields.firstOrNull { it.type == "money" }
                val sum = money?.let { totals[it.name] }
                if (sum != null && total > 0) Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(L("{n} records", "n" to total), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("${money.label} ${Fmt.money(sum)}", style = MaterialTheme.typography.labelLarge.tabular)
                }
            }
        }
        itemsIndexed(rows, key = { _, r -> r["id"].int ?: 0 }) { i, row ->
            if (i == rows.lastIndex && rows.size < total && !loading) LaunchedEffect(rows.size) { load(false) }
            RecordRow(res, row, titles[row["id"].str ?: ""], labels, Modifier.widthIn(max = PageWidth)) { app.push(RecordRoute(res.name, row["id"].int ?: 0)) }
        }
        if (loading) item { Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() } }
        if (!loading && rows.isEmpty()) item {
            val empty = res.empty
            if (empty != null && query.isEmpty() && status == null) EmptyState(empty.title, empty.text) else EmptyState(L("Nothing found"))
        }
    }
}

/** Who it is about, what it is, and on the right how much and where it stands. */
@Composable
private fun RecordRow(res: ResourceSchema, row: JsonObject, title: String?, labels: Labels, modifier: Modifier, onClick: () -> Unit) {
    val money = res.listFields.firstOrNull { it.type == "money" } ?: res.listFields.firstOrNull { it.name == "sale_price" }
    val name = title?.takeIf(::isName).orEmpty()
    // An invoice is known by its customer; a project has a name of its own.
    val who = res.contactField?.takeIf { it.list == true && money != null }
    fun text(f: FieldDef) = FieldText.text(f, row[f.name], labels)
    // The date first: free text gets cut at the end of the line. A second date would need its label to make sense.
    val date = res.listFields.firstOrNull { it.type == "date" || it.type == "datetime" }
    val facts = res.listFields.filter { it != money && it != who && it.name != res.statusField && it.type != "boolean" && it.type != "money" && it.name != "purchase_price" && (it.type != "date" || it == date) }
        .sortedBy { when (it.type) { "date", "datetime" -> 0; "ref" -> 2; else -> 1 } }
        .map { it to text(it) }.filter { it.second.isNotEmpty() }
    fun fact(which: (FieldDef) -> Boolean) = facts.firstOrNull { which(it.first) }?.second
    // A bare number says less than what was booked.
    val headline = who?.let(::text).orEmpty().ifEmpty { fact { it.name == "description" && name.none(Char::isLetter) } ?: name }.ifEmpty {
        fact { it.name == "summary" } ?: fact { it.type == "string" || it.type == "text" } ?: fact { it.type == "ref" } ?: title ?: "#${row["id"].str}"
    }
    val support = (listOf(name, Fmt.month(row["year"].int, row["month"].int)) + facts.filter { it.first.name !in listOf("year", "month") }.map { it.second }.filter { it !in name }).filter { it.isNotEmpty() && it != headline }.take(3).joinToString(" · ")
    ListItem(
        headlineContent = { Text(headline, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        supportingContent = if (support.isEmpty()) null else ({ Text(support, maxLines = 1, overflow = TextOverflow.Ellipsis) }),
        trailingContent = { SumAndStatus(money?.let { row[it.name].num }, res.statusDef, row[res.statusField ?: ""]) },
        colors = clearRow(),
        modifier = modifier.clickable(role = Role.Button, onClick = onClick),
    )
}

@Composable
private fun SumAndStatus(sum: Double?, def: FieldDef?, status: JsonElement?) =
    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        sum?.let { Text(Fmt.amount(it), style = MaterialTheme.typography.bodyLarge.tabular, color = MaterialTheme.colorScheme.onSurface) }
        StatusLabel(def, status)
    }

/** Some records have no better title than “#12”. */
private fun isName(title: String) = !title.startsWith("#")

/** The customer or supplier a record is about. */
private val ResourceSchema.contactField: FieldDef? get() = fields.firstOrNull { it.type == "ref" && it.ref == "contacts" && it.hidden != true }

// ---------------------------------------------------------------- one record

/** A record's workflow steps (issue, record payment, book…), with a confirmation or inputs where a step wants them. */
private class RecordActions(private val app: AppModel, private val res: ResourceSchema, private val id: Int, private val scope: CoroutineScope) {
    var asking by mutableStateOf<ActionDef?>(null)
    var busy by mutableStateOf(false)

    fun start(action: ActionDef) {
        if (action.input.isNullOrEmpty() && action.confirm == null) run(action, emptyMap()) else asking = action
    }

    fun run(action: ActionDef, input: Map<String, JsonElement>) {
        asking = null
        scope.launch {
            busy = true
            try {
                val r: ActionResponse = app.api.send("POST", "/${res.name}/$id/${action.name}", JsonObject(input))
                r.message?.let { app.toast(it) }
                app.changed()
                r.redirect?.let { app.push(RecordRoute(it.resource, it.id)) }
            } catch (e: Exception) { app.report(e) } finally { busy = false }
        }
    }
}

@Composable
private fun ActionQuestion(app: AppModel, actions: RecordActions) {
    val action = actions.asking ?: return
    if (action.input.isNullOrEmpty()) AlertDialog(
        onDismissRequest = { actions.asking = null },
        title = { Text(action.confirm ?: action.label) },
        text = { Text(action.description) },
        confirmButton = { TextButton({ actions.run(action, emptyMap()) }) { Text(action.label) } },
        dismissButton = { TextButton({ actions.asking = null }) { Text(L("Cancel")) } },
    ) else {
        val values = remember(action) { mutableStateMapOf<String, JsonElement>().apply {
            action.input.forEach { f -> (if (f.type == "date" && f.default.str in listOf(null, "\$today")) JsonPrimitive(Fmt.today()) else f.default)?.let { put(f.name, it) } }
        } }
        FormSheet(action.label, { actions.asking = null }, buttons = {
            TextButton({ actions.asking = null }) { Text(L("Cancel")) }
            MainButton(action.label, { actions.run(action, values.toMap()) })
        }) {
            Text(action.description, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            action.input.forEach { f -> FieldEditor(app, f, values[f.name], { values[f.name] = it }) }
        }
    }
}

/** A short form in a bottom sheet; its buttons stay in view while the fields scroll. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FormSheet(title: String, onDismiss: () -> Unit, buttons: @Composable () -> Unit, fields: @Composable () -> Unit) {
    ModalBottomSheet(onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.imePadding().padding(horizontal = 24.dp)) {
            Text(title, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(bottom = 8.dp))
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { fields() }
            Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) { buttons() }
        }
    }
}

@Composable
fun RecordScreenView(app: AppModel, resource: String, id: Int) {
    val res = app.bootstrap?.resource(resource) ?: return Screen(app, resource) { EmptyState(L("This module is not available to your role.")) }
    var shown by remember { mutableStateOf<RecordScreen?>(null) }
    var menu by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val actions = remember { RecordActions(app, res, id, scope) }
    val steps = shown?.actions.orEmpty().mapNotNull(res::action)
    // One step leads, one more is in view, the others wait in the menu.
    val inView = steps.filter { it.variant != "destructive" }.take(2)
    val amount = shown?.let { s -> res.amountOf(s.record) }
    // The title is in the bar when an amount leads the page, else it leads the page itself.
    Screen(app, shown?.title?.takeIf { amount != null && isName(it) } ?: res.label, actions = {
        if (shown?.canEdit == true && !res.readOnly) IconButton({ app.push(FormRoute(resource, id)) }) { Icon(Icons.Outlined.Edit, L("Edit")) }
        Box {
            IconButton({ menu = true }) { Icon(Icons.Outlined.MoreVert, L("More")) }
            DropdownMenu(menu, { menu = false }) {
                val rest = steps - inView.toSet()
                rest.forEach { a ->
                    DropdownMenuItem(
                        text = { Text(a.label) }, leadingIcon = a.icon?.let { { Icon(bzIcon(it), null) } }, enabled = !actions.busy,
                        colors = if (a.variant == "destructive") dangerItem() else MenuDefaults.itemColors(),
                        onClick = { menu = false; actions.start(a) },
                    )
                }
                if (rest.isNotEmpty()) HorizontalDivider()
                DropdownMenuItem(text = { Text(L("Ask Batzi about this")) }, leadingIcon = { Icon(Icons.Outlined.AutoAwesome, null) }, onClick = {
                    menu = false
                    app.batzi.send(L("About {label} {title}: ", "label" to res.label, "title" to (shown?.title ?: "")))
                    app.push(BatziRoute)
                })
                if (shown?.canDelete == true) DropdownMenuItem(
                    text = { Text(if (res.softDelete) L("Archive") else L("Delete")) }, leadingIcon = { Icon(Icons.Outlined.Delete, null) },
                    colors = dangerItem(), onClick = { menu = false; deleting = true },
                )
            }
        }
    }) { insets ->
        Loader(app, "$resource/$id", { it.get<RecordScreen>("/app/records/$resource/$id", mapOf("mode" to it.mode)) }) { screen, refresh ->
            LaunchedEffect(screen) { shown = screen }
            RecordDetail(app, res, id, screen, amount, inView, actions, insets, refresh)
        }
        ActionQuestion(app, actions)
        if (deleting) AlertDialog(
            onDismissRequest = { deleting = false },
            title = { Text(if (res.softDelete) L("Archive this record?") else L("Delete this record?")) },
            confirmButton = {
                TextButton({
                    deleting = false
                    scope.launch {
                        try {
                            app.api.send<JsonElement>("DELETE", "/$resource/$id")
                            app.toast(if (res.softDelete) L("Archived") else L("Deleted"))
                            app.changed(); app.pop()
                        } catch (e: Exception) { app.report(e) }
                    }
                }) { Text(if (res.softDelete) L("Archive") else L("Delete"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton({ deleting = false }) { Text(L("Cancel")) } },
        )
    }
}

@Composable
fun dangerItem() = MaterialTheme.colorScheme.error.let { MenuDefaults.itemColors(textColor = it, leadingIconColor = it) }

/** The amount a record is about: its first money column. */
private fun ResourceSchema.amountOf(record: JsonObject): FieldDef? = listFields.firstOrNull { it.type == "money" && record[it.name].num != null }

@Composable
private fun RecordDetail(app: AppModel, res: ResourceSchema, id: Int, screen: RecordScreen, amount: FieldDef?, steps: List<ActionDef>, actions: RecordActions, insets: PaddingValues, refresh: () -> Unit) {
    val record = screen.record
    val contact = if (amount != null) res.contactField?.takeIf { record[it.name].int != null } else null
    // Other sums that say more than the first one, such as what is still open.
    val figures = res.listFields.filter { f -> amount != null && f.type == "money" && f != amount && record[f.name].num.let { it != null && it != record[amount.name].num } }.take(2)
    val led = setOfNotNull(amount?.name, contact?.name, res.statusField) + figures.map { it.name }
    val facts = res.fields.filter { it.hidden != true && it.type != "json" && it.name != "id" && it.name !in led && !FieldText.isEmpty(record[it.name]) && FieldText.text(it, record[it.name], screen.labels) != screen.title }
    // What a document adds up to follows its positions; the rest keeps the order of the form.
    val sums = if (res.isDocument) facts.filter { it.readOnly == true } else emptyList()
    val main = @Composable {
        RecordHead(app, res, screen, amount, contact, figures, steps, actions)
        res.children.forEach { child ->
            val rows = record[child.name].arr.orEmpty().mapNotNull { it as? JsonObject }
            if (rows.isNotEmpty()) ChildRows(child, rows, screen.labels)
        }
        if (sums.isNotEmpty()) Section(L("Totals")) { Facts(app, sums, record, screen.labels) }
        FieldText.sections(res.fields) { it in facts && it !in sums }.forEach { (section, fields) -> Section(section) { Facts(app, fields, record, screen.labels) } }
    }
    val side = @Composable {
        screen.related.filter { it.total > 0 }.forEach { rel ->
            Section("${rel.label} (${rel.total})") {
                val of = app.bootstrap?.resource(rel.resource)
                val date = of?.listFields?.firstOrNull { it.type == "date" }?.name
                val sum = of?.listFields?.firstOrNull { it.type == "money" }?.name
                rel.rows.forEach { r ->
                    ListRow(r.title, Fmt.date(r.values[date].str).ifEmpty { null }, onClick = { app.push(RecordRoute(rel.resource, r.id)) }, trailing = { SumAndStatus(r.values[sum].num, of?.statusDef, r.status) })
                }
            }
        }
        Attachments(app, res, id, screen, refresh)
        if (screen.history.isNotEmpty()) HistorySection(app, screen.history, refresh)
    }
    BoxWithConstraints {
        if (maxWidth >= 840.dp) Page(insets, maxWidth = 1200.dp) {
            Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                Column(Modifier.weight(1.5f), verticalArrangement = Arrangement.spacedBy(24.dp)) { main() }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(24.dp)) { side() }
            }
        } else Page(insets) { main(); side() }
    }
}

/** Whom it is about, how much, where it stands and what to do next. */
@Composable
private fun RecordHead(app: AppModel, res: ResourceSchema, screen: RecordScreen, amount: FieldDef?, contact: FieldDef?, figures: List<FieldDef>, steps: List<ActionDef>, actions: RecordActions) {
    val record = screen.record
    val scheme = MaterialTheme.colorScheme
    val opener = rememberOpener(app, LocalContext.current)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (contact != null) Text(
            FieldText.text(contact, record[contact.name], screen.labels), style = MaterialTheme.typography.titleLarge, color = scheme.primary,
            modifier = Modifier.clickable(role = Role.Button) { app.push(RecordRoute("contacts", record[contact.name].int!!)) }.padding(vertical = 8.dp),
        )
        if (amount != null) BigAmount(Fmt.money(record[amount.name].num, record["currency_code"].str ?: "CHF"))
        else Text(screen.title, style = MaterialTheme.typography.headlineMedium)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            StatusLabel(res.statusDef, record[res.statusField ?: ""])
            figures.forEach { f ->
                Text("${f.label} ${Fmt.amount(record[f.name].num)}", style = MaterialTheme.typography.bodyLarge.tabular, color = scheme.onSurfaceVariant)
            }
        }
        screen.locked?.let {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.Lock, null, Modifier.padding(top = 1.dp).size(18.dp), tint = scheme.onSurfaceVariant)
                Text(it, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
            }
        }
        if (steps.isNotEmpty() || screen.pdf != null) FlowRow(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // The PDF sits next to the main step, so that it never ends up alone on a line.
            val pdf = @Composable { screen.pdf?.let { FilledTonalIconButton({ opener(it, emptyMap()) }) { Icon(Icons.Outlined.PictureAsPdf, "PDF") } } }
            if (steps.isEmpty()) pdf()
            steps.forEachIndexed { i, a ->
                val icon = a.icon?.let(::bzIcon)
                if (i == 0) MainButton(a.label, { actions.start(a) }, icon = icon, enabled = !actions.busy) else TonalButton(a.label, { actions.start(a) }, icon = icon, enabled = !actions.busy)
                if (i == 0) pdf()
            }
        }
    }
}

private val SHORT = setOf("money", "decimal", "percent", "int", "date", "boolean")

/** Facts in reading order; two short ones share a line, unless large text needs the width. */
@Composable
private fun Facts(app: AppModel, fields: List<FieldDef>, record: JsonObject, labels: Labels) {
    val roomy = LocalDensity.current.fontScale <= 1.15f
    var i = 0
    while (i < fields.size) {
        val pair = roomy && fields[i].type in SHORT && fields.getOrNull(i + 1)?.type in SHORT
        val line = fields.subList(i, i + if (pair) 2 else 1)
        Row(Modifier.fillMaxWidth()) {
            line.forEach { f ->
                val target = if (f.type == "ref" && f.ref != null) record[f.name].int else null
                Fact(f.label, FieldText.text(f, record[f.name], labels), Modifier.weight(1f), help = rememberHelp(app, f.term), onClick = target?.let { { app.push(RecordRoute(f.ref!!, it)) } })
            }
        }
        i += line.size
    }
}

/** “6 Std. × 180.00” for rows with a quantity and a price. */
private fun math(row: JsonObject): String? {
    val quantity = row["quantity"].num ?: return null
    val price = row["unit_price"].num ?: return null
    return listOfNotNull(Fmt.number(quantity), row["unit_name"].str, "×", Fmt.amount(price)).joinToString(" ")
}

/** Positions and other rows inside a record: text, how it adds up, and the amount. */
@Composable
private fun ChildRows(child: ChildDef, rows: List<JsonObject>, labels: Labels) {
    val shown = child.fields.filter { f -> f.hidden != true && f.type != "json" && f.name !in listOf("id", "sort") && rows.any { !FieldText.isEmpty(it[f.name]) } }
    val main = shown.firstOrNull { it.name in listOf("text", "description", "name") } ?: shown.firstOrNull { it.type == "string" || it.type == "text" }
    val amount = shown.firstOrNull { it.name == "total" || it.name == "amount" } ?: shown.lastOrNull { it.type == "money" }
    val details = shown.filter { it != main && it != amount && it.name != "type" && it.type != "boolean" && (it.readOnly != true || it.type == "money") }
    // Debit and credit are both accounts, and a second sum needs a name too.
    val named = details.filter { f -> f.type == "money" || f.type == "ref" && details.count { it.ref == f.ref } > 1 }
    fun text(f: FieldDef, row: JsonObject) = FieldText.text(f, row[f.name], labels["${child.name}.${f.name}"]?.let { mapOf(f.name to it) } ?: emptyMap())
    Section(child.label) {
        rows.forEach { row ->
            val name = main?.let { text(it, row) }.orEmpty()
            val sum = math(row)
            val rest = details.filter { !(sum != null && it.name in listOf("quantity", "unit_name", "unit_price")) && !(it.type == "percent" && row[it.name].num == 0.0) }
            val more = (listOfNotNull(sum) + rest.map { f -> text(f, row).let { if (it.isNotEmpty() && f in named) "${f.label} $it" else it } }.filter { it.isNotEmpty() && (name.isEmpty() || name !in it) }).take(5).joinToString(" · ")
            ListItem(
                headlineContent = { Text(name.ifEmpty { more }, maxLines = 3, overflow = TextOverflow.Ellipsis) },
                supportingContent = if (name.isEmpty() || more.isEmpty()) null else ({ Text(more) }),
                trailingContent = amount?.let { { Text(text(it, row), style = MaterialTheme.typography.bodyLarge.tabular, color = MaterialTheme.colorScheme.onSurface) } },
                colors = clearRow(),
            )
        }
    }
}

@Composable
private fun Attachments(app: AppModel, res: ResourceSchema, id: Int, screen: RecordScreen, refresh: () -> Unit) {
    val scope = rememberCoroutineScope()
    val attach = rememberFilePicker { files ->
        scope.launch {
            files.forEach { f ->
                runCatching { app.api.upload<JsonElement>("/files/upload", listOf(f), fileField = "file", fields = mapOf("ref_type" to res.name, "ref_id" to "$id")) }.onFailure { app.report(it) }
            }
            refresh()
        }
    }
    Section(L("Attachments"), action = { IconButton(attach) { Icon(Icons.Outlined.Add, L("Choose files")) } }) {
        screen.files.forEach { f -> ListRow(f.name, Fmt.bytes(f.size), Icons.Outlined.AttachFile, onClick = { app.push(FileRoute(f.id, f.name)) }) }
        if (screen.files.isEmpty()) SectionBody { Text(L("Drop receipts or documents here to keep them with this record."), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

/** A record's history in words: who (a person or software), from where, before → after, and undo. */
@Composable
private fun HistorySection(app: AppModel, entries: List<HistoryEntry>, refresh: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val small = MaterialTheme.typography.bodyMedium
    val scope = rememberCoroutineScope()
    var undoing by remember { mutableStateOf<HistoryEntry?>(null) }
    Section(L("History")) {
        entries.forEach { h ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Icon(
                    if (h.automated) Icons.Outlined.SmartToy else Icons.Outlined.Person,
                    contentDescription = if (h.automated) L("Software") else L("Person"),
                    tint = if (h.automated) scheme.primary else scheme.onSurfaceVariant,
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        listOfNotNull(h.title ?: h.summary ?: h.action, h.actor?.name ?: h.actor_name, h.actor?.sourceLabel?.takeIf { it.isNotEmpty() }).joinToString(" · "),
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    Text(listOfNotNull(h.`when` ?: Fmt.dateTime(h.at), h.device).joinToString(" · "), style = small, color = scheme.onSurfaceVariant)
                    h.provenance.forEach { p -> Text(listOfNotNull(p.label, p.detail).joinToString(": "), style = small, color = scheme.onSurfaceVariant) }
                    h.undo?.undoneBy?.let { Text(L("Undone in entry #{id}", "id" to it), style = small, color = scheme.onSurfaceVariant) }
                    var all by remember { mutableStateOf(h.changes.size <= 6) }
                    (if (all) h.changes else h.changes.take(5)).forEach { c ->
                        val line = when (c.kind) {
                            "added" -> "+ ${c.to ?: ""}"
                            "removed" -> "− ${c.from ?: ""}"
                            else -> "${c.from ?: "–"} → ${c.to ?: "–"}"
                        }
                        Text("${c.label}: $line", style = small, color = if (c.kind == "removed") scheme.error else scheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    if (!all) TextButton({ all = true }, contentPadding = PaddingValues(0.dp)) { Text(L("Show all {n} changes", "n" to h.changes.size)) }
                    if (h.undo?.possible == true) TonalButton(L("Undo"), { undoing = h }, icon = bzIcon("Undo2"))
                }
            }
        }
    }
    undoing?.let { h ->
        // Yes and No, because “undo” and “cancel” are the same word in French and Italian.
        AlertDialog(
            onDismissRequest = { undoing = null },
            title = { Text(L("Undo this change?")) },
            text = { Text(L("Puts the record back the way it was before this change (or removes what it created, or brings back what it deleted). Booked, issued or paid records are never rewritten.")) },
            confirmButton = {
                TextButton({
                    undoing = null
                    scope.launch {
                        try {
                            app.api.send<ActionResponse>("POST", "/audit_log/${h.id}/undo")
                            app.toast(L("Change undone."))
                            app.changed()
                            refresh()
                        } catch (e: Exception) {
                            app.report(e)
                        }
                    }
                }) { Text(L("Yes")) }
            },
            dismissButton = { TextButton({ undoing = null }) { Text(L("No")) } },
        )
    }
}

// ---------------------------------------------------------------- forms

/** Creates or edits any record from its definition; documents get positions and live totals. */
@Composable
fun RecordFormScreen(app: AppModel, resource: String, id: Int?, prefill: String?) {
    val res = app.bootstrap?.resource(resource)
    val values = remember { mutableStateMapOf<String, JsonElement>() }
    var labels by remember { mutableStateOf<Labels>(emptyMap()) }
    var errors by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var message by remember { mutableStateOf<String?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var totals by remember { mutableStateOf<DocumentTotals?>(null) }
    val scope = rememberCoroutineScope()
    val title = if (id == null) L("New {label}", "label" to (res?.label ?: "")) else L("Edit {label}", "label" to (res?.label ?: ""))
    LaunchedEffect(resource, id) {
        try {
            if (id != null) {
                val s: RecordScreen = app.api.get("/app/records/$resource/$id")
                values.putAll(s.record); labels = s.labels
            } else {
                val fresh: NewRecord = app.api.get("/app/records/$resource/new")
                values.putAll(fresh.values)
                prefill?.let { values.putAll(BzJson.decodeFromString<JsonObject>(it)) }
            }
        } catch (e: Exception) { message = e.message }
        loaded = true
    }
    if (res?.isDocument == true) LaunchedEffect(values["positions"], values["vat_mode"], values["currency_code"]) {
        if (!loaded) return@LaunchedEffect
        delay(250)
        totals = runCatching {
            app.api.send<DocumentTotals>("POST", "/app/documents/totals", obj("positions" to (values["positions"] ?: JsonArray(emptyList())), "vat_mode" to (values["vat_mode"] ?: JsonPrimitive("excl")), "currency_code" to (values["currency_code"] ?: JsonPrimitive("CHF"))))
        }.getOrNull()
    }
    val editable = res?.fields.orEmpty().filter { it.isEditable && !(id != null && it.createOnly == true) && it.name != "id" }
    fun save() = scope.launch {
        res ?: return@launch
        saving = true
        val payload = JsonObject(editable.mapNotNull { f -> values[f.name]?.let { f.name to it } }.toMap() + res.children.mapNotNull { c -> values[c.name]?.let { c.name to it } })
        try {
            val saved: JsonObject = if (id != null) app.api.send("PATCH", "/${res.name}/$id", payload) else app.api.send("POST", "/${res.name}", payload)
            app.toast(L("Saved."))
            app.changed()
            app.pop()
            if (id == null) saved["id"].int?.let { app.push(RecordRoute(res.name, it)) }
        } catch (e: ApiException) { errors = e.fields; message = e.message } catch (e: Exception) { message = e.message } finally { saving = false }
    }
    Screen(app, title, closes = true, asksBatzi = false, actions = {
        Button({ save() }, Modifier.padding(end = 12.dp), enabled = !saving && loaded) { Text(L("Save")) }
    }) { insets ->
        if (res == null) return@Screen EmptyState(L("This module is not available to your role."))
        if (!loaded) return@Screen Loading()
        Page(insets, maxWidth = 640.dp) {
            message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            FieldText.sections(res.fields) { it in editable }.forEach { (section, fields) ->
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    section?.let { SectionTitle(it) }
                    fields.forEach { f -> FieldEditor(app, f, values[f.name], { values[f.name] = it }, labels[f.name].orEmpty(), errors[f.name]) }
                }
            }
            res.children.forEach { child ->
                ChildrenEditor(app, child, values[child.name].arr.orEmpty().mapNotNull { it as? JsonObject }, labels, totals?.takeIf { child.name == "positions" }, purchase = res.name in listOf("purchase_orders", "bills")) {
                    values[child.name] = JsonArray(it)
                }
            }
            totals?.let { TotalsSection(it, values["currency_code"].str ?: "CHF") }
        }
    }
}

@Composable
private fun TotalsSection(t: DocumentTotals, currency: String) {
    @Composable
    fun line(label: String, value: Double) = Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
        Text(label, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(Fmt.amount(value), style = MaterialTheme.typography.bodyLarge.tabular)
    }
    Section(L("Totals"), Modifier.animateContentSize()) {
        line(L("Net"), t.total_net)
        t.vat.forEach { v -> line(L("VAT {rate}%", "rate" to Fmt.number(v.rate)), v.vat) }
        if (t.rounding != 0.0) line(L("Rounding"), t.rounding)
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(L("Total"), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            Text(Fmt.money(t.total, currency), style = MaterialTheme.typography.headlineSmall.tabular)
        }
    }
}

/** Positions and other child rows: add, edit, remove. */
@Composable
private fun ChildrenEditor(app: AppModel, child: ChildDef, rows: List<JsonObject>, labels: Labels, totals: DocumentTotals?, purchase: Boolean, onChange: (List<JsonObject>) -> Unit) {
    var editing by remember { mutableStateOf<Int?>(null) }
    var adding by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val typeField = child.fields.firstOrNull { it.name == "type" && it.type == "enum" }
    val editable = child.fields.filter { it.isEditable && it.name !in listOf("id", "sort") }
    fun add(type: String?) {
        val row = buildMap<String, JsonElement> {
            editable.forEach { f -> f.default?.let { put(f.name, it) } }
            type?.let { put("type", JsonPrimitive(it)) }
            if (child.fields.any { it.name == "quantity" } && "quantity" !in this) put("quantity", JsonPrimitive(1))
        }
        onChange(rows + JsonObject(row))
        editing = rows.size
    }
    Section(child.label) {
        rows.forEachIndexed { i, row ->
            val main = (row["text"] ?: row["description"] ?: row["name"]).str ?: typeField?.option(row["type"])?.label ?: "#${i + 1}"
            val sum = math(row) ?: row["amount"].num?.let { Fmt.amount(it) }
            ListItem(
                headlineContent = { Text(main.lineSequence().first(), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                supportingContent = sum?.let { { Text(it, style = MaterialTheme.typography.bodyMedium.tabular) } },
                trailingContent = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        totals?.lines?.getOrNull(i)?.let { Text(Fmt.amount(it.subtotal ?: it.total), style = MaterialTheme.typography.bodyLarge.tabular, color = MaterialTheme.colorScheme.onSurface) }
                        IconButton({ onChange(rows.filterIndexed { j, _ -> j != i }) }) { Icon(Icons.Outlined.Delete, L("Delete")) }
                    }
                },
                colors = clearRow(),
                modifier = Modifier.clickable(role = Role.Button) { editing = i },
            )
        }
        Box(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
            TonalButton(L("Add {label}", "label" to child.label), { if (typeField?.options != null) adding = true else add(null) }, icon = Icons.Outlined.Add)
            DropdownMenu(adding, { adding = false }) {
                typeField?.options.orEmpty().forEach { o -> DropdownMenuItem(text = { Text(o.label) }, onClick = { adding = false; add(o.value) }) }
            }
        }
    }
    editing?.let { index ->
        val row = rows.getOrNull(index) ?: return@let
        FormSheet(child.label, { editing = null }, buttons = { MainButton(L("Done"), { editing = null }) }) {
            editable.forEach { f ->
                FieldEditor(app, f, row[f.name], { v ->
                    var next = row + (f.name to v)
                    onChange(rows.toMutableList().also { it[index] = JsonObject(next) })
                    if (f.name == "item_id" && v.int != null) scope.launch {
                        runCatching { app.api.get<ItemDefaults>("/app/items/${v.int}/defaults", mapOf("purchase" to if (purchase) "1" else null)) }.getOrNull()?.let { d ->
                            next = next + mapOf("text" to JsonPrimitive(d.text), "unit_price" to JsonPrimitive(d.unit_price)) +
                                listOfNotNull(d.unit_name?.let { "unit_name" to JsonPrimitive(it) }, d.tax_id?.let { "tax_id" to JsonPrimitive(it) }) +
                                (if (next["type"].str == null || next["type"].str == "custom") mapOf("type" to JsonPrimitive("item")) else emptyMap())
                            onChange(rows.toMutableList().also { it[index] = JsonObject(next) })
                        }
                    }
                }, labels["${child.name}.${f.name}"].orEmpty())
            }
        }
    }
}
