using Batzio.Core;
using Batzio.Core.Api;
using Batzio.Core.Format;
using Batzio.Core.Models;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using static Batzio.App.Localization;

namespace Batzio.App.Views;

public sealed class ReportsView : UserControl
{
    public ReportsView()
    {
        var state = AppState.Current;
        var cards = (state.Bootstrap?.Reports ?? []).Select(r =>
        {
            var card = Ui.RowButton(Ui.Stack(6, Ui.Icon(r.Icon, 20, "BzPrimaryIconStyle"), Ui.Strong(r.Title), Ui.Muted(r.Text)), $"{r.Title}, {r.Text}", () => state.Push(new Route.Report(r.Id)));
            card.Style = Ui.StyleOf("BzCardButtonStyle");
            return card;
        });
        Content = Ui.Page(Ui.Stack(16, Ui.Header(L("Insights")), Ui.Columns(cards, 280, 4, fill: false)), 1300);
    }
}

/// <summary>Any report: period and commands on top, key figures, tables, and the year as bars where it helps.</summary>
public sealed class ReportView : UserControl
{
    private sealed class Choice
    {
        public DateOnly From = new(DateTime.Today.Year, 1, 1), To = new(DateTime.Today.Year, 12, 31), Date = DateOnly.FromDateTime(DateTime.Today);
        public int Year = DateTime.Today.Year;
        public RefOption? Account;
    }

    /// <summary>Outlives the screen: changing the goggles builds a new one, and the period should still stand.</summary>
    private static (string Key, Choice Choice)? _last;

    private readonly string _id;
    private readonly Choice _choice;
    private readonly TextBlock _subtitle = Ui.Muted("");
    private readonly ContentControl _body = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = Ui.Loading() };
    private readonly Task<Trend?>? _trend;
    private int _request;

    public ReportView(string id)
    {
        _id = id;
        var key = $"{AppState.Current.TenantSlug}/{id}";
        _choice = _last is { } last && last.Key == key ? last.Choice : new Choice();
        _last = (key, _choice);
        if (id == "income-statement") _trend = TrendAsync();
        Content = Ui.Page(Ui.Stack(16, Ui.Header(Info?.Title ?? L("Insights"), _subtitle, Commands()), _body), 1300);
        _ = LoadAsync();
    }

    private ReportInfo? Info => AppState.Current.Bootstrap?.Reports.FirstOrDefault(r => r.Id == _id);

    private static string Iso(DateOnly d) => d.ToString("yyyy-MM-dd");

    private Dictionary<string, string?> Query() => Info?.Params switch
    {
        "date" => new() { ["date"] = Iso(_choice.Date) },
        "period" => new() { ["from"] = Iso(_choice.From), ["to"] = Iso(_choice.To) },
        "ledger" => new() { ["from"] = Iso(_choice.From), ["to"] = Iso(_choice.To), ["account_id"] = _choice.Account?.Id.ToString() },
        "year" => new() { ["year"] = _choice.Year.ToString() },
        _ => new(),
    };

    private async Task LoadAsync()
    {
        var request = ++_request;
        // The old figures stay readable until the new ones are here.
        _body.Opacity = 0.6;
        try
        {
            var report = await AppState.Current.Api.GetAsync<ReportScreen>($"/app/reports/{_id}", Query());
            var trend = _trend is null ? null : await _trend;
            if (request != _request) return;
            _subtitle.Text = report.Subtitle;
            _body.Content = Body(report, trend);
        }
        catch (ApiException e)
        {
            if (request != _request) return;
            _body.Content = Ui.Error(e.Message, LoadAsync);
        }
        _body.Opacity = 1;
    }

    private static UIElement Body(ReportScreen report, Trend? trend)
    {
        var body = Ui.Stack(12);
        if (report.Balanced == false) body.Children.Add(Ui.Message(L("Assets and liabilities do not balance yet."), InfoBarSeverity.Warning));
        if (report.Summary.Count > 0) body.Children.Add(Ui.Columns(report.Summary.Select(s => Ui.Figure(Ui.Body(s.Label), Fmt.Amount(s.Value), s.Tone)), 200));
        var tables = Ui.Stack(12);
        foreach (var t in report.Tables) tables.Children.Add(Table(report, t));
        body.Children.Add(trend is not null && Bars(trend) is { } chart ? Ui.Aside(tables, chart, minMain: 560, width: 400) : tables);
        return body;
    }

    // ------------------------------------------------------------ commands

    private UIElement[] Commands()
    {
        var state = AppState.Current;
        var commands = new List<UIElement>();
        switch (Info?.Params)
        {
            case "date":
                var date = Picker(L("As of"), _choice.Date);
                date.DateChanged += async (_, _) => { if (Day(date) is { } d) { _choice.Date = d; await LoadAsync(); } };
                commands.Add(Ui.Row(8, Label(L("As of")), date));
                break;
            case "period":
            case "ledger":
                Button? period = null;
                period = Ui.Command(PeriodText(), "CalendarRange", async () =>
                {
                    if (!await PickPeriodAsync()) return;
                    period!.Rename(PeriodText());
                    await LoadAsync();
                });
                commands.Add(period);
                if (Info?.Params != "ledger") break;
                Button? account = null;
                account = Ui.Command(_choice.Account?.Label ?? L("Choose account"), "BookOpen", () => RefPicker.Show(account!, "accounts", null, false, async o =>
                {
                    if (o is null) return;
                    _choice.Account = o;
                    account!.Rename(o.Label);
                    await LoadAsync();
                }));
                commands.Add(account);
                break;
            case "year":
                var year = Ui.Strong(_choice.Year.ToString());
                year.VerticalAlignment = VerticalAlignment.Center;
                Button Step(string glyph, string label, int by)
                {
                    var b = Ui.IconButton(glyph, label, 12);
                    b.Click += async (_, _) =>
                    {
                        _choice.Year += by;
                        year.Text = _choice.Year.ToString();
                        await LoadAsync();
                    };
                    return b;
                }
                commands.Add(Ui.Row(4, Step("\uE76B", L("Previous"), -1), year, Step("\uE76C", L("Next"), 1)));
                break;
        }
        commands.Add(Goggles());
        if (Info?.Pdf is { } pdf) commands.Add(Ui.Command("PDF", "FileText", async () =>
        {
            var q = Query();
            q["format"] = "pdf";
            await Files.OpenAsync(await state.Api.DownloadAsync(pdf, q));
        }));
        commands.Add(Ui.Command("Excel", "FileSpreadsheet", async () =>
        {
            var q = Query();
            q["format"] = "xlsx";
            await Files.OpenAsync(await state.Api.DownloadAsync($"/app/reports/{_id}", q));
        }));
        return [.. commands];
    }

    private static TextBlock Label(string text)
    {
        var t = Ui.Muted(text);
        t.VerticalAlignment = VerticalAlignment.Center;
        return t;
    }

    private ToggleButton Goggles()
    {
        var state = AppState.Current;
        var name = L("Accountant goggles");
        var toggle = new ToggleButton { IsChecked = state.IsAccountant, Content = Ui.Line(1, 8, Ui.Glyph("\uE890"), new TextBlock { Text = name, TextWrapping = TextWrapping.Wrap }) };
        AutomationProperties.SetName(toggle, name);
        toggle.Click += async (_, _) =>
        {
            var here = state.Stack[^1];
            await state.SetModeAsync(toggle.IsChecked == true ? "accountant" : "simple");
            // The other menu may not have this entry; the app then went back to its first page.
            if (state.Phase == AppState.PhaseKind.Ready && !Equals(state.Stack[^1], here)) state.Push(new Route.Report(_id));
        };
        return toggle;
    }

    private string PeriodText()
    {
        DateOnly from = _choice.From, to = _choice.To;
        return from == new DateOnly(from.Year, 1, 1) && to == new DateOnly(from.Year, 12, 31) ? L("Year {year}", ("year", from.Year)) : $"{Fmt.Date(Iso(from))} – {Fmt.Date(Iso(to))}";
    }

    private async Task<bool> PickPeriodAsync()
    {
        CalendarDatePicker from = Picker(L("From"), _choice.From), to = Picker(L("To"), _choice.To);
        var fields = Ui.Columns([Ui.Stack(4, Ui.Body(L("From")), from), Ui.Stack(4, Ui.Body(L("To")), to)], 180, 2);
        if (await Ui.Dialog(XamlRoot, L("Period"), fields, L("Done")).ShowAsync() != ContentDialogResult.Primary) return false;
        if (Day(from) is not { } first || Day(to) is not { } last) return false;
        (_choice.From, _choice.To) = first <= last ? (first, last) : (last, first);
        return true;
    }

    private static CalendarDatePicker Picker(string name, DateOnly value)
    {
        var p = new CalendarDatePicker { Date = new DateTimeOffset(value.ToDateTime(TimeOnly.MinValue)), DateFormat = "{day.integer(2)}.{month.integer(2)}.{year.full}", HorizontalAlignment = HorizontalAlignment.Stretch };
        AutomationProperties.SetName(p, name);
        return p;
    }

    private static DateOnly? Day(CalendarDatePicker p) => p.Date is { } d ? DateOnly.FromDateTime(d.DateTime) : null;

    // ------------------------------------------------------------ tables

    private static UIElement Table(ReportScreen report, ReportTable table)
    {
        // Account codes and last year's figures step back behind this year's.
        var compares = report.Id is "income-statement" or "balance-sheet";
        bool Quiet(int c) => table.Columns[c].Type == "code" || (compares && c == 3);

        var columns = table.Columns.Select(col =>
        {
            var head = Ui.TermLabel(col.Label, col.Term, "BodyStrongTextBlockStyle");
            if (col.IsNumeric) head.HorizontalAlignment = HorizontalAlignment.Right;
            return (head, col.Type == "text");
        }).ToList();

        FrameworkElement Cell(ReportRow row, int c, bool result)
        {
            var col = table.Columns[c];
            var v = c < row.Cells.Count ? row.Cells[c] : null;
            var text = col.Type switch
            {
                "money" => v.Num() is { } m ? Fmt.Amount(m) : "",
                "number" => v.Num() is { } n ? Fmt.Number(n) : "",
                "date" => Fmt.Date(v.Str()),
                _ => v.Display(),
            };
            var indent = c == 1 && row.Indent is { } i ? new Thickness(i * 14, 0, 0, 0) : new Thickness(0);
            if (c == 1 && row.Link is { } link)
            {
                var to = Ui.Link(text, () => AppState.Current.Push(new Route.Record(link.Resource, link.Id)));
                to.Margin = indent;
                return to;
            }
            var style = Quiet(c) || row.Style == "muted" ? "BzSecondaryTextStyle"
                : result && c == 2 ? "BzPrimaryStrongTextStyle"
                : row.Style is "total" or "section" ? "BodyStrongTextBlockStyle"
                : "BodyTextBlockStyle";
            if (col.IsNumeric) return Ui.Number(text, style);
            var cell = Ui.Text(text, style);
            cell.HorizontalAlignment = HorizontalAlignment.Left;
            cell.MaxWidth = 420;
            cell.Margin = indent;
            return cell;
        }

        var rows = table.Rows.Select((row, r) =>
        {
            var result = report.Id == "income-statement" && r == table.Rows.Count - 1 && row.Style == "total";
            return (IReadOnlyList<FrameworkElement>)Enumerable.Range(0, table.Columns.Count).Select(c => Cell(row, c, result)).ToList();
        });
        var card = Ui.Card(Ui.Table(columns, rows));
        return table.Title is { } title ? Ui.Group(title, card) : card;
    }

    // ------------------------------------------------------------ bars

    private static async Task<Trend?> TrendAsync()
    {
        try { return await AppState.Current.Api.GetAsync<Trend>("/reports/dashboard"); } catch (ApiException) { return null; }
    }

    /// <summary>Revenue of the last twelve months; the current one stands out.</summary>
    private static UIElement? Bars(Trend trend)
    {
        var max = trend.Monthly.Select(m => m.Revenue).DefaultIfEmpty().Max();
        if (max <= 0) return null;
        // Two or three digits per bar: more would not fit above it.
        double unit = max >= 1_000_000 ? 1_000_000 : 1_000;
        var digits = max / unit >= 100 ? 0 : 1;
        var culture = Core.Localization.Loc.Culture;

        var bars = new Grid { ColumnSpacing = 4, MinHeight = 280 };
        foreach (var m in trend.Monthly)
        {
            if (Fmt.ParseDate(m.Month + "-01") is not { } day) continue;
            var share = Math.Clamp(m.Revenue / max, 0, 1);
            var value = Ui.Text(Fmt.Amount(m.Revenue / unit, digits), "CaptionTextBlockStyle");
            value.TextWrapping = TextWrapping.NoWrap;
            var full = $"{day.ToString("MMMM yyyy", culture)}: {Fmt.Money(m.Revenue)}";
            AutomationProperties.SetName(value, full);
            var bar = new Border { Style = Ui.StyleOf(day.Year == DateTime.Today.Year && day.Month == DateTime.Today.Month ? "BzCurrentBarStyle" : "BzBarStyle") };
            ToolTipService.SetToolTip(bar, full);
            var name = culture.DateTimeFormat.GetAbbreviatedMonthName(day.Month).TrimEnd('.');
            var month = Ui.Caption(name.Length > 4 ? name[..4] : name);
            month.TextWrapping = TextWrapping.NoWrap;
            month.Margin = new Thickness(0, 6, 0, 0);
            AutomationProperties.SetAccessibilityView(month, AccessibilityView.Raw);
            value.HorizontalAlignment = month.HorizontalAlignment = HorizontalAlignment.Center;

            var column = new Grid();
            foreach (var (part, height) in new (FrameworkElement?, GridLength)[] { (null, new GridLength(1 - share, GridUnitType.Star)), (value, GridLength.Auto), (bar, new GridLength(share, GridUnitType.Star)), (month, GridLength.Auto) })
            {
                if (part is not null)
                {
                    Grid.SetRow(part, column.RowDefinitions.Count);
                    column.Children.Add(part);
                }
                column.RowDefinitions.Add(new RowDefinition { Height = height });
            }
            Grid.SetColumn(column, bars.ColumnDefinitions.Count);
            bars.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            bars.Children.Add(column);
        }

        var card = new Grid { RowSpacing = 12 };
        card.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        card.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        card.Children.Add(Ui.Stack(0, Ui.Title(L("Revenue")), Ui.Caption($"{L("Last 12 months, straight from the books")} · CHF {Fmt.Amount(unit, 0)}")));
        Grid.SetRow(bars, 1);
        card.Children.Add(bars);
        return Ui.Card(card);
    }
}

/// <summary>The part of <c>GET /reports/dashboard</c> that becomes bars.</summary>
internal sealed record Trend(List<TrendMonth> Monthly);
internal sealed record TrendMonth(string Month, double Revenue);
