using Batzio.Core.Api;
using Batzio.Core.Design;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Documents;
using Microsoft.UI.Xaml.Media.Imaging;
using static Batzio.App.Localization;

namespace Batzio.App;

/// <summary>
/// Small builders for the pieces every screen is made of: WinUI's text styles, cards, rows, commands and tables.
/// Colours always come from a style (Themes/Batzio.xaml or WinUI's own), never from code, so that
/// open screens repaint by themselves when the appearance or a contrast theme changes.
/// </summary>
public static class Ui
{
    public static Style StyleOf(string key) => (Style)Application.Current.Resources[key];

    // ------------------------------------------------------------ text

    public static TextBlock Text(string text, string style = "BodyTextBlockStyle") => new() { Text = text, Style = StyleOf(style) };
    public static TextBlock Body(string text) => Text(text);
    public static TextBlock Strong(string text) => Text(text, "BodyStrongTextBlockStyle");
    public static TextBlock Muted(string text) => Text(text, "BzSecondaryTextStyle");
    public static TextBlock Caption(string text) => Text(text, "BzCaptionTextStyle");

    public static TextBlock H1(string text) => Heading(text, "TitleTextBlockStyle", AutomationHeadingLevel.Level1);
    public static TextBlock Title(string text) => Heading(text, "SubtitleTextBlockStyle", AutomationHeadingLevel.Level2);
    public static TextBlock Section(string text) => Heading(text, "BodyStrongTextBlockStyle", AutomationHeadingLevel.Level2);

    private static TextBlock Heading(string text, string style, AutomationHeadingLevel level)
    {
        var t = Text(text, style);
        AutomationProperties.SetHeadingLevel(t, level);
        return t;
    }

    /// <summary>A figure on the right, with digits of equal width so that columns line up.</summary>
    public static TextBlock Number(string text, string style = "BodyTextBlockStyle")
    {
        var t = Text(text, style);
        t.HorizontalAlignment = HorizontalAlignment.Right;
        t.TextWrapping = TextWrapping.NoWrap;
        Typography.SetNumeralAlignment(t, FontNumeralAlignment.Tabular);
        return t;
    }

    /// <summary>A label with a jargon explanation when the term is in the glossary.</summary>
    public static FrameworkElement TermLabel(string text, string? term, string style = "BzSecondaryTextStyle")
    {
        var label = Text(text, style);
        if (AppState.Current.Bootstrap?.Explain(term) is not { } entry) return label;
        var about = Stack(6, Strong(entry.Term), Body(entry.Text));
        about.MaxWidth = 320;
        // The button is a little taller than the line of text it sits on; the margin keeps the line's height.
        var help = IconButton("\uE9CE", L("What does this mean?"), 12);
        help.Width = help.Height = 24;
        help.Margin = new Thickness(0, -2, 0, -2);
        help.Flyout = new Flyout { Content = about };
        return Flow([label, help], 2);
    }

    // ------------------------------------------------------------ layout

    public static StackPanel Stack(double spacing = 12, params UIElement[] children)
    {
        var s = new StackPanel { Spacing = spacing };
        foreach (var c in children) s.Children.Add(c);
        return s;
    }

    public static StackPanel Row(double spacing = 8, params UIElement[] children)
    {
        var s = Stack(spacing, children);
        s.Orientation = Orientation.Horizontal;
        return s;
    }

    /// <summary>One line in which only the child at <paramref name="grow"/> takes the space that is left (and wraps its text).</summary>
    public static Grid Line(int grow, double spacing, params FrameworkElement[] children)
    {
        var g = new Grid { ColumnSpacing = spacing };
        for (var i = 0; i < children.Length; i++)
        {
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = i == grow ? new GridLength(1, GridUnitType.Star) : GridLength.Auto });
            children[i].VerticalAlignment = VerticalAlignment.Center;
            Grid.SetColumn(children[i], i);
            g.Children.Add(children[i]);
        }
        return g;
    }

    /// <summary>Wraps chips and buttons onto new lines.</summary>
    public static WrapPanel Flow(IEnumerable<UIElement> children, double spacing = 8)
    {
        var p = new WrapPanel { Spacing = spacing };
        foreach (var c in children) p.Children.Add(c);
        return p;
    }

    /// <summary>Equal columns, as many as fit; <paramref name="fill"/> lets a few children share the full width.</summary>
    public static ColumnsPanel Columns(IEnumerable<UIElement> children, double minColumn = 220, int maxColumns = 4, bool fill = true)
    {
        var p = new ColumnsPanel { MinColumn = minColumn, MaxColumns = maxColumns, Fill = fill };
        foreach (var c in children) p.Children.Add(c);
        return p;
    }

    /// <summary>Text on the left and its controls on the right; the controls move below when space is tight.</summary>
    public static SplitPanel Split(FrameworkElement lead, FrameworkElement trail, double minLead = 280)
    {
        lead.VerticalAlignment = trail.VerticalAlignment = VerticalAlignment.Center;
        return new SplitPanel { MinLead = minLead, Children = { lead, trail } };
    }

    /// <summary>The main column with a narrow one beside it, or below it in small windows.</summary>
    public static SplitPanel Aside(UIElement main, UIElement aside, double minMain = 520, double width = 340) =>
        new() { MinLead = minMain, TrailWidth = width, Spacing = 12, Children = { main, aside } };

    // ------------------------------------------------------------ surfaces

    public static Border Card(UIElement child) => new() { Child = child, Style = StyleOf("BzCardStyle") };

    public static Border Divider() => new() { Style = StyleOf("BzDividerStyle") };

    /// <summary>One card of rows with a light line between them.</summary>
    public static Border Rows(IEnumerable<UIElement> rows)
    {
        var list = Stack(0);
        foreach (var row in rows)
        {
            if (list.Children.Count > 0)
            {
                var line = Divider();
                line.Margin = new Thickness(12, 0, 12, 0);
                list.Children.Add(line);
            }
            list.Children.Add(row);
        }
        return new Border { Child = list, Style = StyleOf("BzListCardStyle") };
    }

    /// <summary>Anything that is not clickable as a row of <see cref="Rows"/>, at the height of the clickable ones.</summary>
    public static Border PlainRow(UIElement child) => new() { Child = child, Padding = new Thickness(12, 8, 12, 8), MinHeight = 44 };

    /// <summary>A label and its value.</summary>
    public static Border Fact(FrameworkElement label, FrameworkElement value)
    {
        var g = new Grid { ColumnSpacing = 16 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star), MaxWidth = 240 });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star) });
        label.VerticalAlignment = value.VerticalAlignment = VerticalAlignment.Center;
        g.Children.Add(label);
        Grid.SetColumn(value, 1);
        g.Children.Add(value);
        return PlainRow(g);
    }

    /// <summary>A heading above a card, with an optional button at its right.</summary>
    public static StackPanel Group(string? title, UIElement content, FrameworkElement? command = null)
    {
        var s = Stack(8);
        if (title is not null) s.Children.Add(command is null ? Section(title) : Line(0, 12, Section(title), command));
        s.Children.Add(content);
        return s;
    }

    /// <summary>A key figure in its own card.</summary>
    public static Border Figure(FrameworkElement label, string value, string? tone = null)
    {
        var v = Number(value, tone switch { "danger" => "BzDangerFigureTextStyle", "success" => "BzSuccessFigureTextStyle", _ => "TitleTextBlockStyle" });
        v.HorizontalAlignment = HorizontalAlignment.Left;
        return Card(Stack(2, label, v));
    }

    /// <summary>A clickable row: hover, focus and keyboard come from WinUI's subtle button.</summary>
    public static Button RowButton(UIElement content, string name, Action onClick)
    {
        var b = new Button { Content = content, Style = StyleOf("BzRowButtonStyle") };
        AutomationProperties.SetName(b, name);
        b.Click += (_, _) => onClick();
        return b;
    }

    /// <summary>A row that leads somewhere else.</summary>
    public static Button LinkRow(string? icon, string title, string? detail, Action onClick)
    {
        var text = Stack(0, Body(title));
        if (!string.IsNullOrEmpty(detail)) text.Children.Add(Caption(detail));
        var chevron = Glyph("\uE76C", 12, "BzSecondaryIconStyle");
        var content = icon is null ? Line(0, 12, text, chevron) : Line(1, 14, Icon(icon), text, chevron);
        return RowButton(content, string.IsNullOrEmpty(detail) ? title : $"{title}, {detail}", onClick);
    }

    /// <summary>A choice with its explanation on the left and its control on the right, as in Windows' own settings.</summary>
    public static Border Setting(string? icon, string title, string? detail, FrameworkElement? control = null)
    {
        var text = Stack(0, Body(title));
        if (!string.IsNullOrEmpty(detail)) text.Children.Add(Caption(detail));
        FrameworkElement lead = icon is null ? text : Line(1, 14, Icon(icon), text);
        return PlainRow(control is null ? lead : Split(lead, control));
    }

    // ------------------------------------------------------------ buttons

    /// <summary>A stock button; <paramref name="primary"/> marks the one main action of a screen or card.</summary>
    public static Button Button(string text, Action onClick, bool primary = false, string? icon = null, string? style = null)
    {
        // As a TextBlock, so that long German and French labels wrap instead of being cut off.
        var label = new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap };
        var b = new Button { Content = icon is null ? label : Line(1, 8, Icon(icon), label) };
        if (primary) b.Style = StyleOf("AccentButtonStyle");
        else if (style is not null) b.Style = StyleOf(style);
        AutomationProperties.SetName(b, text);
        b.Click += (_, _) => onClick();
        return b;
    }

    /// <summary>The same for work that takes a moment: disabled while it runs, errors become a toast.</summary>
    public static Button Button(string text, Func<Task> onClick, bool primary = false, string? icon = null, string? style = null)
    {
        var b = Button(text, () => { }, primary, icon, style);
        b.Click += async (_, _) =>
        {
            b.IsEnabled = false;
            try { await Run(onClick); }
            finally { b.IsEnabled = true; }
        };
        return b;
    }

    /// <summary>A subtle icon-and-label button for page headers.</summary>
    public static Button Command(string text, string icon, Action onClick) => Button(text, onClick, icon: icon, style: "SubtleButtonStyle");
    public static Button Command(string text, string icon, Func<Task> onClick) => Button(text, onClick, icon: icon, style: "SubtleButtonStyle");

    /// <summary>Changes what one of these buttons says.</summary>
    public static void Rename(this Button button, string text)
    {
        var label = button.Content as TextBlock ?? ((Panel)button.Content).Children.OfType<TextBlock>().First();
        label.Text = text;
        AutomationProperties.SetName(button, text);
    }

    /// <summary>Only an icon: the label is its tooltip and its name for screen readers.</summary>
    public static Button IconButton(string glyph, string label, double size = 16)
    {
        var b = new Button { Content = Glyph(glyph, size), Style = StyleOf("SubtleButtonStyle"), Width = 36, Height = 32, Padding = new Thickness(0) };
        AutomationProperties.SetName(b, label);
        ToolTipService.SetToolTip(b, label);
        return b;
    }

    /// <summary>“…” with everything that is not needed at first sight.</summary>
    public static Button MoreButton(IEnumerable<MenuFlyoutItemBase> items)
    {
        var menu = new MenuFlyout();
        foreach (var i in items) menu.Items.Add(i);
        var b = IconButton("\uE712", L("More"));
        b.Flyout = menu;
        return b;
    }

    public static MenuFlyoutItem MenuItem(string text, Func<Task> onClick, string? icon = null)
    {
        var item = new MenuFlyoutItem { Text = text };
        if (icon is not null) item.Icon = Icon(icon);
        item.Click += async (_, _) => await Run(onClick);
        return item;
    }

    public static MenuFlyoutItem MenuItem(string text, Action onClick, string? icon = null) =>
        MenuItem(text, () => { onClick(); return Task.CompletedTask; }, icon);

    /// <summary>A switch whose label stands beside it.</summary>
    public static ToggleSwitch Switch(string name, bool on)
    {
        var t = new ToggleSwitch { IsOn = on, OnContent = "", OffContent = "", MinWidth = 0 };
        AutomationProperties.SetName(t, name);
        return t;
    }

    private static async Task Run(Func<Task> work)
    {
        try { await work(); }
        catch (ApiException e) { AppState.Current.Report(e); }
    }

    /// <summary>A link inside a table or a list of facts.</summary>
    public static HyperlinkButton Link(string text, Action onClick)
    {
        var b = new HyperlinkButton { Content = new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap }, Padding = new Thickness(0) };
        AutomationProperties.SetName(b, text);
        b.Click += (_, _) => onClick();
        return b;
    }

    // ------------------------------------------------------------ small pieces

    /// <summary>A small coloured label for statuses (tones match the web badges).</summary>
    public static Border Badge(string text, string? tone)
    {
        var name = tone switch { "success" => "Success", "warning" => "Warning", "danger" => "Danger", "info" => "Info", "primary" => "Accent", _ => "Neutral" };
        return new Border { Child = Text(text, $"Bz{name}ChipTextStyle"), Style = StyleOf($"Bz{name}ChipStyle") };
    }

    public static Image Coin(double size, bool back = false)
    {
        // Decoded near the size it is shown at: scaling the 512 px original down on the fly looks rough.
        var image = new Image { Source = CoinSource(size, back), Width = size, Height = size };
        AutomationProperties.SetAccessibilityView(image, AccessibilityView.Raw);
        return image;
    }

    public static BitmapImage CoinSource(double size, bool back = false) =>
        new() { DecodePixelWidth = (int)(size * 2), UriSource = new Uri($"ms-appx:///Assets/{(back ? "CoinBack" : "CoinFront")}.png") };

    /// <summary>By the server's icon name, or by glyph where it has no name.</summary>
    public static FontIcon Icon(string? name, double size = 16, string? style = null) => Glyph(name is { Length: 1 } ? name : BzIcons.Glyph(name), size, style);

    public static FontIcon Glyph(string glyph, double size = 16, string? style = null)
    {
        var i = new FontIcon { Glyph = glyph, FontSize = size };
        if (style is not null) i.Style = StyleOf(style);
        return i;
    }

    /// <summary>A message that belongs to the page (toasts are for what just happened).</summary>
    public static InfoBar Message(string text, InfoBarSeverity severity, string? title = null) =>
        new() { Title = title ?? "", Message = text, Severity = severity, IsOpen = true, IsClosable = false };

    /// <summary>An error line for forms: hidden until <see cref="Fail"/> gives it a text.</summary>
    public static InfoBar ErrorBar() => new() { Severity = InfoBarSeverity.Error, IsClosable = false, Visibility = Visibility.Collapsed };

    public static void Fail(this InfoBar bar, string? message)
    {
        bar.Message = message ?? "";
        bar.IsOpen = !string.IsNullOrEmpty(message);
        // A closed bar would still take up its spacing in a stack.
        bar.Visibility = bar.IsOpen ? Visibility.Visible : Visibility.Collapsed;
    }

    /// <summary>A dialog opens outside the page's tree, so it has to be told which appearance the app uses.</summary>
    public static ContentDialog Dialog(XamlRoot root, string title, object? content, string primary, string? close = null) => new()
    {
        XamlRoot = root,
        Style = StyleOf("DefaultContentDialogStyle"),
        RequestedTheme = (root.Content as FrameworkElement)?.RequestedTheme ?? ElementTheme.Default,
        Title = title,
        Content = content,
        PrimaryButtonText = primary,
        CloseButtonText = close ?? L("Cancel"),
        DefaultButton = ContentDialogButton.Primary,
    };

    // ------------------------------------------------------------ pages

    /// <summary>A scrolling page; the content stops growing at <paramref name="maxWidth"/>.</summary>
    public static ScrollViewer Page(UIElement content, double maxWidth = 1100)
    {
        var frame = new Border { Child = content, MaxWidth = maxWidth, Padding = new Thickness(36, 24, 36, 36) };
        var page = new ScrollViewer { Content = frame, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };
        page.SizeChanged += (_, e) => frame.Padding = e.NewSize.Width < 640 ? new Thickness(16) : new Thickness(36, 24, 36, 36);
        return page;
    }

    /// <summary>The page title with its commands on the right.</summary>
    public static SplitPanel Header(string title, FrameworkElement? subtitle = null, params UIElement[] commands)
    {
        var lead = Stack(4, H1(title));
        if (subtitle is not null) lead.Children.Add(subtitle);
        return Split(lead, Flow(commands, 4), 360);
    }

    public static StackPanel Empty(string title, string? text = null)
    {
        var s = Stack(8, Coin(64), Title(title));
        if (text is not null) s.Children.Add(Muted(text));
        foreach (var t in s.Children.OfType<TextBlock>()) t.TextAlignment = TextAlignment.Center;
        foreach (var c in s.Children.OfType<FrameworkElement>()) c.HorizontalAlignment = HorizontalAlignment.Center;
        s.HorizontalAlignment = HorizontalAlignment.Center;
        s.VerticalAlignment = VerticalAlignment.Center;
        s.Margin = new Thickness(24, 32, 24, 32);
        s.MaxWidth = 460;
        return s;
    }

    public static UIElement Error(string message, Func<Task>? retry = null)
    {
        var s = Empty(L("Something went wrong"), message);
        if (retry is not null)
        {
            var again = Button(L("Try again"), retry);
            again.HorizontalAlignment = HorizontalAlignment.Center;
            again.Margin = new Thickness(0, 8, 0, 0);
            s.Children.Add(again);
        }
        return s;
    }

    public static UIElement Loading() => new ProgressRing { IsActive = true, Width = 32, Height = 32, Margin = new Thickness(40), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };

    /// <summary>Shows a spinner, loads, then renders; errors become a page with a retry button.</summary>
    public static ContentControl Load<T>(Func<Task<T>> load, Func<T, Func<Task>, UIElement> render)
    {
        var host = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Stretch, Content = Loading() };
        async Task Refresh()
        {
            try { host.Content = render(await load(), Refresh); }
            catch (ApiException e) { host.Content = Error(e.Message, Refresh); }
        }
        _ = Refresh();
        return host;
    }

    /// <summary>A table with light lines between its rows. Columns that grow share the width the others leave.</summary>
    public static ScrollViewer Table(IReadOnlyList<(FrameworkElement Head, bool Grow)> columns, IEnumerable<IReadOnlyList<FrameworkElement>> rows)
    {
        var grid = new Grid { ColumnSpacing = 24 };
        foreach (var c in columns) grid.ColumnDefinitions.Add(new ColumnDefinition { Width = c.Grow ? new GridLength(1, GridUnitType.Star) : GridLength.Auto });
        void Add(IReadOnlyList<FrameworkElement> cells)
        {
            var r = grid.RowDefinitions.Count;
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto, MinHeight = 40 });
            if (r > 0)
            {
                var line = Divider();
                line.VerticalAlignment = VerticalAlignment.Top;
                Grid.SetRow(line, r);
                Grid.SetColumnSpan(line, columns.Count);
                grid.Children.Add(line);
            }
            for (var c = 0; c < cells.Count; c++)
            {
                var cell = cells[c];
                cell.VerticalAlignment = VerticalAlignment.Center;
                cell.Margin = new Thickness(cell.Margin.Left, 8, cell.Margin.Right, 8);
                Grid.SetRow(cell, r);
                Grid.SetColumn(cell, c);
                grid.Children.Add(cell);
            }
        }
        Add(columns.Select(c => c.Head).ToList());
        foreach (var row in rows) Add(row);
        return new ScrollViewer { Content = grid, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled };
    }
}
