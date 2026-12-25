using System.Text.Json.Nodes;
using Batzio.Core;
using Batzio.Core.Api;
using Batzio.Core.Format;
using Batzio.Core.Models;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using static Batzio.App.Localization;

namespace Batzio.App.Views;

using Labels = Dictionary<string, Dictionary<string, string>>;

/// <summary>Any module's list: search, status filter, paging, totals, export. Columns when there is room, two-line rows when not.</summary>
public sealed class ResourceListView : UserControl
{
    private const double ColumnsFrom = 880;

    private readonly AutoSuggestBox _search = new() { PlaceholderText = L("Search this list"), QueryIcon = new SymbolIcon(Symbol.Find), Width = 320 };
    private readonly ComboBox _status = new() { MinWidth = 180 };
    private readonly ContentControl _header = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private readonly ContentControl _list = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private readonly Button _more;
    private readonly List<JsonObject> _loaded = [];
    private readonly Labels _labels = [];
    private readonly Dictionary<string, string> _titles = [];
    private TextBlock _summary = Ui.Muted("");
    private string _resource;
    private int _total;
    private int _request;
    private bool _starting;
    private bool _wide;

    public ResourceListView(string resource, NavItem? item = null)
    {
        _resource = resource;
        _more = Ui.Button(L("More"), () => LoadAsync(false));
        _more.Visibility = Visibility.Collapsed;
        AutomationProperties.SetName(_search, L("Search this list"));
        AutomationProperties.SetName(_status, L("Status"));

        var page = Ui.Stack(16, _header);
        var family = (item?.Tabs ?? []).Where(t => t.Target.Kind == "resource" && t.Target.Id is null && t.Target.Create != true).ToList();
        if (family.Count > 1) page.Children.Add(Family(item!, family));
        page.Children.Add(Ui.Flow([_search, _status]));
        page.Children.Add(_list);
        page.Children.Add(_more);
        Content = Ui.Page(page, 1300);

        CancellationTokenSource? typing = null;
        _search.TextChanged += async (_, _) =>
        {
            typing?.Cancel();
            var cts = typing = new CancellationTokenSource();
            try { await Task.Delay(250, cts.Token); await LoadAsync(true); } catch (TaskCanceledException) { }
        };
        _status.SelectionChanged += async (_, _) => { if (!_starting && _status.SelectedItem is not null) await LoadAsync(true); };
        SizeChanged += (_, e) => { if (_loaded.Count > 0 && (e.NewSize.Width >= ColumnsFrom) != _wide) Render(); };
        Start();
    }

    private ResourceSchema? Res => AppState.Current.Bootstrap?.Resource(_resource);

    /// <summary>Related modules that share one entry in the navigation.</summary>
    private ScrollViewer Family(NavItem item, List<NavTab> tabs)
    {
        var bar = new SelectorBar();
        foreach (var t in tabs) bar.Items.Add(new SelectorBarItem { Text = t.Title, Tag = t, IsSelected = t.Target.Resource == _resource });
        bar.SelectionChanged += (_, _) =>
        {
            if (bar.SelectedItem?.Tag is not NavTab tab || tab.Target.Resource == _resource) return;
            _resource = tab.Target.Resource!;
            // Going back from a record leads to this tab, not to the first one.
            var stack = AppState.Current.Stack;
            if (stack[^1] is Route.Home) stack[^1] = new Route.Home(tab.Target, item.Title);
            Start();
        };
        return new ScrollViewer { Content = bar, HorizontalScrollMode = ScrollMode.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollMode = ScrollMode.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled };
    }

    /// <summary>Title, commands, filters and first page of the current module.</summary>
    private void Start()
    {
        var state = AppState.Current;
        var res = Res;
        _loaded.Clear();
        _summary = Ui.Muted("");
        _more.Visibility = Visibility.Collapsed;
        var commands = new List<UIElement>();
        if (res is not null)
        {
            commands.Add(Ui.Command(L("Export to Excel"), "FileSpreadsheet", async () =>
            {
                var q = Query();
                q["format"] = "xlsx";
                q.Remove("limit");
                await Files.OpenAsync(await state.Api.DownloadAsync("/" + _resource, q));
            }));
            if (res.CanCreate) commands.Add(Ui.Button(L("New {label}", ("label", res.Label)), () => state.Push(new Route.Form(_resource)), primary: true, icon: "Plus"));
        }
        _header.Content = Ui.Header(res?.LabelPlural ?? _resource, _summary, [.. commands]);

        _starting = true;
        _status.Items.Clear();
        _status.Items.Add(new ComboBoxItem { Content = L("All") });
        foreach (var o in res?.StatusDef?.Options ?? []) _status.Items.Add(new ComboBoxItem { Content = o.Label, Tag = o.Value });
        _status.SelectedIndex = 0;
        _status.Visibility = _status.Items.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        _starting = false;
        _list.Content = res is null ? Ui.Empty(L("This module is not available to your role.")) : Ui.Loading();
        _ = LoadAsync(true);
    }

    private Dictionary<string, string?> Query()
    {
        var q = new Dictionary<string, string?> { ["limit"] = "40" };
        if (_search.Text.Trim() is { Length: > 0 } text) q["q"] = text;
        if (Res?.StatusField is { } f && (_status.SelectedItem as ComboBoxItem)?.Tag is string s) q[f] = s;
        return q;
    }

    private async Task LoadAsync(bool reset)
    {
        if (Res is not { } res) return;
        // Only the latest request counts: an earlier, slower answer must not replace it.
        var request = ++_request;
        var q = Query();
        q["offset"] = reset ? "0" : _loaded.Count.ToString();
        try
        {
            var page = await AppState.Current.Api.GetAsync<RecordList>($"/app/records/{res.Name}", q);
            if (request != _request) return;
            if (reset) { _loaded.Clear(); _labels.Clear(); _titles.Clear(); }
            _loaded.AddRange(page.Rows);
            foreach (var (k, v) in page.Labels ?? [])
            {
                if (_labels.TryGetValue(k, out var known)) foreach (var (id, label) in v) known[id] = label;
                else _labels[k] = v;
            }
            foreach (var (k, v) in page.Titles ?? []) _titles[k] = v;
            _total = page.Total;
            var money = Money(res);
            _summary.Text = L("{n} records", ("n", _total)) + (money is not null && page.Totals?.GetValueOrDefault(money.Name) is { } sum ? $" · {money.Label}: {Fmt.Money(sum)}" : "");
            _more.Visibility = _loaded.Count < _total ? Visibility.Visible : Visibility.Collapsed;
            Render();
        }
        catch (ApiException e)
        {
            if (request != _request) return;
            if (_loaded.Count == 0) _list.Content = Ui.Error(e.Message, () => LoadAsync(true)); else AppState.Current.Report(e);
        }
    }

    private static FieldDef? Money(ResourceSchema res) => res.ListFields.FirstOrDefault(f => f.Type == "money");
    private static int Id(JsonObject row) => row["id"].Int() ?? 0;
    private string Title(JsonObject row) => _titles.GetValueOrDefault(Id(row).ToString()) ?? $"#{Id(row)}";

    /// <summary>A field's text, unless it only repeats the row's title.</summary>
    private string Detail(FieldDef f, JsonObject row)
    {
        var text = FieldText.Text(f, row[f.Name], _labels).ReplaceLineEndings(" ");
        return text == Title(row) ? "" : text;
    }

    private void Render()
    {
        if (Res is not { } res) return;
        _wide = ActualWidth >= ColumnsFrom;
        if (_loaded.Count == 0)
        {
            var filtered = _search.Text.Length > 0 || _status.SelectedIndex > 0;
            _list.Content = Ui.Card(res.Empty is { } e && !filtered ? Ui.Empty(e.Title, e.Text) : Ui.Empty(L("Nothing found")));
            return;
        }
        var money = Money(res);
        var details = res.ListFields.Where(f => f.Name != money?.Name && f.Name != res.StatusField && f.Type is not ("boolean" or "json") && _loaded.Any(r => Detail(f, r).Length > 0)).Take(3).ToList();

        var rows = new List<UIElement>();
        if (_wide)
        {
            var heads = new List<FrameworkElement> { Ui.Caption(res.Label) };
            heads.AddRange(details.Select(f => Ui.Caption(f.Label)));
            if (res.StatusDef is { } status) heads.Add(Ui.Caption(status.Label));
            if (money is not null) heads.Add(Ui.Number(money.Label, "BzCaptionTextStyle"));
            rows.Add(Ui.PlainRow(Columns(res, details.Count, heads)));
        }
        foreach (var row in _loaded)
        {
            var id = Id(row);
            var title = Title(row);
            var texts = details.Select(f => Detail(f, row)).ToList();
            var amount = money is null ? null : FieldText.Text(money, row[money.Name]);
            var state = res.StatusDef?.Option(row[res.StatusField!]);
            UIElement content = _wide ? Wide(res, title, texts, state, amount) : Narrow(title, texts, state, amount);
            string?[] spoken = [title, .. texts, state?.Label, amount];
            rows.Add(Ui.RowButton(content, string.Join(", ", spoken.Where(t => !string.IsNullOrEmpty(t))), () => AppState.Current.Push(new Route.Record(res.Name, id))));
        }
        _list.Content = Ui.Rows(rows);
    }

    private static Grid Wide(ResourceSchema res, string title, List<string> texts, FieldOption? state, string? amount)
    {
        var cells = new List<FrameworkElement> { Ui.Strong(title) };
        cells.AddRange(texts.Select(Ui.Body));
        foreach (var t in cells.OfType<TextBlock>()) t.TextWrapping = TextWrapping.NoWrap;
        if (res.StatusDef is not null) cells.Add(state is null ? Ui.Body("") : Ui.Badge(state.Label, state.Tone));
        if (amount is not null) cells.Add(Ui.Number(amount));
        return Columns(res, texts.Count, cells);
    }

    private static Grid Narrow(string title, List<string> texts, FieldOption? state, string? amount)
    {
        var lead = Ui.Stack(0, Ui.Strong(title));
        if (string.Join(" · ", texts.Where(t => t.Length > 0)) is { Length: > 0 } detail) lead.Children.Add(Ui.Muted(detail));
        var trail = Ui.Stack(4);
        if (!string.IsNullOrEmpty(amount)) trail.Children.Add(Ui.Number(amount));
        if (state is not null)
        {
            var badge = Ui.Badge(state.Label, state.Tone);
            badge.HorizontalAlignment = HorizontalAlignment.Right;
            trail.Children.Add(badge);
        }
        return Ui.Line(0, 12, lead, trail);
    }

    /// <summary>The same columns for the header and every row: title, details, status, amount.</summary>
    private static Grid Columns(ResourceSchema res, int details, List<FrameworkElement> cells)
    {
        var grid = new Grid { ColumnSpacing = 16 };
        for (var c = 0; c < cells.Count; c++)
        {
            var width = c == 0 ? new GridLength(3, GridUnitType.Star)
                : c <= details ? new GridLength(2, GridUnitType.Star)
                : c == details + 1 && res.StatusDef is not null ? new GridLength(160)
                : new GridLength(130);
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
            cells[c].VerticalAlignment = VerticalAlignment.Center;
            Grid.SetColumn(cells[c], c);
            grid.Children.Add(cells[c]);
        }
        return grid;
    }
}

/// <summary>One record: key figures, workflow actions, fields, children, related records, attachments, history.</summary>
public sealed class RecordView : UserControl
{
    public RecordView(string resource, int id)
    {
        var state = AppState.Current;
        var res = state.Bootstrap?.Resource(resource);
        if (res is null) { Content = Ui.Empty(L("This module is not available to your role.")); return; }
        Content = Ui.Load(() => state.Api.GetAsync<RecordScreen>($"/app/records/{resource}/{id}", new Dictionary<string, string?> { ["mode"] = state.Prefs.Mode }), (screen, refresh) =>
        {
            var record = screen.Record;
            var labels = screen.Labels ?? [];

            var chips = new List<UIElement> { Ui.Muted(res.Label) };
            if (res.StatusDef?.Option(record[res.StatusField!]) is { } o) chips.Add(Ui.Badge(o.Label, o.Tone));
            if (screen.Archived) chips.Add(Ui.Badge(L("Archived"), "muted"));
            var page = Ui.Stack(16, Ui.Header(screen.Title, Ui.Flow(chips), Commands(res, id, screen)));
            if (screen.Locked is { } locked) page.Children.Add(Ui.Message(locked, InfoBarSeverity.Informational));

            var main = Ui.Stack(24);
            var figures = res.Fields.Where(f => f.Type == "money" && f.List == true && !FieldText.IsEmpty(record[f.Name])).Take(3)
                .Select((f, i) => (UIElement)Figure(f, record, big: i == 0)).ToList();
            if (figures.Count > 0) main.Children.Add(Ui.Card(Ui.Flow(figures, 32)));

            var visible = res.Fields.Where(f => f.Hidden != true && f.Type != "json" && f.Name != "id" && !FieldText.IsEmpty(record[f.Name]));
            foreach (var (section, fields) in FieldText.Sections(visible))
                main.Children.Add(Ui.Group(section, Ui.Rows(fields.Select(f => Ui.Fact(Ui.TermLabel(f.Label, f.Term), Value(res, f, record, labels))))));
            foreach (var child in res.Children ?? [])
                if (record[child.Name] is JsonArray { Count: > 0 } rows) main.Children.Add(Ui.Group(child.Label, Ui.Card(ChildTable(child, rows, labels))));
            if (screen.History.Count > 0) main.Children.Add(HistorySection(screen.History, refresh));

            var aside = Ui.Stack(24, Attachments(resource, id, screen.Files, refresh));
            foreach (var rel in screen.Related.Where(r => r.Total > 0))
                aside.Children.Add(Ui.Group($"{rel.Label} ({rel.Total})", Ui.Rows(rel.Rows.Select(r => Ui.LinkRow(null, r.Title, null, () => state.Push(new Route.Record(rel.Resource, r.Id)))))));

            page.Children.Add(Ui.Aside(main, aside));
            return Ui.Page(page, 1300);
        });
    }

    private static StackPanel Figure(FieldDef f, JsonObject record, bool big)
    {
        var value = Ui.Number(Fmt.Amount(record[f.Name].Num()), big ? "TitleLargeTextBlockStyle" : "TitleTextBlockStyle");
        value.HorizontalAlignment = HorizontalAlignment.Left;
        return Ui.Stack(2, Ui.TermLabel(f.Label, f.Term), value);
    }

    private static FrameworkElement Value(ResourceSchema res, FieldDef f, JsonObject record, Labels labels)
    {
        var value = record[f.Name];
        if (f.Name == res.StatusField && f.Option(value) is { } o) return Ui.Badge(o.Label, o.Tone);
        var text = FieldText.Text(f, value, labels);
        if (f.Type == "ref" && f.Ref is { } target && value.Int() is { } id) return Ui.Link(text, () => AppState.Current.Push(new Route.Record(target, id)));
        var body = Ui.Body(text);
        body.IsTextSelectionEnabled = true;
        return body;
    }

    /// <summary>The next step in the workflow as the one filled button; everything rarer under “…”.</summary>
    private UIElement[] Commands(ResourceSchema res, int id, RecordScreen screen)
    {
        var state = AppState.Current;
        var commands = new List<UIElement>();
        if (screen.CanEdit && !res.ReadOnly) commands.Add(Ui.Command(L("Edit"), "FilePen", () => state.Push(new Route.Form(res.Name, id))));
        if (screen.Pdf is { } pdf) commands.Add(Ui.Command("PDF", "FileText", async () => await Files.OpenAsync(await state.Api.DownloadAsync(pdf))));

        var actions = screen.Actions.Select(res.Action).OfType<ActionDef>().ToList();
        var next = actions.FirstOrDefault(a => a.Variant != "destructive");
        if (next is not null) commands.Add(Ui.Button(next.Label, () => RunAsync(res, id, next), primary: true, icon: next.Icon));

        var more = new List<MenuFlyoutItemBase>();
        more.AddRange(actions.Where(a => a != next).Select(a => Ui.MenuItem(a.Label, () => RunAsync(res, id, a), a.Icon)));
        more.Add(Ui.MenuItem(L("Ask Batzi about this"), async () =>
        {
            state.Push(new Route.Batzi());
            await state.Batzi.SendAsync(L("About {label} {title}: ", ("label", res.Label), ("title", screen.Title)));
        }, "Sparkles"));
        if (screen.CanDelete)
        {
            more.Add(new MenuFlyoutSeparator());
            more.Add(Ui.MenuItem(res.SoftDelete ? L("Archive") : L("Delete"), async () =>
            {
                var dialog = Ui.Dialog(XamlRoot, res.SoftDelete ? L("Archive this record?") : L("Delete this record?"), null, res.SoftDelete ? L("Archive") : L("Delete"));
                dialog.DefaultButton = ContentDialogButton.Close;
                if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;
                await state.Api.SendAsync<JsonNode>("DELETE", $"/{res.Name}/{id}");
                state.Toast(res.SoftDelete ? L("Archived") : L("Deleted"));
                state.Pop();
            }, "Trash2"));
        }
        commands.Add(Ui.MoreButton(more));
        return [.. commands];
    }

    /// <summary>A workflow step on a record (issue, record payment, book…), with confirmation or inputs.</summary>
    private async Task RunAsync(ResourceSchema res, int id, ActionDef action)
    {
        var state = AppState.Current;
        var input = new JsonObject();
        if (action.Input is { Count: > 0 })
        {
            var values = new Dictionary<string, JsonNode?>();
            foreach (var f in action.Input) values[f.Name] = f.Default?.DeepClone() ?? (f.Type == "date" ? JsonValue.Create(Fmt.Today()) : null);
            var form = Ui.Stack(12, Ui.Muted(action.Description));
            foreach (var f in action.Input) form.Children.Add(FieldEditor.Create(f, values.GetValueOrDefault(f.Name), v => values[f.Name] = v));
            form.MinWidth = 360;
            if (await Ui.Dialog(XamlRoot, action.Label, new ScrollViewer { Content = form }, action.Label).ShowAsync() != ContentDialogResult.Primary) return;
            foreach (var (k, v) in values) input[k] = v?.DeepClone();
        }
        else if (action.Confirm is { } confirm)
        {
            if (await Ui.Dialog(XamlRoot, confirm, action.Description, action.Label).ShowAsync() != ContentDialogResult.Primary) return;
        }
        var r = await state.Api.SendAsync<ActionResponse>("POST", $"/{res.Name}/{id}/{action.Name}", input);
        if (r.Message is { } m) state.Toast(m);
        if (r.Redirect is { } to) state.Push(new Route.Record(to.Resource, to.Id)); else state.Touch();
    }

    private static UIElement ChildTable(ChildDef child, JsonArray rows, Labels labels)
    {
        var shown = child.Fields.Where(f => f.Hidden != true && f.Type != "json" && f.Name is not ("id" or "sort") && rows.Any(r => !FieldText.IsEmpty(r?[f.Name]))).Take(6).ToList();
        // The longest texts get the room that is left.
        var grow = shown.FirstOrDefault(f => f.Type == "text") ?? shown.FirstOrDefault(f => f.Type == "string");
        static bool Numeric(FieldDef f) => f.Type is "money" or "decimal" or "percent";

        var columns = shown.Select(f => ((FrameworkElement)(Numeric(f) ? Ui.Number(f.Label, "BzCaptionTextStyle") : Ui.Caption(f.Label)), f == grow)).ToList();
        return Ui.Table(columns, rows.Select(row => (IReadOnlyList<FrameworkElement>)shown.Select(f =>
        {
            var known = labels.TryGetValue($"{child.Name}.{f.Name}", out var l) ? new Labels { [f.Name] = l } : null;
            var text = FieldText.Text(f, row?[f.Name], known);
            if (Numeric(f)) return Ui.Number(text);
            var cell = Ui.Body(text);
            cell.MaxWidth = 360;
            cell.HorizontalAlignment = HorizontalAlignment.Left;
            return cell;
        }).ToList<FrameworkElement>()));
    }

    private static StackPanel Attachments(string resource, int id, List<Attachment> files, Func<Task> refresh)
    {
        var state = AppState.Current;
        var add = Ui.Command(L("Attach files"), "Paperclip", async () =>
        {
            foreach (var f in await Files.PickAsync())
                await state.Api.UploadAsync<JsonNode>("/files/upload", [f], "file", new Dictionary<string, string> { ["ref_type"] = resource, ["ref_id"] = id.ToString() });
            await refresh();
        });
        return Ui.Group(L("Attachments"), files.Count == 0
            ? Ui.Card(Ui.Muted(L("Drop receipts or documents here to keep them with this record.")))
            : Ui.Rows(files.Select(f => Ui.LinkRow("FileText", f.Name, Fmt.Bytes(f.Size), () => state.Push(new Route.File(f.Id, f.Name))))), add);
    }

    /// <summary>A record's history in words: who (a person or software), from where, before → after, and undo.</summary>
    private static StackPanel HistorySection(List<HistoryEntry> entries, Func<Task> refresh)
    {
        static string Join(params string?[] parts) => string.Join(" · ", parts.Where(s => !string.IsNullOrEmpty(s)));
        return Ui.Group(L("History"), Ui.Rows(entries.Select(h =>
        {
            var who = Ui.Glyph(h.Automated ? "\uE99A" : "\uE77B", 16, h.Automated ? "BzPrimaryIconStyle" : "BzSecondaryIconStyle");
            AutomationProperties.SetName(who, h.Automated ? L("Software") : L("Person"));
            var body = Ui.Stack(2, Ui.Strong(Join(h.Title ?? h.Summary ?? h.Action, h.Actor?.Name ?? h.ActorName, h.Actor?.SourceLabel)));
            body.Children.Add(Ui.Caption(Join(h.When ?? Fmt.DateTime(h.At), h.Device)));
            foreach (var p in h.Provenance ?? []) body.Children.Add(Ui.Caption(p.Detail is null ? p.Label : $"{p.Label}: {p.Detail}"));
            if (h.Undo?.UndoneBy is { } undoneBy) body.Children.Add(Ui.Caption(L("Undone in entry #{id}", ("id", undoneBy))));
            var changes = h.Changes ?? [];
            foreach (var c in changes.Take(6))
            {
                var line = c.Kind switch { "added" => $"+ {c.To}", "removed" => $"− {c.From}", _ => $"{c.From ?? "–"} → {c.To ?? "–"}" };
                body.Children.Add(Ui.Text($"{c.Label}: {line}", c.Kind == "removed" ? "BzDangerCaptionTextStyle" : "CaptionTextBlockStyle"));
            }
            if (changes.Count > 6) body.Children.Add(Ui.Caption(L("Show all {n} changes", ("n", changes.Count))));
            if (h.Undo?.Possible == true) body.Children.Add(UndoButton(h, refresh));
            var row = Ui.Line(1, 14, who, body);
            who.VerticalAlignment = VerticalAlignment.Top;
            who.Margin = new Thickness(0, 2, 0, 0);
            return Ui.PlainRow(row);
        })));
    }

    private static Button UndoButton(HistoryEntry h, Func<Task> refresh)
    {
        var state = AppState.Current;
        Button? undo = null;
        undo = Ui.Button(L("Undo"), async () =>
        {
            var dialog = Ui.Dialog(undo!.XamlRoot, L("Undo this change?"),
                L("Puts the record back the way it was before this change (or removes what it created, or brings back what it deleted). Booked, issued or paid records are never rewritten."), L("Yes"), L("No")); // Not Undo and Cancel: French and Italian have one word for both.
            if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;
            await state.Api.SendAsync<ActionResponse>("POST", $"/audit_log/{h.Id}/undo");
            state.Toast(L("Change undone."));
            state.Touch();
            await refresh();
        }, icon: "Undo2");
        undo.Margin = new Thickness(0, 6, 0, 4);
        return undo;
    }
}

/// <summary>Creates or edits any record from its definition; documents get positions and live totals.</summary>
public sealed class RecordFormView : UserControl
{
    private readonly JsonObject _values = [];
    private Labels _labels = [];
    private readonly StackPanel _page = new() { Spacing = 24 };
    private readonly StackPanel _totals = new() { Spacing = 8, Width = 320 };
    private readonly InfoBar _message = Ui.ErrorBar();
    private CancellationTokenSource? _recalc;

    public RecordFormView(string resource, int? id, JsonObject? prefill)
    {
        var state = AppState.Current;
        var res = state.Bootstrap?.Resource(resource);
        if (res is null) { Content = Ui.Empty(L("This module is not available to your role.")); return; }
        Content = Ui.Load(async () =>
        {
            if (id is { } existing)
            {
                var s = await state.Api.GetAsync<RecordScreen>($"/app/records/{resource}/{existing}");
                _labels = s.Labels ?? [];
                return s.Record;
            }
            var fresh = await state.Api.GetAsync<NewRecord>($"/app/records/{resource}/new");
            foreach (var (k, v) in prefill ?? []) fresh.Values[k] = v?.DeepClone();
            return fresh.Values;
        }, (values, _) =>
        {
            foreach (var (k, v) in values) _values[k] = v?.DeepClone();
            Build(res, id);
            return Ui.Page(_page, 1000);
        });
    }

    private void Build(ResourceSchema res, int? id)
    {
        var state = AppState.Current;
        var editable = res.Fields.Where(f => f.IsEditable && !(id is not null && f.CreateOnly == true) && f.Name != "id").ToList();
        _page.Children.Clear();
        var save = Ui.Button(L("Save"), async () =>
        {
            var payload = new JsonObject();
            foreach (var f in editable) if (_values.ContainsKey(f.Name)) payload[f.Name] = _values[f.Name]?.DeepClone();
            foreach (var c in res.Children ?? []) if (_values.ContainsKey(c.Name)) payload[c.Name] = _values[c.Name]?.DeepClone();
            _message.Fail(null);
            try
            {
                var saved = id is { } existing
                    ? await state.Api.SendAsync<JsonObject>("PATCH", $"/{res.Name}/{existing}", payload)
                    : await state.Api.SendAsync<JsonObject>("POST", $"/{res.Name}", payload);
                state.Toast(L("Saved."));
                state.Pop();
                if (id is null && saved["id"].Int() is { } newId) state.Push(new Route.Record(res.Name, newId));
            }
            catch (ApiException e)
            {
                _message.Fail(e.Message + (e.Fields.Count > 0 ? "\n" + string.Join("\n", e.Fields.Select(kv => $"{kv.Key}: {kv.Value}")) : ""));
                _message.StartBringIntoView();
            }
        }, primary: true);
        var title = id is null ? L("New {label}", ("label", res.Label)) : L("Edit {label}", ("label", res.Label));
        _page.Children.Add(Ui.Header(title, null, save));
        _page.Children.Add(_message);
        foreach (var (section, fields) in FieldText.Sections(editable))
            _page.Children.Add(Ui.Group(section, Ui.Card(FieldEditor.Form(fields, f => _values[f.Name], (f, v) => { _values[f.Name] = v; Changed(res); }, _labels))));
        foreach (var child in res.Children ?? []) _page.Children.Add(Children(res, child));
        if (res.IsDocument)
        {
            var card = Ui.Card(_totals);
            card.HorizontalAlignment = HorizontalAlignment.Right;
            _page.Children.Add(card);
        }
        Changed(res);
    }

    private void Changed(ResourceSchema res)
    {
        if (!res.IsDocument) return;
        _recalc?.Cancel();
        var cts = _recalc = new CancellationTokenSource();
        _ = Task.Run(async () =>
        {
            try { await Task.Delay(250, cts.Token); } catch (TaskCanceledException) { return; }
            DocumentTotals? t = null;
            try
            {
                t = await AppState.Current.Api.SendAsync<DocumentTotals>("POST", "/app/documents/totals", Json.Obj(
                    ("positions", _values["positions"]?.DeepClone() ?? new JsonArray()),
                    ("vat_mode", _values["vat_mode"]?.DeepClone() ?? "excl"),
                    ("currency_code", _values["currency_code"]?.DeepClone() ?? "CHF")));
            }
            catch (ApiException) { }
            if (t is null || cts.IsCancellationRequested) return;
            DispatcherQueue.TryEnqueue(() =>
            {
                _totals.Children.Clear();
                _totals.Children.Add(Ui.Section(L("Totals")));
                void Line(string label, string value) => _totals.Children.Add(Ui.Line(0, 16, Ui.Muted(label), Ui.Number(value)));
                Line(L("Net"), Fmt.Amount(t.TotalNet));
                foreach (var v in t.Vat) Line(L("VAT {rate}%", ("rate", Fmt.Number(v.Rate))), Fmt.Amount(v.Vat));
                if (t.Rounding != 0) Line(L("Rounding"), Fmt.Amount(t.Rounding));
                _totals.Children.Add(Ui.Divider());
                _totals.Children.Add(Ui.Line(0, 16, Ui.Strong(L("Total")), Ui.Number(Fmt.Money(t.Total, _values["currency_code"].Str() ?? "CHF"), "SubtitleTextBlockStyle")));
            });
        });
    }

    /// <summary>Positions and other child rows: add, edit, remove.</summary>
    private UIElement Children(ResourceSchema res, ChildDef child)
    {
        var list = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch };
        var editable = child.Fields.Where(f => f.IsEditable && f.Name is not ("id" or "sort")).ToList();
        var typeField = child.Fields.FirstOrDefault(f => f.Name == "type" && f.Type == "enum");
        var purchase = res.Name is "purchase_orders" or "bills";
        JsonArray Rows() => _values[child.Name] as JsonArray ?? (JsonArray)(_values[child.Name] = new JsonArray());

        UIElement Row(JsonObject row, int index)
        {
            var main = ((row["text"] ?? row["description"] ?? row["name"]).Str() ?? row["type"].Str() ?? $"#{index + 1}").Split('\n')[0];
            var detail = row["quantity"].Num() is { } q && row["unit_price"].Num() is { } p ? $"{Fmt.Number(q)} × {Fmt.Amount(p)}" : row["amount"].Num() is { } a ? Fmt.Amount(a) : "";
            var edit = Ui.RowButton(Ui.Line(0, 12, Ui.Body(main), Ui.Number(detail, "BzSecondaryTextStyle")), $"{main} {detail}".Trim(), () => EditRow(index));
            var remove = Ui.IconButton("\uE711", $"{L("Remove")}: {main}", 14);
            remove.Click += (_, _) => { Rows().RemoveAt(index); Render(); Changed(res); };
            return Ui.Line(0, 4, edit, remove);
        }

        void Render() => list.Content = Rows().Count == 0 ? null : Ui.Rows(Rows().Select((r, i) => Row(r as JsonObject ?? [], i)));

        void Add(string? type)
        {
            var row = new JsonObject();
            foreach (var f in editable) if (f.Default is { } d) row[f.Name] = d.DeepClone();
            if (type is not null) row["type"] = type;
            if (child.Fields.Any(f => f.Name == "quantity") && !row.ContainsKey("quantity")) row["quantity"] = 1;
            Rows().Add(row);
            Render();
            EditRow(Rows().Count - 1);
        }

        async void EditRow(int index)
        {
            if (Rows()[index] is not JsonObject row) return;
            var form = Ui.Stack(12);
            foreach (var f in editable)
            {
                var labelKey = $"{child.Name}.{f.Name}";
                form.Children.Add(FieldEditor.Create(f, row[f.Name], async v =>
                {
                    row[f.Name] = v?.DeepClone();
                    if (f.Name == "item_id" && v.Int() is { } item)
                    {
                        try
                        {
                            var d = await AppState.Current.Api.GetAsync<ItemDefaults>($"/app/items/{item}/defaults", new Dictionary<string, string?> { ["purchase"] = purchase ? "1" : null });
                            row["text"] = d.Text;
                            row["unit_price"] = d.UnitPrice;
                            if (d.UnitName is { } u) row["unit_name"] = u;
                            if (d.TaxId is { } tax) row["tax_id"] = tax;
                            if (row["type"].Str() is null or "custom") row["type"] = "item";
                        }
                        catch (ApiException) { }
                    }
                }, _labels.GetValueOrDefault(labelKey)));
            }
            form.MinWidth = 360;
            // Every edit is already in the row, so there is nothing to cancel.
            await Ui.Dialog(XamlRoot, child.Label, new ScrollViewer { Content = form, MaxHeight = 560 }, L("Done"), close: "").ShowAsync();
            Render();
            Changed(res);
        }

        var label = L("Add {label}", ("label", child.Label));
        FrameworkElement add;
        if (typeField?.Options is { } options)
        {
            var menu = new MenuFlyout();
            foreach (var o in options) menu.Items.Add(Ui.MenuItem(o.Label, () => Add(o.Value)));
            add = new DropDownButton { Content = label, Flyout = menu };
        }
        else add = Ui.Command(label, "Plus", () => Add(null));
        Render();
        return Ui.Group(child.Label, list, add);
    }
}

/// <summary>The right WinUI control for a field type, bound to a JSON value.</summary>
public static class FieldEditor
{
    /// <summary>A section's fields in columns; long texts take a row of their own.</summary>
    public static StackPanel Form(IEnumerable<FieldDef> fields, Func<FieldDef, JsonNode?> value, Action<FieldDef, JsonNode?> onChange, Labels? labels = null)
    {
        var form = Ui.Stack(16);
        ColumnsPanel? columns = null;
        foreach (var f in fields)
        {
            var editor = Create(f, value(f), v => onChange(f, v), labels?.GetValueOrDefault(f.Name));
            if (f.Type == "text") { form.Children.Add(editor); columns = null; continue; }
            if (columns is null)
            {
                columns = Ui.Columns([], minColumn: 260, maxColumns: 3, fill: false);
                columns.Spacing = 16;
                form.Children.Add(columns);
            }
            columns.Children.Add(editor);
        }
        return form;
    }

    public static FrameworkElement Create(FieldDef f, JsonNode? value, Action<JsonNode?> onChange, Dictionary<string, string>? labels = null)
    {
        var label = f.Label + (f.Required == true ? " *" : "");
        var name = label;
        FrameworkElement control;
        switch (f.Type)
        {
            case "boolean":
                var toggle = new ToggleSwitch { IsOn = value.Bool() == true, OnContent = L("Yes"), OffContent = L("No") };
                toggle.Toggled += (_, _) => onChange(toggle.IsOn);
                control = toggle;
                break;
            case "enum":
                var combo = new ComboBox();
                if (f.Required != true) combo.Items.Add(new ComboBoxItem { Content = "—", Tag = null });
                foreach (var o in f.Options ?? []) combo.Items.Add(new ComboBoxItem { Content = o.Label, Tag = o.Value });
                combo.SelectedItem = combo.Items.OfType<ComboBoxItem>().FirstOrDefault(i => (string?)i.Tag == value.Str());
                combo.SelectionChanged += (_, _) => onChange((combo.SelectedItem as ComboBoxItem)?.Tag is string s ? JsonValue.Create(s) : null);
                control = combo;
                break;
            case "date":
            case "datetime":
                var date = new CalendarDatePicker { DateFormat = "{day.integer(2)}.{month.integer(2)}.{year.full}" };
                if (Fmt.ParseDate(value.Str()) is { } d) date.Date = new DateTimeOffset(d.ToDateTime(TimeOnly.MinValue));
                date.DateChanged += (_, e) => onChange(e.NewDate is { } nd ? JsonValue.Create(nd.ToString("yyyy-MM-dd")) : null);
                control = date;
                break;
            case "int":
            case "decimal":
            case "money":
            case "percent":
                var number = new NumberBox { Value = value.Num() ?? double.NaN, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Hidden };
                number.ValueChanged += (_, e) => onChange(double.IsNaN(e.NewValue) ? null : JsonValue.Create(e.NewValue));
                control = number;
                break;
            case "ref":
                var current = new TextBlock { Text = value.Str() is { } id ? labels?.GetValueOrDefault(id) ?? $"#{id}" : L("Choose…"), TextTrimming = TextTrimming.CharacterEllipsis };
                var pick = new Button { Content = Ui.Line(0, 8, current, Ui.Glyph("\uE70D", 12, "BzSecondaryIconStyle")), HorizontalContentAlignment = HorizontalAlignment.Stretch };
                pick.Click += (_, _) => RefPicker.Show(pick, f.Ref ?? "", f.RefFilter, f.Required != true, chosen =>
                {
                    current.Text = chosen?.Label ?? L("Choose…");
                    AutomationProperties.SetName(pick, $"{label}: {current.Text}");
                    onChange(chosen is null ? null : JsonValue.Create(chosen.Id));
                });
                name = $"{label}: {current.Text}";
                control = pick;
                break;
            case "json":
                return new StackPanel();
            default:
                var text = new TextBox { Text = value.Display(), PlaceholderText = f.Placeholder ?? "", AcceptsReturn = f.Type == "text", TextWrapping = f.Type == "text" ? TextWrapping.Wrap : TextWrapping.NoWrap, MinHeight = f.Type == "text" ? 80 : 32 };
                text.TextChanged += (_, _) => onChange(text.Text.Length == 0 ? null : JsonValue.Create(text.Text));
                control = text;
                break;
        }
        control.HorizontalAlignment = HorizontalAlignment.Stretch;
        // The label stands above the control instead of in its Header, so that its explanation can be opened.
        AutomationProperties.SetName(control, name);
        var stack = Ui.Stack(4, Ui.TermLabel(label, f.Term, "BodyTextBlockStyle"), control);
        if (f.Description is { } desc)
        {
            AutomationProperties.SetHelpText(control, desc);
            if (f.Type != "boolean") stack.Children.Add(Ui.Caption(desc));
        }
        return stack;
    }
}

/// <summary>Picks a referenced record (contact, account, VAT code…) in a flyout under its field: it also works inside a dialog.</summary>
public static class RefPicker
{
    /// <summary><paramref name="chosen"/> gets null for “None”; it is not called when the flyout is just closed.</summary>
    public static void Show(FrameworkElement anchor, string resource, Dictionary<string, JsonNode?>? filter, bool allowsNone, Action<RefOption?> chosen)
    {
        var state = AppState.Current;
        var search = new AutoSuggestBox { PlaceholderText = L("Search"), QueryIcon = new SymbolIcon(Symbol.Find) };
        AutomationProperties.SetName(search, $"{L("Search")}: {state.Bootstrap?.Resource(resource)?.LabelPlural ?? resource}");
        var list = Ui.Stack(0);
        list.XYFocusKeyboardNavigation = XYFocusKeyboardNavigationMode.Enabled;
        var content = Ui.Stack(8, search, new ScrollViewer { Content = list, MaxHeight = 320 });
        content.Width = Math.Clamp(anchor.ActualWidth, 320, 420);
        var flyout = new Flyout { Content = content, Placement = FlyoutPlacementMode.BottomEdgeAlignedLeft };
        var latest = 0;

        Button Option(string text, RefOption? value) => Ui.RowButton(Ui.Body(text), text, () => { flyout.Hide(); chosen(value); });

        async Task Load(string q)
        {
            var request = ++latest;
            var query = new Dictionary<string, string?> { ["q"] = q };
            foreach (var (k, v) in filter ?? []) query[k] = v.Str();
            try
            {
                var options = await state.Api.GetAsync<List<RefOption>>($"/app/options/{resource}", query);
                if (request != latest) return;
                list.Children.Clear();
                if (allowsNone && q.Length == 0) list.Children.Add(Option(L("None"), null));
                foreach (var o in options) list.Children.Add(Option(o.Label, o));
                if (list.Children.Count == 0) list.Children.Add(Ui.PlainRow(Ui.Muted(L("Nothing found"))));
            }
            catch (ApiException e) { state.Report(e); }
        }

        search.TextChanged += async (_, e) => { if (e.Reason == AutoSuggestionBoxTextChangeReason.UserInput) await Load(search.Text); };
        flyout.Opened += (_, _) => search.Focus(FocusState.Programmatic);
        flyout.ShowAt(anchor);
        _ = Load("");
    }
}
