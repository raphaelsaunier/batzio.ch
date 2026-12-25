import BatzioKit
import Security
import SwiftUI
#if os(macOS)
import AppKit
#endif

/// Session, company, navigation and the bits every screen shares.
@Observable @MainActor
final class AppModel {
    enum Phase: Equatable {
        case signedOut
        case choosingCompany
        case loading
        case ready
        case failed(String)
    }

    struct Toast: Identifiable, Equatable {
        let id = UUID()
        let text: String
        var tone: Tone = .success
    }

    var prefs = Preferences.load() {
        didSet {
            prefs.save()
            I18n.locale = locale
        }
    }

    private(set) var token: String? = Keychain.get("token")
    var phase: Phase = .signedOut
    var bootstrap: Bootstrap?
    var navigation = Navigation()
    var showBatzi = false
    /// The downloaded file in the preview sheet.
    var previewing: LocalFile?
    /// Set by ⌘K until the "Tell Batzio" field on screen takes the cursor.
    var wantsTell = false
    var toasts: [Toast] = []
    /// Bumped after changes so open screens reload.
    var revision = 0
    let batzi = BatziModel()

    var locale: String { prefs.locale ?? I18n.preferred() }
    var isAccountant: Bool { prefs.mode == "accountant" }
    var tenantSlug: String { prefs.tenant ?? "" }

    var colorScheme: ColorScheme? {
        switch prefs.appearance {
        case "light": .light
        case "dark": .dark
        default: nil
        }
    }

    var api: APIClient {
        if prefs.isOnDevice {
            let transport: any HTTPTransport = (try? localEngine()) ?? UnavailableEngine()
            return APIClient(baseURL: LocalEngine.origin, token: token, tenant: prefs.tenant, locale: locale, mode: prefs.mode, transport: transport)
        }
        return APIClient(baseURL: URL(string: prefs.serverURL) ?? URL(string: Preferences.defaultServer)!, token: token, tenant: prefs.tenant, locale: locale, mode: prefs.mode)
    }

    init() {
        #if DEBUG
        applyDebugArguments()
        #endif
        I18n.locale = locale
        batzi.app = self
        if token != nil {
            phase = prefs.tenant == nil ? .choosingCompany : .loading
            Task { await start() }
        }
    }

    #if DEBUG
    /// Launch arguments for automated screenshots and UI checks, e.g.
    /// `-batzioToken <session> -batzioTenant acme -batzioLocale de -batzioOpen invoices`.
    /// On macOS, `-batzioSnapshot <name.png>` writes the window to the app's
    /// temporary folder (it is sandboxed) and quits.
    private var debugOpen: String?
    private var debugSnapshot: String?

    private func applyDebugArguments() {
        let d = UserDefaults.standard
        if let server = d.string(forKey: "batzioServer") { prefs.serverURL = server }
        if let t = d.string(forKey: "batzioToken") {
            token = t
            Keychain.set(t, for: "token")
        }
        if let slug = d.string(forKey: "batzioTenant") { prefs.tenant = slug }
        if let l = d.string(forKey: "batzioLocale") { prefs.locale = l }
        if let m = d.string(forKey: "batzioMode") { prefs.mode = m }
        debugOpen = d.string(forKey: "batzioOpen")
        debugSnapshot = d.string(forKey: "batzioSnapshot")
    }

    private func openDebugTarget() {
        guard let target = debugOpen else { return }
        debugOpen = nil
        let parts = target.split(separator: ":").map(String.init)
        switch parts.first {
        case "today": go(.today)
        case "batzi": openBatzi()
        case "menu": push(.menu)
        case "reports": parts.count > 1 ? push(.report(parts[1])) : go(.reports(nil))
        case "settings": go(.settings(nil))
        case "record" where parts.count == 3: push(.record(parts[1], Int(parts[2]) ?? 0))
        case "new" where parts.count == 2: push(.create(parts[1], prefill: nil))
        case let name?: go(.resource(name, id: nil, create: false))
        default: break
        }
        #if os(macOS)
        if let name = debugSnapshot {
            debugSnapshot = nil
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(5))
                Self.snapshotWindow(to: name)
                NSApp.terminate(nil)
            }
        }
        #endif
    }

    #if os(macOS)
    /// The main window as the window server shows it (an app may capture its
    /// own windows without screen-recording permission).
    private static func snapshotWindow(to name: String) {
        guard let window = NSApp.windows.first(where: { $0.isVisible && !($0 is NSPanel) }),
              let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { return }
        typealias CreateImage = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
        let create = unsafeBitCast(symbol, to: CreateImage.self)
        // Including window · bounds ignore framing | best resolution.
        guard let image = create(.null, 1 << 3, UInt32(window.windowNumber), (1 << 0) | (1 << 3))?.takeRetainedValue() else { return }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(URL(fileURLWithPath: name).lastPathComponent)
        try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: file)
    }
    #endif
    #endif

    // MARK: Session

    func start() async {
        guard token != nil else { phase = .signedOut; return }
        do {
            let account: AccountInfo = try await api.get("/auth/me")
            prefs.user = account.user
            prefs.companies = account.companies
            if prefs.tenant == nil || !account.companies.contains(where: { $0.slug == prefs.tenant }) {
                if account.companies.count == 1 {
                    prefs.tenant = account.companies[0].slug
                } else {
                    phase = .choosingCompany
                    return
                }
            }
            await reload()
        } catch let error as APIError where error.isUnauthorized {
            // On this device the session simply expired: open a new one.
            if prefs.isOnDevice, (try? await signInOnDevice()) != nil { return }
            await signOut()
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    func signedIn(_ result: AuthResult) async {
        token = result.token
        Keychain.set(result.token, for: "token")
        prefs.user = result.user
        prefs.companies = result.companies
        if prefs.locale == nil, let l = result.user.locale, I18n.supported.contains(l) { prefs.locale = l }
        prefs.tenant = result.companies.count == 1 ? result.companies[0].slug : nil
        if prefs.tenant == nil { phase = .choosingCompany } else { phase = .loading; await reload() }
    }

    func signIn(email: String, password: String) async throws {
        let result: AuthResult = try await api.send("POST", "/auth/login", body: ["email": email, "password": password])
        await signedIn(result)
    }

    func signUp(name: String, email: String, password: String, company: String, language: String, demo: Bool) async throws {
        let body: [String: JSONValue] = ["name": .string(name), "email": .string(email), "password": .string(password), "company": .string(company), "language": .string(language), "demo": .bool(demo)]
        let result: AuthResult = try await api.send("POST", "/auth/signup", body: body)
        await signedIn(result)
    }

    func signOut() async {
        if token != nil { let _: JSONValue? = try? await api.send("POST", "/auth/logout") }
        // The books stay on the device; “Continue on this device” opens them again.
        if prefs.isOnDevice { prefs.serverURL = Preferences.defaultServer }
        token = nil
        Keychain.set(nil, for: "token")
        prefs.tenant = nil
        prefs.user = nil
        prefs.companies = []
        bootstrap = nil
        navigation = Navigation(compact: navigation.compact)
        batzi.reset()
        phase = .signedOut
    }

    // MARK: On this device

    @ObservationIgnored private var engine: LocalEngine?

    /// The on-device account. Its password only unlocks the local session and never leaves the keychain.
    private static let deviceEmail = "you@this-device.local"

    var hasDeviceData: Bool {
        guard Keychain.get("device-password") != nil, let directory = try? LocalEngine.defaultDirectory() else { return false }
        return FileManager.default.fileExists(atPath: directory.appendingPathComponent("control.sqlite").path)
    }

    var deviceFolder: URL? { try? LocalEngine.defaultDirectory() }

    private func localEngine() throws -> LocalEngine {
        if let engine { return engine }
        guard let url = Bundle.main.url(forResource: "batzio-local", withExtension: "js") else { throw UnavailableEngine.error }
        let created = try LocalEngine(directory: LocalEngine.defaultDirectory(), script: String(contentsOf: url, encoding: .utf8))
        engine = created
        return created
    }

    func startOnDevice(name: String, company: String, language: String, demo: Bool) async throws {
        prefs.serverURL = LocalEngine.origin.absoluteString
        let password = Keychain.get("device-password") ?? Self.newDevicePassword()
        Keychain.set(password, for: "device-password")
        let body: [String: JSONValue] = ["name": .string(name), "email": .string(Self.deviceEmail), "password": .string(password), "company": .string(company), "language": .string(language), "demo": .bool(demo)]
        do {
            let result: AuthResult = try await api.send("POST", "/auth/signup", body: body)
            await signedIn(result)
        } catch {
            prefs.serverURL = Preferences.defaultServer
            throw error
        }
    }

    func continueOnDevice() async throws {
        prefs.serverURL = LocalEngine.origin.absoluteString
        do { try await signInOnDevice() } catch {
            prefs.serverURL = Preferences.defaultServer
            throw error
        }
    }

    private func signInOnDevice() async throws {
        guard let password = Keychain.get("device-password") else { throw UnavailableEngine.error }
        let result: AuthResult = try await api.send("POST", "/auth/login", body: ["email": Self.deviceEmail, "password": password])
        await signedIn(result)
    }

    /// Removes every company, document and file stored on this device.
    func deleteEverythingOnDevice() async {
        await signOut()
        engine = nil
        if let directory = deviceFolder { try? FileManager.default.removeItem(at: directory) }
        Keychain.set(nil, for: "device-password")
    }

    private static func newDevicePassword() -> String {
        var bytes = [UInt8](repeating: 0, count: 24)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString()
    }

    func choose(_ company: Company) async {
        prefs.tenant = company.slug
        bootstrap = nil
        navigation = Navigation(compact: navigation.compact)
        batzi.reset()
        phase = .loading
        await reload()
    }

    /// Loads (or reloads) navigation and every module definition.
    func reload() async {
        do {
            let b: Bootstrap = try await api.get("/app/bootstrap", query: ["mode": prefs.mode])
            bootstrap = b
            if selectedItem == nil { navigation.selection = navItems.first?.id }
            phase = .ready
            revision += 1
            #if DEBUG
            Task {
                try? await Task.sleep(for: .milliseconds(700))
                openDebugTarget()
            }
            #endif
        } catch let error as APIError where error.isUnauthorized {
            if prefs.isOnDevice, (try? await signInOnDevice()) != nil { return }
            await signOut()
        } catch {
            phase = bootstrap == nil ? .failed(error.localizedDescription) : .ready
            if bootstrap != nil { toast(error.localizedDescription, tone: .danger) }
        }
    }

    func setLocale(_ value: String?) async {
        prefs.locale = value
        if let value { let _: JSONValue? = try? await api.send("PATCH", "/auth/me", body: ["locale": value]) }
        await reload()
    }

    func setMode(_ mode: String) async {
        prefs.mode = mode
        await reload()
    }

    /// The "Accountant goggles" switch.
    var goggles: Binding<Bool> {
        Binding(get: { self.isAccountant }, set: { on in Task { await self.setMode(on ? "accountant" : "simple") } })
    }

    // MARK: Navigation

    /// Every destination of the sidebar.
    var navItems: [NavItem] {
        (bootstrap?.navigation ?? []).flatMap(\.items).filter { item in
            // On this device there is nothing to connect to.
            !(prefs.isOnDevice && item.target == .settings("api"))
        }
    }

    var selectedItem: NavItem? { navItem(navigation.selection) }
    func navItem(_ id: String?) -> NavItem? { navItems.first { $0.id == id } }

    /// The destination behind a tab of the phone's tab bar, if this role may see it.
    func navItem(for tab: PhoneTab) -> NavItem? {
        guard let target = tab.target else { return nil }
        return navItems.first { $0.target == target } ?? navItems.first { $0.leads(to: target) }
    }

    func isInTabBar(_ item: NavItem) -> Bool {
        PhoneTab.allCases.contains { navItem(for: $0)?.id == item.id }
    }

    /// The list shown for a destination that has several (invoices, quotes, orders…).
    func shownTarget(of item: NavItem) -> AppTarget { navigation.shown[item.id] ?? item.target }

    /// Switches a destination to one of its related lists.
    func show(_ target: AppTarget, in item: NavItem) {
        if !navigation.compact, target != item.target, let own = navItems.first(where: { $0.target == target }) {
            select(own.id)
        } else {
            navigation.shown[item.id] = target
        }
    }

    func select(_ id: String?) {
        guard let id, id != navigation.selection else { return }
        navigation.selection = id
        navigation.path = NavigationPath()
        navigation.inspected = nil
    }

    /// Opens a destination: main ones select the sidebar or a tab, the rest push.
    func go(_ target: AppTarget) {
        navigation.inspected = nil
        guard let item = navItems.first(where: { $0.target == target }) ?? navItems.first(where: { $0.leads(to: target) }) else {
            navigation.path.append(target.route)
            return
        }
        navigation.shown[item.id] = target
        if !navigation.compact {
            navigation.selection = item.id
            navigation.path = NavigationPath()
        } else if let tab = PhoneTab.allCases.first(where: { t in t.target == target || navItem(for: t)?.leads(to: target) ?? false }) {
            if let own = navItem(for: tab) { navigation.shown[own.id] = target }
            navigation.tab = tab
            navigation.path = NavigationPath()
        } else {
            navigation.path.append(Route.section(item.id))
        }
    }

    func push(_ route: Route) { navigation.path.append(route) }

    func open(_ ref: RecordRef) { push(.record(ref.resource, ref.id)) }

    /// Batzi is a tab on the phone and a panel beside the books everywhere else.
    func openBatzi() {
        if navigation.compact { navigation.tab = .batzi } else { showBatzi = true }
    }

    /// Runs a record's workflow step and follows it to the record it made.
    func perform(_ action: ActionDef, on resource: String, _ id: Int, input: Record, done: () async -> Void) async {
        do {
            let r: ActionResponse = try await api.send("POST", "/\(resource)/\(id)/\(action.name)", body: input)
            if let m = r.message { toast(m) }
            changed()
            if let redirect = r.redirect { push(.record(redirect.resource, redirect.id)) } else { await done() }
        } catch {
            report(error)
        }
    }

    /// Downloads a PDF or table and opens it: in its own app on the Mac, in a sheet elsewhere.
    func preview(_ path: String, query: [String: String?] = [:]) async {
        do {
            let d = try await api.download(path, query: query)
            let file = try LocalFile.write(d.data, name: d.filename)
            #if os(macOS)
            NSWorkspace.shared.open(file.url)
            #else
            previewing = file
            #endif
        } catch {
            report(error)
        }
    }

    /// Puts the cursor into "Tell Batzio"; pages without the bar open Batzi for it.
    func tell() {
        if !navigation.path.isEmpty { openBatzi() }
        wantsTell = true
    }

    /// Carries the current place over when a window grows or shrinks past the tab bar.
    func layoutChanged(compact: Bool) {
        guard compact != navigation.compact else { return }
        let path = navigation.path
        if compact {
            let item = selectedItem
            let tab = PhoneTab.allCases.first { navItem(for: $0)?.id == item?.id }
            navigation.compact = true
            navigation.tab = tab ?? .today
            navigation.path = path
            if tab == nil, path.isEmpty, let item { navigation.path.append(Route.section(item.id)) }
        } else {
            let item = navItem(for: navigation.tab)
            navigation.compact = false
            navigation.path = path
            if let item { navigation.selection = item.id }
        }
    }

    /// The web path of what is on screen, so Batzi knows the context.
    var currentPage: String {
        "/\(tenantSlug)"
    }

    // MARK: Feedback

    func toast(_ text: String, tone: Tone = .success) {
        let t = Toast(text: text, tone: tone)
        withAnimation(.spring) { toasts.append(t) }
        Task {
            try? await Task.sleep(for: .seconds(4))
            withAnimation(.easeOut) { toasts.removeAll { $0.id == t.id } }
        }
    }

    func report(_ error: Error) {
        toast(error.localizedDescription, tone: .danger)
    }

    func changed() { revision += 1 }

    // MARK: Drops

    /// Files dropped, shared or opened with Batzio: handled at once where possible, else queued for Batzi.
    func drop(_ files: [UploadFile]) async {
        guard !files.isEmpty, phase == .ready else { return }
        toast(L("Got it — reading {n} file(s)…", ["n": files.count]), tone: .info)
        do {
            let outcomes: [DropOutcome] = try await api.upload("/api/drop", files: files)
            for o in outcomes { toast(o.text ?? o.file.name, tone: o.handled ? .success : .info) }
            changed()
        } catch {
            report(error)
        }
    }

    func open(url: URL) async {
        if url.isFileURL {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { return }
            await drop([UploadFile(name: url.lastPathComponent, mimeType: url.mimeType, data: data)])
        }
    }
}

/// Stands in for the engine when it cannot start, so every call explains why.
private struct UnavailableEngine: HTTPTransport {
    static var error: APIError { APIError(status: 0, code: "local", message: L("Batzio could not start on this device."), fields: nil) }
    func send(_ request: URLRequest) async throws -> (Data, URLResponse) { throw Self.error }
}
