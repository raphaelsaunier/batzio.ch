import BatzioKit
import SwiftUI

/// "Search everything": what a query finds across all modules.
private struct SearchHits: ViewModifier {
    @Environment(AppModel.self) private var app
    let query: String
    @Binding var hits: [SearchHit]

    func body(content: Content) -> some View {
        content.task(id: query) {
            guard query.count >= 2 else { hits = []; return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            hits = (try? await app.api.get("/app/search", query: ["q": query])) ?? []
        }
    }
}

private struct SearchSection: View {
    @Environment(AppModel.self) private var app
    let hits: [SearchHit]

    var body: some View {
        Section(L("Search")) {
            if hits.isEmpty { Text(L("Nothing found")).foregroundStyle(.secondary) }
            ForEach(hits, id: \.key) { hit in
                Button { app.push(.record(hit.resource, hit.id)) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(hit.label)
                        Text(hit.resourceLabel).font(.subheadline).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct SidebarView: View {
    @Environment(AppModel.self) private var app
    @State private var query = ""
    @State private var hits: [SearchHit] = []

    var body: some View {
        List(selection: Binding(get: { app.navigation.selection }, set: { app.select($0) })) {
            if !query.isEmpty { SearchSection(hits: hits) }
            ForEach(app.bootstrap?.navigation ?? []) { section in
                Section {
                    ForEach(section.items.filter { app.navItem($0.id) != nil }) { item in
                        Label { Text(item.title) } icon: { BZImage(name: item.icon) }
                            .tag(item.id)
                    }
                } header: {
                    if !section.label.isEmpty { Text(section.label) }
                }
            }
        }
        .listStyle(.sidebar)
        .searchable(text: $query, placement: .sidebar, prompt: L("Search everything"))
        .modifier(SearchHits(query: query, hits: $hits))
        #if !os(macOS)
        .navigationTitle("Batzio")
        #endif
        .bzBar(edge: .bottom) { CompanyButton() }
    }
}

/// The coin and the company at the foot of the sidebar, with everything about the account.
private struct CompanyButton: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Menu {
            if app.prefs.companies.count > 1 {
                Picker(L("Switch company"), selection: Binding(get: { app.tenantSlug }, set: { slug in
                    if let c = app.prefs.companies.first(where: { $0.slug == slug }) { Task { await app.choose(c) } }
                })) {
                    ForEach(app.prefs.companies) { Text($0.name).tag($0.slug) }
                }
                .pickerStyle(.inline)
            }
            Toggle(L("Accountant goggles"), isOn: app.goggles)
            Section(app.prefs.user.map { "\($0.name) · \($0.email)" } ?? "") {
                Button(L("Settings"), systemImage: "gearshape") { app.go(.settings(nil)) }
                Button(L("Sign out"), systemImage: "rectangle.portrait.and.arrow.right") { Task { await app.signOut() } }
            }
        } label: {
            HStack(spacing: 8) {
                Image("CoinFront").resizable().scaledToFit().frame(width: coin, height: coin)
                Text(app.bootstrap?.tenant.name ?? "").lineLimit(1)
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(.secondary)
            }
            .foregroundStyle(.primary)
            .frame(minHeight: BZLayout.rowHeight)
            .contentShape(.rect)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    private var coin: CGFloat {
        #if os(macOS)
        22
        #else
        30
        #endif
    }
}

/// The phone's way to everything outside its tab bar.
struct MenuView: View {
    @Environment(AppModel.self) private var app
    @State private var query = ""
    @State private var hits: [SearchHit] = []

    var body: some View {
        List {
            if !query.isEmpty { SearchSection(hits: hits) }
            if let user = app.prefs.user {
                Section {
                    HStack(spacing: 14) {
                        Image("CoinFront").resizable().scaledToFit().frame(width: 52, height: 52)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(user.name).font(.headline)
                            Text(user.email).font(.subheadline).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                        }
                    }
                    if app.prefs.companies.count > 1 {
                        Picker(L("Company"), selection: Binding(get: { app.tenantSlug }, set: { slug in
                            if let c = app.prefs.companies.first(where: { $0.slug == slug }) { Task { await app.choose(c) } }
                        })) {
                            ForEach(app.prefs.companies) { Text($0.name).tag($0.slug) }
                        }
                    }
                }
            }
            ForEach(app.bootstrap?.navigation ?? []) { section in
                let items = section.items.filter { app.navItem($0.id) != nil && !app.isInTabBar($0) }
                if !items.isEmpty {
                    Section {
                        ForEach(items) { item in
                            NavigationLink(value: Route.section(item.id)) {
                                Label { Text(item.title) } icon: { BZImage(name: item.icon).foregroundStyle(Color.bzPrimary) }
                            }
                        }
                    } header: {
                        if !section.label.isEmpty { Text(section.label) }
                    }
                }
            }
            Section {
                Toggle(isOn: app.goggles) {
                    Text(L("Accountant goggles"))
                    Text(L("Classic terms, every module"))
                }
            }
        }
        .searchable(text: $query, placement: .phoneBar, prompt: L("Search everything"))
        .modifier(SearchHits(query: query, hits: $hits))
        .navigationTitle(app.bootstrap?.tenant.name ?? "Batzio")
    }
}
