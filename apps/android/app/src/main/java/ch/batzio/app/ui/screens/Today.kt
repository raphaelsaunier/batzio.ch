package ch.batzio.app.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import ch.batzio.app.AppModel
import ch.batzio.app.BatziRoute
import ch.batzio.app.FileRoute
import ch.batzio.app.core.ActionResponse
import ch.batzio.app.core.Fmt
import ch.batzio.app.core.L
import ch.batzio.app.core.MoneyWeather
import ch.batzio.app.core.Nudge
import ch.batzio.app.core.NudgeAction
import ch.batzio.app.core.QuickOutcome
import ch.batzio.app.core.QuickPlan
import ch.batzio.app.core.TodayScreen
import ch.batzio.app.core.obj
import ch.batzio.app.ui.components.BigAmount
import ch.batzio.app.ui.components.EmptyState
import ch.batzio.app.ui.components.ListRow
import ch.batzio.app.ui.components.Loader
import ch.batzio.app.ui.components.MainButton
import ch.batzio.app.ui.components.Page
import ch.batzio.app.ui.components.PageWidth
import ch.batzio.app.ui.components.Section
import ch.batzio.app.ui.components.SectionBody
import ch.batzio.app.ui.components.TellBar
import ch.batzio.app.ui.components.TonalButton
import ch.batzio.app.ui.components.rememberCamera
import ch.batzio.app.ui.components.rememberCopy
import ch.batzio.app.ui.components.rememberFilePicker
import ch.batzio.app.ui.theme.LocalBz
import ch.batzio.app.ui.theme.bzIcon
import ch.batzio.app.ui.theme.tabular
import ch.batzio.app.ui.theme.tone
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlin.math.abs

@Composable
fun TodayScreenView(app: AppModel) {
    var greeting by rememberSaveable { mutableStateOf<String?>(null) }
    Screen(app, greeting ?: L("Today"), subtitle = app.bootstrap?.tenant?.name, bottomBar = { QuickComposer(app) }) { insets ->
        Loader(app, "today", { it.get<TodayScreen>("/app/today") }) { today, refresh ->
            LaunchedEffect(today) { greeting = "${today.greeting}, ${today.name}" }
            Page(insets) {
                today.weather?.let { HeroCard(it) }
                if (today.nudges.isEmpty()) EmptyState(L("All clear"), L("Nothing needs you right now. Go outside."))
                else Section(L("Needs you")) {
                    today.nudges.forEachIndexed { i, n ->
                        if (i > 0) HorizontalDivider(Modifier.padding(start = 72.dp, end = 16.dp))
                        NudgeRow(app, n, first = i == 0, refresh)
                    }
                }
                InboxSection(app)
                if (today.threads.isNotEmpty()) Section(L("Recent chats with Batzi")) {
                    today.threads.take(5).forEach { t ->
                        ListRow(t.title, Fmt.date(t.last), Icons.AutoMirrored.Outlined.Chat, onClick = { app.batzi.load(t.id); app.push(BatziRoute) })
                    }
                }
            }
        }
    }
}

/** Cash now and the next eight weeks: flat deep blue, the one coloured surface of the app. */
@Composable
private fun HeroCard(w: MoneyWeather) {
    val t = LocalBz.current
    Card(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.extraLarge, colors = CardDefaults.cardColors(containerColor = t.hero, contentColor = t.heroForeground)) {
        BoxWithConstraints {
            val wide = maxWidth >= 600.dp
            val words = @Composable { modifier: Modifier ->
                Column(modifier.padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = if (wide) 24.dp else 8.dp)) {
                    Text(L("Money weather"), style = MaterialTheme.typography.bodyLarge)
                    BigAmount(Fmt.money(w.cash), style = if (wide) MaterialTheme.typography.displayLarge else MaterialTheme.typography.displayMedium)
                    Text(
                        when (w.mood) {
                            "sunny" -> L("Sunny: you are covered for the next 8 weeks.")
                            "cloudy" -> L("Cloudy: it gets tight around {date}.", "date" to Fmt.date(w.low.week))
                            else -> L("Rain ahead: money runs short around {date}.", "date" to Fmt.date(w.low.week))
                        },
                        style = MaterialTheme.typography.bodyLarge, color = t.heroMuted, modifier = Modifier.padding(top = 4.dp),
                    )
                    FlowRow(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                        listOf("+ ${Fmt.amount(w.incoming)}", "− ${Fmt.amount(w.outgoing)}").forEach { Text(it, style = MaterialTheme.typography.titleSmall.tabular) }
                        Text(L("8 weeks ahead"), style = MaterialTheme.typography.bodyMedium, color = t.heroMuted)
                    }
                }
            }
            if (wide) Row(verticalAlignment = Alignment.Bottom) {
                words(Modifier.weight(1f))
                CashLine(w, Modifier.weight(1.1f).height(180.dp))
            } else Column {
                words(Modifier)
                CashLine(w, Modifier.fillMaxWidth().height(104.dp))
            }
        }
    }
}

/** The cash balance per week as a line over a flat area, with a dot on the lowest week. */
@Composable
private fun CashLine(w: MoneyWeather, modifier: Modifier) {
    if (w.weeks.size < 2) return
    val t = LocalBz.current
    val values = w.weeks.map { it.balance }
    val lo = values.min()
    val hi = values.max()
    val pad = maxOf((hi - lo) * 0.25, abs(hi) * 0.02, 1.0)
    val label = "${L("8 weeks ahead")}: ${Fmt.money(w.low.balance)}, ${Fmt.date(w.low.week)}"
    Canvas(modifier.semantics { contentDescription = label }) {
        val min = lo - pad
        val range = hi + pad / 2 - min
        val points = values.mapIndexed { i, v -> Offset(size.width * i / (values.size - 1), size.height * (1 - ((v - min) / range).toFloat())) }
        val line = Path().apply { points.forEachIndexed { i, p -> if (i == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) } }
        val area = Path().apply { addPath(line); lineTo(size.width, size.height); lineTo(0f, size.height); close() }
        drawPath(area, t.heroFill)
        drawPath(line, t.heroLine, style = Stroke(2.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        val week = values.indexOf(lo)
        // In the first or last week the dot moves inwards along the line, so the card's edge doesn't cut it.
        val next = when (week) { 0 -> points[1]; points.lastIndex -> points[week - 1]; else -> null }
        val low = if (next == null) points[week] else lerp(points[week], next, 10.dp.toPx() * (points.size - 1) / size.width)
        drawCircle(Color.White, 5.dp.toPx(), low)
        drawCircle(t.heroLine, 5.dp.toPx(), low, style = Stroke(2.5.dp.toPx()))
    }
}

/** Something only the user can decide: what it is, and one button that settles it. */
@Composable
private fun NudgeRow(app: AppModel, nudge: Nudge, first: Boolean, refresh: () -> Unit) {
    val tone = LocalBz.current.tone(nudge.tone)
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    fun run(a: NudgeAction) = scope.launch {
        busy = true
        try {
            when (a.kind) {
                "link" -> a.target?.let { target -> if (target.kind == "file") app.push(FileRoute(target.id ?: 0)) else app.go(target) }
                "record_action" -> {
                    val r: ActionResponse = app.api.send("POST", "/${a.resource}/${a.id}/${a.action}")
                    r.message?.let { app.toast(it) }
                    refresh()
                }
                "remind_overdue" -> {
                    val created: Int = app.api.send("POST", "/sales/reminders/run")
                    app.toast(L("Reminders created: {n}", "n" to created))
                    refresh()
                }
                "ask" -> { app.batzi.send(a.prompt ?: a.label); app.push(BatziRoute) }
                "process_inbox" -> { app.batzi.process(a.fileId, a.inboxId, a.prompt); app.push(BatziRoute) }
                "dismiss_inbox" -> { app.api.send<JsonElement>("PATCH", "/app/inbox/${a.inboxId}", obj("status" to "done")); refresh() }
            }
        } catch (e: Exception) { app.report(e) } finally { busy = false }
    }
    val actions = nudge.actions.filter { it.agent != true || app.bootstrap?.agent == true }
    val main = actions.firstOrNull { it.primary == true } ?: actions.firstOrNull()
    val others = actions.filter { it != main }
    val buttons = @Composable {
        if (main != null) {
            if (first) MainButton(main.label, { run(main) }, enabled = !busy) else TonalButton(main.label, { run(main) }, enabled = !busy)
        }
        if (others.size == 1) TextButton({ run(others[0]) }, enabled = !busy) { Text(others[0].label) }
        else if (others.isNotEmpty()) Box {
            IconButton({ more = true }, enabled = !busy) { Icon(Icons.Outlined.MoreVert, L("More")) }
            DropdownMenu(more, { more = false }) { others.forEach { a -> DropdownMenuItem(text = { Text(a.label) }, onClick = { more = false; run(a) }) } }
        }
    }
    BoxWithConstraints {
        val wide = maxWidth >= 600.dp
        Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = if (wide) Alignment.CenterVertically else Alignment.Top) {
            Surface(shape = CircleShape, color = tone.soft, contentColor = tone.color) {
                Icon(bzIcon(nudge.icon), null, Modifier.padding(10.dp).size(20.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(nudge.title, style = MaterialTheme.typography.bodyLarge)
                nudge.text?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                if (!wide && actions.isNotEmpty()) FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) { buttons() }
            }
            if (wide) buttons()
        }
    }
}

@Composable
private fun InboxSection(app: AppModel) {
    val pick = rememberFilePicker(app::drop)
    val camera = rememberCamera { app.drop(listOf(it)) }
    val copy = rememberCopy()
    Section(L("Inbox")) {
        SectionBody {
            Text(L("Drop receipts, bills, bank statements or spreadsheets anywhere in Batzio, or forward them by email."), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TonalButton(L("Scan"), camera, icon = Icons.Outlined.PhotoCamera)
                TonalButton(L("Choose files"), pick, icon = Icons.Outlined.UploadFile)
            }
        }
        app.bootstrap?.inbox?.let { address ->
            ListRow(address, L("Inbox address"), bzIcon("Mail"), trailing = { IconButton({ copy(address); app.toast(L("Copied")) }) { Icon(Icons.Outlined.ContentCopy, L("Copy")) } })
        }
    }
}

/** Type what happened in plain words; Batzi shows what it would do. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun QuickComposer(app: AppModel) {
    var text by rememberSaveable { mutableStateOf("") }
    var plan by remember { mutableStateOf<QuickPlan?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(text) {
        val t = text.trim()
        if (t.length < 3) { plan = null; return@LaunchedEffect }
        delay(300)
        plan = runCatching { app.api.send<QuickPlan?>("POST", "/app/quick/plan", obj("text" to t)) }.getOrNull()
    }
    fun run(action: String) = scope.launch {
        busy = true
        try {
            val outcome: QuickOutcome = app.api.send("POST", "/app/quick/run", obj("text" to text, "actionId" to action))
            app.toast(outcome.message)
            text = ""; plan = null
            app.changed()
            outcome.record?.let { app.open(it) }
        } catch (e: Exception) { app.report(e) } finally { busy = false }
    }
    fun ask() { val t = text; text = ""; app.batzi.send(t); app.push(BatziRoute) }
    Surface(color = MaterialTheme.colorScheme.surface) {
        Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars)).padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val p = plan
            if (p != null) QuickPlanCard(p, busy, app.bootstrap?.agent == true, ::run, ::ask)
            else if (text.isEmpty() && WindowInsets.isImeVisible) Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                app.bootstrap?.examples.orEmpty().forEach { e -> SuggestionChip({ text = e }, label = { Text(e) }) }
            }
            TellBar(
                text, { text = it },
                onSend = { plan?.actions?.firstOrNull { it.primary == true }?.let { run(it.id) } ?: ask() },
                onFiles = app::drop,
                modifier = Modifier.widthIn(max = PageWidth).fillMaxWidth().padding(horizontal = 16.dp),
                enabled = !busy,
            )
        }
    }
}

@Composable
private fun QuickPlanCard(p: QuickPlan, busy: Boolean, agent: Boolean, run: (String) -> Unit, ask: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Card(Modifier.widthIn(max = PageWidth).fillMaxWidth().padding(horizontal = 16.dp), shape = MaterialTheme.shapes.extraLarge, colors = CardDefaults.cardColors(containerColor = scheme.surfaceContainer)) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(p.headline, style = MaterialTheme.typography.titleLarge)
            p.details.forEach { Text(it, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant) }
            p.warnings.forEach {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Outlined.WarningAmber, null, Modifier.size(20.dp), tint = LocalBz.current.warning)
                    Text(it, style = MaterialTheme.typography.bodyMedium, color = LocalBz.current.warning)
                }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                p.actions.forEach { a ->
                    if (a.primary == true) MainButton(a.label, { run(a.id) }, enabled = !busy) else TonalButton(a.label, { run(a.id) }, enabled = !busy)
                }
                if (agent) TextButton(ask, enabled = !busy) { Text(L("Ask Batzi instead")) }
            }
        }
    }
}
