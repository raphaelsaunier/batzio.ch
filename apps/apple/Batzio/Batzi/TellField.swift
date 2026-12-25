import BatzioKit
import SwiftUI

/// "Tell Batzio": type what happened in plain words.
struct TellField: View {
    @Environment(AppModel.self) private var app
    @FocusState private var focused: Bool

    var body: some View {
        @Bindable var batzi = app.batzi
        HStack(alignment: .bottom, spacing: 8) {
            TextField(L("Tell Batzio…"), text: $batzi.draft, axis: .vertical)
                .lineLimit(1...5)
                .textFieldStyle(.plain)
                .focused($focused)
                .onSubmit { batzi.submit() }
                .padding(.vertical, 6)
            Button { batzi.submit() } label: {
                Image(systemName: "arrow.up").fontWeight(.semibold)
            }
            .buttonStyle(.filled(.circle))
            .disabled(!batzi.canSubmit)
            .keyboardShortcut(.return, modifiers: .command)
            .accessibilityLabel(L("Send"))
        }
        .task(id: batzi.draft) { await batzi.suggest() }
        .onChange(of: app.wantsTell, initial: true) {
            if app.wantsTell {
                focused = true
                app.wantsTell = false
            }
        }
    }
}

/// What Batzio would do with the sentence, and the buttons to do it.
struct PlanView: View {
    @Environment(AppModel.self) private var app
    let plan: QuickPlan

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(plan.headline).font(.headline)
            ForEach(plan.details, id: \.self) { Text($0).font(.subheadline).foregroundStyle(.secondary) }
            ForEach(plan.warnings, id: \.self) { Label($0, systemImage: "exclamationmark.triangle").font(.subheadline).foregroundStyle(Color.bzWarning) }
            FlowLayout {
                ForEach(plan.actions) { a in
                    Button(a.label) { app.batzi.run(a) }.buttonStyle(BZButtonStyle(kind: a.primary ?? false ? .filled : .tinted))
                }
                if app.bootstrap?.agent ?? false {
                    Button(L("Ask Batzi instead")) { app.batzi.ask() }.buttonStyle(.tinted)
                }
            }
            .disabled(app.batzi.running)
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

#if os(macOS)
/// The Mac keeps "Tell Batzio" at the foot of every main page.
struct TellBar: ViewModifier {
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.bzBar(edge: .bottom) {
            if !app.showBatzi, app.navigation.path.isEmpty {
                VStack(spacing: 10) {
                    if let plan = app.batzi.plan { PlanView(plan: plan).padding(.top, 6) }
                    HStack(spacing: 10) {
                        Image(systemName: "sparkles").foregroundStyle(Color.bzPrimary)
                        TellField()
                    }
                }
                .font(.title3)
                .padding(.leading, 16)
                .padding(.trailing, 8)
                .padding(.vertical, 6)
                .bzFloating(in: .rect(cornerRadius: 22, style: .continuous))
                .padding(.horizontal, 16)
                .padding(.bottom, 14)
                .animation(.snappy, value: app.batzi.plan)
            }
        }
    }
}
#endif
