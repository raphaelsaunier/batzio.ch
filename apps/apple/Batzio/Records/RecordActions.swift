import BatzioKit
import SwiftUI

/// Runs a record's workflow steps (issue, record payment, book…). Kept by the
/// page, because dialogs and sheets cannot belong to a menu that closes.
@Observable @MainActor
final class RecordActions {
    fileprivate var confirming: ActionDef?
    fileprivate var inputting: ActionDef?
    private(set) var busy: String?

    func start(_ action: ActionDef, perform: @escaping (ActionDef, Record) async -> Void) {
        if !(action.input ?? []).isEmpty { inputting = action } else if action.confirm != nil { confirming = action } else { run(action, [:], perform) }
    }

    fileprivate func run(_ action: ActionDef, _ input: Record, _ perform: @escaping (ActionDef, Record) async -> Void) {
        Task {
            busy = action.name
            await perform(action, input)
            busy = nil
        }
    }
}

/// What can be done with a record right now, from the server's list.
struct RecordCommands {
    let res: ResourceSchema
    let id: Int
    let available: [ActionDef]

    init(res: ResourceSchema, id: Int, screen: RecordScreen) {
        self.res = res
        self.id = id
        available = screen.actions.compactMap(res.action)
    }

    /// The next step, unless the first thing left to do would undo work.
    var primary: ActionDef? { available.first.flatMap { $0.isDestructive ? nil : $0 } }
    var others: [ActionDef] { available.filter { $0 != primary } }
}

extension View {
    /// The confirmations and forms of a record's actions.
    func recordActions(_ actions: RecordActions, perform: @escaping (ActionDef, Record) async -> Void) -> some View {
        let confirming = Binding(get: { actions.confirming != nil }, set: { if !$0 { actions.confirming = nil } })
        return confirmationDialog(actions.confirming?.confirm ?? "", isPresented: confirming, titleVisibility: .visible, presenting: actions.confirming) { action in
            Button(action.label, role: action.isDestructive ? .destructive : nil) { actions.run(action, [:], perform) }
        } message: { action in
            Text(action.description)
        }
        .sheet(item: Binding(get: { actions.inputting }, set: { actions.inputting = $0 })) { action in
            ActionInputSheet(action: action) { actions.run(action, $0, perform) }
        }
    }
}

private struct ActionInputSheet: View {
    @Environment(\.dismiss) private var dismiss
    let action: ActionDef
    let submit: (Record) -> Void
    @State private var values: Record = [:]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(action.input ?? []) { field in
                        FieldEditor(field: field, value: Binding(get: { values[field.name] }, set: { values[field.name] = $0 }))
                    }
                } footer: {
                    Text(action.description)
                }
            }
            .formStyle(.grouped)
            .navigationTitle(action.label)
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    // The sheet's title already says it; a phone has no room for it twice.
                    Button(action.label, systemImage: "checkmark") {
                        submit(values)
                        dismiss()
                    }
                    .tint(.bzHeroFill)
                }
            }
            .onAppear {
                for f in action.input ?? [] where values[f.name] == nil {
                    if f.default?.string == "$today" || f.default == nil && f.type == .date {
                        values[f.name] = .string(Fmt.isoString(Date()))
                    } else {
                        values[f.name] = f.default
                    }
                }
            }
        }
        .sheetFrame()
    }
}
