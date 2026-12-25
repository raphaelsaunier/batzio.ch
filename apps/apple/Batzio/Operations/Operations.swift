import BatzioKit
import SwiftUI
import UniformTypeIdentifiers

/// Imports camt.053/054 or CSV bank statements.
struct BankImportView: View {
    @Environment(AppModel.self) private var app
    var item: NavItem?
    @State private var importing = false
    @State private var autoBook = true
    @State private var result: BankImportResult?
    @State private var busy = false

    var body: some View {
        Form {
            FamilySection(item: item)
            Section {
                Text(L("Import camt.053/054 files from your e-banking or a simple CSV. Batzio skips duplicates and matches payments to open invoices."))
                Toggle(L("Book exact QR-reference matches automatically"), isOn: $autoBook)
            } header: {
                Text(L("Bank statements"))
            } footer: {
                Text(L("Tip: you can also just drop the file anywhere in Batzio."))
            }
            MainButtonSection(title: L("Choose statement…"), icon: "doc.badge.arrow.up", busy: busy) { importing = true }
            if let result {
                Section {
                    Text(L("{d} duplicates skipped · {s} matches suggested · {b} booked", ["d": result.duplicates, "s": result.suggested, "b": result.booked]))
                    Button(L("Review transactions")) { app.go(.resource("bank_transactions", id: nil, create: false)) }
                } header: {
                    Text(L("Imported {n} transactions", ["n": result.imported]))
                }
            }
        }
        .formStyle(.grouped)
        .readableWidth()
        .familyBar(item)
        .navigationTitle(L("Import & export"))
        .fileImporter(isPresented: $importing, allowedContentTypes: [.xml, .commaSeparatedText, .plainText, .data]) { r in
            guard case .success(let url) = r, let file = ItemLoader.uploads(from: [url]).first else { return }
            Task {
                busy = true
                defer { busy = false }
                do {
                    let type = file.name.lowercased().hasSuffix(".xml") ? "application/xml" : "text/csv"
                    result = try await app.api.sendRaw("/banking/import", body: file.data, contentType: type, query: ["auto_book": autoBook ? "true" : "false"])
                    app.changed()
                } catch { app.report(error) }
            }
        }
    }
}

/// Creates the month's payslips for every active employee.
struct PayrollRunView: View {
    @Environment(AppModel.self) private var app
    var item: NavItem?
    @State private var year = Calendar.current.component(.year, from: .now)
    @State private var month = Calendar.current.component(.month, from: .now)
    @State private var busy = false
    @State private var done: String?

    var body: some View {
        Form {
            FamilySection(item: item)
            Section {
                Picker(L("Month"), selection: $month) {
                    ForEach(1...12, id: \.self) { m in Text(months[m - 1]).tag(m) }
                }
                Stepper(value: $year, in: 2000...2100) { Text(L("Year {year}", ["year": String(year)])) }
            } footer: {
                Text(L("Creates draft payslips with AHV/IV/EO, ALV, BVG, accident and daily-allowance insurance for everyone employed that month. Check them, then finalise."))
            }
            MainButtonSection(title: L("Run payroll"), busy: busy) {
                Task {
                    busy = true
                    defer { busy = false }
                    do {
                        let result: JSONValue = try await app.api.send("POST", "/payroll/run", body: ["year": .number(Double(year)), "month": .number(Double(month))] as [String: JSONValue])
                        let created = result["created"]?.int ?? result.array?.count ?? 0
                        done = L("{n} payslips ready for review.", ["n": created])
                        app.changed()
                    } catch { app.report(error) }
                }
            }
            if let done {
                Section {
                    Label(done, systemImage: "checkmark.circle.fill").foregroundStyle(Color.bzSuccess)
                    Button(L("Open payslips")) { app.go(.resource("payslips", id: nil, create: false)) }
                }
            }
        }
        .formStyle(.grouped)
        .readableWidth()
        .familyBar(item)
        .navigationTitle(L("Payroll run"))
    }

    /// In the language of the app, which may not be the system's.
    private var months: [String] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = I18n.formattingLocale
        return calendar.standaloneMonthSymbols
    }
}

/// The one main action of a form, on the page below its fields.
struct MainButtonSection: View {
    let title: String
    var icon: String?
    var busy = false
    let action: () -> Void

    var body: some View {
        Section {
            Button(action: action) { BusyLabel(title: title, icon: icon, busy: busy, fill: true).fontWeight(.semibold) }
                .buttonStyle(.filled)
                .controlSize(.large)
                .disabled(busy)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
        }
    }
}
