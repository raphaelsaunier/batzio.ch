package ch.batzio.app.ui.screens

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Science
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import ch.batzio.app.AppModel
import ch.batzio.app.R
import ch.batzio.app.core.L
import ch.batzio.app.ui.components.ListRow
import ch.batzio.app.ui.components.MainButton
import ch.batzio.app.ui.components.Section
import ch.batzio.app.ui.theme.LocalBz
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.cos

private val FormWidth = 440.dp

/** The Batzio coin: tossed, spinning a few times, landing flat. Tap to flip. */
@Composable
fun Coin(size: Dp = 180.dp, autoplay: Boolean = true) {
    val angle = remember { Animatable(0f) }
    val lift = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) {
        if (!autoplay) return@LaunchedEffect
        delay(250)
        launch { angle.animateTo(360f * 5, tween(2400, easing = CubicBezierEasing(0.15f, 0.7f, 0.25f, 1f))) }
        lift.animateTo(1f, tween(900))
        lift.animateTo(0f, spring(dampingRatio = 0.45f, stiffness = Spring.StiffnessLow))
    }
    val c = cos(Math.toRadians(angle.value.toDouble())).toFloat()
    Image(
        painterResource(if (c >= 0) R.drawable.coin_front else R.drawable.coin_back),
        contentDescription = "Batzio",
        modifier = Modifier
            .padding(top = size * 0.2f)
            .size(size)
            .graphicsLayer {
                scaleX = maxOf(abs(c), 0.03f)
                translationY = -lift.value * size.toPx() * 0.45f
                rotationX = 18f * lift.value
                cameraDistance = 12 * density
            }
            .clip(CircleShape)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {
                scope.launch { angle.animateTo(angle.value + 180f, spring(dampingRatio = 0.7f)) }
            },
    )
}

/** “Accounting Suite” gets crossed out and becomes “Accounting, Sweet!”. */
@Composable
fun CoinTagline() {
    var phase by rememberSaveable { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        if (phase == 3) return@LaunchedEffect
        delay(2600); phase = 1
        delay(900); phase = 2
        delay(650); phase = 3
    }
    val style = MaterialTheme.typography.headlineMedium
    Box(Modifier.heightIn(min = 40.dp), contentAlignment = Alignment.Center) {
        if (phase in 1..2) Text("Accounting Suite", style = style, color = MaterialTheme.colorScheme.onSurfaceVariant, textDecoration = if (phase == 2) TextDecoration.LineThrough else null)
        if (phase == 3) Text("Accounting, Sweet!", style = style, color = MaterialTheme.colorScheme.primary)
    }
}

@Composable
fun WelcomeScreen(app: AppModel) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
    ) {
        Coin(144.dp)
        CoinTagline()
        Text(
            L("For people who would rather spend their time on something other than accounting. Drop a receipt, say what happened, Batzi does the books."),
            style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = FormWidth),
        )
        ExperimentNotice()
        Column(Modifier.widthIn(max = FormWidth).fillMaxWidth().padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                listOf(L("Sign in"), L("Create account")).forEachIndexed { i, label ->
                    SegmentedButton(tab == i, { tab = i }, SegmentedButtonDefaults.itemShape(i, 2)) { Text(label, maxLines = 1) }
                }
            }
            when (tab) {
                0 -> SignInForm(app)
                1 -> SignUpForm(app)
                else -> DeviceForm(app)
            }
        }
        if (tab != 2) {
            // Working without a server is its own path, not a third way to sign in.
            TextButton({ tab = 2 }, contentPadding = ButtonDefaults.TextButtonWithIconContentPadding) {
                Icon(Icons.Outlined.PhoneAndroid, null, Modifier.padding(end = ButtonDefaults.IconSpacing).size(ButtonDefaults.IconSize))
                Text(L("On this device"))
            }
            ServerField(app)
        }
    }
}

@Composable
private fun AuthField(value: String, onValue: (String) -> Unit, label: String, type: KeyboardType = KeyboardType.Text) = OutlinedTextField(
    value, onValue, Modifier.fillMaxWidth(), label = { Text(label) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = type, imeAction = ImeAction.Next),
    visualTransformation = if (type == KeyboardType.Password) PasswordVisualTransformation() else VisualTransformation.None,
)

@Composable
private fun DemoCheck(checked: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().toggleable(checked, role = Role.Checkbox, onValueChange = onChange).heightIn(min = 48.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
) {
    Checkbox(checked, onCheckedChange = null)
    Text(L("Start with demo data"))
}

/** The form's one button, with what went wrong above it. */
@Composable
private fun Submit(label: String, ready: Boolean, work: suspend () -> Unit) {
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    MainButton(label, {
        scope.launch {
            busy = true
            try { work() } catch (e: Exception) { error = e.message } finally { busy = false }
        }
    }, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = !busy && ready)
}

@Composable
private fun SignInForm(app: AppModel) {
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    AuthField(email, { email = it }, L("Email"), KeyboardType.Email)
    AuthField(password, { password = it }, L("Password"), KeyboardType.Password)
    Submit(L("Sign in"), email.isNotBlank() && password.isNotEmpty()) { app.signIn(email.trim(), password) }
}

@Composable
private fun SignUpForm(app: AppModel) {
    var name by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var company by remember { mutableStateOf("") }
    var demo by remember { mutableStateOf(true) }
    val language = if (app.locale == "en") "de" else app.locale
    AuthField(name, { name = it }, L("Your name"))
    AuthField(email, { email = it }, L("Email"), KeyboardType.Email)
    AuthField(password, { password = it }, L("Password (at least 10 characters)"), KeyboardType.Password)
    AuthField(company, { company = it }, L("Company name"))
    DemoCheck(demo) { demo = it }
    Submit(L("Create account"), name.isNotBlank() && email.isNotBlank() && password.length >= 10 && company.isNotBlank()) { app.signUp(name, email.trim(), password, company, language, demo) }
}

/** Batzio is an experiment, not a product to trust with real books. */
@Composable
fun ExperimentNotice() {
    val t = LocalBz.current
    Surface(Modifier.widthIn(max = FormWidth), shape = MaterialTheme.shapes.medium, color = t.warningSoft, contentColor = t.warning) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(Icons.Outlined.Science, null, Modifier.size(20.dp))
            Text(
                buildAnnotatedString {
                    withStyle(SpanStyle(fontWeight = FontWeight.Medium)) { append(L("Batzio is a vibe-coding experiment.")) }
                    append(" ")
                    append(L("Don’t use it for real data — and please don’t sue us."))
                },
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

/** Works without a server: SQLite files on this device, no account, no internet. */
@Composable
private fun DeviceForm(app: AppModel) {
    var name by remember { mutableStateOf("") }
    var company by remember { mutableStateOf("") }
    var demo by remember { mutableStateOf(true) }
    val language = if (app.locale == "en") "de" else app.locale
    Text(
        L("Everything stays on this device: no account and no internet needed. Batzi, the assistant, needs a connection and is off here."),
        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    if (app.hasDeviceData) return Submit(L("Continue on this device"), true) { app.continueOnDevice() }
    AuthField(name, { name = it }, L("Your name"))
    AuthField(company, { company = it }, L("Company name"))
    DemoCheck(demo) { demo = it }
    Submit(L("Start on this device"), name.isNotBlank() && company.isNotBlank()) { app.startOnDevice(name.trim(), company.trim(), language, demo) }
}

@Composable
private fun ServerField(app: AppModel) {
    var editing by remember { mutableStateOf(false) }
    var value by remember { mutableStateOf(app.prefs.serverUrl) }
    if (editing) Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.widthIn(max = FormWidth)) {
        OutlinedTextField(value, { value = it }, label = { Text(L("Server address")) }, singleLine = true, modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
        TextButton({ app.update { it.copy(serverUrl = value.trim()) }; editing = false }) { Text(L("Save")) }
    } else TextButton({ editing = true }) { Text(app.prefs.serverUrl, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium) }
}

@Composable
fun CompanyPicker(app: AppModel) {
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
    ) {
        Image(painterResource(R.drawable.coin_front), null, Modifier.size(88.dp))
        Text(L("Which company today?"), style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
        if (app.prefs.companies.isEmpty()) Text(L("You are not part of any company yet."), color = MaterialTheme.colorScheme.onSurfaceVariant)
        else Section(modifier = Modifier.widthIn(max = FormWidth)) { app.prefs.companies.forEach { c -> ListRow(c.name, onClick = { app.choose(c) }) } }
        TextButton({ app.signOut() }) { Text(L("Sign out")) }
    }
}
