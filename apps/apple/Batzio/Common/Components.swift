import BatzioKit
import SwiftUI

/// SF Symbol for a server icon name.
struct BZImage: View {
    let name: String?
    var body: some View { Image(systemName: BZIcon.symbol(name)) }
}

/// A label with a jargon tooltip when the term is in the glossary.
struct TermLabel: View {
    @Environment(AppModel.self) private var app
    let text: String
    let term: String?
    @State private var showing = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(text)
            if let entry = app.bootstrap?.explain(term) {
                Button { showing.toggle() } label: {
                    Image(systemName: "questionmark.circle").font(.footnote).foregroundStyle(.secondary)
                        .hitArea(14)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("What does this mean?"))
                .popover(isPresented: $showing) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(entry.term).font(.headline)
                        Text(entry.text).font(.callout).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding()
                    .frame(maxWidth: 320)
                    .presentationCompactAdaptation(.popover)
                }
            }
        }
    }
}

struct StatusBadge: View {
    let field: FieldDef?
    let value: JSONValue?

    var body: some View {
        if let option = field?.option(for: value) {
            StatusChip(option.label, tone: option.tone ?? .neutral)
        }
    }
}

/// The coin mascot with a message, for empty and error states.
struct EmptyState: View {
    let title: String
    var text: String?

    var body: some View {
        VStack(spacing: 8) {
            Image("CoinFront").resizable().scaledToFit().frame(width: 72, height: 72).padding(.bottom, 8)
                .accessibilityHidden(true)
            Text(title).font(.title2.bold())
            if let text { Text(text).foregroundStyle(.secondary) }
        }
        .multilineTextAlignment(.center)
        .padding(32)
        .frame(maxWidth: 440)
    }
}

struct ErrorState: View {
    let message: String
    var retry: (() async -> Void)?

    var body: some View {
        VStack(spacing: 0) {
            EmptyState(title: L("Something went wrong"), text: message)
            if let retry {
                Button(L("Try again")) { Task { await retry() } }.buttonStyle(.tinted).controlSize(.large)
            }
        }
    }
}

struct ToastStack: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 8) {
            ForEach(app.toasts) { t in
                Label {
                    Text(t.text).multilineTextAlignment(.leading)
                } icon: {
                    Image(systemName: t.tone == .danger ? "exclamationmark.triangle.fill" : t.tone == .info ? "sparkles" : "checkmark.circle.fill")
                        .foregroundStyle(t.tone.foreground)
                }
                .font(.callout.weight(.medium))
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .bzFloating(in: .rect(cornerRadius: 22, style: .continuous))
                .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
        }
        .padding(.horizontal)
        .padding(.top, 8)
        .frame(maxWidth: 520)
    }
}

/// A button's label that shows it is working.
struct BusyLabel: View {
    let title: String
    var icon: String?
    let busy: Bool
    /// As wide as the page or bar allows.
    var fill = false

    var body: some View {
        HStack(spacing: 8) {
            if busy { ProgressView().controlSize(.small) } else if let icon { Image(systemName: icon) }
            Text(title)
        }
        .frame(maxWidth: fill ? .infinity : nil)
    }
}

/// Wraps buttons onto new lines.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, maxX: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
            if x > 0, x + size.width > width { x = 0; y += row + spacing; row = 0 }
            x += size.width + spacing
            row = max(row, size.height)
            maxX = max(maxX, x - spacing)
        }
        return CGSize(width: min(maxX, width), height: y + row)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, row: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            if x > bounds.minX, x + size.width > bounds.maxX { x = bounds.minX; y += row + spacing; row = 0 }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            row = max(row, size.height)
        }
    }
}

/// A row's words and its figures, under each other once the text is very large.
struct FigureRow<Words: View, Figures: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @ViewBuilder let words: () -> Words
    @ViewBuilder let figures: () -> Figures

    var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 4) {
                words()
                figures().frame(maxWidth: .infinity, alignment: .trailing)
            }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                words()
                Spacer(minLength: 0)
                figures().fixedSize()
            }
        }
    }
}

/// A note with its button at the end of the line, or under it when that would squeeze the note into a narrow column.
struct BesideOrBelow: Layout {
    var spacing: CGFloat = 12
    /// How many times its one-line height the note may grow beside the button.
    var lines: CGFloat = 3

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions().width
        let (note, button, beside) = measure(width, subviews)
        return CGSize(width: width, height: beside ? max(note.height, button.height) : note.height + 8 + button.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let last = subviews.last else { return }
        let (note, button, beside) = measure(bounds.width, subviews)
        if subviews.count > 1 { subviews[0].place(at: CGPoint(x: bounds.minX, y: beside ? bounds.midY - note.height / 2 : bounds.minY), proposal: ProposedViewSize(note)) }
        last.place(at: CGPoint(x: bounds.maxX, y: beside ? bounds.midY : bounds.maxY - button.height / 2), anchor: .trailing, proposal: ProposedViewSize(button))
    }

    private func measure(_ width: CGFloat, _ subviews: Subviews) -> (note: CGSize, button: CGSize, beside: Bool) {
        let button = subviews.last?.sizeThatFits(.unspecified) ?? .zero
        guard subviews.count > 1 else { return (.zero, button, true) }
        let narrow = subviews[0].sizeThatFits(ProposedViewSize(width: max(0, width - spacing - button.width), height: nil))
        if narrow.height <= subviews[0].sizeThatFits(.unspecified).height * (lines + 0.5) { return (narrow, button, true) }
        return (subviews[0].sizeThatFits(ProposedViewSize(width: width, height: nil)), button, false)
    }
}

/// A grid as wide as its cell, that scrolls sideways when its columns need more.
struct WideGrid<Content: View>: View {
    let minWidth: CGFloat
    @ViewBuilder let content: () -> Content
    @State private var width: CGFloat = 0

    var body: some View {
        ScrollView(.horizontal) { content().fixedSize(horizontal: false, vertical: true).frame(width: max(width, minWidth), alignment: .topLeading) }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
}

/// A whole grouped cell to tap; with a chevron when it leads to another screen.
struct RowButton<Content: View>: View {
    var chevron = true
    let action: () -> Void
    @ViewBuilder let content: () -> Content

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                HStack(spacing: 12) { content() }.frame(maxWidth: .infinity, alignment: .leading)
                if chevron {
                    Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
                }
            }
            .padding(.vertical, 8)
            .frame(minHeight: BZLayout.rowHeight)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// A label and its value on a grouped cell.
struct FactRow<Value: View>: View {
    let label: String
    var term: String?
    @ViewBuilder let value: () -> Value

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 16) {
                TermLabel(text: label, term: term).fixedSize()
                Spacer(minLength: 0)
                value().fixedSize()
            }
            VStack(alignment: .leading, spacing: 4) {
                TermLabel(text: label, term: term)
                value().frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 8)
        }
    }
}

/// Loads a value and shows loading, error and content states.
struct Loader<Value: Sendable, Content: View>: View {
    @Environment(AppModel.self) private var app
    let id: String
    let load: (APIClient) async throws -> Value
    @ViewBuilder let content: (Value, @escaping () async -> Void) -> Content
    @State private var value: Value?
    @State private var error: String?

    init(id: String, load: @escaping (APIClient) async throws -> Value, @ViewBuilder content: @escaping (Value, @escaping () async -> Void) -> Content) {
        self.id = id
        self.load = load
        self.content = content
    }

    var body: some View {
        Group {
            if let value {
                content(value, refresh)
            } else if let error {
                ErrorState(message: error, retry: refresh)
            } else {
                ProgressView().controlSize(.large).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: "\(id)#\(app.revision)#\(app.locale)") { await refresh() }
    }

    func refresh() async {
        do {
            value = try await load(app.api)
            error = nil
        } catch is CancellationError {
        } catch {
            if value == nil { self.error = error.localizedDescription } else { app.report(error) }
        }
    }
}
