import SwiftUI

public extension Tone {
    var foreground: Color {
        switch self {
        case .success: .bzSuccess
        case .warning: .bzWarning
        case .danger: .bzDestructive
        case .info: .bzInfo
        case .primary: .bzAccentForeground
        case .muted, .neutral: .bzNeutral
        }
    }

    var background: Color {
        switch self {
        case .success: .bzSuccessSoft
        case .warning: .bzWarningSoft
        case .danger: .bzDestructiveSoft
        case .info: .bzInfoSoft
        case .primary: .bzAccent
        case .muted, .neutral: .bzNeutralSoft
        }
    }

    init(name: String?) { self = Tone(rawValue: name ?? "") ?? .neutral }
}

/// A small coloured label for statuses.
public struct StatusChip: View {
    let text: String
    let tone: Tone
    public init(_ text: String, tone: Tone) {
        self.text = text
        self.tone = tone
    }

    public var body: some View {
        Text(text)
            #if os(macOS)
            .font(.callout.weight(.semibold))
            #else
            .font(.caption.weight(.semibold))
            #endif
            .lineLimit(1)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .foregroundStyle(tone.foreground)
            .background(tone.background, in: .capsule)
    }
}

/// The system's capsule buttons in Batzio's colours.
public struct BZButtonStyle: PrimitiveButtonStyle {
    public enum Kind { case filled, tinted, floating }
    let kind: Kind
    var shape: ButtonBorderShape
    @Environment(\.isEnabled) private var enabled
    @Environment(\.appearsActive) private var active

    public init(kind: Kind, shape: ButtonBorderShape = .capsule) {
        self.kind = kind
        self.shape = shape
    }

    public func makeBody(configuration: Configuration) -> some View {
        switch kind {
        case .filled:
            filled(configuration).buttonStyle(.borderedProminent).buttonBorderShape(shape).tint(.bzPrimary)
        case .tinted:
            Button(configuration).buttonStyle(.bordered).buttonBorderShape(shape).tint(configuration.role == .destructive ? .bzDestructive : .bzPrimary)
        case .floating:
            #if os(visionOS)
            filled(configuration).buttonStyle(.borderedProminent).tint(.bzPrimary)
            #else
            if #available(iOS 26, macOS 26, *) {
                filled(configuration).buttonStyle(.glassProminent).tint(.bzPrimary)
            } else {
                filled(configuration).buttonStyle(.borderedProminent).buttonBorderShape(shape).tint(.bzPrimary)
            }
            #endif
        }
    }

    /// The system always writes white on a filled button, which is too faint on dark mode's light blue.
    /// Behind other windows the button is grey, and white is right again.
    private func filled(_ configuration: Configuration) -> some View {
        Button(role: configuration.role, action: configuration.trigger) {
            if enabled, active { configuration.label.foregroundStyle(Color.bzPrimaryForeground) } else { configuration.label }
        }
    }
}

public extension PrimitiveButtonStyle where Self == BZButtonStyle {
    /// The one main action of a screen.
    static var filled: BZButtonStyle { BZButtonStyle(kind: .filled) }
    static func filled(_ shape: ButtonBorderShape) -> BZButtonStyle { BZButtonStyle(kind: .filled, shape: shape) }
    /// Every other button with a shape.
    static var tinted: BZButtonStyle { BZButtonStyle(kind: .tinted) }
    /// The main action on a bar that floats over the page.
    static var floating: BZButtonStyle { BZButtonStyle(kind: .floating) }
}
