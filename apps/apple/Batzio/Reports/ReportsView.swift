import BatzioKit
import SwiftUI

struct ReportsView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        let reports = app.bootstrap?.reports ?? []
        Group {
            if app.navigation.compact {
                List(reports) { report in
                    NavigationLink(value: Route.report(report.id)) {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                title(report)
                                Text(report.text).font(.subheadline).foregroundStyle(.secondary)
                            }
                        } icon: {
                            BZImage(name: report.icon).foregroundStyle(Color.bzPrimary)
                        }
                    }
                }
            } else {
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 240), spacing: 16)], spacing: 16) {
                        ForEach(reports) { report in
                            NavigationLink(value: Route.report(report.id)) { tile(report) }.buttonStyle(.plain)
                        }
                    }
                    .padding(24)
                    .frame(maxWidth: 1200)
                    .frame(maxWidth: .infinity)
                }
                .bzPage()
            }
        }
        .navigationTitle(L("Insights"))
    }

    private func title(_ report: ReportInfo) -> some View {
        TermLabel(text: report.title, term: report.id == "vat" ? "vat" : nil)
    }

    private func tile(_ report: ReportInfo) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            BZImage(name: report.icon).font(.title2).foregroundStyle(Color.bzPrimary).frame(height: 28).padding(.bottom, 4)
            title(report).font(.headline)
            Text(report.text).foregroundStyle(.secondary).multilineTextAlignment(.leading)
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 140, alignment: .topLeading)
        .bzCell()
        .contentShape(.rect(cornerRadius: BZLayout.cellRadius, style: .continuous))
        #if !os(macOS)
        .hoverEffect()
        #endif
    }
}

struct ReportView: View {
    @Environment(AppModel.self) private var app
    let id: String
    @State private var date = Date()
    @State private var from = Calendar.current.date(from: DateComponents(year: Calendar.current.component(.year, from: .now), month: 1, day: 1)) ?? .now
    @State private var to = Calendar.current.date(from: DateComponents(year: Calendar.current.component(.year, from: .now), month: 12, day: 31)) ?? .now
    @State private var year = Calendar.current.component(.year, from: .now)
    @State private var accountId: Int?
    @State private var accountLabel: String?
    @State private var pickingAccount = false

    private var info: ReportInfo? { app.bootstrap?.reports.first { $0.id == id } }

    private var query: [String: String?] {
        switch info?.params {
        case "date": ["date": Fmt.isoString(date)]
        case "period": ["from": Fmt.isoString(from), "to": Fmt.isoString(to)]
        case "ledger": ["from": Fmt.isoString(from), "to": Fmt.isoString(to), "account_id": accountId.map(String.init)]
        case "year": ["year": String(year)]
        default: [:]
        }
    }

    var body: some View {
        Loader(id: "report/\(id)/\(query.description)") { api in
            try await api.get("/app/reports/\(id)", query: query) as ReportScreen
        } content: { report, refresh in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    controls
                    if let balanced = report.balanced, !balanced {
                        Label(L("Assets and liabilities do not balance yet."), systemImage: "exclamationmark.triangle").foregroundStyle(Color.bzWarning)
                    }
                    if !report.summary.isEmpty { summary(report) }
                    ForEach(Array(report.tables.enumerated()), id: \.offset) { _, table in
                        ReportTableView(table: table)
                    }
                }
                .padding(.horizontal, app.navigation.compact ? 16 : 24)
                .padding(.vertical, app.navigation.compact ? 8 : 20)
                .frame(maxWidth: 1100)
                .frame(maxWidth: .infinity)
            }
            .refreshable { await refresh() }
            .navigationTitle(report.title)
            .subtitle(report.subtitle)
            .toolbar {
                ToolbarItemGroup(placement: .bzTrailing) {
                    if let pdf = report.pdf {
                        DownloadButton(path: pdf, query: query.merging(["format": "pdf"]) { $1 }) { Label("PDF", systemImage: "doc.richtext") }
                    }
                    DownloadButton(path: "/app/reports/\(id)", query: query.merging(["format": "xlsx"]) { $1 }) { Label("Excel", systemImage: "tablecells") }
                }
            }
        }
        .bzPage()
        .inlineTitle()
        .sheet(isPresented: $pickingAccount) {
            RefPicker(resource: "accounts", allowsNone: false) { o in
                accountId = o?.id
                accountLabel = o?.label
            }
        }
    }

    @ViewBuilder private func summary(_ report: ReportScreen) -> some View {
        if app.navigation.compact {
            CellGroup {
                ForEach(report.summary, id: \.label) { s in
                    FactRow(label: s.label) { Text(Fmt.amount(s.value)).font(.headline.monospacedDigit()).foregroundStyle(color(s.tone)) }
                }
            }
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 170), spacing: 16, alignment: .leading)], alignment: .leading, spacing: 16) {
                ForEach(report.summary, id: \.label) { s in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(s.label).foregroundStyle(.secondary)
                        Text(Fmt.amount(s.value)).font(.title2.bold().monospacedDigit()).foregroundStyle(color(s.tone)).lineLimit(1).minimumScaleFactor(0.7)
                    }
                }
            }
            .padding(16)
            .bzCell()
        }
    }

    private func color(_ tone: String?) -> Color {
        switch Tone(name: tone) {
        case .neutral, .muted, .primary: .primary
        case let tone: tone.foreground
        }
    }

    @ViewBuilder private var controls: some View {
        switch info?.params {
        case "date":
            DatePicker(L("As of"), selection: $date, displayedComponents: .date).fixedSize()
        case "period", "ledger":
            FlowLayout(spacing: 12) {
                DatePicker(L("From"), selection: $from, displayedComponents: .date).fixedSize()
                DatePicker(L("To"), selection: $to, displayedComponents: .date).fixedSize()
                if info?.params == "ledger" {
                    Button(accountLabel ?? L("Choose account")) { pickingAccount = true }.buttonStyle(.tinted)
                }
            }
        case "year":
            Stepper(value: $year, in: 2000...2100) { Text(L("Year {year}", ["year": String(year)])) }.fixedSize()
        default:
            EmptyView()
        }
    }
}

struct ReportTableView: View {
    @Environment(AppModel.self) private var app
    let table: ReportTable
    @ScaledMetric private var unit: CGFloat = Device.isMac ? 0.8 : 1

    var body: some View {
        if app.navigation.compact {
            CellGroup(table.title) {
                ForEach(Array(table.rows.enumerated()), id: \.offset) { _, row in line(row) }
            }
        } else {
            CellGroup(table.title) { WideGrid(minWidth: minWidth) { grid }.padding(.vertical, 12) }
        }
    }

    /// Phones: label on the left, the figures stacked on the right.
    private func line(_ row: ReportRow) -> some View {
        let numeric = table.columns.indices.filter { table.columns[$0].isNumeric && !text(row, $0).isEmpty }
        let texts = table.columns.indices.filter { !table.columns[$0].isNumeric }
        let words = Text(texts.map { text(row, $0) }.filter { !$0.isEmpty }.joined(separator: " · "))
        return FigureRow {
            words
                .foregroundStyle(color(row, isLink: row.link != nil))
                .padding(.leading, CGFloat(row.indent ?? 0) * 10)
        } figures: {
            VStack(alignment: .trailing, spacing: 2) {
                ForEach(numeric, id: \.self) { i in
                    HStack(spacing: 6) {
                        if numeric.count > 1 { Text(table.columns[i].label).font(.footnote).foregroundStyle(.secondary) }
                        Text(text(row, i)).monospacedDigit()
                    }
                }
            }
        }
        .fontWeight(isBold(row) ? .semibold : .regular)
        .padding(.vertical, 10)
        .modifier(OpensRecord(link: row.link))
    }

    private var minWidth: CGFloat {
        table.columns.reduce(0) { $0 + ($1.isNumeric ? 120 : $1.type == "text" ? 150 : 100) * unit }
    }

    private var grid: some View {
        let wide = table.columns.lastIndex { $0.type == "text" }
        return Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 20, verticalSpacing: 0) {
            GridRow {
                ForEach(Array(table.columns.enumerated()), id: \.offset) { _, c in
                    TermLabel(text: c.label, term: c.term)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .padding(.bottom, 8)
                        .gridColumnAlignment(c.isNumeric ? .trailing : .leading)
                }
            }
            ForEach(Array(table.rows.enumerated()), id: \.offset) { _, row in
                Divider().gridCellUnsizedAxes(.horizontal)
                GridRow {
                    ForEach(Array(table.columns.enumerated()), id: \.offset) { i, c in
                        Text(text(row, i))
                            .monospacedDigit()
                            .fixedSize(horizontal: c.isNumeric, vertical: true)
                            .foregroundStyle(color(row, isLink: row.link != nil && i == min(1, table.columns.count - 1)))
                            .padding(.leading, i == 1 ? CGFloat(row.indent ?? 0) * 14 : 0)
                            .lineLimit(c.isNumeric ? 1 : 2)
                            .frame(minWidth: i == wide ? 140 : nil, maxWidth: i == wide ? .infinity : nil, alignment: c.isNumeric ? .trailing : .leading)
                            .padding(.vertical, 7)
                    }
                }
                .fontWeight(isBold(row) ? .semibold : .regular)
                .modifier(OpensRecord(link: row.link))
            }
        }
    }

    private func isBold(_ row: ReportRow) -> Bool { row.style == "total" || row.style == "section" }

    private func color(_ row: ReportRow, isLink: Bool) -> Color {
        row.style == "muted" ? .secondary : isLink ? .bzPrimary : .primary
    }

    private func text(_ row: ReportRow, _ i: Int) -> String {
        let value = row.cells[safe: i] ?? .null
        return switch table.columns[i].type {
        case "money": value.double.map { Fmt.amount($0) } ?? ""
        case "number": value.double.map { Fmt.number($0) } ?? ""
        case "date": value.string.map { Fmt.date($0) } ?? ""
        default: value.displayText
        }
    }
}

/// Report lines lead to the record behind them.
private struct OpensRecord: ViewModifier {
    @Environment(AppModel.self) private var app
    let link: RecordRef?

    func body(content: Content) -> some View {
        if let link {
            content
                .contentShape(.rect)
                .onTapGesture { app.push(.record(link.resource, link.id)) }
                .accessibilityAddTraits(.isButton)
        } else {
            content
        }
    }
}
