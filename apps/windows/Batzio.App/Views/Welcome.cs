using System.Diagnostics;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Windows.UI.ViewManagement;
using static Batzio.App.Localization;

namespace Batzio.App.Views;

/// <summary>The Batzio coin: tossed, spinning a few times, landing flat. Click to flip. Stays still when Windows' animations are off.</summary>
public sealed class CoinControl : UserControl
{
    private readonly Image _face;
    private readonly ScaleTransform _scale = new();
    private readonly TranslateTransform _lift = new();
    private readonly double _size;
    private readonly ImageSource? _front;
    private readonly ImageSource? _backSide;
    private double _angle;

    /// <summary>Windows' “Animation effects” setting.</summary>
    public static bool Moves => new UISettings().AnimationsEnabled;

    public CoinControl(double size = 180)
    {
        _size = size;
        _face = Ui.Coin(size);
        _front = _face.Source;
        _backSide = Ui.CoinSource(size, back: true);
        _face.RenderTransformOrigin = new Windows.Foundation.Point(0.5, 0.5);
        _face.RenderTransform = new TransformGroup { Children = { _scale, _lift } };
        _face.VerticalAlignment = VerticalAlignment.Bottom;
        // The room above is for the toss.
        Content = new Grid { Width = size, Height = size * 1.25, Children = { _face } };
        Tapped += (_, _) => Animate(_angle, _angle + 180, 600, toss: false);
        Loaded += (_, _) => { if (Moves) Animate(0, 360 * 5, 2400, toss: true); };
    }

    private void Animate(double from, double to, double ms, bool toss)
    {
        if (!Moves) ms = 1;
        var clock = Stopwatch.StartNew();
        void Frame(object? sender, object e)
        {
            var t = Math.Min(1, clock.ElapsedMilliseconds / ms);
            var eased = 1 - Math.Pow(1 - t, 3);
            _angle = from + (to - from) * eased;
            var c = Math.Cos(_angle * Math.PI / 180);
            _scale.ScaleX = Math.Max(Math.Abs(c), 0.03);
            var source = c < 0 ? _backSide : _front;
            if (_face.Source != source) _face.Source = source;
            // Up and back down, with a little bounce at the end.
            var lift = toss ? Math.Sin(Math.Min(1, t * 1.25) * Math.PI) * (t < 0.8 ? 1 : 0.15 * Math.Sin((t - 0.8) * 5 * Math.PI)) : 0;
            _lift.Y = -lift * _size * 0.45;
            if (t >= 1) CompositionTarget.Rendering -= Frame;
        }
        CompositionTarget.Rendering += Frame;
    }
}

/// <summary>“Accounting Suite” gets crossed out and becomes “Accounting, Sweet!”.</summary>
public sealed class CoinTagline : UserControl
{
    public CoinTagline()
    {
        var suite = Ui.Text("Accounting Suite", "SubtitleTextBlockStyle");
        var sweet = Ui.Text("Accounting, Sweet!", "BzTaglineTextStyle");
        var grid = new Grid { Height = 44 };
        foreach (var line in new[] { suite, sweet })
        {
            line.HorizontalAlignment = HorizontalAlignment.Center;
            line.VerticalAlignment = VerticalAlignment.Center;
            grid.Children.Add(line);
        }
        suite.Opacity = 0;
        Content = grid;
        if (!CoinControl.Moves) return;
        sweet.Opacity = 0;
        Loaded += async (_, _) =>
        {
            await Task.Delay(2600);
            suite.Opacity = 1;
            await Task.Delay(900);
            suite.TextDecorations = Windows.UI.Text.TextDecorations.Strikethrough;
            await Task.Delay(650);
            suite.Opacity = 0;
            sweet.Opacity = 1;
        };
    }
}

public sealed partial class WelcomeView : UserControl
{
    public WelcomeView()
    {
        var form = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = SignInForm() };
        var tabs = new SelectorBar();
        var signIn = new SelectorBarItem { Text = L("Sign in"), IsSelected = true };
        var signUp = new SelectorBarItem { Text = L("Create account") };
        var device = new SelectorBarItem { Text = L("On this device") };
        tabs.Items.Add(signIn);
        tabs.Items.Add(signUp);
        tabs.Items.Add(device);

        var server = new HyperlinkButton { Content = AppState.Current.Prefs.ServerUrl, HorizontalAlignment = HorizontalAlignment.Center };
        server.Click += async (_, _) =>
        {
            var box = new TextBox { Text = AppState.Current.Prefs.ServerUrl };
            AutomationProperties.SetName(box, L("Server address"));
            if (await Ui.Dialog(XamlRoot, L("Server address"), box, L("Save")).ShowAsync() != ContentDialogResult.Primary) return;
            AppState.Current.Update(p => p with { ServerUrl = box.Text.Trim() });
            server.Content = box.Text.Trim();
        };

        var shown = signIn;
        tabs.SelectionChanged += (_, _) =>
        {
            // Also raised for the tab that is selected from the start: what was typed must stay.
            if (tabs.SelectedItem is not { } tab || tab == shown) return;
            shown = tab;
            form.Content = tab == signUp ? SignUpForm() : tab == device ? DeviceForm() : SignInForm();
            server.Visibility = tab == device ? Visibility.Collapsed : Visibility.Visible;
        };

        var intro = Ui.Muted(L("For people who would rather spend their time on something other than accounting. Drop a receipt, say what happened, Batzi does the books."));
        intro.TextAlignment = TextAlignment.Center;
        // Batzio is an experiment, not a product to trust with real books.
        var notice = Ui.Message(L("Don’t use it for real data — and please don’t sue us."), InfoBarSeverity.Warning, L("Batzio is a vibe-coding experiment."));
        Content = Centred(new CoinControl(140) { HorizontalAlignment = HorizontalAlignment.Center }, new CoinTagline(), intro, notice, Ui.Card(Ui.Stack(16, tabs, form)), server);
    }

    /// <summary>The narrow column that every screen before the app itself uses.</summary>
    internal static ScrollViewer Centred(params UIElement[] children)
    {
        var column = Ui.Stack(16, children);
        column.VerticalAlignment = VerticalAlignment.Center;
        return Ui.Page(column, 480);
    }

    /// <summary>The fields of a form, its error line and its one filled button.</summary>
    private static StackPanel Form(string action, Func<Task> submit, params UIElement[] fields)
    {
        var error = Ui.ErrorBar();
        var button = Ui.Button(action, async () =>
        {
            error.Fail(null);
            try { await submit(); }
            catch (Core.Api.ApiException e) { error.Fail(e.Message); }
        }, primary: true);
        button.HorizontalAlignment = HorizontalAlignment.Stretch;
        return Ui.Stack(12, [.. fields, error, button]);
    }

    private static TextBox EmailBox() => new() { Header = L("Email"), InputScope = new InputScope { Names = { new InputScopeName(InputScopeNameValue.EmailSmtpAddress) } } };

    private static readonly string[] Languages = ["de", "fr", "it", "en"];
    private static ComboBox LanguageBox() => new() { Header = L("Document language"), ItemsSource = new[] { "Deutsch", "Français", "Italiano", "English" }, SelectedIndex = 0, HorizontalAlignment = HorizontalAlignment.Stretch };
    private static string LanguageOf(ComboBox box) => Languages[Math.Max(0, box.SelectedIndex)];

    private static UIElement SignInForm()
    {
        var email = EmailBox();
        var password = new PasswordBox { Header = L("Password") };
        return Form(L("Sign in"), () => AppState.Current.SignInAsync(email.Text.Trim(), password.Password), email, password);
    }

    private static UIElement SignUpForm()
    {
        var name = new TextBox { Header = L("Your name") };
        var email = EmailBox();
        var password = new PasswordBox { Header = L("Password (at least 10 characters)") };
        var company = new TextBox { Header = L("Company name") };
        var language = LanguageBox();
        var demo = new CheckBox { Content = L("Start with demo data"), IsChecked = true };
        return Form(L("Create account"), () => AppState.Current.SignUpAsync(name.Text, email.Text.Trim(), password.Password, company.Text, LanguageOf(language), demo.IsChecked == true),
            name, email, password, company, language, demo);
    }
}

/// <summary>Works without a server: SQLite files on this device, no account, no internet.</summary>
public sealed partial class WelcomeView
{
    private static UIElement DeviceForm()
    {
        var note = Ui.Muted(L("Everything stays on this device: no account and no internet needed. Batzi, the assistant, needs a connection and is off here."));
        if (AppState.Current.HasDeviceData) return Form(L("Continue on this device"), () => AppState.Current.ContinueOnDeviceAsync(), note);
        var name = new TextBox { Header = L("Your name") };
        var company = new TextBox { Header = L("Company name") };
        var language = LanguageBox();
        var demo = new CheckBox { Content = L("Start with demo data"), IsChecked = true };
        return Form(L("Start on this device"), async () =>
        {
            if (string.IsNullOrWhiteSpace(name.Text) || string.IsNullOrWhiteSpace(company.Text)) return;
            await AppState.Current.StartOnDeviceAsync(name.Text.Trim(), company.Text.Trim(), LanguageOf(language), demo.IsChecked == true);
        }, note, name, company, language, demo);
    }
}

public sealed class CompanyView : UserControl
{
    public CompanyView()
    {
        var state = AppState.Current;
        var companies = state.Prefs.Companies ?? [];
        var coin = Ui.Coin(96);
        coin.HorizontalAlignment = HorizontalAlignment.Center;
        var title = Ui.H1(L("Which company today?"));
        title.TextAlignment = TextAlignment.Center;
        var signOut = new HyperlinkButton { Content = L("Sign out"), HorizontalAlignment = HorizontalAlignment.Center };
        signOut.Click += (_, _) => state.SignOut();
        Content = WelcomeView.Centred(coin, title, companies.Count == 0
            ? Ui.Card(Ui.Muted(L("You are not part of any company yet.")))
            : Ui.Rows(companies.Select(c => Ui.LinkRow(null, c.Name, null, async () => await state.ChooseAsync(c)))), signOut);
    }
}
