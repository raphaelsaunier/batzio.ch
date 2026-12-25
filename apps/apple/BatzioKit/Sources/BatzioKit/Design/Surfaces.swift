import SwiftUI

public extension Color {
    /// The page behind grouped cells.
    static var bzPage: Color {
        #if os(iOS)
        Color(uiColor: .systemGroupedBackground)
        #elseif os(macOS)
        Color(nsColor: .windowBackgroundColor)
        #else
        .clear
        #endif
    }

    /// The cells that lie on it.
    static var bzCell: Color {
        #if os(iOS)
        Color(uiColor: .secondarySystemGroupedBackground)
        #elseif os(macOS)
        Color(nsColor: .quaternarySystemFill)
        #else
        Color.white.opacity(0.1)
        #endif
    }
}

public enum BZLayout {
    /// The corner radius of the system's grouped cells.
    public static var cellRadius: CGFloat {
        #if os(iOS)
        if #available(iOS 26, *) { 26 } else { 12 }
        #elseif os(macOS)
        if #available(macOS 26, *) { 12 } else { 8 }
        #else
        24
        #endif
    }

    /// Padding inside a cell.
    public static var cellInset: CGFloat {
        #if os(macOS)
        12
        #else
        16
        #endif
    }

    /// The smallest height of a cell, and of anything to tap.
    public static var rowHeight: CGFloat {
        #if os(macOS)
        32
        #else
        44
        #endif
    }
}

public extension View {
    /// The system's page background for screens that are not lists.
    func bzPage() -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.bzPage.ignoresSafeArea())
    }

    /// Lays the view on one grouped cell.
    func bzCell() -> some View {
        background(Color.bzCell, in: .rect(cornerRadius: BZLayout.cellRadius, style: .continuous))
    }

    /// The floating control layer: Liquid Glass where the system has it, a material before.
    @ViewBuilder func bzFloating(in shape: some Shape = .capsule) -> some View {
        #if os(visionOS)
        background(.regularMaterial, in: shape)
        #else
        if #available(iOS 26, macOS 26, *) {
            glassEffect(.regular, in: shape)
        } else {
            background(.regularMaterial, in: shape).overlay(shape.stroke(.separator, lineWidth: 0.5))
        }
        #endif
    }

    /// A bar over the page's edge that content scrolls under.
    @ViewBuilder func bzBar(edge: VerticalEdge, hard: Bool = false, @ViewBuilder content: () -> some View) -> some View {
        #if os(visionOS)
        safeAreaInset(edge: edge, content: content)
        #else
        if #available(iOS 26, macOS 26, *) {
            safeAreaBar(edge: edge, content: content)
                .scrollEdgeEffectStyle(hard ? .hard : nil, for: edge == .top ? .top : .bottom)
        } else {
            safeAreaInset(edge: edge, spacing: 0) { content().background(.bar) }
        }
        #endif
    }
}

/// Rows on one rounded cell with separators between them, like the system's
/// inset grouped lists, for pages that mix cells with other content.
public struct CellGroup<Content: View>: View {
    let title: String?
    let footer: String?
    let content: Content

    public init(_ title: String? = nil, footer: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.footer = footer
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title {
                Text(title)
                    #if os(macOS)
                    .font(.headline)
                    #else
                    .font(.title3.bold())
                    #endif
                    .accessibilityAddTraits(.isHeader)
                    .padding(.horizontal, 4)
            }
            VStack(alignment: .leading, spacing: 0) {
                Group(subviews: content) { rows in
                    ForEach(rows) { row in
                        if row.id != rows.first?.id { Divider().padding(.horizontal, BZLayout.cellInset) }
                        row
                            .frame(maxWidth: .infinity, minHeight: BZLayout.rowHeight, alignment: .leading)
                            .padding(.horizontal, BZLayout.cellInset)
                    }
                }
            }
            .bzCell()
            if let footer {
                Text(footer).font(.footnote).foregroundStyle(.secondary).padding(.horizontal, BZLayout.cellInset)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
