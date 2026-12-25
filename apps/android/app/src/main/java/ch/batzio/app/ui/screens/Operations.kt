package ch.batzio.app.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import ch.batzio.app.AppModel
import ch.batzio.app.core.AppTarget
import ch.batzio.app.core.BankImportResult
import ch.batzio.app.core.Fmt
import ch.batzio.app.core.L
import ch.batzio.app.core.NavTab
import ch.batzio.app.core.PayrollResult
import ch.batzio.app.core.obj
import ch.batzio.app.readUploads
import ch.batzio.app.ui.components.MainButton
import ch.batzio.app.ui.components.Page
import ch.batzio.app.ui.components.Section
import ch.batzio.app.ui.components.SectionBody
import ch.batzio.app.ui.components.SwitchRow
import ch.batzio.app.ui.components.TonalButton
import kotlinx.coroutines.launch
import java.time.LocalDate

/** Imports camt.053/054 or CSV bank statements. */
@Composable
fun BankImportScreen(app: AppModel, title: String, tabs: List<NavTab>) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var autoBook by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<BankImportResult?>(null) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val file = uri?.let { readUploads(context, listOf(it)).firstOrNull() } ?: return@rememberLauncherForActivityResult
        scope.launch {
            busy = true
            try {
                result = app.api.sendRaw("/banking/import", file.bytes, if (file.name.lowercase().endsWith(".xml")) "application/xml" else "text/csv", mapOf("auto_book" to "$autoBook"))
                app.changed()
            } catch (e: Exception) { app.report(e) } finally { busy = false }
        }
    }
    Screen(app, title, tabs = if (tabs.size > 1) ({ FamilyTabs(app, tabs, AppTarget("bank_import")) }) else null) { insets ->
        Page(insets, maxWidth = 640.dp) {
            Section(L("Bank statements")) {
                SectionBody { Text(L("Import camt.053/054 files from your e-banking or a simple CSV. Batzio skips duplicates and matches payments to open invoices.")) }
                SwitchRow(L("Book exact QR-reference matches automatically"), autoBook, { autoBook = it })
                SectionBody {
                    MainButton(L("Choose statement…"), { pick.launch(arrayOf("*/*")) }, icon = Icons.Outlined.UploadFile, enabled = !busy)
                    Text(L("Tip: you can also just drop the file anywhere in Batzio."), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            result?.let { r ->
                Section(L("Imported {n} transactions", "n" to r.imported)) {
                    SectionBody {
                        Text(L("{d} duplicates skipped · {s} matches suggested · {b} booked", "d" to r.duplicates, "s" to r.suggested, "b" to r.booked))
                        TonalButton(L("Review transactions"), { app.go(AppTarget("resource", resource = "bank_transactions")) })
                    }
                }
            }
        }
    }
}

/** Creates the month's payslips for every active employee. */
@Composable
fun PayrollScreen(app: AppModel, title: String, tabs: List<NavTab>) {
    val scope = rememberCoroutineScope()
    var year by remember { mutableIntStateOf(LocalDate.now().year) }
    var month by remember { mutableIntStateOf(LocalDate.now().monthValue) }
    var busy by remember { mutableStateOf(false) }
    var done by remember { mutableStateOf<String?>(null) }
    Screen(app, title, tabs = if (tabs.size > 1) ({ FamilyTabs(app, tabs, AppTarget("payroll")) }) else null) { insets ->
        Page(insets, maxWidth = 640.dp) {
            Section {
                SectionBody {
                    Text(L("Creates draft payslips with AHV/IV/EO, ALV, BVG, accident and daily-allowance insurance for everyone employed that month. Check them, then finalise."))
                    Stepper(
                        Fmt.month(year, month),
                        { if (month == 1) { month = 12; year-- } else month-- },
                        { if (month == 12) { month = 1; year++ } else month++ },
                    )
                    MainButton(L("Run payroll"), {
                        scope.launch {
                            busy = true
                            try {
                                val r: PayrollResult = app.api.send("POST", "/payroll/run", obj("year" to year, "month" to month))
                                done = L("{n} payslips ready for review.", "n" to r.created)
                                app.changed()
                            } catch (e: Exception) { app.report(e) } finally { busy = false }
                        }
                    }, enabled = !busy)
                }
            }
            done?.let {
                Section(it) { SectionBody { TonalButton(L("Open payslips"), { app.go(AppTarget("resource", resource = "payslips")) }) } }
            }
        }
    }
}
