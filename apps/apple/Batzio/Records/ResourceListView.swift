import BatzioKit
import SwiftUI

/// Any module's list: search, status filter, sorting, paging, totals, export.
struct ResourceListView: View {
    @Environment(AppModel.self) private var app
    let resource: String
    /// The destination it belongs to, for switching to its related lists.
    var item: NavItem?
    @State private var query = ""
    @State private var status: String?
    @State private var sort: String?
    @State private var descending = true
    @State private var archived = false
    @State private var rows: [Record] = []
    @State private var labels: Labels = [:]
    @State private var titles: [String: String] = [:]
    @State private var total = 0
    @State private var totals: [String: Double] = [:]
    @State private var loading = true
    @State private var error: String?
    @State private var selection: Int?
    @State private var tableWidth: CGFloat = 0
    /// Column widths follow the text size.
    @ScaledMetric private var unit: CGFloat = Device.isMac ? 0.8 : 1

    private var res: ResourceSchema? { app.bootstrap?.resource(resource) }

    var body: some View {
        Group {
            if let res {
                list(res)
            } else {
                EmptyState(title: L("This module is not available to your role.")).bzPage()
            }
        }
        .navigationTitle(res?.labelPlural ?? "")
        .task(id: "\(query)|\(status ?? "")|\(sort ?? "")|\(descending)|\(archived)|\(app.revision)") {
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            await load(reset: true)
        }
    }

    @ViewBuilder private func list(_ res: ResourceSchema) -> some View {
        let summary = RowSummary(res: res, rows: rows, titles: titles, labels: labels)
        Group {
            if app.navigation.compact {
                phoneList(summary)
            } else {
                ZStack {
                    // Columns keep the width they start with, so they wait for the rows that decide on them.
                    if rows.isEmpty { Color.clear } else { table(summary, columns: fitting(summary.columns)) }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { tableWidth = $0 }
                .familyBar(item)
            }
        }
        .overlay { if rows.isEmpty { placeholder(res) } }
        .searchable(text: $query, placement: app.navigation.compact && !(item.map(app.isInTabBar) ?? false) ? .phoneBar : .automatic, prompt: L("Search"))
        .subtitle(counts(res))
        .refreshable { await load(reset: true) }
        .toolbar {
            ToolbarItem(placement: .bzTrailing) { options(res) }
            if res.canCreate { NewButton(res: res) }
        }
    }

    private func counts(_ res: ResourceSchema) -> String {
        guard !rows.isEmpty else { return "" }
        var parts = [L("{n} records", ["n": total])]
        if let money = res.listFields.first(where: { $0.type == .money }), let sum = totals[money.name] {
            parts.append("\(money.label): \(Fmt.money(sum))")
        }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder private func placeholder(_ res: ResourceSchema) -> some View {
        if let error {
            ErrorState(message: error) { await load(reset: true) }
        } else if loading {
            ProgressView().controlSize(.large)
        } else if let empty = res.empty, query.isEmpty, status == nil {
            EmptyState(title: empty.title, text: empty.text)
        } else {
            EmptyState(title: L("Nothing found"))
        }
    }

    private func phoneList(_ summary: RowSummary) -> some View {
        List {
            FamilySection(item: item)
            Section {
                ForEach(rows.indices, id: \.self) { i in
                    NavigationLink(value: Route.record(summary.res.name, rows[i].id ?? 0)) {
                        RecordRow(summary: summary, row: rows[i], title: title(rows[i]))
                    }
                    .onAppear { more(after: i) }
                }
                if loading, !rows.isEmpty { ProgressView().frame(maxWidth: .infinity) }
            } footer: {
                if !Device.hasSubtitles { Text(counts(summary.res)) }
            }
        }
    }

    private func table(_ summary: RowSummary, columns: [FieldDef]) -> some View {
        let sortableLead = summary.leadField.flatMap { $0.sortable ?? false ? $0 : nil }
        // The names take what the other columns leave. iPadOS would share it out evenly, hence the fixed widths there.
        let wide = max(leadWidth, tableWidth - columns.reduce(40) { $0 + width($1) + 18 })
        return Table(rows.indices.map { ListRow(index: $0, record: rows[$0]) }, selection: $selection, sortOrder: sortOrder) {
            // A plain and a sortable column are different types, which rules out if/else.
            if let field = sortableLead {
                TableColumn(Text(field.label), sortUsing: FieldOrder(field: field.name)) { lead($0, summary) }.width(min: 150, ideal: wide)
            }
            if sortableLead == nil {
                TableColumn(Text(summary.leadLabel)) { (row: ListRow) in lead(row, summary) }.width(min: 150, ideal: wide)
            }
            TableColumnForEach(columns) { field in
                if field.sortable ?? false {
                    TableColumn(Text(field.label), sortUsing: FieldOrder(field: field.name)) { cell(field, $0) }
                        .width(min: width(field), ideal: width(field), max: Device.isMac ? nil : width(field))
                        .alignment(field.isFigure ? .numeric : .leading)
                }
                if !(field.sortable ?? false) {
                    TableColumn(Text(field.label)) { (row: ListRow) in cell(field, row) }
                        .width(min: width(field), ideal: width(field), max: Device.isMac ? nil : width(field))
                        .alignment(field.isFigure ? .numeric : .leading)
                }
            }
        }
        #if os(macOS)
        .tableStyle(.inset(alternatesRowBackgrounds: false))
        .contextMenu(forSelectionType: Int.self) { picked in
            if let row = picked.first { Button(L("Details")) { open(row) } }
        } primaryAction: { picked in
            if let row = picked.first { open(row) }
        }
        .onChange(of: selection) {
            app.navigation.inspected = selection.map { RecordKey(resource: resource, id: $0) }
        }
        .onChange(of: app.navigation.inspected) { if app.navigation.inspected == nil { selection = nil } }
        #else
        .onChange(of: selection) {
            if let row = selection {
                open(row)
                selection = nil
            }
        }
        #endif
        .id(columns.map(\.name))
    }

    private func lead(_ row: ListRow, _ summary: RowSummary) -> some View {
        let title = title(row.record), detail = summary.detail(row.record, title, compact: false)
        return VStack(alignment: .leading, spacing: 2) {
            Text(summary.title(row.record, title)).fontWeight(.medium).lineLimit(1)
            if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(.secondary).lineLimit(1) }
        }
        .padding(.vertical, 5)
        .onAppear { more(after: row.index) }
    }

    @ViewBuilder private func cell(_ field: FieldDef, _ row: ListRow) -> some View {
        if field.name == res?.statusField {
            StatusBadge(field: field, value: row.record[field.name])
        } else {
            Text(FieldText.text(field, row.record[field.name], labels: labels)).monospacedDigit().lineLimit([.date, .email, .iban].contains(field.type) || field.isFigure ? 1 : 2)
        }
    }

    private var leadWidth: CGFloat { 160 * unit }

    private func width(_ field: FieldDef) -> CGFloat {
        (field.name == res?.statusField ? 132 : field.isFigure ? 90 : field.type == .date ? 118 : [.email, .iban].contains(field.type) ? 235 : 130) * unit
    }

    /// A narrow window gets fewer columns rather than cut-off sums; the record has them all.
    private func fitting(_ columns: [FieldDef]) -> [FieldDef] {
        func rank(_ f: FieldDef) -> Int {
            if f.name == columns.first(where: { $0.type == .money })?.name { return 0 }
            if f.name == res?.statusField { return 1 }
            return f.name == "due_date" ? 2 : f.type == .money ? 3 : 4
        }
        var left = tableWidth - leadWidth - 32
        var kept: Set<String> = []
        for field in columns.enumerated().sorted(by: { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }).map(\.element) {
            left -= width(field) + 12
            if left < 0 { break }
            kept.insert(field.name)
        }
        return columns.filter { kept.contains($0.name) }
    }

    private func title(_ row: Record) -> String? { row.id.flatMap { titles[String($0)] } }

    private func open(_ id: Int) { app.push(.record(resource, id)) }

    /// The table's header clicks and the filter menu's "Sort by" are the same choice.
    private var sortOrder: Binding<[FieldOrder]> {
        Binding(get: { sort.map { [FieldOrder(field: $0, order: descending ? .reverse : .forward)] } ?? [] }, set: { order in
            sort = order.first?.field
            descending = order.first?.order == .reverse
        })
    }

    private func options(_ res: ResourceSchema) -> some View {
        Menu {
            if let statusField = res.statusDef, let options = statusField.options {
                Picker(statusField.label, selection: $status) {
                    Text(L("All")).tag(String?.none)
                    ForEach(options) { Text($0.label).tag(String?.some($0.value)) }
                }
            }
            Picker(L("Sort by"), selection: $sort) {
                Text(L("Default")).tag(String?.none)
                ForEach(res.fields.filter { $0.sortable ?? false }) { Text($0.label).tag(String?.some($0.name)) }
            }
            .pickerStyle(.menu)
            Toggle(L("Descending"), isOn: $descending)
            if res.softDelete { Toggle(L("Show archived"), isOn: $archived) }
            Divider()
            DownloadButton(path: "/\(res.name)", query: exportQuery(res)) { Label(L("Export to Excel"), systemImage: "tablecells") }
        } label: {
            Label(L("Filter"), systemImage: status == nil ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
        }
        .menuIndicator(.hidden)
    }

    private func params(_ res: ResourceSchema) -> [String: String?] {
        var q: [String: String?] = ["q": query.isEmpty ? nil : query, "limit": "40"]
        if let status, let field = res.statusField { q[field] = status }
        if let sort { q["sort"] = sort; q["dir"] = descending ? "desc" : "asc" }
        if archived { q["archived"] = "include" }
        return q
    }

    private func exportQuery(_ res: ResourceSchema) -> [String: String?] {
        var q = params(res)
        q["format"] = "xlsx"
        q["limit"] = nil
        return q
    }

    private func more(after index: Int) {
        if index == rows.count - 1, rows.count < total { Task { await load(reset: false) } }
    }

    private func load(reset: Bool) async {
        guard let res else { return }
        loading = true
        defer { loading = false }
        var q = params(res)
        q["offset"] = reset ? "0" : String(rows.count)
        do {
            let page: RecordList = try await app.api.get("/app/records/\(res.name)", query: q)
            if reset { rows = page.rows; labels = page.labels; titles = page.titles } else {
                rows += page.rows
                labels.merge(page.labels) { a, b in a.merging(b) { $1 } }
                titles.merge(page.titles) { $1 }
            }
            total = page.total
            totals = page.totals
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct ListRow: Identifiable {
    let index: Int
    let record: Record
    var id: Int { record.id ?? -index - 1 }
}

/// Says which column to sort by; the server does the sorting.
private struct FieldOrder: SortComparator {
    let field: String
    var order = SortOrder.forward
    func compare(_ a: ListRow, _ b: ListRow) -> ComparisonResult { .orderedSame }
}

extension FieldDef {
    var isFigure: Bool { [.money, .decimal, .percent, .int].contains(type) }
}

/// The round button that adds a record, in the brand colour.
private struct NewButton: ToolbarContent {
    @Environment(AppModel.self) private var app
    let res: ResourceSchema

    var body: some ToolbarContent {
        #if os(visionOS)
        ToolbarItem(placement: .bzTrailing) { button }
        #else
        if #available(iOS 26, macOS 26, *) {
            ToolbarSpacer(.fixed, placement: .bzTrailing)
            // Toolbars always write white on it, so it stays dark enough for that in dark mode too.
            ToolbarItem(placement: .bzTrailing) { button.buttonStyle(.glassProminent).tint(.bzHeroFill) }
        } else {
            ToolbarItem(placement: .bzTrailing) { button }
        }
        #endif
    }

    private var button: some View {
        Button { app.push(.create(res.name, prefill: nil)) } label: { Label(res.label, systemImage: "plus") }
            .keyboardShortcut("n", modifiers: .command)
    }
}
