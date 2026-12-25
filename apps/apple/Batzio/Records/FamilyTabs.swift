import BatzioKit
import SwiftUI

/// Switches a destination between its related lists: invoices, quotes, orders…
struct FamilyTabs: View {
    @Environment(AppModel.self) private var app
    let item: NavItem

    var body: some View {
        let current = app.shownTarget(of: item)
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: spacing) {
                    ForEach(item.tabs, id: \.self) { button($0, selected: $0.target == current).id($0.target) }
                }
                .padding(.horizontal, inset)
            }
            #if os(macOS)
            .padding(.vertical, 6)
            #endif
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .onAppear { if current != item.tabs.first?.target { proxy.scrollTo(current) } }
            .onChange(of: current) { withAnimation { proxy.scrollTo(current) } }
        }
    }

    private func button(_ tab: NavTab, selected: Bool) -> some View {
        #if os(macOS)
        Toggle(tab.title, isOn: Binding(get: { selected }, set: { _ in app.show(tab.target, in: item) }))
            .toggleStyle(.button)
            .buttonStyle(.accessoryBar)
        #else
        Button { app.show(tab.target, in: item) } label: {
            Text(tab.title)
                .font(.subheadline.weight(selected ? .semibold : .regular))
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .foregroundStyle(selected ? Color.bzPrimaryForeground : Color.primary)
                .background(selected ? Color.bzPrimary : Color.bzCell, in: .capsule)
                .frame(minHeight: BZLayout.rowHeight)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        #endif
    }

    private var spacing: CGFloat {
        #if os(macOS)
        2
        #else
        8
        #endif
    }

    /// In a list the row is as wide as the page already.
    private var inset: CGFloat { app.navigation.compact ? 0 : 16 }
}

/// On the phone the related lists scroll away with the page.
struct FamilySection: View {
    @Environment(AppModel.self) private var app
    let item: NavItem?

    var body: some View {
        if app.navigation.compact, let item, item.tabs.count > 1 {
            Section { FamilyTabs(item: item).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
                #if os(iOS)
                .listSectionSpacing(8)
                #endif
        }
    }
}

/// In a window they stay above the table or form.
private struct FamilyBar: ViewModifier {
    @Environment(AppModel.self) private var app
    let item: NavItem?

    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .top, spacing: 0) {
            if !app.navigation.compact, let item, item.tabs.count > 1 {
                VStack(spacing: 0) {
                    FamilyTabs(item: item)
                    #if os(macOS)
                    Divider()
                    #endif
                }
                #if os(macOS)
                .background(.background)
                #endif
            }
        }
    }
}

extension View {
    func familyBar(_ item: NavItem?) -> some View { modifier(FamilyBar(item: item)) }
}
