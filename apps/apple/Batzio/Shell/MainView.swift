import BatzioKit
import SwiftUI

struct MainView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var dropTargeted = false

    var body: some View {
        @Bindable var app = app
        Group {
            #if os(iOS)
            if sizeClass == .compact { PhoneShell() } else { SplitShell() }
            #else
            SplitShell()
            #endif
        }
        .onChange(of: sizeClass, initial: true) { app.layoutChanged(compact: isCompact) }
        .sheet(item: $app.previewing) { FileSheet(file: $0) }
        .overlay(alignment: .top) { ToastStack() }
        .overlay { if dropTargeted { DropHint() } }
        .onDrop(of: dropTypes, isTargeted: $dropTargeted) { providers in
            Task {
                let files = await ItemLoader.uploads(from: providers)
                await app.drop(files.uploads)
            }
            return true
        }
        #if os(macOS)
        .onPasteCommand(of: [.fileURL, .image, .pdf]) { providers in
            Task {
                let files = await ItemLoader.uploads(from: providers)
                await app.drop(files.uploads)
            }
        }
        #endif
    }

    private var isCompact: Bool {
        #if os(iOS)
        sizeClass == .compact
        #else
        false
        #endif
    }
}

private struct DropHint: View {
    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "tray.and.arrow.down.fill").font(.largeTitle).foregroundStyle(Color.bzPrimary)
            Text(L("Drop it — Batzi takes care of it")).font(.title2.bold())
            Text(L("Receipts, bills, bank statements, spreadsheets, screenshots…")).foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.regularMaterial)
        .allowsHitTesting(false)
    }
}

#if os(iOS)
/// The phone: the four daily places, Batzi apart from them at the end, everything else behind the coin.
private struct PhoneShell: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        @Bindable var app = app
        TabView(selection: $app.navigation.tab) {
            ForEach(PhoneTab.allCases.filter { $0 != .batzi && app.navItem(for: $0) != nil }, id: \.self) { tab in
                Tab(tab.title, systemImage: tab.icon, value: tab) {
                    NavigationStack(path: $app.navigation[tab]) {
                        DestinationView(item: app.navItem(for: tab))
                            .toolbar { if tab == .today { MenuButton() } }
                            .toolbarTitleDisplayMode(.inlineLarge)
                            .navigationDestination(for: Route.self) { RouteView(route: $0) }
                    }
                }
            }
            Tab(value: PhoneTab.batzi, role: Self.batziRole) {
                NavigationStack(path: $app.navigation[.batzi]) {
                    BatziPanel()
                        .navigationDestination(for: Route.self) { RouteView(route: $0) }
                }
            } label: {
                Label { Text(PhoneTab.batzi.title) } icon: { Image(uiImage: Self.batziIcon) }
            }
        }
        .modifier(MinimizingTabBar())
    }

    /// Sets the tab apart as a round button beside the bar.
    private static var batziRole: TabRole {
        #if compiler(>=6.4) // Xcode 26 does not know the role yet.
        if #available(iOS 27, *) { return .prominent }
        #endif
        return .search
    }

    /// Steel blue also while another tab is open, which tab bar items cannot be tinted to.
    private static let batziIcon: UIImage = {
        let size = CGSize(width: 48, height: 48)
        let light = UITraitCollection(userInterfaceStyle: .light)
        let glyph = UIImage(systemName: PhoneTab.batzi.icon, withConfiguration: UIImage.SymbolConfiguration(pointSize: 21, weight: .medium))?.withTintColor(.white)
        return UIGraphicsImageRenderer(size: size).image { context in
            UIColor(Color.bzHeroFill).resolvedColor(with: light).setFill()
            context.cgContext.fillEllipse(in: CGRect(origin: .zero, size: size))
            if let glyph { glyph.draw(at: CGPoint(x: (size.width - glyph.size.width) / 2, y: (size.height - glyph.size.height) / 2)) }
        }
        .withRenderingMode(.alwaysOriginal)
    }()
}

private struct MinimizingTabBar: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) { content.tabBarMinimizeBehavior(.onScrollDown) } else { content }
    }
}

/// The coin at the top right: company, account and all other sections.
private struct MenuButton: ToolbarContent {
    @Environment(AppModel.self) private var app

    var body: some ToolbarContent {
        if #available(iOS 26, *) {
            ToolbarItem(placement: .topBarTrailing) { button }.sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarTrailing) { button }
        }
    }

    private var button: some View {
        Button { app.push(.menu) } label: {
            Image("CoinFront").resizable().scaledToFit().frame(width: 36, height: 36).frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(app.bootstrap?.tenant.name ?? L("Menu"))
    }
}
#endif

/// iPad, Mac and Vision Pro: a sidebar, one stack, and Batzi beside it.
private struct SplitShell: View {
    @Environment(AppModel.self) private var app
    #if os(visionOS)
    @Environment(\.openWindow) private var openWindow
    #endif

    var body: some View {
        @Bindable var app = app
        NavigationSplitView {
            SidebarView()
                .navigationSplitViewColumnWidth(min: 210, ideal: 240, max: 320)
        } detail: {
            NavigationStack(path: $app.navigation.path) {
                DestinationView(item: app.selectedItem)
                    #if os(macOS)
                    .modifier(TellBar())
                    #endif
                    .navigationDestination(for: Route.self) { RouteView(route: $0) }
            }
            #if !os(macOS)
            .toolbar { BatziButton() }
            #endif
        }
        #if os(visionOS)
        // Batzi floats in its own window next to the books.
        .onChange(of: app.showBatzi) {
            if app.showBatzi {
                openWindow(id: "batzi")
                app.showBatzi = false
            }
        }
        #else
        .inspector(isPresented: inspectorShown) {
            Group {
                #if os(macOS)
                if !app.showBatzi, let key = app.navigation.inspecting { RecordInspector(key: key).id(key) } else { BatziPanel() }
                #else
                NavigationStack { BatziPanel() }
                #endif
            }
            .inspectorColumnWidth(min: 300, ideal: 330, max: 520)
        }
        #endif
        #if os(macOS)
        .toolbar { BatziButton() }
        #endif
    }

    #if !os(visionOS)
    /// One column for both: the record picked in a list, and Batzi when asked for.
    private var inspectorShown: Binding<Bool> {
        Binding(get: { app.showBatzi || app.navigation.inspecting != nil }, set: { shown in
            if !shown {
                app.showBatzi = false
                app.navigation.inspected = nil
            }
        })
    }
    #endif
}

private struct BatziButton: ToolbarContent {
    @Environment(AppModel.self) private var app

    var body: some ToolbarContent {
        ToolbarItem(placement: .bzTrailing) {
            Button { app.showBatzi.toggle() } label: { Label(L("Ask Batzi"), systemImage: "sparkles") }
                #if !os(macOS)
                // On the Mac the menu command has it.
                .keyboardShortcut("j", modifiers: .command)
                #endif
        }
    }
}

/// The root screen of a sidebar destination or tab.
struct DestinationView: View {
    @Environment(AppModel.self) private var app
    let item: NavItem?

    var body: some View {
        if let item {
            let target = app.shownTarget(of: item)
            TargetView(target: target, item: item)
                .id("\(item.id)|\(target)")
        } else {
            TodayView()
        }
    }
}

struct TargetView: View {
    @Environment(AppModel.self) private var app
    let target: AppTarget
    var item: NavItem?

    var body: some View {
        switch target {
        case .today:
            TodayView()
        case .reports(let id):
            if let id { ReportView(id: id) } else { ReportsView() }
        case .resource(let name, let id, let create):
            if let id {
                RecordDetailView(resource: name, id: id)
            } else if create {
                RecordFormView(resource: name, id: nil)
            } else {
                ResourceListView(resource: name, item: item)
            }
        case .bankImport:
            BankImportView(item: item)
        case .payroll:
            PayrollRunView(item: item)
        case .settings(let section):
            switch section {
            case "team": TeamView()
            case "api": ApiKeysView()
            default: SettingsView()
            }
        case .file(let id):
            FileView(id: id, name: nil)
        case .url(let href):
            EmptyState(title: href)
        }
    }
}

struct RouteView: View {
    @Environment(AppModel.self) private var app
    let route: Route

    var body: some View {
        switch route {
        case .list(let name): ResourceListView(resource: name)
        case .record(let name, let id): RecordDetailView(resource: name, id: id)
        case .create(let name, let prefill): RecordFormView(resource: name, id: nil, prefill: prefill)
        case .edit(let name, let id): RecordFormView(resource: name, id: id)
        case .report(let id): ReportView(id: id)
        case .file(let id, let name): FileView(id: id, name: name)
        case .target(let target): TargetView(target: target)
        case .section(let id): DestinationView(item: app.navItem(id))
        case .menu: MenuView()
        }
    }
}

/// Shows an attachment from the server.
struct FileView: View {
    @Environment(AppModel.self) private var app
    let id: Int
    let name: String?
    @State private var file: LocalFile?
    @State private var error: String?

    var body: some View {
        Group {
            if let file {
                FilePreview(file: file)
            } else if let error {
                ErrorState(message: error)
            } else {
                ProgressView()
            }
        }
        .bzPage()
        .navigationTitle(name ?? L("File"))
        .inlineTitle()
        .toolbar { if let file { ToolbarItem(placement: .bzTrailing) { ShareLink(item: file.url) } } }
        .task {
            do {
                let d = try await app.api.download("/files/\(id)/download", query: ["inline": "1"])
                file = try LocalFile.write(d.data, name: d.filename)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
