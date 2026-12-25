import BatzioKit
import SwiftUI

struct WelcomeView: View {
    enum Tab: Hashable { case signIn, signUp, device }

    @Environment(AppModel.self) private var app
    @State private var tab: Tab = .signIn

    var body: some View {
        Form {
            Section {
                VStack(spacing: 10) {
                    CoinView(size: 150)
                    CoinTagline()
                    Text(L("For people who would rather spend their time on something other than accounting. Drop a receipt, say what happened, Batzi does the books."))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            Section { ExperimentNotice() }
            Section {
                Picker("", selection: $tab) {
                    Text(L("Sign in")).tag(Tab.signIn)
                    Text(L("Create account")).tag(Tab.signUp)
                    Text(L("On this device")).tag(Tab.device)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            switch tab {
            case .signIn: SignInForm()
            case .signUp: SignUpForm()
            case .device: DeviceForm()
            }
            if tab != .device { ServerField() }
        }
        .formStyle(.grouped)
        #if os(iOS)
        .listSectionSpacing(.compact)
        #endif
        .readableWidth(460)
    }
}

/// The button of a sign-in form with what went wrong above it.
private struct SubmitSection: View {
    let title: String
    let error: String?
    let busy: Bool
    let ready: Bool
    let action: () -> Void

    var body: some View {
        if let error {
            Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Color.bzDestructive) }
        }
        MainButtonSection(title: title, busy: busy, action: action).disabled(!ready)
    }
}

private struct SignInForm: View {
    @Environment(AppModel.self) private var app
    @State private var email = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Section {
            TextField(L("Email"), text: $email)
                .textContentType(.username)
                .emailKeyboard()
            SecureField(L("Password"), text: $password)
                .textContentType(.password)
                .onSubmit(submit)
        }
        SubmitSection(title: L("Sign in"), error: error, busy: busy, ready: !email.isEmpty && !password.isEmpty, action: submit)
    }

    private func submit() {
        Task {
            busy = true
            defer { busy = false }
            do { try await app.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password) } catch { self.error = error.localizedDescription }
        }
    }
}

private struct SignUpForm: View {
    @Environment(AppModel.self) private var app
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var company = ""
    @State private var language = I18n.locale == "en" ? "de" : I18n.locale
    @State private var demo = true
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Section {
            TextField(L("Your name"), text: $name).textContentType(.name)
            TextField(L("Email"), text: $email).textContentType(.emailAddress).emailKeyboard()
            SecureField(L("Password (at least 10 characters)"), text: $password).textContentType(.newPassword)
        }
        CompanySection(company: $company, language: $language, demo: $demo)
        SubmitSection(title: L("Create account"), error: error, busy: busy, ready: !name.isEmpty && !email.isEmpty && password.count >= 10 && !company.isEmpty) {
            Task {
                busy = true
                defer { busy = false }
                do { try await app.signUp(name: name, email: email, password: password, company: company, language: language, demo: demo) } catch { self.error = error.localizedDescription }
            }
        }
    }
}

private struct CompanySection: View {
    /// Asked here when there is no account to ask for it.
    var name: Binding<String>?
    @Binding var company: String
    @Binding var language: String
    @Binding var demo: Bool

    var body: some View {
        Section {
            if let name { TextField(L("Your name"), text: name).textContentType(.name) }
            TextField(L("Company name"), text: $company).textContentType(.organizationName)
            Picker(L("Document language"), selection: $language) {
                Text("Deutsch").tag("de")
                Text("Français").tag("fr")
                Text("Italiano").tag("it")
                Text("English").tag("en")
            }
            Toggle(L("Start with demo data"), isOn: $demo)
        }
    }
}

/// Batzio is an experiment, not a product to trust with real books.
private struct ExperimentNotice: View {
    var body: some View {
        Label {
            Text("\(Text(L("Batzio is a vibe-coding experiment.")).bold()) \(L("Don’t use it for real data — and please don’t sue us."))")
        } icon: {
            Image(systemName: "flask").foregroundStyle(Color.bzWarning)
        }
        .font(.subheadline)
        .listRowBackground(Color.bzWarningSoft)
    }
}

/// Works without a server: SQLite files on this device, no account, no internet.
private struct DeviceForm: View {
    @Environment(AppModel.self) private var app
    @State private var name = ""
    @State private var company = ""
    @State private var language = I18n.locale == "en" ? "de" : I18n.locale
    @State private var demo = true
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Section {
            Label(L("Everything stays on this device: no account and no internet needed. Batzi, the assistant, needs a connection and is off here."), systemImage: "internaldrive")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        if app.hasDeviceData {
            SubmitSection(title: L("Continue on this device"), error: error, busy: busy, ready: true) {
                run { try await app.continueOnDevice() }
            }
        } else {
            CompanySection(name: $name, company: $company, language: $language, demo: $demo)
            SubmitSection(title: L("Start on this device"), error: error, busy: busy, ready: !name.trimmingCharacters(in: .whitespaces).isEmpty && !company.trimmingCharacters(in: .whitespaces).isEmpty) {
                run { try await app.startOnDevice(name: name, company: company, language: language, demo: demo) }
            }
        }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        Task {
            busy = true
            defer { busy = false }
            do { try await work() } catch { self.error = error.localizedDescription }
        }
    }
}

private struct ServerField: View {
    @Environment(AppModel.self) private var app
    @State private var editing = false
    @State private var value = ""

    var body: some View {
        Section {
            if editing {
                HStack {
                    TextField(L("Server address"), text: $value).plainInput()
                    Button(L("Save")) {
                        app.prefs.serverURL = value.trimmingCharacters(in: .whitespacesAndNewlines)
                        editing = false
                    }
                    .buttonStyle(.tinted)
                }
            } else {
                Button {
                    value = app.prefs.serverURL
                    editing = true
                } label: {
                    LabeledContent(L("Server"), value: app.prefs.serverURL).contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct CompanyPickerView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Form {
            Section {
                VStack(spacing: 8) {
                    CoinView(size: 90, autoplay: false)
                    Text(L("Which company today?")).font(.title.bold()).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            Section {
                ForEach(app.prefs.companies) { c in
                    RowButton { Task { await app.choose(c) } } content: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(c.name)
                            Text(c.slug).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
                if app.prefs.companies.isEmpty {
                    Text(L("You are not part of any company yet.")).foregroundStyle(.secondary)
                }
            }
            Section { Button(L("Sign out")) { Task { await app.signOut() } } }
        }
        .formStyle(.grouped)
        .readableWidth(460)
    }
}
