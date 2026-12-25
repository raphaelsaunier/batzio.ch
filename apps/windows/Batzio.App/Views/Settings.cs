using System.Runtime.InteropServices.WindowsRuntime;
using System.Text.Json.Nodes;
using Batzio.Core;
using Batzio.Core.Format;
using Batzio.Core.Models;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Data.Pdf;
using Windows.Storage.Streams;
using static Batzio.App.Localization;

namespace Batzio.App.Views;

public sealed class SettingsView : UserControl
{
    public SettingsView()
    {
        var state = AppState.Current;
        Content = Ui.Load(() => state.Api.GetAsync<SettingsScreen>("/app/settings"), (s, _) =>
        {
            var page = Ui.Stack(24, Ui.Header(L("Settings")), Ui.Group(L("You"), You()), Ui.Group(L("Batzi & inbox"), BatziAndInbox(s)));

            static Button Link(string icon, string title, Route route) => Ui.LinkRow(icon, title, null, () => AppState.Current.Push(route));
            var company = new List<UIElement>
            {
                Link("\uE821", L("Company profile"), new Route.SettingsPage("company")),
                Link("Percent", L("Accounting"), new Route.SettingsPage("accounting")),
                Link("StickyNote", L("Document texts"), new Route.SettingsPage("texts")),
                Link("Rows3", L("Number formats"), new Route.SettingsPage("numbering")),
            };
            // On this device there is nobody to invite and nothing to connect to.
            if (!state.IsOnDevice)
            {
                if (state.Bootstrap?.Can("users") == true) company.Add(Link("Users", L("Users & roles"), new Route.SettingsPage("team")));
                company.Add(Link("KeyRound", L("API & MCP"), new Route.SettingsPage("api")));
            }
            page.Children.Add(Ui.Group(L("Company"), Ui.Rows(company)));

            var master = (state.Bootstrap?.Resources ?? []).Where(r => r.Nav?.Group == "settings").OrderBy(r => r.Nav?.Order ?? 0)
                .Select(r => (UIElement)Link(r.Icon, r.LabelPlural, new Route.List(r.Name))).ToList();
            if (state.Bootstrap?.Resource("audit_log") is not null) master.Add(Link("\uE81C", L("Audit log"), new Route.List("audit_log")));
            if (master.Count > 0) page.Children.Add(Ui.Group(L("Master data"), Ui.Rows(master)));
            page.Children.Add(Ui.Caption(state.IsOnDevice ? $"{L("On this device")}: {state.DeviceFolder}" : $"{L("Server")}: {state.Prefs.ServerUrl}"));
            return Ui.Page(page, 1000);
        });
    }

    /// <summary>A drop-down whose options carry a code.</summary>
    private static ComboBox Choices(string name, string current, params (string Code, string Label)[] options)
    {
        var box = new ComboBox { MinWidth = 200 };
        AutomationProperties.SetName(box, name);
        foreach (var (code, label) in options) box.Items.Add(new ComboBoxItem { Content = label, Tag = code });
        box.SelectedIndex = Array.FindIndex(options, o => o.Code == current);
        return box;
    }

    private static string? Chosen(ComboBox box) => (box.SelectedItem as ComboBoxItem)?.Tag as string;

    private static Border You()
    {
        var state = AppState.Current;
        var language = Choices(L("Language"), state.Prefs.Locale ?? "", ("", L("Same as device")), ("en", "English"), ("de", "Deutsch"), ("fr", "Français"), ("it", "Italiano"));
        language.SelectionChanged += async (_, _) => await state.SetLocaleAsync(Chosen(language) is { Length: > 0 } l ? l : null);
        var appearance = Choices(L("Appearance"), state.Prefs.Appearance, ("system", L("System")), ("light", L("Light")), ("dark", L("Dark")));
        appearance.SelectionChanged += (_, _) =>
        {
            if (Chosen(appearance) is not { } mode) return;
            state.Update(p => p with { Appearance = mode });
            state.Refresh();
        };
        var rows = new List<UIElement>
        {
            Ui.Setting("UserRoundPen", state.Prefs.User?.Name ?? "", state.Prefs.User?.Email, Ui.Button(L("Sign out"), () => state.SignOut())),
            Ui.Setting("Languages", L("Language"), null, language),
            Ui.Setting("\uE771", L("Appearance"), null, appearance),
        };
        if (state.Prefs.Companies is { Count: > 1 } companies)
        {
            var picker = Choices(L("Company"), state.TenantSlug, [.. companies.Select(c => (c.Slug, c.Name))]);
            picker.SelectionChanged += async (_, _) => { if (companies.FirstOrDefault(c => c.Slug == Chosen(picker)) is { } next) await state.ChooseAsync(next); };
            rows.Add(Ui.Setting("\uE821", L("Company"), null, picker));
        }
        if (state.IsOnDevice)
        {
            Button? delete = null;
            delete = Ui.Button(L("Delete everything"), async () =>
            {
                var dialog = Ui.Dialog(delete!.XamlRoot, L("Delete everything on this device…"), L("This deletes every company, document and file stored on this device. It cannot be undone."), L("Delete everything"));
                dialog.DefaultButton = ContentDialogButton.Close;
                if (await dialog.ShowAsync() == ContentDialogResult.Primary) state.DeleteEverythingOnDevice();
            }, style: "BzDangerButtonStyle");
            rows.Add(Ui.Setting("Trash2", L("Delete everything on this device…"), null, delete));
        }
        return Ui.Rows(rows);
    }

    private static StackPanel BatziAndInbox(SettingsScreen s)
    {
        var state = AppState.Current;
        var rows = new List<UIElement>
        {
            Ui.Setting("Bot", "Batzi", s.Agent ? L("Ready") : state.IsOnDevice ? L("Needs an internet connection") : L("Needs an Anthropic API key on the server")),
        };
        if (s.Inbox is { } address)
        {
            var renew = s.CanWrite ? Ui.Button(L("Get a new address"), async () =>
            {
                await state.Api.SendAsync<JsonNode>("POST", "/app/inbox-address");
                state.Toast(L("New address ready. The old one no longer works."));
                await state.ReloadAsync();
            }) : null;
            rows.Add(Ui.Setting("Inbox", L("Inbox"), address, renew));
        }
        return Ui.Stack(8, Ui.Caption(L("Everything here can also be set up by talking to Batzi or dropping a file.")), Ui.Rows(rows));
    }

    public static UIElement Page(string page) => page switch
    {
        "company" or "accounting" or "texts" => FormPage(page),
        "numbering" => NumberingPage(),
        "team" => TeamPage(),
        _ => ApiKeysPage(),
    };

    private static UIElement FormPage(string group)
    {
        var state = AppState.Current;
        return Ui.Load(() => state.Api.GetAsync<SettingsScreen>("/app/settings"), (s, _) =>
        {
            var form = group switch { "company" => s.Forms.Company, "accounting" => s.Forms.Accounting, _ => s.Forms.Texts };
            var values = (JsonObject)form.Values.DeepClone();
            var title = group switch { "company" => L("Company profile"), "accounting" => L("Accounting"), _ => L("Document texts") };
            var commands = new List<UIElement>();
            if (group == "company" && s.CanWrite)
            {
                commands.Add(Ui.Command(L("Upload logo…"), "Upload", async () =>
                {
                    var files = await Files.PickAsync(false, ".png", ".jpg", ".jpeg");
                    if (files.Count == 0) return;
                    var stored = await state.Api.UploadAsync<JsonNode>("/files/upload", files, "file", new Dictionary<string, string> { ["description"] = "Logo" });
                    if (stored["id"].Int() is { } id)
                    {
                        await state.Api.SendAsync<MessageResult>("PATCH", "/app/settings/company", Json.Obj(("logo_file_id", id)));
                        state.Toast(L("Logo saved. It is printed on your documents."));
                    }
                }));
            }
            if (s.CanWrite) commands.Add(Ui.Button(L("Save"), async () =>
            {
                var r = await state.Api.SendAsync<MessageResult>("PATCH", $"/app/settings/{group}", values);
                state.Toast(r.Message);
                await state.ReloadAsync();
                state.Pop();
            }, primary: true));
            var page = Ui.Stack(24, Ui.Header(title, null, [.. commands]));
            foreach (var (section, fields) in FieldText.Sections(form.Fields))
                page.Children.Add(Ui.Group(section, Ui.Card(FieldEditor.Form(fields, f => values[f.Name], (f, v) => values[f.Name] = v?.DeepClone()))));
            return Ui.Page(page, 1000);
        });
    }

    private static UIElement NumberingPage()
    {
        var state = AppState.Current;
        return Ui.Load(() => state.Api.GetAsync<SettingsScreen>("/app/settings"), (s, refresh) =>
        {
            var rows = s.Numbering.Select(f =>
            {
                var format = new TextBox { Text = f.Format, Width = 200, IsEnabled = s.CanWrite };
                AutomationProperties.SetName(format, $"{f.Label}: {L("Format")}");
                var next = new NumberBox { Value = f.NextValue, Minimum = 1, Width = 100, IsEnabled = s.CanWrite };
                AutomationProperties.SetName(next, $"{f.Label}: {L("Next number: {nr}", ("nr", f.Preview))}");
                var save = Ui.Button(L("Save"), async () =>
                {
                    var r = await state.Api.SendAsync<MessageResult>("PATCH", $"/app/numbering/{f.Key}", Json.Obj(("format", format.Text), ("next_value", (int)next.Value)));
                    state.Toast(r.Message);
                    await refresh();
                });
                save.IsEnabled = s.CanWrite;
                return Ui.Setting(null, f.Label, L("Next number: {nr}", ("nr", f.Preview)), Ui.Flow([format, next, save]));
            });
            return Ui.Page(Ui.Stack(16, Ui.Header(L("Number formats"), Ui.Muted(L("Use {YYYY}, {YY}, {MM} and #### for the counter."))), Ui.Rows(rows)), 1000);
        });
    }

    private static readonly string[] Roles = ["owner", "admin", "accountant", "member", "viewer"];
    private static string RoleLabel(string role) => role switch
    {
        "owner" => L("Owner"),
        "admin" => L("Administrator"),
        "accountant" => L("Accountant"),
        "member" => L("Member"),
        _ => L("Viewer"),
    };

    private static ComboBox RolePicker(string name, string current) => Choices(name, current, [.. Roles.Select(r => (r, RoleLabel(r)))]);

    private static UIElement TeamPage()
    {
        var state = AppState.Current;
        return Ui.Load(() => state.Api.GetAsync<TeamScreen>("/app/team"), (team, refresh) =>
        {
            var members = team.Members.Select(m =>
            {
                var mine = m.UserId == team.Me;
                var role = RolePicker($"{L("Role")}: {m.Name}", m.Role);
                role.IsEnabled = team.CanWrite && !mine;
                role.SelectionChanged += async (_, _) =>
                {
                    try
                    {
                        await state.Api.SendAsync<JsonNode>("PATCH", $"/app/team/{m.UserId}", Json.Obj(("role", Chosen(role))));
                        state.Toast(L("Role updated."));
                    }
                    catch (Core.Api.ApiException e) { state.Report(e); }
                };
                var controls = new List<UIElement> { role };
                if (team.CanWrite && !mine) controls.Add(Ui.Button(L("Remove"), async () =>
                {
                    await state.Api.SendAsync<JsonNode>("DELETE", $"/app/team/{m.UserId}");
                    state.Toast(L("Member removed."));
                    await refresh();
                }));
                return Ui.Setting("UserRoundPen", m.Name, m.Email, Ui.Flow(controls));
            });
            var page = Ui.Stack(24, Ui.Header(L("Users & roles")), Ui.Group(L("Members"), Ui.Rows(members)));
            if (team.Invitations.Count > 0) page.Children.Add(Ui.Group(L("Invitations"), Ui.Rows(team.Invitations.Select(i => Ui.Setting("Mail", i.Email, RoleLabel(i.Role))))));
            if (team.CanWrite)
            {
                var email = new TextBox { Header = L("Email"), Width = 280 };
                var role = RolePicker(L("Role"), "member");
                role.Header = L("Role");
                var result = Ui.Stack(8);
                var invite = Ui.Button(L("Invite"), async () =>
                {
                    var r = await state.Api.SendAsync<InviteResult>("POST", "/app/team", Json.Obj(("email", email.Text), ("role", Chosen(role))));
                    state.Toast(r.Message);
                    result.Children.Clear();
                    if (r.Link is { } link) result.Children.Add(new TextBox { Header = L("Share this link with your colleague"), Text = link, IsReadOnly = true });
                }, primary: true);
                page.Children.Add(Ui.Group(L("Invite"), Ui.Card(Ui.Stack(16, Ui.Flow([email, role], 12), invite, result))));
            }
            return Ui.Page(page, 1000);
        });
    }

    private static UIElement ApiKeysPage()
    {
        var state = AppState.Current;
        return Ui.Load(() => state.Api.GetAsync<List<ApiKeyInfo>>("/app/api-keys"), (keys, refresh) =>
        {
            var address = Ui.Body($"MCP: {state.Prefs.ServerUrl}/api/mcp");
            address.IsTextSelectionEnabled = true;
            var rows = new List<UIElement> { Ui.PlainRow(address) };
            rows.AddRange(keys.Select(k => Ui.Setting("KeyRound", k.Name, $"{k.Prefix}… · {k.Scope} · {k.UserName}", k.RevokedAt is not null ? (FrameworkElement)Ui.Badge(L("Revoked"), "muted") : Ui.Button(L("Revoke"), async () =>
            {
                await state.Api.SendAsync<JsonNode>("DELETE", $"/app/api-keys/{k.Id}");
                state.Toast(L("API key revoked."));
                await refresh();
            }))));

            var name = new TextBox { Header = L("Name"), Width = 360, HorizontalAlignment = HorizontalAlignment.Left };
            var write = new ToggleSwitch { Header = L("Allow changes (not just reading)"), OnContent = L("Yes"), OffContent = L("No") };
            var created = Ui.Stack(8);
            var create = Ui.Button(L("Create"), async () =>
            {
                var r = await state.Api.SendAsync<CreatedApiKey>("POST", "/app/api-keys", Json.Obj(("name", name.Text), ("scope", write.IsOn ? "write" : "read"), ("role", state.Bootstrap?.Role ?? "viewer")));
                created.Children.Clear();
                created.Children.Add(Ui.Message(L("API key created. Copy it now — it will not be shown again."), InfoBarSeverity.Warning));
                var key = new TextBox { Text = r.Key, IsReadOnly = true };
                AutomationProperties.SetName(key, L("New API key"));
                created.Children.Add(key);
            }, primary: true);
            return Ui.Page(Ui.Stack(24,
                Ui.Header(L("API & MCP"), Ui.Muted(L("Connect scripts, other software and AI assistants (MCP) with an API key."))),
                Ui.Rows(rows),
                Ui.Group(L("New API key"), Ui.Card(Ui.Stack(16, name, write, create, created)))), 1000);
        });
    }
}

/// <summary>Shows an attachment: PDFs render in place, anything else opens in its app.</summary>
public sealed class FileView : UserControl
{
    public FileView(int id, string? name)
    {
        var state = AppState.Current;
        Content = Ui.Load(() => state.Api.DownloadAsync($"/files/{id}/download", new Dictionary<string, string?> { ["inline"] = "1" }), (d, reload) =>
        {
            var pages = Ui.Stack(12);
            var page = Ui.Stack(16, Ui.Header(name ?? d.FileName, Ui.Muted(Fmt.Bytes(d.Bytes.Length)), Ui.Command(L("Open"), "\uE8A7", () => Files.OpenAsync(d))), pages);
            if (d.MimeType.StartsWith("application/pdf", StringComparison.Ordinal)) _ = RenderAsync(d.Bytes, pages); else _ = Files.OpenAsync(d);
            return Ui.Page(page, 1000);
        });
    }

    private static async Task RenderAsync(byte[] bytes, StackPanel pages)
    {
        using var stream = new InMemoryRandomAccessStream();
        await stream.WriteAsync(bytes.AsBuffer());
        stream.Seek(0);
        var pdf = await PdfDocument.LoadFromStreamAsync(stream);
        for (uint i = 0; i < pdf.PageCount; i++)
        {
            using var page = pdf.GetPage(i);
            using var image = new InMemoryRandomAccessStream();
            await page.RenderToStreamAsync(image, new PdfPageRenderOptions { DestinationWidth = (uint)(page.Size.Width * 2) });
            var bitmap = new BitmapImage();
            await bitmap.SetSourceAsync(image);
            var sheet = Ui.Card(new Image { Source = bitmap, MaxWidth = 900 });
            sheet.Padding = new Thickness(0);
            sheet.HorizontalAlignment = HorizontalAlignment.Center;
            pages.Children.Add(sheet);
        }
    }
}
