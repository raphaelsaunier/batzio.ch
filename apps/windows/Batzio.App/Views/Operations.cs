using Batzio.Core;
using Batzio.Core.Models;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using static Batzio.App.Localization;

namespace Batzio.App.Views;

/// <summary>Imports camt.053/054 or CSV bank statements.</summary>
public sealed class BankImportView : UserControl
{
    public BankImportView()
    {
        var state = AppState.Current;
        var question = L("Book exact QR-reference matches automatically");
        var autoBook = Ui.Switch(question, on: true);
        var result = Ui.Stack(0);
        var choose = Ui.Button(L("Choose statement…"), async () =>
        {
            var files = await Files.PickAsync(false, ".xml", ".csv", ".txt");
            if (files.Count == 0) return;
            var f = files[0];
            var r = await state.Api.SendRawAsync<BankImportResult>("/banking/import", f.Bytes, f.Name.EndsWith(".xml", StringComparison.OrdinalIgnoreCase) ? "application/xml" : "text/csv",
                new Dictionary<string, string?> { ["auto_book"] = autoBook.IsOn ? "true" : "false" });
            var message = Ui.Message(L("{d} duplicates skipped · {s} matches suggested · {b} booked", ("d", r.Duplicates), ("s", r.Suggested), ("b", r.Booked)),
                InfoBarSeverity.Success, L("Imported {n} transactions", ("n", r.Imported)));
            message.ActionButton = Ui.Button(L("Review transactions"), () => state.Go(new AppTarget("resource", Resource: "bank_transactions")));
            result.Children.Clear();
            result.Children.Add(message);
        }, primary: true, icon: "Upload");
        Content = Ui.Page(Ui.Stack(16,
            Ui.Header(L("Bank statements"), Ui.Muted(L("Import camt.053/054 files from your e-banking or a simple CSV. Batzio skips duplicates and matches payments to open invoices.")), choose),
            Ui.Rows([Ui.Setting("BadgeCheck", question, null, autoBook)]),
            Ui.Caption(L("Tip: you can also just drop the file anywhere in Batzio.")),
            result), 1000);
    }
}

/// <summary>Creates the month's payslips for every active employee.</summary>
public sealed class PayrollView : UserControl
{
    public PayrollView()
    {
        var state = AppState.Current;
        var month = new ComboBox { ItemsSource = Enumerable.Range(1, 12).Select(m => Core.Localization.Loc.Culture.DateTimeFormat.GetMonthName(m)).ToList(), SelectedIndex = DateTime.Today.Month - 1, MinWidth = 180 };
        AutomationProperties.SetName(month, L("Month"));
        var year = new NumberBox { Value = DateTime.Today.Year, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Inline, MinWidth = 180 };
        AutomationProperties.SetName(year, L("Year"));
        var done = Ui.Stack(0);
        var run = Ui.Button(L("Run payroll"), async () =>
        {
            var r = await state.Api.SendAsync<PayrollResult>("POST", "/payroll/run", Json.Obj(("year", (int)year.Value), ("month", month.SelectedIndex + 1)));
            var message = Ui.Message(L("{n} payslips ready for review.", ("n", r.Created)), InfoBarSeverity.Success);
            message.ActionButton = Ui.Button(L("Open payslips"), () => state.Go(new AppTarget("resource", Resource: "payslips")));
            done.Children.Clear();
            done.Children.Add(message);
        }, primary: true);
        Content = Ui.Page(Ui.Stack(16,
            Ui.Header(L("Payroll run"), Ui.Muted(L("Creates draft payslips with AHV/IV/EO, ALV, BVG, accident and daily-allowance insurance for everyone employed that month. Check them, then finalise.")), run),
            Ui.Rows([Ui.Setting("CalendarRange", L("Month"), null, Ui.Flow([month, year]))]),
            done), 1000);
    }
}
