using Batzio.Core;
using Batzio.Core.Format;
using Batzio.Core.Models;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.ApplicationModel.DataTransfer;
using Windows.Foundation;
using static Batzio.App.Localization;

namespace Batzio.App.Views;

public sealed class TodayView : UserControl
{
    public TodayView()
    {
        var state = AppState.Current;
        Content = Ui.Load(() => state.Api.GetAsync<TodayScreen>("/app/today"), (today, refresh) =>
        {
            var page = Ui.Stack(24, Ui.Header($"{today.Greeting}, {today.Name}", Ui.Muted(state.Bootstrap?.Tenant.Name ?? "")));
            if (today.Weather is { } w) page.Children.Add(Hero(w));
            page.Children.Add(today.Nudges.Count == 0
                ? Ui.Card(Ui.Empty(L("All clear"), L("Nothing needs you right now. Go outside.")))
                : Ui.Stack(8,
                    Ui.Stack(0, Ui.Section(L("Needs you")), Ui.Caption(L("Only what Batzi can’t decide for you."))),
                    Ui.Rows(today.Nudges.Select((n, i) => NudgeRow(n, i == 0, refresh)))));
            page.Children.Add(Ui.Group(L("Tell Batzio…"), Ui.Card(new QuickComposer())));
            page.Children.Add(Inbox());
            return Ui.Page(page, 1000);
        });
    }

    private static string Day(DateOnly d) => d.ToString("M", Core.Localization.Loc.Culture);

    /// <summary>Cash today in large figures, and where it is heading over the next eight weeks.</summary>
    private static UIElement Hero(MoneyWeather w)
    {
        var mood = w.Mood switch
        {
            "sunny" => L("Sunny: you are covered for the next 8 weeks."),
            "cloudy" => L("Cloudy: it gets tight around {date}.", ("date", Fmt.Date(w.Low.Week))),
            _ => L("Rain ahead: money runs short around {date}.", ("date", Fmt.Date(w.Low.Week))),
        };
        var amount = Ui.Number(Fmt.Amount(w.Cash), "BzHeroAmountTextStyle");
        amount.HorizontalAlignment = HorizontalAlignment.Left;
        var text = Ui.Stack(4,
            Ui.Text(L("Cash on {date}", ("date", Day(DateOnly.FromDateTime(DateTime.Today)))), "BzHeroTextStyle"),
            amount,
            Ui.Text(mood, "BzHeroTextStyle"),
            Ui.Text($"{L("8 weeks ahead")}: + {Fmt.Amount(w.Incoming)}, − {Fmt.Amount(w.Outgoing)}", "BzHeroMutedTextStyle"));
        text.Margin = new Thickness(20, 16, 20, 20);
        var card = Ui.Stack(0, text);
        if (w.Weeks.Count > 1) card.Children.Add(CashLine(w));
        return new Border { Child = card, Style = Ui.StyleOf("BzHeroCardStyle") };
    }

    /// <summary>The balance week by week, edge to edge, with a mark at the lowest one.</summary>
    private static Canvas CashLine(MoneyWeather w)
    {
        const double height = 128, top = 8, below = 44, dot = 13;
        double lo = w.Weeks.Min(x => x.Balance), hi = w.Weeks.Max(x => x.Balance);
        double Y(double balance) => top + (hi - balance) / Math.Max(hi - lo, 1) * (height - top - below);

        var area = new Polygon { Style = Ui.StyleOf("BzHeroAreaStyle") };
        var line = new Polyline { Style = Ui.StyleOf("BzHeroLineStyle") };
        var canvas = new Canvas { Height = height, Children = { area, line } };

        // No mark when the lowest week is this one: its figure is already the headline.
        var low = w.Weeks.FindIndex(x => x.Week == w.Low.Week);
        var mark = new Ellipse { Width = dot, Height = dot, Style = Ui.StyleOf("BzHeroDotStyle") };
        var label = Ui.Text("", "BzHeroCaptionTextStyle");
        label.Width = 200;
        if (low > 0 && Fmt.ParseDate(w.Low.Week) is { } day)
        {
            label.Text = L("{amount} on {date}", ("amount", Fmt.Amount(w.Low.Balance, 0)), ("date", Day(day)));
            canvas.Children.Add(mark);
            canvas.Children.Add(label);
        }

        canvas.SizeChanged += (_, e) =>
        {
            var width = e.NewSize.Width;
            var step = width / (w.Weeks.Count - 1);
            PointCollection stroke = new(), fill = new();
            for (var i = 0; i < w.Weeks.Count; i++)
            {
                var p = new Point(step * i, Y(w.Weeks[i].Balance));
                stroke.Add(p);
                fill.Add(p);
            }
            fill.Add(new Point(width, height));
            fill.Add(new Point(0, height));
            line.Points = stroke;
            area.Points = fill;
            if (low <= 0) return;

            // The last week sits on the card's edge, where half of the mark would be cut off: step back along the line.
            double x = Math.Min(step * low, width - dot), t = (step * low - x) / step;
            var y = Y(w.Weeks[low].Balance + (w.Weeks[low - 1].Balance - w.Weeks[low].Balance) * t);
            Canvas.SetLeft(mark, x - dot / 2);
            Canvas.SetTop(mark, y - dot / 2);
            var left = Math.Clamp(x - label.Width / 2, 12, Math.Max(12, width - label.Width - 12));
            label.TextAlignment = left > x - label.Width / 2 ? TextAlignment.Left : left < x - label.Width / 2 ? TextAlignment.Right : TextAlignment.Center;
            Canvas.SetLeft(label, left);
            Canvas.SetTop(label, y + dot);
        };
        return canvas;
    }

    /// <summary>What it is about, one line of detail, and what to do; only the first row's main action is filled.</summary>
    private static UIElement NudgeRow(Nudge n, bool first, Func<Task> refresh)
    {
        var icon = Ui.Icon(n.Icon, 20, n.Tone switch { "danger" => "BzDangerIconStyle", "warning" => "BzWarningIconStyle", _ => "BzPrimaryIconStyle" });
        var text = Ui.Stack(0, Ui.Strong(n.Title));
        if (n.Text is { } detail) text.Children.Add(Ui.Muted(detail));
        var lead = n.Amount is { } amount ? Ui.Line(1, 14, icon, text, Ui.Number(Fmt.Amount(amount), "BodyStrongTextBlockStyle")) : Ui.Line(1, 14, icon, text);
        var actions = n.Actions.Where(a => a.Agent != true || AppState.Current.Bootstrap?.Agent == true).OrderByDescending(a => a.Primary == true)
            .Select((a, i) => (UIElement)Ui.Button(a.Label, () => RunAsync(a, refresh), primary: first && i == 0, style: i == 0 ? null : "SubtleButtonStyle"));
        return Ui.PlainRow(Ui.Split(lead, Ui.Flow(actions, 4)));
    }

    private static async Task RunAsync(NudgeAction a, Func<Task> refresh)
    {
        var state = AppState.Current;
        switch (a.Kind)
        {
            case "link" when a.Target is { } target:
                if (target.Kind == "file") state.Push(new Route.File(target.Id ?? 0, null)); else state.Go(target);
                break;
            case "record_action":
                var r = await state.Api.SendAsync<ActionResponse>("POST", $"/{a.Resource}/{a.Id}/{a.Action}");
                if (r.Message is { } m) state.Toast(m);
                await refresh();
                break;
            case "remind_overdue":
                var created = await state.Api.SendAsync<int>("POST", "/sales/reminders/run");
                state.Toast(L("Reminders created: {n}", ("n", created)));
                await refresh();
                break;
            case "ask":
                state.Push(new Route.Batzi());
                await state.Batzi.SendAsync(a.Prompt ?? a.Label);
                break;
            case "process_inbox":
                state.Push(new Route.Batzi());
                await state.Batzi.ProcessAsync(a.FileId, a.InboxId, a.Prompt);
                break;
            case "dismiss_inbox":
                await state.Api.SendAsync<System.Text.Json.Nodes.JsonNode>("PATCH", $"/app/inbox/{a.InboxId}", Json.Obj(("status", "done")));
                await refresh();
                break;
        }
    }

    private static UIElement Inbox()
    {
        var state = AppState.Current;
        var rows = new List<UIElement>
        {
            Ui.PlainRow(Ui.Split(
                Ui.Muted(L("Drop receipts, bills, bank statements or spreadsheets anywhere in Batzio, or forward them by email.")),
                Ui.Button(L("Choose files"), async () => await state.DropAsync(await Files.PickAsync()), icon: "Upload"))),
        };
        if (state.Bootstrap?.Inbox is { } address)
        {
            var text = Ui.Body(address);
            text.IsTextSelectionEnabled = true;
            rows.Add(Ui.PlainRow(Ui.Split(text, Ui.Command(L("Copy"), "Copy", () =>
            {
                var data = new DataPackage();
                data.SetText(address);
                Clipboard.SetContent(data);
                state.Toast(L("Copied"));
            }))));
        }
        return Ui.Group(L("Inbox"), Ui.Rows(rows));
    }
}

/// <summary>Type what happened in plain words; Batzi shows what it would do.</summary>
public sealed class QuickComposer : UserControl
{
    private readonly TextBox _input = new() { PlaceholderText = L("Type a quick sentence: “invoice Muster AG 3h consulting at 180”"), TextWrapping = TextWrapping.Wrap };
    private readonly StackPanel _plan = new() { Spacing = 8 };
    private CancellationTokenSource? _typing;

    /// <summary>The sentence was carried out or handed to Batzi: a flyout around this can close.</summary>
    public event Action? Done;

    public QuickComposer()
    {
        var state = AppState.Current;
        _input.TextChanged += async (_, _) =>
        {
            _typing?.Cancel();
            var cts = _typing = new CancellationTokenSource();
            var text = _input.Text.Trim();
            if (text.Length < 3) { ShowExamples(); return; }
            try { await Task.Delay(300, cts.Token); } catch (TaskCanceledException) { return; }
            QuickPlan? plan = null;
            try { plan = await state.Api.SendAsync<QuickPlan?>("POST", "/app/quick/plan", Json.Obj(("text", text))); } catch (Core.Api.ApiException) { }
            if (!cts.IsCancellationRequested) ShowPlan(plan);
        };
        Content = Ui.Stack(12, Ui.Line(1, 10, Ui.Icon("Sparkles", 18, "BzPrimaryIconStyle"), _input), _plan);
        ShowExamples();
    }

    private void ShowExamples()
    {
        _plan.Children.Clear();
        _plan.Children.Add(Ui.Flow((AppState.Current.Bootstrap?.Examples ?? []).Select(e => (UIElement)Ui.Button(e, () => _input.Text = e))));
    }

    private void ShowPlan(QuickPlan? plan)
    {
        var state = AppState.Current;
        _plan.Children.Clear();
        if (plan is null) return;
        _plan.Children.Add(Ui.Strong(plan.Headline));
        foreach (var d in plan.Details) _plan.Children.Add(Ui.Muted("• " + d));
        foreach (var w in plan.Warnings) _plan.Children.Add(Ui.Message(w, InfoBarSeverity.Warning));
        var buttons = plan.Actions.Select(a => (UIElement)Ui.Button(a.Label, async () =>
        {
            var outcome = await state.Api.SendAsync<QuickOutcome>("POST", "/app/quick/run", Json.Obj(("text", _input.Text), ("actionId", a.Id)));
            state.Toast(outcome.Message);
            _input.Text = "";
            Done?.Invoke();
            state.Touch();
            if (outcome.Record is { } r) state.Open(r);
        }, primary: a.Primary == true)).ToList();
        if (state.Bootstrap?.Agent == true)
        {
            buttons.Add(Ui.Button(L("Ask Batzi instead"), async () =>
            {
                var text = _input.Text;
                _input.Text = "";
                Done?.Invoke();
                state.Push(new Route.Batzi());
                await state.Batzi.SendAsync(text);
            }));
        }
        _plan.Children.Add(Ui.Flow(buttons));
    }
}
