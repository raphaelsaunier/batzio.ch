import BatzioKit
import SwiftUI

/// Which of a module's list fields name a row, and which are left for columns.
/// "Atelier Morel Sàrl" says more than "INV-2026-0012", which goes below it.
struct RowSummary {
    let res: ResourceSchema
    let labels: Labels
    /// Fields that may name a row, best first; the server's title when empty.
    private let lead: [String]
    private let below: [String]
    let columns: [FieldDef]

    init(res: ResourceSchema, rows: [Record], titles: [String: String], labels: Labels) {
        self.res = res
        self.labels = labels
        let fields = res.listFields
        let first = rows.first ?? [:]
        let title = first.id.flatMap { titles[String($0)] } ?? "#"
        let names = fields.filter { $0.type == .string || $0.type == .text }.map(\.name)
        var covered: Set<String> = []
        if let nr = first["nr"]?.string, nr == title {
            lead = ["contact_id", "title"].filter { n in fields.contains { $0.name == n } }
            below = ["nr", "title"]
        } else if title.hasPrefix("#") {
            lead = names + fields.filter { $0.type == .ref }.map(\.name)
            below = Array(names.dropFirst().prefix(1))
            covered = Set(lead.prefix(1))
        } else {
            lead = []
            below = ["nr"]
            covered = Set(fields.filter { f in
                let text = FieldText.text(f, first[f.name], labels: labels)
                return !text.isEmpty && title.contains(text)
            }.map(\.name))
        }
        if !lead.isEmpty, !title.hasPrefix("#") { covered.formUnion(lead) }
        covered.formUnion(below)
        let rest = fields.filter { f in
            !covered.contains(f.name) && f.type != .color && rows.contains { !FieldText.isEmpty($0[f.name]) }
        }
        let status = rest.filter { $0.name == res.statusField }
        let money = rest.filter { $0.type == .money }
        let others = rest.filter { $0.name != res.statusField && $0.type != .money }
        columns = Array(others.prefix(money.isEmpty ? 4 : 2)) + status + money.prefix(2)
    }

    var leadLabel: String { lead.first.flatMap { res.field($0)?.label } ?? res.label }
    var leadField: FieldDef? { lead.first.flatMap(res.field) }

    func text(_ name: String, _ row: Record) -> String {
        res.field(name).map { FieldText.text($0, row[name], labels: labels) } ?? ""
    }

    func title(_ row: Record, _ title: String?) -> String {
        lead.lazy.map { text($0, row) }.first { !$0.isEmpty } ?? title ?? "#\(row.id ?? 0)"
    }

    /// The line below, on the phone with the date that matters or whatever comes first.
    func detail(_ row: Record, _ title: String?, compact: Bool) -> String {
        let name = self.title(row, title)
        var parts = below.map { text($0, row) }
        if compact {
            let rest = columns.filter { $0.name != res.statusField && $0.type != .money && $0.type != .boolean }
            let dates = rest.filter { $0.type == .date }
            parts += ([dates.first { $0.name == "due_date" } ?? dates.first].compactMap { $0 } + rest.filter { $0.type != .date }.prefix(dates.isEmpty ? 2 : 1)).map { text($0.name, row) }
        }
        return parts.filter { !$0.isEmpty && $0 != name }.joined(separator: "\u{a0}· ")
    }
}

/// A row of a phone's list.
struct RecordRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let summary: RowSummary
    let row: Record
    let title: String?

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 12))
        let detail = summary.detail(row, title, compact: true)
        let res = summary.res
        layout {
            VStack(alignment: .leading, spacing: 3) {
                Text(summary.title(row, title)).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 5) {
                if let money = res.listFields.first(where: { $0.type == .money }) {
                    Text(FieldText.text(money, row[money.name])).monospacedDigit()
                }
                StatusBadge(field: res.statusDef, value: row[res.statusField ?? ""])
            }
            .fixedSize()
        }
        .padding(.vertical, 2)
    }
}
