package ch.batzio.app.ui.screens

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import ch.batzio.app.AppModel
import ch.batzio.app.ListRoute
import ch.batzio.app.SettingsPage
import ch.batzio.app.core.ApiKeyInfo
import ch.batzio.app.core.CreatedApiKey
import ch.batzio.app.core.InviteResult
import ch.batzio.app.core.L
import ch.batzio.app.core.MessageResult
import ch.batzio.app.core.NumberFormat
import ch.batzio.app.core.SettingsScreen
import ch.batzio.app.core.TeamScreen
import ch.batzio.app.core.obj
import ch.batzio.app.ui.components.EmptyState
import ch.batzio.app.ui.components.FieldEditor
import ch.batzio.app.ui.components.ListRow
import ch.batzio.app.ui.components.Loader
import ch.batzio.app.ui.components.Loading
import ch.batzio.app.ui.components.MainButton
import ch.batzio.app.ui.components.Page
import ch.batzio.app.ui.components.PageWidth
import ch.batzio.app.ui.components.Section
import ch.batzio.app.ui.components.SectionBody
import ch.batzio.app.ui.components.SwitchRow
import ch.batzio.app.ui.components.clearRow
import ch.batzio.app.ui.components.openFile
import ch.batzio.app.ui.components.rememberCopy
import ch.batzio.app.ui.theme.LocalBz
import ch.batzio.app.ui.theme.bzIcon
import ch.batzio.app.ui.theme.tabular
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** A setting with a few choices: the current one under its name, all of them in a dialog. */
@Composable
private fun Choice(title: String, options: List<Pair<String, String>>, selected: String, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    ListRow(title, options.firstOrNull { it.first == selected }?.second ?: "", onClick = { open = true })
    if (open) AlertDialog(
        onDismissRequest = { open = false },
        title = { Text(title) },
        text = {
            Column(Modifier.selectableGroup().verticalScroll(rememberScrollState())) {
                options.forEach { (value, label) ->
                    Row(
                        Modifier.fillMaxWidth().selectable(value == selected, role = Role.RadioButton) { open = false; onPick(value) }.heightIn(min = 48.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        RadioButton(value == selected, onClick = null)
                        Text(label, style = MaterialTheme.typography.bodyLarge)
                    }
                }
            }
        },
        confirmButton = { TextButton({ open = false }) { Text(L("Cancel")) } },
    )
}

/** Something to copy, such as an address or a key. */
@Composable
private fun CopyRow(app: AppModel, value: String, label: String? = null) {
    val copy = rememberCopy()
    ListRow(value, label, trailing = { IconButton({ copy(value); app.toast(L("Copied")) }) { Icon(Icons.Outlined.ContentCopy, L("Copy")) } })
}

@Composable
fun SettingsScreenView(app: AppModel, title: String) {
    val scope = rememberCoroutineScope()
    val error = MaterialTheme.colorScheme.error
    Screen(app, title) { insets ->
        Loader(app, "settings", { it.get<SettingsScreen>("/app/settings") }) { s, refresh ->
            Page(insets) {
                Section(L("You")) {
                    app.prefs.user?.let { ListRow(it.name, if (app.isOnDevice) L("On this device") else it.email, Icons.Outlined.AccountCircle) }
                    Choice(L("Language"), listOf("" to L("Same as device"), "en" to "English", "de" to "Deutsch", "fr" to "Français", "it" to "Italiano"), app.prefs.locale ?: "") { app.setLocale(it.ifEmpty { null }) }
                    Choice(L("Appearance"), listOf("system" to L("System"), "light" to L("Light"), "dark" to L("Dark")), app.prefs.appearance) { v -> app.update { it.copy(appearance = v) } }
                    SwitchRow(L("Accountant goggles"), app.isAccountant, { app.setMode(if (it) "accountant" else "simple") }, L("Classic terms, every module"))
                    if (app.prefs.companies.size > 1) Choice(L("Company"), app.prefs.companies.map { it.slug to it.name }, app.tenantSlug) { slug -> app.prefs.companies.firstOrNull { it.slug == slug }?.let(app::choose) }
                }
                Section(L("Batzi & inbox")) {
                    SectionBody { Text(L("Everything here can also be set up by talking to Batzi or dropping a file."), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    ListRow("Batzi", when {
                        s.agent -> L("Ready")
                        app.isOnDevice -> L("Needs an internet connection")
                        else -> L("Needs an Anthropic API key on the server")
                    })
                    s.inbox?.let { inbox ->
                        CopyRow(app, inbox, L("Inbox address"))
                        if (s.canWrite) ListRow(L("Get a new address"), onClick = {
                            scope.launch {
                                try { app.api.send<JsonElement>("POST", "/app/inbox-address"); app.toast(L("New address ready. The old one no longer works.")); refresh(); app.reload() } catch (e: Exception) { app.report(e) }
                            }
                        })
                    }
                }
                Section(L("Company")) {
                    ListRow(L("Company profile"), onClick = { app.push(SettingsPage("company")) })
                    ListRow(L("Accounting"), onClick = { app.push(SettingsPage("accounting")) })
                    ListRow(L("Document texts"), onClick = { app.push(SettingsPage("texts")) })
                    ListRow(L("Number formats"), onClick = { app.push(SettingsPage("numbering")) })
                    // On this device there is nobody to invite and nothing to connect to.
                    if (!app.isOnDevice) {
                        if (app.bootstrap?.can("users") == true) ListRow(L("Users & roles"), onClick = { app.push(SettingsPage("team")) })
                        ListRow(L("API & MCP"), onClick = { app.push(SettingsPage("api")) })
                    }
                }
                Section(L("Master data")) {
                    app.bootstrap?.resources.orEmpty().filter { it.nav?.group == "settings" || it.name == "audit_log" }.sortedBy { it.nav?.order ?: 0 }.forEach { r ->
                        ListRow(r.labelPlural, r.description, onClick = { app.push(ListRoute(r.name)) })
                    }
                }
                Section {
                    ListRow(if (app.isOnDevice) L("On this device") else L("Server"), if (app.isOnDevice) app.deviceFolder.path else app.prefs.serverUrl)
                    // Signing out on this device keeps the books; on a server account it is just as harmless.
                    ListRow(L("Sign out"), onClick = { app.signOut() })
                    if (app.isOnDevice) {
                        var confirming by remember { mutableStateOf(false) }
                        ListItem(
                            headlineContent = { Text(L("Delete everything on this device…"), color = error) }, colors = clearRow(),
                            modifier = Modifier.clickable(role = Role.Button) { confirming = true },
                        )
                        if (confirming) AlertDialog(
                            onDismissRequest = { confirming = false },
                            title = { Text(L("Delete everything on this device…")) },
                            text = { Text(L("This deletes every company, document and file stored on this device. It cannot be undone.")) },
                            confirmButton = { TextButton({ confirming = false; app.deleteEverythingOnDevice() }) { Text(L("Delete everything"), color = error) } },
                            dismissButton = { TextButton({ confirming = false }) { Text(L("Cancel")) } },
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun SettingsPageScreen(app: AppModel, page: String) {
    val title = when (page) {
        "company" -> L("Company profile"); "accounting" -> L("Accounting"); "texts" -> L("Document texts")
        "numbering" -> L("Number formats"); "team" -> L("Users & roles"); else -> L("API & MCP")
    }
    Screen(app, title) { insets ->
        when (page) {
            "company", "accounting", "texts" -> SettingsFormPage(app, page, insets)
            "numbering" -> NumberingPage(app, insets)
            "team" -> TeamPage(app, insets)
            else -> ApiKeysPage(app, insets)
        }
    }
}

@Composable
private fun SettingsFormPage(app: AppModel, group: String, insets: PaddingValues) {
    val scope = rememberCoroutineScope()
    Loader(app, "settings/$group", { it.get<SettingsScreen>("/app/settings") }) { s, _ ->
        val form = when (group) { "company" -> s.forms.company; "accounting" -> s.forms.accounting; else -> s.forms.texts }
        val values = remember(form) { mutableStateMapOf<String, JsonElement>().apply { putAll(form.values) } }
        Page(insets, maxWidth = 640.dp, spacing = 12.dp) {
            form.fields.forEach { f -> FieldEditor(app, f, values[f.name], { values[f.name] = it }, enabled = s.canWrite) }
            if (s.canWrite) MainButton(L("Save"), {
                scope.launch {
                    try {
                        val r: MessageResult = app.api.send("PATCH", "/app/settings/$group", JsonObject(values.toMap()))
                        app.toast(r.message); app.reload(); app.pop()
                    } catch (e: Exception) { app.report(e) }
                }
            }, Modifier.align(Alignment.End))
        }
    }
}

@Composable
private fun NumberingPage(app: AppModel, insets: PaddingValues) {
    var editing by remember { mutableStateOf<NumberFormat?>(null) }
    val scope = rememberCoroutineScope()
    Loader(app, "numbering", { it.get<SettingsScreen>("/app/settings") }) { s, refresh ->
        Page(insets) {
            Section {
                s.numbering.forEach { f ->
                    ListRow(f.label, f.format, onClick = if (s.canWrite) ({ editing = f }) else null, trailing = { Text(f.preview, style = MaterialTheme.typography.bodyMedium.tabular) })
                }
            }
        }
        editing?.let { f ->
            var pattern by remember(f) { mutableStateOf(f.format) }
            var next by remember(f) { mutableStateOf(f.next_value.toString()) }
            AlertDialog(
                onDismissRequest = { editing = null },
                title = { Text(f.label) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        OutlinedTextField(pattern, { pattern = it }, label = { Text(L("Format")) }, supportingText = { Text(L("Use {YYYY}, {YY}, {MM} and #### for the counter.")) }, singleLine = true)
                        OutlinedTextField(next, { next = it }, label = { Text(L("Next number: {nr}", "nr" to next)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    }
                },
                confirmButton = {
                    TextButton({
                        scope.launch {
                            try {
                                val r: MessageResult = app.api.send("PATCH", "/app/numbering/${f.key}", obj("format" to pattern, "next_value" to (next.toIntOrNull() ?: 1)))
                                app.toast(r.message); editing = null; refresh()
                            } catch (e: Exception) { app.report(e) }
                        }
                    }) { Text(L("Save")) }
                },
                dismissButton = { TextButton({ editing = null }) { Text(L("Cancel")) } },
            )
        }
    }
}

private val ROLES = listOf("owner", "admin", "accountant", "member", "viewer")
private fun roleLabel(role: String) = when (role) {
    "owner" -> L("Owner"); "admin" -> L("Administrator"); "accountant" -> L("Accountant"); "member" -> L("Member"); else -> L("Viewer")
}

@Composable
private fun TeamPage(app: AppModel, insets: PaddingValues) {
    val scope = rememberCoroutineScope()
    var email by remember { mutableStateOf("") }
    var role by remember { mutableStateOf("member") }
    var link by remember { mutableStateOf<String?>(null) }
    Loader(app, "team", { it.get<TeamScreen>("/app/team") }) { team, refresh ->
        Page(insets) {
            Section(L("Members")) {
                team.members.forEach { m ->
                    var menu by remember { mutableStateOf(false) }
                    ListRow(m.name, m.email, trailing = {
                        if (!team.canWrite || m.user_id == team.me) Text(roleLabel(m.role), Modifier.padding(horizontal = 12.dp))
                        else Box {
                            TextButton({ menu = true }) { Text(roleLabel(m.role)) }
                            DropdownMenu(menu, { menu = false }) {
                                ROLES.forEach { r -> DropdownMenuItem(text = { Text(roleLabel(r)) }, onClick = {
                                    menu = false
                                    scope.launch { try { app.api.send<JsonElement>("PATCH", "/app/team/${m.user_id}", obj("role" to r)); app.toast(L("Role updated.")); refresh() } catch (e: Exception) { app.report(e) } }
                                }) }
                                HorizontalDivider()
                                DropdownMenuItem(text = { Text(L("Remove")) }, colors = dangerItem(), onClick = {
                                    menu = false
                                    scope.launch { try { app.api.send<JsonElement>("DELETE", "/app/team/${m.user_id}"); app.toast(L("Member removed.")); refresh() } catch (e: Exception) { app.report(e) } }
                                })
                            }
                        }
                    })
                }
            }
            if (team.invitations.isNotEmpty()) Section(L("Invitations")) { team.invitations.forEach { ListRow(it.email, roleLabel(it.role)) } }
            if (team.canWrite) Section(L("Invite")) {
                SectionBody { OutlinedTextField(email, { email = it }, label = { Text(L("Email")) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth()) }
                Choice(L("Role"), ROLES.map { it to roleLabel(it) }, role) { role = it }
                SectionBody {
                    MainButton(L("Invite"), {
                        scope.launch {
                            try {
                                val r: InviteResult = app.api.send("POST", "/app/team", obj("email" to email, "role" to role))
                                app.toast(r.message); link = r.link; email = ""; refresh()
                            } catch (e: Exception) { app.report(e) }
                        }
                    }, enabled = "@" in email)
                }
                link?.let { CopyRow(app, it, L("Share this link with your colleague")) }
            }
        }
    }
}

@Composable
private fun ApiKeysPage(app: AppModel, insets: PaddingValues) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var write by remember { mutableStateOf(false) }
    var created by remember { mutableStateOf<String?>(null) }
    Loader(app, "api-keys", { it.get<List<ApiKeyInfo>>("/app/api-keys") }) { keys, refresh ->
        Page(insets) {
            Section {
                SectionBody { Text(L("Connect scripts, other software and AI assistants (MCP) with an API key."), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                CopyRow(app, "${app.prefs.serverUrl}/api/mcp", "MCP")
                keys.forEach { k ->
                    ListRow(k.name, "${k.prefix}… · ${k.scope} · ${k.user_name}", bzIcon("KeyRound"), trailing = {
                        if (k.revoked_at != null) Text(L("Revoked"))
                        else TextButton({
                            scope.launch { try { app.api.send<JsonElement>("DELETE", "/app/api-keys/${k.id}"); app.toast(L("API key revoked.")); refresh() } catch (e: Exception) { app.report(e) } }
                        }) { Text(L("Revoke")) }
                    })
                }
            }
            Section(L("New API key")) {
                SectionBody { OutlinedTextField(name, { name = it }, label = { Text(L("Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth()) }
                SwitchRow(L("Allow changes (not just reading)"), write, { write = it })
                SectionBody {
                    MainButton(L("Create"), {
                        scope.launch {
                            try {
                                val r: CreatedApiKey = app.api.send("POST", "/app/api-keys", obj("name" to name, "scope" to if (write) "write" else "read", "role" to (app.bootstrap?.role ?: "viewer")))
                                created = r.key; name = ""; refresh()
                            } catch (e: Exception) { app.report(e) }
                        }
                    })
                    if (created != null) Text(L("API key created. Copy it now — it will not be shown again."), color = LocalBz.current.warning)
                }
                created?.let { CopyRow(app, it) }
            }
        }
    }
}

/** Shows an attachment: PDFs render in place, anything else opens in a viewer app. */
@Composable
fun FileScreen(app: AppModel, id: Int, name: String?) {
    val context = LocalContext.current
    var pages by remember { mutableStateOf<List<Bitmap>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(id) {
        try {
            val d = app.api.download("/files/$id/download", mapOf("inline" to "1"))
            if (d.mimeType.startsWith("application/pdf")) {
                pages = withContext(Dispatchers.IO) {
                    val file = File(context.cacheDir, "downloads/view-$id.pdf").apply { parentFile?.mkdirs(); writeBytes(d.bytes) }
                    PdfRenderer(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)).use { r ->
                        (0 until r.pageCount).map { i ->
                            r.openPage(i).use { p ->
                                Bitmap.createBitmap(p.width * 2, p.height * 2, Bitmap.Config.ARGB_8888).also { b ->
                                    b.eraseColor(android.graphics.Color.WHITE)
                                    p.render(b, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                                }
                            }
                        }
                    }
                }
            } else {
                openFile(context, d.bytes, d.filename, d.mimeType.substringBefore(';'))
                // Another app shows it; coming back should lead to where the file was tapped.
                app.pop()
            }
        } catch (e: Exception) { error = e.message }
    }
    Screen(app, name ?: L("File"), closes = true) { insets ->
        when {
            error != null -> EmptyState(L("Something went wrong"), error)
            pages == null -> Loading()
            else -> LazyColumn(
                Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceDim), horizontalAlignment = Alignment.CenterHorizontally,
                contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 12.dp, bottom = insets.calculateBottomPadding() + 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(pages!!) { Image(it.asImageBitmap(), null, Modifier.widthIn(max = PageWidth).fillMaxWidth(), contentScale = ContentScale.FillWidth) }
            }
        }
    }
}
