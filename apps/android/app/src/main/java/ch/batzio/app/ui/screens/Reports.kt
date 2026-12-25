package ch.batzio.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.FileDownload
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import ch.batzio.app.AppModel
import ch.batzio.app.RecordRoute
import ch.batzio.app.ReportRoute
import ch.batzio.app.core.Fmt
import ch.batzio.app.core.L
import ch.batzio.app.core.ReportRow
import ch.batzio.app.core.ReportScreen
import ch.batzio.app.core.ReportTable
import ch.batzio.app.core.display
import ch.batzio.app.core.num
import ch.batzio.app.core.str
import ch.batzio.app.ui.components.Loader
import ch.batzio.app.ui.components.Page
import ch.batzio.app.ui.components.RefPicker
import ch.batzio.app.ui.components.Section
import ch.batzio.app.ui.components.clearRow
import ch.batzio.app.ui.components.rememberHelp
import ch.batzio.app.ui.components.rememberOpener
import ch.batzio.app.ui.theme.LocalBz
import ch.batzio.app.ui.theme.bzIcon
import ch.batzio.app.ui.theme.tabular
import ch.batzio.app.ui.theme.tone
import java.time.LocalDate

@Composable
fun ReportsScreen(app: AppModel, title: String) {
    Screen(app, title) { insets ->
        LazyVerticalGrid(GridCells.Adaptive(340.dp), contentPadding = PaddingValues(top = 4.dp, bottom = insets.calculateBottomPadding() + 16.dp)) {
            items(app.bootstrap?.reports.orEmpty(), key = { it.id }) { r ->
                ListItem(
                    headlineContent = { Text(r.title) },
                    supportingContent = { Text(r.text) },
                    leadingContent = {
                        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primaryContainer) { Icon(bzIcon(r.icon), null, Modifier.padding(10.dp).size(20.dp)) }
                    },
                    colors = clearRow(),
                    modifier = Modifier.clickable(role = Role.Button) { app.push(ReportRoute(r.id)) },
                )
            }
        }
    }
}

@Composable
fun ReportScreenView(app: AppModel, id: String) {
    val info = app.bootstrap?.reports?.firstOrNull { it.id == id }
    val year = LocalDate.now().year
    var from by rememberSaveable { mutableStateOf("$year-01-01") }
    var to by rememberSaveable { mutableStateOf("$year-12-31") }
    var date by rememberSaveable { mutableStateOf(LocalDate.now().toString()) }
    var y by rememberSaveable { mutableIntStateOf(year) }
    var account by remember { mutableStateOf<Pair<Int, String>?>(null) }
    var picking by remember { mutableStateOf(false) }
    val opener = rememberOpener(app, LocalContext.current)
    val query: Map<String, String?> = when (info?.params) {
        "date" -> mapOf("date" to date)
        "period" -> mapOf("from" to from, "to" to to)
        "ledger" -> mapOf("from" to from, "to" to to, "account_id" to account?.first?.toString())
        "year" -> mapOf("year" to "$y")
        else -> emptyMap()
    }
    Screen(app, info?.title ?: id) { insets ->
        Loader(app, "report/$id/$query", { it.get<ReportScreen>("/app/reports/$id", query) }) { report, _ ->
            Page(insets, spacing = 16.dp) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                    when (info?.params) {
                        "year" -> Stepper("$y", { y-- }, { y++ })
                        "date" -> listOf(0L, 30L, 90L).forEach { back ->
                            val d = LocalDate.now().minusDays(back).toString()
                            FilterChip(date == d, { date = d }, label = { Text(Fmt.date(d)) })
                        }
                        "period", "ledger" -> {
                            listOf(year, year - 1).forEach { yy -> FilterChip(from == "$yy-01-01" && to == "$yy-12-31", { from = "$yy-01-01"; to = "$yy-12-31" }, label = { Text("$yy") }) }
                            if (info.params == "ledger") FilterChip(account != null, { picking = true }, label = { Text(account?.second ?: L("Choose account")) }, trailingIcon = { Icon(Icons.Outlined.ArrowDropDown, null) })
                        }
                    }
                    report.pdf?.let { pdf -> FileChip("PDF", Icons.Outlined.PictureAsPdf) { opener(pdf, query + ("format" to "pdf")) } }
                    FileChip("Excel", Icons.Outlined.FileDownload) { opener("/app/reports/$id", query + ("format" to "xlsx")) }
                }
                Text(report.subtitle, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (report.balanced == false) Text(L("Assets and liabilities do not balance yet."), color = LocalBz.current.warning)
                if (report.summary.isNotEmpty()) Summary(report)
                report.tables.forEach { ReportTableSection(app, it) }
            }
        }
    }
    if (picking) RefPicker(app, "accounts", emptyMap(), allowsNone = false, onDismiss = { picking = false }) { o -> o?.let { account = it.id to it.label } }
}

/** Back and forth through years or months. */
@Composable
fun Stepper(text: String, back: () -> Unit, forward: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(back) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, L("Previous")) }
        Text(text, style = MaterialTheme.typography.titleMedium.tabular)
        IconButton(forward) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, L("Next")) }
    }
}

@Composable
private fun FileChip(text: String, icon: ImageVector, onClick: () -> Unit) {
    AssistChip(onClick, label = { Text(text) }, leadingIcon = { Icon(icon, null, Modifier.size(AssistChipDefaults.IconSize)) })
}

/** The report's headline figures: two per line on phones, all in one line on tablets. */
@Composable
private fun Summary(report: ReportScreen) {
    BoxWithConstraints {
        val columns = if (maxWidth >= 600.dp) report.summary.size.coerceAtMost(4) else 2
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            report.summary.chunked(columns).forEach { line ->
                Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    line.forEach { s ->
                        Card(Modifier.weight(1f).fillMaxHeight(), shape = MaterialTheme.shapes.large, colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
                            Column(Modifier.padding(16.dp)) {
                                Text(s.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(Fmt.amount(s.value), style = MaterialTheme.typography.titleLarge.tabular, color = if (s.tone != null) LocalBz.current.tone(s.tone).color else MaterialTheme.colorScheme.onSurface)
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Accounts on the left, figures in columns on the right; where they don't fit, each figure gets a line. */
@Composable
private fun ReportTableSection(app: AppModel, table: ReportTable) {
    val scheme = MaterialTheme.colorScheme
    val small = MaterialTheme.typography.labelMedium
    val numeric = table.columns.indices.filter { table.columns[it].isNumeric }
    val texts = table.columns.indices.filter { !table.columns[it].isNumeric }
    fun cell(row: ReportRow, i: Int): String {
        val v = row.cells.getOrNull(i)
        return when (table.columns[i].type) {
            "money" -> v.num?.let { Fmt.amount(it) } ?: ""
            "number" -> v.num?.let { Fmt.number(it) } ?: ""
            "date" -> v.str?.let { Fmt.date(it) } ?: ""
            else -> v.display
        }
    }
    Section(table.title) {
        BoxWithConstraints {
            // Measured, not guessed: a figure that loses its last digit is a wrong figure.
            val measurer = rememberTextMeasurer()
            val figures = MaterialTheme.typography.titleSmall.tabular
            val density = LocalDensity.current
            val widths = remember(table, density, figures) {
                fun width(text: String, style: TextStyle) = with(density) { measurer.measure(text, style, maxLines = 1).size.width.toDp() }
                numeric.associateWith { i ->
                    val figure = table.rows.map { cell(it, i) }.maxByOrNull { it.length }.orEmpty()
                    maxOf(width(figure, figures), table.columns[i].label.split(" ").maxOf { width(it, small) }) + 13.dp
                }
            }
            val inColumns = widths.values.fold(140.dp * density.fontScale) { sum, w -> sum + w } <= maxWidth
            Column {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    val first = texts.firstOrNull()?.let { table.columns[it] }
                    Row(Modifier.weight(1f).heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(first?.label ?: "", style = small, color = scheme.onSurfaceVariant)
                        rememberHelp(app, first?.term)?.invoke()
                    }
                    if (inColumns) numeric.forEach { Text(table.columns[it].label, Modifier.width(widths.getValue(it)), style = small, color = scheme.onSurfaceVariant, textAlign = TextAlign.End) }
                }
                table.rows.forEach { row ->
                    val total = row.style == "total"
                    val bold = total || row.style == "section"
                    val style = (if (bold) MaterialTheme.typography.titleSmall else MaterialTheme.typography.bodyMedium).tabular
                    if (total) HorizontalDivider(Modifier.padding(horizontal = 16.dp, vertical = 2.dp))
                    Row(
                        Modifier.fillMaxWidth()
                            .then(row.link?.let { Modifier.clickable(role = Role.Button) { app.push(RecordRoute(it.resource, it.id)) }.heightIn(min = 48.dp) } ?: Modifier.heightIn(min = 36.dp))
                            .padding(start = (16 + (row.indent ?: 0) * 12).dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            texts.map { cell(row, it) }.filter { it.isNotEmpty() }.joinToString(" · "), Modifier.weight(1f).padding(end = 8.dp), style = style,
                            color = if (row.style == "muted") scheme.onSurfaceVariant else if (row.link != null) scheme.primary else scheme.onSurface,
                        )
                        if (inColumns) numeric.forEach { Text(cell(row, it), Modifier.width(widths.getValue(it)), style = style, textAlign = TextAlign.End, maxLines = 1, softWrap = false) }
                        else Column(horizontalAlignment = Alignment.End) {
                            numeric.forEach { i ->
                                val v = cell(row, i)
                                if (v.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                    if (numeric.size > 1) Text(table.columns[i].label, style = small, color = scheme.onSurfaceVariant)
                                    Text(v, style = style, fontWeight = if (bold) FontWeight.Medium else null)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
