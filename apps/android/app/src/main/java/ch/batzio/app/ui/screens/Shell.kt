package ch.batzio.app.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerDefaults
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.PermanentDrawerSheet
import androidx.compose.material3.PermanentNavigationDrawer
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.max
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewModelScope
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.ui.NavDisplay
import ch.batzio.app.AppModel
import ch.batzio.app.BatziRoute
import ch.batzio.app.FileRoute
import ch.batzio.app.FormRoute
import ch.batzio.app.Home
import ch.batzio.app.ListRoute
import ch.batzio.app.R
import ch.batzio.app.RecordRoute
import ch.batzio.app.ReportRoute
import ch.batzio.app.SettingsPage
import ch.batzio.app.core.Bootstrap
import ch.batzio.app.core.L
import ch.batzio.app.core.NavItem
import ch.batzio.app.ui.components.EmptyState
import ch.batzio.app.ui.components.ErrorState
import ch.batzio.app.ui.components.SwitchRow
import ch.batzio.app.ui.components.clearRow
import ch.batzio.app.ui.theme.bzIcon
import kotlinx.coroutines.launch

/** Opens the navigation drawer; null where the drawer is always in view or a rail opens it. */
private val LocalOpenDrawer = staticCompositionLocalOf<(() -> Unit)?> { null }

/** Whether this page is the bottom of the stack: it shows the menu, the others a way back. */
private val LocalFirst = staticCompositionLocalOf { false }

@Composable
fun Root(app: AppModel) {
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
        Box {
            when (app.phase) {
                AppModel.Phase.SignedOut -> WelcomeScreen(app)
                AppModel.Phase.ChoosingCompany -> CompanyPicker(app)
                AppModel.Phase.Loading -> Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(24.dp, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally) {
                    Coin(size = 112.dp)
                    CircularProgressIndicator()
                }
                AppModel.Phase.Failed -> Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally) {
                    ErrorState(app.failure ?: "") { app.viewModelScope.launch { app.start() } }
                    TextButton({ app.signOut() }) { Text(L("Sign out")) }
                }
                AppModel.Phase.Ready -> MainShell(app)
            }
            // Screens of the shell show messages themselves, above their own bars and buttons.
            if (app.phase != AppModel.Phase.Ready) Messages(app, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding())
        }
    }
}

@Composable
private fun Messages(app: AppModel, modifier: Modifier = Modifier) {
    Column(modifier.widthIn(max = 600.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
        app.toasts.forEach { t ->
            Snackbar(Modifier.padding(horizontal = 12.dp, vertical = 4.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(when (t.tone) { "danger" -> Icons.Outlined.ErrorOutline; "info" -> Icons.Outlined.Info; else -> Icons.Outlined.CheckCircle }, null, Modifier.size(20.dp))
                    Text(t.text)
                }
            }
        }
    }
}

/** Today and the three money screens, in either mode; roles that miss some get the next ones instead. */
private fun Bootstrap.mainItems(): List<NavItem> {
    val all = navigation.flatMap { it.items }
    val main = listOfNotNull(all.firstOrNull { it.target.kind == "today" }) +
        listOf("invoices", "bills", "bank_transactions").mapNotNull { r -> all.firstOrNull { it.target.resource == r } }
    return (main + (all - main.toSet())).take(4)
}

/** The bar has room for one word: “Bank transactions” goes by its section, “Bank”, unless another tab is from there too. */
private fun Bootstrap.shortTitle(item: NavItem, items: List<NavItem>): String {
    val section = navigation.first { item in it.items }
    return section.label.takeIf { item.target.kind == "resource" && it.isNotEmpty() && section.items.count(items::contains) == 1 } ?: item.title
}

/** Bar on phones, rail on tablets and in landscape, permanent drawer on large screens. */
@Composable
private fun MainShell(app: AppModel) {
    val items = app.bootstrap?.mainItems().orEmpty()
    val scope = rememberCoroutineScope()
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val open: () -> Unit = { scope.launch { drawer.open() } }
    BoxWithConstraints {
        if (maxWidth >= 1200.dp) {
            PermanentNavigationDrawer({ PermanentDrawerSheet(Modifier.widthIn(max = 300.dp), drawerContainerColor = MaterialTheme.colorScheme.surfaceContainerLow, windowInsets = DrawerDefaults.windowInsets.only(WindowInsetsSides.Top + WindowInsetsSides.Start)) { Sidebar(app) {} } }) { BesideNav { NavHost(app) } }
            return@BoxWithConstraints
        }
        val rail = maxWidth >= 600.dp
        ModalNavigationDrawer(
            drawerState = drawer,
            gesturesEnabled = drawer.isOpen || app.backStack.size == 1,
            drawerContent = { ModalDrawerSheet(drawer, windowInsets = DrawerDefaults.windowInsets.only(WindowInsetsSides.Top + WindowInsetsSides.Start)) { Sidebar(app) { scope.launch { drawer.close() } } } },
        ) {
            if (rail) Row {
                NavigationRail(header = { IconButton(open) { Icon(Icons.Outlined.Menu, L("Menu")) } }, containerColor = MaterialTheme.colorScheme.surfaceContainer) {
                    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        items.forEach { item ->
                            NavigationRailItem(app.selected == item.key, { app.select(item) }, icon = { Icon(bzIcon(item.icon), null) }, label = { NavLabel(app.bootstrap?.shortTitle(item, items) ?: item.title, Modifier.widthIn(max = 76.dp), maxLines = 2) })
                        }
                    }
                }
                BesideNav { NavHost(app) }
            } else CompositionLocalProvider(LocalOpenDrawer provides open) {
                val top = app.backStack.last()
                Scaffold(
                    contentWindowInsets = WindowInsets(0),
                    bottomBar = {
                        // Forms and files take the whole screen.
                        AnimatedVisibility(top !is FormRoute && top !is FileRoute, enter = expandVertically(expandFrom = Alignment.Top), exit = shrinkVertically(shrinkTowards = Alignment.Top)) {
                            NavigationBar {
                                items.forEach { item ->
                                    NavigationBarItem(app.selected == item.key, { app.select(item) }, icon = { Icon(bzIcon(item.icon), null) }, label = { NavLabel(app.bootstrap?.shortTitle(item, items) ?: item.title) })
                                }
                            }
                        }
                    },
                ) { bar -> Box(Modifier.padding(bar).consumeWindowInsets(bar)) { NavHost(app) } }
            }
        }
    }
}

@Composable
private fun NavLabel(title: String, modifier: Modifier = Modifier, maxLines: Int = 1) = Text(title, modifier, maxLines = maxLines, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)

/** The rail or drawer already keeps clear of a camera cutout on its side; the page must not do it again. */
@Composable
private fun BesideNav(content: @Composable () -> Unit) = Box(Modifier.consumeWindowInsets(WindowInsets.safeDrawing.only(WindowInsetsSides.Start))) { content() }

@Composable
private fun Sidebar(app: AppModel, onPicked: () -> Unit) {
    val b = app.bootstrap ?: return
    Column(Modifier.verticalScroll(rememberScrollState()).padding(12.dp).navigationBarsPadding()) {
        var switching by remember { mutableStateOf(false) }
        val several = app.prefs.companies.size > 1
        Box {
            ListItem(
                headlineContent = { Text(b.tenant.name, style = MaterialTheme.typography.titleMedium) },
                supportingContent = (if (app.isOnDevice) L("On this device") else app.prefs.user?.email)?.let { { Text(it, maxLines = 1, overflow = TextOverflow.Ellipsis) } },
                leadingContent = { Image(painterResource(R.drawable.coin_front), null, Modifier.size(40.dp)) },
                trailingContent = if (several) ({ Icon(Icons.Outlined.ArrowDropDown, L("Switch company")) }) else null,
                colors = clearRow(),
                modifier = if (several) Modifier.clip(MaterialTheme.shapes.large).clickable(role = Role.DropdownList) { switching = true } else Modifier,
            )
            DropdownMenu(switching, { switching = false }) {
                app.prefs.companies.forEach { c ->
                    DropdownMenuItem(
                        text = { Text(c.name) },
                        trailingIcon = if (c.slug == b.tenant.slug) ({ Icon(Icons.Outlined.Check, null) }) else null,
                        onClick = { switching = false; if (c.slug != b.tenant.slug) { onPicked(); app.choose(c) } },
                    )
                }
            }
        }
        b.navigation.forEach { section ->
            if (section.label.isNotEmpty()) Text(section.label, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 16.dp, top = 18.dp, bottom = 10.dp))
            section.items.forEach { item ->
                NavigationDrawerItem(
                    label = { Text(item.title) },
                    icon = { Icon(bzIcon(item.icon), null) },
                    selected = app.selected == item.key,
                    onClick = { app.select(item); onPicked() },
                )
            }
        }
        HorizontalDivider(Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
        SwitchRow(L("Accountant goggles"), app.isAccountant, { app.setMode(if (it) "accountant" else "simple") }, L("Classic terms, every module"))
    }
}

/** Every screen, by route. */
@Composable
private fun NavHost(app: AppModel) {
    NavDisplay(
        backStack = app.backStack,
        onBack = { app.pop() },
        transitionSpec = {
            fadeIn(tween(220, 60)) + slideInHorizontally(tween(280)) { it / 12 } togetherWith fadeOut(tween(90))
        },
        popTransitionSpec = {
            fadeIn(tween(220, 60)) togetherWith fadeOut(tween(90)) + slideOutHorizontally(tween(280)) { it / 12 }
        },
        entryProvider = entryProvider {
            entry<Home> { key ->
                // Its own place counts, not how full the stack is: a back gesture shows this page while the other is still on it.
                CompositionLocalProvider(LocalFirst provides remember { app.backStack.firstOrNull() == key }) { TargetScreen(app, key) }
            }
            entry<ListRoute> { key -> ResourceListScreen(app, key.resource) }
            entry<RecordRoute> { key -> RecordScreenView(app, key.resource, key.id) }
            entry<FormRoute> { key -> RecordFormScreen(app, key.resource, key.id, key.prefill) }
            entry<ReportRoute> { key -> ReportScreenView(app, key.id) }
            entry<FileRoute> { key -> FileScreen(app, key.id, key.name) }
            entry<BatziRoute> { BatziScreen(app) }
            entry<SettingsPage> { key -> SettingsPageScreen(app, key.page) }
        },
    )
}

@Composable
private fun TargetScreen(app: AppModel, home: Home) {
    val target = home.target
    val title = home.title.ifEmpty { "Batzio" }
    // A family of related screens (invoices, quotes…) shows its members as tabs.
    val tabs = app.bootstrap?.navigation.orEmpty().flatMap { it.items }.firstOrNull { item -> item.target == target || item.tabs.any { it.target == target } }?.tabs.orEmpty()
    when (target.kind) {
        "today" -> TodayScreenView(app)
        "reports" -> if (target.report != null) ReportScreenView(app, target.report) else ReportsScreen(app, title)
        "resource" -> ResourceListScreen(app, target.resource ?: "", title, tabs)
        "bank_import" -> BankImportScreen(app, title, tabs)
        "payroll" -> PayrollScreen(app, title, tabs)
        // On this device there is nothing to connect to, so Connections leads to the settings too.
        "settings" -> if (target.section == "api" && !app.isOnDevice) SettingsPageScreen(app, "api") else SettingsScreenView(app, if (target.section == null) title else L("Settings"))
        else -> Screen(app, title) { EmptyState(target.href ?: title) }
    }
}

/**
 * A page with a top bar, Batzi one tap away and, on the first page of a stack, the menu.
 * The content gets the space to keep free at the bottom, so it can scroll behind the system's bar.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Screen(
    app: AppModel,
    title: String,
    subtitle: String? = null,
    closes: Boolean = false,
    asksBatzi: Boolean = true,
    actions: @Composable RowScope.() -> Unit = {},
    tabs: (@Composable () -> Unit)? = null,
    fab: @Composable () -> Unit = {},
    bottomBar: @Composable () -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    val openDrawer = LocalOpenDrawer.current
    val scheme = MaterialTheme.colorScheme
    val scroll = TopAppBarDefaults.pinnedScrollBehavior()
    val first = LocalFirst.current
    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = {
            Column {
                TopAppBar(
                    title = {
                        Column {
                            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    },
                    navigationIcon = {
                        when {
                            closes -> IconButton({ app.pop() }) { Icon(Icons.Outlined.Close, L("Close")) }
                            !first -> IconButton({ app.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, L("Back")) }
                            openDrawer != null -> IconButton(openDrawer) { Icon(Icons.Outlined.Menu, L("Menu")) }
                        }
                    },
                    actions = {
                        if (asksBatzi) IconButton({ app.push(BatziRoute) }) { Icon(Icons.Outlined.AutoAwesome, L("Ask Batzi"), tint = scheme.primary) }
                        actions()
                    },
                    // Two lines of title need more room with large text.
                    expandedHeight = max(TopAppBarDefaults.TopAppBarExpandedHeight, with(LocalDensity.current) { (if (subtitle == null) 40.sp else 56.sp).toDp() }),
                    colors = if (tabs == null) TopAppBarDefaults.topAppBarColors() else TopAppBarDefaults.topAppBarColors(scrolledContainerColor = scheme.surface),
                    scrollBehavior = scroll,
                )
                tabs?.invoke()
            }
        },
        snackbarHost = { Messages(app) },
        floatingActionButton = fab,
        bottomBar = bottomBar,
    ) { bars ->
        val direction = LocalLayoutDirection.current
        Box(
            Modifier.fillMaxSize()
                .padding(start = bars.calculateStartPadding(direction), top = bars.calculateTopPadding(), end = bars.calculateEndPadding(direction))
                .consumeWindowInsets(bars).imePadding(),
        ) { content(PaddingValues(bottom = bars.calculateBottomPadding())) }
    }
}
