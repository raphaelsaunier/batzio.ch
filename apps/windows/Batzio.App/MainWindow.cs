using Batzio.App.Views;
using Microsoft.UI.Composition.SystemBackdrops;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.ApplicationModel.DataTransfer;

namespace Batzio.App;

/// <summary>The one window: Mica, the title bar, whatever <see cref="AppState"/> shows and toasts on top. Files dropped anywhere go to the inbox.</summary>
public sealed class MainWindow : Window
{
    // Transparent rather than empty: files can only be dropped on something that is painted.
    private readonly Grid _root = new() { AllowDrop = true, Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
    private readonly TitleBar _title = new() { Title = "Batzio", IconSource = new ImageIconSource { ImageSource = Ui.CoinSource(18) } };
    private readonly ContentControl _host = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Stretch };
    private readonly StackPanel _toasts = new() { Spacing = 8, Margin = new Thickness(16), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, MaxWidth = 520 };

    public MainWindow()
    {
        Title = "Batzio";
        if (MicaController.IsSupported()) SystemBackdrop = new MicaBackdrop();
        else { _root.ClearValue(Panel.BackgroundProperty); _root.Style = Ui.StyleOf("BzWindowStyle"); }
        _root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        _root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        _root.Children.Add(_title);
        Grid.SetRow(_host, 1);
        _root.Children.Add(_host);
        Grid.SetRow(_toasts, 1);
        _root.Children.Add(_toasts);
        _root.DragOver += (_, e) =>
        {
            e.AcceptedOperation = DataPackageOperation.Copy;
            e.DragUIOverride.Caption = Localization.L("Drop it — Batzi takes care of it");
        };
        _root.Drop += async (_, e) =>
        {
            if (!e.DataView.Contains(StandardDataFormats.StorageItems)) return;
            await AppState.Current.DropAsync(await Files.ReadAsync(await e.DataView.GetStorageItemsAsync()));
        };
        Content = _root;

        ExtendsContentIntoTitleBar = true;
        SetTitleBar(_title);
        AppWindow.TitleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        AppWindow.SetIcon("Assets/Square44x44Logo.targetsize-24_altform-unplated.png");
        // Minimise, maximise and close belong to Windows and do not follow the page's theme by themselves.
        _root.ActualThemeChanged += (_, _) => MatchCaptionButtons();

        AppState.Current.Changed += Render;
        AppState.Current.Toasted += ShowToast;
        Render();
        MatchCaptionButtons();
    }

    private void MatchCaptionButtons() =>
        AppWindow.TitleBar.PreferredTheme = _root.ActualTheme == ElementTheme.Dark ? TitleBarTheme.Dark : TitleBarTheme.Light;

    /// <summary>Signed out, picking a company, loading, or the app itself.</summary>
    private void Render()
    {
        var state = AppState.Current;
        _root.RequestedTheme = state.Prefs.Appearance switch { "light" => ElementTheme.Light, "dark" => ElementTheme.Dark, _ => ElementTheme.Default };
        ShowBack(state.Phase == AppState.PhaseKind.Ready && state.Stack.Count > 1);
        _host.Content = state.Phase switch
        {
            AppState.PhaseKind.SignedOut => _host.Content as WelcomeView ?? new WelcomeView(),
            AppState.PhaseKind.ChoosingCompany => new CompanyView(),
            AppState.PhaseKind.Ready => _host.Content as ShellView ?? new ShellView(),
            AppState.PhaseKind.Failed => Ui.Error(state.Failure ?? "", async () => await state.StartAsync()),
            _ => Ui.Loading(),
        };
        if (state.Phase == AppState.PhaseKind.Ready && _host.Content is ShellView shell) shell.Refresh();
    }

    /// <summary>Our own back button: the title bar's says “Back” in every language.</summary>
    private void ShowBack(bool visible)
    {
        if (visible == (_title.LeftHeader is not null)) return;
        if (visible)
        {
            var back = Ui.IconButton("\uE72B", Localization.L("Back"), 14);
            back.Click += (_, _) => AppState.Current.Pop();
            _title.LeftHeader = back;
        }
        else _title.LeftHeader = null;
        // Once laid out, the button must not count as a place to drag the window by.
        DispatcherQueue.TryEnqueue(() => _title.RecomputeDragRegions());
    }

    private void ShowToast(string text, string tone)
    {
        var bar = new InfoBar
        {
            Message = text,
            IsOpen = true,
            Severity = tone switch { "danger" => InfoBarSeverity.Error, "info" => InfoBarSeverity.Informational, _ => InfoBarSeverity.Success },
        };
        var toast = new Border { Child = bar, Style = Ui.StyleOf("BzToastStyle") };
        _toasts.Children.Add(toast);
        bar.Closed += (_, _) => _toasts.Children.Remove(toast);
        var timer = DispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromSeconds(4);
        timer.IsRepeating = false;
        timer.Tick += (_, _) => _toasts.Children.Remove(toast);
        timer.Start();
    }
}
