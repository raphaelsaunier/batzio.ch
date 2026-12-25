using Batzio.Core.Models;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Windows.ApplicationModel.DataTransfer;
using static Batzio.App.Localization;

namespace Batzio.App.Views;

/// <summary>Navigation pane from the server's sections, the current screen, and Batzi on the side.</summary>
public sealed class ShellView : UserControl
{
    private const double BatziWidth = 380, SideBySide = 900;

    private readonly NavigationView _nav = new()
    {
        IsSettingsVisible = false,
        IsBackButtonVisible = NavigationViewBackButtonVisible.Collapsed,
        IsTitleBarAutoPaddingEnabled = false,
        OpenPaneLength = 264,
        // Small windows keep the rail of icons: the next smaller mode would lay its menu button over the page.
        CompactModeThresholdWidth = 0,
    };
    private readonly ContentControl _content = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Stretch };
    private readonly ColumnDefinition _navColumn = new() { Width = new GridLength(1, GridUnitType.Star) };
    private readonly ColumnDefinition _batziColumn = new() { Width = new GridLength(0) };
    private readonly BatziPanel _batzi = new() { Visibility = Visibility.Collapsed };
    private NavigationViewItem? _tell;
    private Bootstrap? _built;
    private Route? _shown;
    private int _depth;
    private int _revision = -1;
    private bool _batziOpen;

    public ShellView()
    {
        var layout = new Grid();
        layout.ColumnDefinitions.Add(_navColumn);
        layout.ColumnDefinitions.Add(_batziColumn);
        _nav.Content = _content;
        layout.Children.Add(_nav);
        Grid.SetColumn(_batzi, 1);
        layout.Children.Add(_batzi);
        Content = layout;
        SizeChanged += (_, _) => PlaceBatzi();
        _batzi.CloseRequested += () => BatziOpen = false;

        // Invoked rather than selected: a click on the current item leads back to its first page.
        _nav.ItemInvoked += (_, e) =>
        {
            if (e.InvokedItemContainer is not { } item) return;
            switch (item.Tag)
            {
                case NavItem target: AppState.Current.Select(target); break;
                case "tell": ShowTell(item); break;
                case "batzi": BatziOpen = !BatziOpen; break;
                case "company": ShowCompany(item); break;
            }
        };
        var shortcut = new KeyboardAccelerator { Key = Windows.System.VirtualKey.J, Modifiers = Windows.System.VirtualKeyModifiers.Control };
        shortcut.Invoked += (_, e) =>
        {
            e.Handled = true;
            ShowTell(_nav.Visibility == Visibility.Visible && _tell is { } item ? (FrameworkElement)item : this);
        };
        KeyboardAccelerators.Add(shortcut);
        KeyboardAcceleratorPlacementMode = KeyboardAcceleratorPlacementMode.Hidden;
        Refresh();
    }

    public bool BatziOpen
    {
        get => _batziOpen;
        set { _batziOpen = value; PlaceBatzi(); }
    }

    /// <summary>Beside the page, or instead of it when the window is too small for both.</summary>
    private void PlaceBatzi()
    {
        var alone = _batziOpen && ActualWidth < SideBySide;
        _batzi.Visibility = _batziOpen ? Visibility.Visible : Visibility.Collapsed;
        _nav.Visibility = alone ? Visibility.Collapsed : Visibility.Visible;
        _navColumn.Width = alone ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        _batziColumn.Width = alone ? new GridLength(1, GridUnitType.Star) : new GridLength(_batziOpen ? BatziWidth : 0);
    }

    /// <summary>Rebuilds the menu after a (re)load and shows the top of the back stack.</summary>
    public void Refresh()
    {
        var state = AppState.Current;
        if (state.Bootstrap is not { } b) return;
        if (!ReferenceEquals(b, _built)) { _built = b; BuildMenu(b); }
        _nav.SelectedItem = _nav.MenuItems.Concat(_nav.FooterMenuItems).OfType<NavigationViewItem>().FirstOrDefault(i => i.Tag is NavItem n && n.Key == state.Selected);

        var top = state.Stack[^1];
        if (top is Route.Batzi) { BatziOpen = true; state.Stack.RemoveAt(state.Stack.Count - 1); top = state.Stack[^1]; }
        if (!Equals(top, _shown) || state.Stack.Count != _depth || state.Revision != _revision)
        {
            _shown = top;
            _depth = state.Stack.Count;
            _revision = state.Revision;
            _content.Content = Screen(top);
        }
        _batzi.Render();
    }

    private void BuildMenu(Bootstrap b)
    {
        static bool IsSettings(NavItem i) => i.Target is { Kind: "settings", Section: null };
        static NavigationViewItem Item(string title, IconElement icon, object tag, bool selects = true) => new() { Content = title, Icon = icon, Tag = tag, SelectsOnInvoked = selects };

        _nav.MenuItems.Clear();
        _nav.FooterMenuItems.Clear();
        foreach (var section in b.Navigation)
        {
            var items = section.Items.Where(i => !IsSettings(i)).ToList();
            // The short menu reads well without headings; the accountant's has too many modules for that.
            if (AppState.Current.IsAccountant && items.Count > 0 && !string.IsNullOrEmpty(section.Label)) _nav.MenuItems.Add(new NavigationViewItemHeader { Content = section.Label });
            foreach (var item in items) _nav.MenuItems.Add(Item(item.Title, Ui.Icon(item.Icon), item));
        }
        _tell = Item(L("Tell Batzio…"), Ui.Icon("Sparkles"), "tell", selects: false);
        _nav.FooterMenuItems.Add(_tell);
        _nav.FooterMenuItems.Add(Item(L("Ask Batzi"), Ui.Icon("MessageSquare"), "batzi", selects: false));
        _nav.FooterMenuItems.Add(Item(b.Tenant.Name, new ImageIcon { Source = Ui.CoinSource(20) }, "company", selects: false));
        if (b.Navigation.SelectMany(s => s.Items).FirstOrDefault(IsSettings) is { } settings) _nav.FooterMenuItems.Add(Item(L("Settings"), Ui.Icon("Settings"), settings));
    }

    /// <summary>One sentence from anywhere in the app, without leaving the page.</summary>
    private static void ShowTell(FrameworkElement anchor)
    {
        var composer = new QuickComposer { Width = 400 };
        var flyout = new Flyout { Content = composer, Placement = FlyoutPlacementMode.RightEdgeAlignedBottom };
        composer.Done += flyout.Hide;
        flyout.ShowAt(anchor);
    }

    /// <summary>Who is signed in and where, the accountant's view, other companies.</summary>
    private static void ShowCompany(FrameworkElement anchor)
    {
        var state = AppState.Current;
        var flyout = new Flyout { Placement = FlyoutPlacementMode.RightEdgeAlignedBottom };
        var who = Ui.Stack(0, Ui.Strong(state.Bootstrap?.Tenant.Name ?? ""));
        if (state.Prefs.User is { } u)
        {
            who.Children.Add(Ui.Body(u.Name));
            who.Children.Add(Ui.Caption(u.Email));
        }
        var goggles = Ui.Switch(L("Accountant goggles"), state.IsAccountant);
        goggles.Toggled += async (_, _) =>
        {
            flyout.Hide();
            await state.SetModeAsync(goggles.IsOn ? "accountant" : "simple");
        };
        var stack = Ui.Stack(12,
            Ui.Line(1, 12, Ui.Coin(40), who),
            Ui.Divider(),
            Ui.Line(0, 12, Ui.Stack(0, Ui.Body(L("Accountant goggles")), Ui.Caption(L("Classic terms, every module"))), goggles),
            Ui.Divider());
        stack.Width = 300;
        var others = (state.Prefs.Companies ?? []).Where(c => c.Slug != state.TenantSlug).ToList();
        if (others.Count > 0)
        {
            stack.Children.Add(Ui.Group(L("Switch company"), Ui.Rows(others.Select(c => Ui.LinkRow(null, c.Name, null, async () =>
            {
                flyout.Hide();
                await state.ChooseAsync(c);
            })))));
        }
        stack.Children.Add(Ui.Button(L("Sign out"), () =>
        {
            flyout.Hide();
            state.SignOut();
        }));
        flyout.Content = new ScrollViewer { Content = stack };
        flyout.ShowAt(anchor);
    }

    /// <summary>Every screen, by route.</summary>
    private static UIElement Screen(Route route) => route switch
    {
        Route.Home h => Target(h.Target),
        Route.List l => new ResourceListView(l.Resource),
        Route.Record r => new RecordView(r.Resource, r.Id),
        Route.Form f => new RecordFormView(f.Resource, f.Id, f.Prefill),
        Route.Report r => new ReportView(r.Id),
        Route.File f => new FileView(f.Id, f.Name),
        Route.SettingsPage s => SettingsView.Page(s.Page),
        _ => new TodayView(),
    };

    private static UIElement Target(AppTarget t) => t.Kind switch
    {
        "today" => new TodayView(),
        "reports" when t.Report is { } id => new ReportView(id),
        "reports" => new ReportsView(),
        "resource" => new ResourceListView(t.Resource ?? "", AppState.Current.Bootstrap?.Navigation.SelectMany(s => s.Items).FirstOrDefault(i => i.Target == t || i.Tabs?.Any(x => x.Target == t) == true)),
        "bank_import" => new BankImportView(),
        "payroll" => new PayrollView(),
        "settings" => new SettingsView(),
        _ => Ui.Empty(t.Href ?? ""),
    };
}

/// <summary>Batzi, streamed live, beside whatever is on screen.</summary>
public sealed class BatziPanel : UserControl
{
    private readonly StackPanel _messages = new() { Spacing = 12, Padding = new Thickness(16) };
    private readonly ScrollViewer _scroll = new();
    private readonly TextBox _input = new() { PlaceholderText = L("Ask Batzi anything…"), AcceptsReturn = false, TextWrapping = TextWrapping.Wrap };
    private readonly WrapPanel _attachments = new() { Spacing = 6, Margin = new Thickness(16, 0, 16, 0) };

    public event Action? CloseRequested;

    public BatziPanel()
    {
        var model = AppState.Current.Batzi;
        model.Changed += () => DispatcherQueue.TryEnqueue(Render);
        _scroll.Content = _messages;
        _input.KeyDown += async (_, e) => { if (e.Key == Windows.System.VirtualKey.Enter) await SendAsync(); };
        var history = Ui.IconButton("\uE81C", L("Recent chats with Batzi"));
        history.Click += async (_, _) =>
        {
            var menu = new MenuFlyout();
            menu.Items.Add(Ui.MenuItem(L("New chat"), () => model.Reset(), "Plus"));
            menu.Items.Add(new MenuFlyoutSeparator());
            foreach (var t in (await model.ThreadsAsync()).Take(12)) menu.Items.Add(Ui.MenuItem(t.Title, () => model.LoadAsync(t.Id)));
            menu.ShowAt(history);
        };
        var close = Ui.IconButton("\uE711", L("Close"), 14);
        close.Click += (_, _) => CloseRequested?.Invoke();
        var attach = Ui.IconButton("\uE723", L("Attach files"));
        attach.Click += async (_, _) => await model.AttachAsync(await Files.PickAsync());
        var send = Ui.IconButton("\uE724", L("Send"));
        send.Style = Ui.StyleOf("AccentButtonStyle");
        send.Click += async (_, _) => await SendAsync();

        var header = Ui.Line(1, 8, Ui.Coin(24), Ui.Strong("Batzi"), history, close);
        header.Padding = new Thickness(16, 8, 8, 8);
        var composer = Ui.Line(1, 8, attach, _input, send);
        composer.Padding = new Thickness(8, 12, 12, 16);
        attach.VerticalAlignment = send.VerticalAlignment = VerticalAlignment.Bottom;

        var rows = new Grid();
        foreach (var (part, height) in new (FrameworkElement, GridLength)[] { (header, GridLength.Auto), (_scroll, new GridLength(1, GridUnitType.Star)), (_attachments, GridLength.Auto), (composer, GridLength.Auto) })
        {
            Grid.SetRow(part, rows.RowDefinitions.Count);
            rows.RowDefinitions.Add(new RowDefinition { Height = height });
            rows.Children.Add(part);
        }
        var pane = new Border { Child = rows, Style = Ui.StyleOf("BzPaneStyle"), Margin = new Thickness(8, 0, 0, 0), AllowDrop = true };
        // Handled here: what is dropped on Batzi belongs to the chat, not to the inbox behind it.
        pane.DragOver += (_, e) => { e.AcceptedOperation = DataPackageOperation.Copy; e.Handled = true; };
        pane.Drop += async (_, e) =>
        {
            e.Handled = true;
            if (e.DataView.Contains(StandardDataFormats.StorageItems)) await model.AttachAsync(await Files.ReadAsync(await e.DataView.GetStorageItemsAsync()));
        };
        Content = pane;
        Render();
    }

    private async Task SendAsync()
    {
        var model = AppState.Current.Batzi;
        var text = _input.Text.Trim();
        if ((text.Length == 0 && model.Attachments.Count == 0) || model.Working) return;
        _input.Text = "";
        await model.SendAsync(text);
    }

    public void Render()
    {
        var model = AppState.Current.Batzi;
        _messages.Children.Clear();
        if (model.Messages.Count == 0) _messages.Children.Add(Intro());
        foreach (var m in model.Messages)
        {
            var mine = m.Role == "user";
            var turn = Ui.Stack(6);
            turn.HorizontalAlignment = mine ? HorizontalAlignment.Right : HorizontalAlignment.Stretch;
            if (m.Streaming && m.Updates.Count > 0) turn.Children.Add(Ui.Caption(m.Updates[^1]));
            foreach (var f in m.Files) turn.Children.Add(Ui.Line(1, 6, Ui.Icon("Paperclip", 12, "BzSecondaryIconStyle"), Ui.Caption(f.Name)));
            if (m.Text.Length > 0)
            {
                var text = Ui.Text(m.Text, mine ? "BzBubbleTextStyle" : "BodyTextBlockStyle");
                text.IsTextSelectionEnabled = true;
                turn.Children.Add(mine ? new Border { Child = text, Style = Ui.StyleOf("BzBubbleStyle"), MaxWidth = 300 } : Ui.Card(text));
            }
            else if (m.Streaming) turn.Children.Add(new ProgressRing { IsActive = true, Width = 20, Height = 20, HorizontalAlignment = HorizontalAlignment.Left });
            foreach (var t in m.Tools) turn.Children.Add(ToolCard(t));
            if (m.Refused) turn.Children.Add(Ui.Caption(L("Batzi declined this one.")));
            _messages.Children.Add(turn);
        }
        _attachments.Children.Clear();
        foreach (var f in model.Attachments) _attachments.Children.Add(Ui.Badge(f.Name, "info"));
        _scroll.UpdateLayout();
        _scroll.ChangeView(null, _scroll.ScrollableHeight, null);
    }

    private UIElement Intro()
    {
        var b = AppState.Current.Bootstrap;
        var intro = Ui.Stack(12, Ui.Empty(L("Hi, I’m Batzi."), L("Tell me what happened, drop a receipt or ask about your numbers. I keep the books, you keep your sanity.")));
        if (b?.Agent != true) intro.Children.Add(Ui.Message(L("Batzi needs an Anthropic API key on the server before it can chat. Quick sentences and file drops still work."), InfoBarSeverity.Warning));
        if (b?.Examples is { Count: > 0 } examples) intro.Children.Add(Ui.Rows(examples.Select(e => Ui.RowButton(Ui.Body(e), e, () => _input.Text = e))));
        return intro;
    }

    /// <summary>One thing Batzi did, could not do, or wants a yes for.</summary>
    private static UIElement ToolCard(ToolOutcome t)
    {
        var model = AppState.Current.Batzi;
        var pending = t.Pending == true;
        var icon = pending ? Ui.Glyph("\uE9CE", 16, "BzWarningIconStyle") : t.Ok ? Ui.Glyph("\uE73E", 16, "BzSuccessIconStyle") : Ui.Glyph("\uE711", 16, "BzDangerIconStyle");
        if (!pending && !t.Ok) AutomationProperties.SetName(icon, L("Something went wrong"));
        var stack = Ui.Stack(8, Ui.Line(1, 8, icon, Ui.Strong(t.Title)));
        if (t.Summary is { } s) stack.Children.Add(Ui.Caption(s));
        var actions = new List<UIElement>();
        if (pending)
        {
            actions.Add(Ui.Button(L("Yes, do it"), () => model.ConfirmAsync(t, true), primary: true));
            actions.Add(Ui.Button(L("No"), () => model.ConfirmAsync(t, false)));
        }
        if (t.Record is { } r) actions.Add(Ui.Button(r.Label ?? L("Open"), () => AppState.Current.Open(r)));
        if (actions.Count > 0) stack.Children.Add(Ui.Flow(actions));
        return Ui.Card(stack);
    }
}
