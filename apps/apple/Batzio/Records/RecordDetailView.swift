import BatzioKit
import SwiftUI

struct RecordDetailView: View {
    @Environment(AppModel.self) private var app
    let resource: String
    let id: Int

    var body: some View {
        RecordLoader(resource: resource, id: id) { res, screen, refresh in
            RecordPage(res: res, id: id, screen: screen, refresh: refresh)
        }
        .bzPage()
        .inlineTitle()
    }
}

#if os(macOS)
/// The record picked in a list: the figures and the next step, without leaving the list.
struct RecordInspector: View {
    let key: RecordKey

    var body: some View {
        RecordLoader(resource: key.resource, id: key.id) { res, screen, refresh in
            RecordAside(res: res, id: key.id, screen: screen, refresh: refresh)
        }
        .frame(maxHeight: .infinity)
    }
}
#endif

private struct RecordLoader<Content: View>: View {
    @Environment(AppModel.self) private var app
    let resource: String
    let id: Int
    @ViewBuilder let content: (ResourceSchema, RecordScreen, @escaping () async -> Void) -> Content

    var body: some View {
        Loader(id: "\(resource)/\(id)") { api in
            try await api.get("/app/records/\(resource)/\(id)", query: ["mode": api.mode]) as RecordScreen
        } content: { screen, refresh in
            if let res = app.bootstrap?.resource(resource) {
                content(res, screen, refresh)
            } else {
                EmptyState(title: L("This module is not available to your role."))
            }
        }
    }
}

/// How a record reads: its name, its number and the figure that matters.
private struct RecordFace {
    let res: ResourceSchema
    let screen: RecordScreen

    var record: Record { screen.record }
    var status: FieldOption? { res.statusDef?.option(for: record[res.statusField ?? ""]) }
    private var contact: String? { res.field("contact_id").map { FieldText.text($0, record[$0.name], labels: screen.labels) }.flatMap { $0.isEmpty ? nil : $0 } }
    private var isNumbered: Bool { record["nr"]?.string == screen.title }

    /// Documents are named by whom they are for, with their number above.
    var name: String { isNumbered ? contact ?? record["title"]?.string ?? screen.title : screen.title }
    /// What it is, for the title above the name.
    var kicker: String { isNumbered && name != screen.title ? screen.title : res.label }

    var figure: FieldDef? {
        let money = res.fields.filter { $0.type == .money && ($0.list ?? false) && !FieldText.isEmpty(record[$0.name]) }
        return money.first { $0.name == "total" } ?? money.first
    }

    var amount: String? {
        figure.map { Fmt.money(record[$0.name]?.double, currency: record["currency_code"]?.string ?? "CHF") }
    }

    /// Everything filled in; the status is already on a chip, and money gets its own group.
    var sections: [FieldSection] {
        let shown = { [record, res] (f: FieldDef) in
            !(f.hidden ?? false) && f.type != .json && f.name != "id" && f.name != res.statusField && !FieldText.isEmpty(record[f.name])
        }
        var out = res.sections { shown($0) && $0.type != .money }
        let money = res.fields.filter { shown($0) && $0.type == .money }
        if !money.isEmpty { out.insert(FieldSection(title: L("Amount"), fields: money), at: min(1, out.count)) }
        return out
    }
}

private struct StatusLine: View {
    let face: RecordFace

    var body: some View {
        HStack(spacing: 8) {
            if let status = face.status { StatusChip(status.label, tone: status.tone ?? .neutral) }
            if face.screen.archived { StatusChip(L("Archived"), tone: .muted) }
        }
    }
}

/// Name, number, amount and status at the top of a record without a paper page.
private struct RecordHeader: View {
    let face: RecordFace
    /// Beside a list there is no title bar to say what it is.
    var aside = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if aside { Text(face.kicker).font(.subheadline).foregroundStyle(.secondary) }
            Text(face.name).font(aside ? .title3.bold() : .title2.bold()).textSelection(.enabled)
            if let amount = face.amount {
                Text(amount).font(.largeTitle.bold()).monospacedDigit().lineLimit(1).minimumScaleFactor(0.5)
            }
            StatusLine(face: face).padding(.top, 2)
            if let locked = face.screen.locked {
                Label(locked, systemImage: "lock").font(.footnote).foregroundStyle(.secondary).padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One field of a record on a grouped cell.
private struct FieldRow: View {
    @Environment(AppModel.self) private var app
    let field: FieldDef
    let record: Record
    let labels: Labels

    var body: some View {
        let text = FieldText.text(field, record[field.name], labels: labels)
        if field.type == .text {
            VStack(alignment: .leading, spacing: 4) {
                TermLabel(text: field.label, term: field.term)
                Text(text).foregroundStyle(.secondary).textSelection(.enabled)
            }
            .padding(.vertical, 10)
        } else {
            FactRow(label: field.label, term: field.term) {
                if field.type == .ref, let target = field.ref, let id = record[field.name]?.int {
                    Button(text) { app.push(.record(target, id)) }
                        .buttonStyle(.borderless)
                        .tint(.bzPrimary)
                } else {
                    Text(text).monospacedDigit().foregroundStyle(.secondary).textSelection(.enabled)
                }
            }
        }
    }
}

private struct RecordPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let res: ResourceSchema
    let id: Int
    let screen: RecordScreen
    let refresh: () async -> Void
    @State private var actions = RecordActions()
    @State private var paper: LocalFile?
    @State private var attaching = false
    @State private var confirmDelete = false
    @State private var width: CGFloat = 0

    private var record: Record { screen.record }
    private var compact: Bool { app.navigation.compact }

    var body: some View {
        let face = RecordFace(res: res, screen: screen)
        let commands = RecordCommands(res: res, id: id, screen: screen)
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if let pdf = screen.pdf, !compact {
                    PaperView(path: pdf, version: "\(record["updated_at"]?.string ?? "")\(app.revision)", file: $paper)
                        .frame(maxWidth: 620)
                        .frame(maxWidth: .infinity)
                    if let locked = screen.locked { Label(locked, systemImage: "lock").font(.footnote).foregroundStyle(.secondary) }
                } else {
                    RecordHeader(face: face)
                }
                if compact {
                    if let action = commands.primary { primaryButton(action, style: .filled, fill: true) }
                    if let pdf = screen.pdf {
                        CellGroup {
                            RowButton { Task { await app.preview(pdf) } } content: {
                                Image(systemName: "doc.richtext").font(.title3).foregroundStyle(Color.bzPrimary).frame(width: 28)
                                Text(verbatim: "PDF")
                            }
                        }
                    }
                }
                facts(face.sections)
                ForEach(res.children) { child in
                    if let rows = record[child.name]?.array, !rows.isEmpty {
                        ChildGroup(child: child, rows: rows.compactMap(\.object), labels: screen.labels)
                    }
                }
                ForEach(screen.related) { related in
                    if related.total > 0 { RelatedGroup(related: related) }
                }
                attachments
                if !screen.history.isEmpty {
                    HistorySection(entries: screen.history, refresh: refresh)
                }
            }
            .padding(.horizontal, compact ? 16 : 24)
            .padding(.vertical, compact ? 8 : 24)
            .frame(maxWidth: 920)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        }
        .refreshable { await refresh() }
        .modifier(BottomBar(face: compact ? nil : face, action: compact ? nil : commands.primary.map { a in AnyView(primaryButton(a, style: .floating, fill: false)) }))
        .navigationTitle(face.kicker)
        .subtitle(screen.pdf != nil && !compact ? face.name : "")
        .toolbar {
            ToolbarItemGroup(placement: .bzTrailing) {
                if let paper { ShareLink(item: paper.url) }
                if screen.canEdit && !res.readOnly {
                    Button { app.push(.edit(res.name, id)) } label: { Label(L("Edit"), systemImage: "pencil") }
                        .keyboardShortcut("e", modifiers: .command)
                }
                Menu { menu(commands) } label: { Label(L("More"), systemImage: "ellipsis") }.menuIndicator(.hidden)
            }
        }
        .recordActions(actions, perform: perform)
        .confirmationDialog(res.softDelete ? L("Archive this record?") : L("Delete this record?"), isPresented: $confirmDelete, titleVisibility: .visible) {
            Button(res.softDelete ? L("Archive") : L("Delete"), role: .destructive) { Task { await delete() } }
        }
        .fileImporter(isPresented: $attaching, allowedContentTypes: dropTypes, allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            let files = ItemLoader.uploads(from: urls)
            Task {
                for f in files {
                    do {
                        let _: JSONValue = try await app.api.upload("/files/upload", files: [f.upload], fileField: "file", fields: ["ref_type": res.name, "ref_id": String(id)])
                    } catch { app.report(error) }
                }
                await refresh()
            }
        }
    }

    private func primaryButton(_ action: ActionDef, style: BZButtonStyle, fill: Bool) -> some View {
        Button { actions.start(action, perform: perform) } label: {
            BusyLabel(title: action.label, busy: actions.busy == action.name, fill: fill).fontWeight(.semibold)
        }
        .buttonStyle(style)
        .controlSize(.large)
        .disabled(actions.busy != nil)
        .help(action.description)
    }

    @ViewBuilder private func menu(_ commands: RecordCommands) -> some View {
        Section {
            ForEach(commands.others) { action in
                Button(action.label, systemImage: BZIcon.symbol(action.icon), role: action.isDestructive ? .destructive : nil) {
                    actions.start(action, perform: perform)
                }
            }
        }
        .disabled(actions.busy != nil)
        if let pdf = screen.pdf { DownloadButton(path: pdf) { Label("PDF", systemImage: "doc.richtext") } }
        Button(L("Ask Batzi about this"), systemImage: "sparkles") {
            app.openBatzi()
            Task { await app.batzi.send(L("About {label} {title}: ", ["label": res.label, "title": screen.title])) }
        }
        if screen.archived {
            Button(L("Restore"), systemImage: "arrow.uturn.backward") { Task { await restore() } }
        } else if screen.canDelete {
            Button(res.softDelete ? L("Archive") : L("Delete"), systemImage: res.softDelete ? "archivebox" : "trash", role: .destructive) { confirmDelete = true }
        }
    }

    /// Side by side where there is room, filled evenly.
    @ViewBuilder private func facts(_ sections: [FieldSection]) -> some View {
        if width > 640 {
            let columns = Self.columns(sections)
            HStack(alignment: .top, spacing: 20) {
                ForEach(columns.indices, id: \.self) { i in
                    VStack(spacing: 24) { ForEach(columns[i]) { group($0) } }.frame(maxWidth: .infinity)
                }
            }
        } else {
            ForEach(sections) { group($0) }
        }
    }

    private static func columns(_ sections: [FieldSection]) -> [[FieldSection]] {
        if sections.count == 1, let only = sections.first, only.fields.count > 1 {
            let half = (only.fields.count + 1) / 2
            return [[FieldSection(title: nil, fields: Array(only.fields.prefix(half)))], [FieldSection(title: nil, fields: Array(only.fields.dropFirst(half)))]]
        }
        var out: [[FieldSection]] = [[], []]
        var heights = [0, 0]
        for section in sections {
            let i = heights[0] <= heights[1] ? 0 : 1
            out[i].append(section)
            heights[i] += section.fields.count + section.fields.filter { $0.type == .text }.count * 2 + 2
        }
        return out.filter { !$0.isEmpty }
    }

    private func group(_ section: FieldSection) -> some View {
        CellGroup(section.title) {
            ForEach(section.fields) { FieldRow(field: $0, record: record, labels: screen.labels) }
        }
    }

    private var attachments: some View {
        CellGroup(L("Attachments"), footer: screen.files.isEmpty ? L("Drop receipts or documents here to keep them with this record.") : nil) {
            ForEach(screen.files) { f in
                RowButton { app.push(.file(f.id, f.name)) } content: {
                    Image(systemName: "paperclip").foregroundStyle(.secondary)
                    Text(f.name).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Text(Fmt.bytes(f.size)).font(.subheadline).foregroundStyle(.secondary).fixedSize()
                }
            }
            RowButton(chevron: false) { attaching = true } content: { Label(L("Attach files"), systemImage: "plus") }
                .foregroundStyle(Color.bzPrimary)
        }
    }

    private func perform(_ action: ActionDef, _ input: Record) async {
        await app.perform(action, on: res.name, id, input: input, done: refresh)
    }

    private func delete() async {
        do {
            let _: JSONValue = try await app.api.send("DELETE", "/\(res.name)/\(id)")
            app.toast(res.softDelete ? L("Archived") : L("Deleted"))
            app.changed()
            dismiss()
        } catch { app.report(error) }
    }

    private func restore() async {
        do {
            let _: JSONValue = try await app.api.send("POST", "/\(res.name)/\(id)/restore")
            await refresh()
            app.changed()
        } catch { app.report(error) }
    }
}

/// The amount and the one next step, always in view under a paper page.
private struct BottomBar: ViewModifier {
    let face: RecordFace?
    let action: AnyView?

    func body(content: Content) -> some View {
        if let face, action != nil || (face.screen.pdf != nil && face.amount != nil) {
            // White paper scrolling under a soft edge would swallow the sum.
            content.bzBar(edge: .bottom, hard: true) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 14) {
                        sum(face)
                        Spacer(minLength: 0)
                        action?.fixedSize()
                    }
                    HStack(spacing: 14) {
                        VStack(alignment: .leading, spacing: 4) { sum(face) }
                        Spacer(minLength: 0)
                        action?.fixedSize()
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        sum(face)
                        action
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 14)
            }
        } else {
            content
        }
    }

    @ViewBuilder private func sum(_ face: RecordFace) -> some View {
        if face.screen.pdf != nil {
            if let amount = face.amount { Text(amount).font(.title2.bold()).monospacedDigit().lineLimit(1) }
            StatusLine(face: face)
        }
    }
}

/// Positions, lines and other child rows.
private struct ChildGroup: View {
    @Environment(AppModel.self) private var app
    let child: ChildDef
    let rows: [Record]
    let labels: Labels
    @ScaledMetric private var unit: CGFloat = Device.isMac ? 0.8 : 1

    private var fields: [FieldDef] {
        child.fields.filter { f in
            !(f.hidden ?? false) && f.type != .json && f.name != "id" && f.name != "sort" && rows.contains { !FieldText.isEmpty($0[f.name]) }
        }
    }

    var body: some View {
        if app.navigation.compact {
            CellGroup(child.label) {
                ForEach(rows.indices, id: \.self) { i in line(rows[i]) }
            }
        } else {
            CellGroup(child.label) {
                WideGrid(minWidth: minWidth) { grid }.padding(.vertical, 12)
            }
        }
    }

    private var shown: [FieldDef] { Array(fields.prefix(7)) }

    private var minWidth: CGFloat { shown.reduce(0) { $0 + ($1.isFigure || $1.type == .date ? 110 : 140) * unit } }

    private var grid: some View {
        let wide = shown.first { $0.type == .text } ?? shown.first { $0.type == .string }
        return Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 18, verticalSpacing: 10) {
            GridRow {
                ForEach(shown) { f in
                    Text(f.label).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                        .gridColumnAlignment(f.isFigure ? .trailing : .leading)
                }
            }
            ForEach(rows.indices, id: \.self) { i in
                Divider().gridCellUnsizedAxes(.horizontal)
                GridRow {
                    ForEach(shown) { f in
                        Text(text(f, rows[i])).monospacedDigit().lineLimit(f.isFigure ? 1 : 3)
                            .fixedSize(horizontal: f.isFigure, vertical: true)
                            .frame(minWidth: f == wide ? 160 : nil, maxWidth: f == wide ? .infinity : nil, alignment: f.isFigure ? .trailing : .leading)
                    }
                }
            }
        }
    }

    /// On the phone a line reads like a receipt: what it was, how much of it, the sum.
    private func line(_ row: Record) -> some View {
        let name = fields.first { $0.type == .text && !FieldText.isEmpty(row[$0.name]) } ?? fields.first { [.string, .ref].contains($0.type) && !FieldText.isEmpty(row[$0.name]) }
        let sum = fields.last { $0.type == .money }
        let rest = fields.filter { $0 != name && $0 != sum && $0.type != .boolean && !FieldText.isEmpty(row[$0.name]) && row[$0.name]?.double != 0 }
        return FigureRow {
            VStack(alignment: .leading, spacing: 2) {
                if let name { Text(text(name, row)) }
                Text(rest.map { "\($0.label): \(text($0, row))" }.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
            }
        } figures: {
            if let sum { Text(text(sum, row)).monospacedDigit() }
        }
        .padding(.vertical, 10)
    }

    private func text(_ f: FieldDef, _ row: Record) -> String {
        FieldText.text(f, row[f.name], labels: labels["\(child.name).\(f.name)"].map { [f.name: $0] } ?? [:])
    }
}

private struct RelatedGroup: View {
    @Environment(AppModel.self) private var app
    let related: RelatedList

    var body: some View {
        CellGroup("\(related.label) (\(related.total))") {
            ForEach(related.rows) { row in
                RowButton { app.push(.record(related.resource, row.id)) } content: {
                    Text(row.title)
                    Spacer(minLength: 0)
                    if let rel = app.bootstrap?.resource(related.resource) {
                        StatusBadge(field: rel.statusDef, value: row.status)
                    }
                }
            }
        }
    }
}

#if os(macOS)
private struct RecordAside: View {
    @Environment(AppModel.self) private var app
    let res: ResourceSchema
    let id: Int
    let screen: RecordScreen
    let refresh: () async -> Void
    @State private var actions = RecordActions()

    var body: some View {
        let face = RecordFace(res: res, screen: screen)
        let commands = RecordCommands(res: res, id: id, screen: screen)
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                RecordHeader(face: face, aside: true)
                CellGroup {
                    ForEach(facts(face)) { FieldRow(field: $0, record: screen.record, labels: screen.labels) }
                }
            }
            .padding(16)
        }
        .bzBar(edge: .bottom) {
            VStack(spacing: 8) {
                if let primary = commands.primary { button(primary, .filled) }
                if let second = commands.others.first(where: { !$0.isDestructive }) { button(second, .tinted) }
                Button { app.push(.record(res.name, id)) } label: { Text(L("Details")).frame(maxWidth: .infinity) }
                    .buttonStyle(.tinted)
            }
            .controlSize(.large)
            .padding(16)
        }
        .recordActions(actions, perform: perform)
    }

    /// The facts of the first group and the sums; long texts and the rest are on the page.
    private func facts(_ face: RecordFace) -> [FieldDef] {
        let named = Set([face.name, screen.title])
        return face.sections.flatMap(\.fields)
            .filter { $0.type != .text && $0 != face.figure && !named.contains(FieldText.text($0, screen.record[$0.name], labels: screen.labels)) }
            .prefix(9).map { $0 }
    }

    private func button(_ action: ActionDef, _ style: BZButtonStyle) -> some View {
        Button { actions.start(action, perform: perform) } label: {
            BusyLabel(title: action.label, busy: actions.busy == action.name, fill: true)
        }
        .buttonStyle(style)
        .disabled(actions.busy != nil)
        .help(action.description)
    }

    private func perform(_ action: ActionDef, _ input: Record) async {
        await app.perform(action, on: res.name, id, input: input, done: refresh)
    }
}
#endif
