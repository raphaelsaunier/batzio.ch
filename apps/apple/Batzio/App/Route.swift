import BatzioKit
import SwiftUI

/// Screens pushed onto the detail stack.
enum Route: Hashable {
    case list(String)
    case record(String, Int)
    case create(String, prefill: Record?)
    case edit(String, Int)
    case report(String)
    case file(Int, String?)
    case target(AppTarget)
    /// A sidebar destination, for windows without the sidebar.
    case section(String)
    /// Company, account and everything the phone's tab bar has no room for.
    case menu
}

/// The phone's tab bar.
enum PhoneTab: String, CaseIterable {
    case today, getPaid, pay, bank, batzi

    /// The destination it shows; Batzi is not one of the server's.
    var target: AppTarget? {
        switch self {
        case .today: .today
        case .getPaid: .resource("invoices", id: nil, create: false)
        case .pay: .resource("bills", id: nil, create: false)
        case .bank: .resource("bank_transactions", id: nil, create: false)
        case .batzi: nil
        }
    }

    /// Always the short everyday words: accountant mode's titles do not fit a tab.
    var title: String {
        switch self {
        case .today: L("Today")
        case .getPaid: L("Get paid")
        case .pay: L("Pay")
        case .bank: L("Bank")
        case .batzi: L("Tell Batzio…")
        }
    }

    var icon: String {
        switch self {
        case .today: BZIcon.symbol("Sun")
        case .getPaid: "francsign.circle"
        case .pay: BZIcon.symbol("Wallet")
        case .bank: BZIcon.symbol("Landmark")
        case .batzi: BZIcon.symbol("Sparkles")
        }
    }
}

/// Where the app is: a sidebar selection with one stack, or on the phone a stack per tab.
struct Navigation {
    var compact = false
    var selection: String?
    var tab = PhoneTab.today
    /// The related list picked per destination.
    var shown: [String: AppTarget] = [:]
    /// The record picked in a list on the Mac.
    var inspected: RecordKey? { didSet { inspectedDepth = stack.count } }
    private var inspectedDepth = 0
    private var stack = NavigationPath()
    private var stacks: [PhoneTab: NavigationPath] = [:]

    init(compact: Bool = false) { self.compact = compact }

    /// Shown beside its list only, not beside pages opened from there.
    var inspecting: RecordKey? { stack.count == inspectedDepth ? inspected : nil }

    var path: NavigationPath {
        get { compact ? self[tab] : stack }
        set { if compact { self[tab] = newValue } else { stack = newValue } }
    }

    subscript(tab: PhoneTab) -> NavigationPath {
        get { stacks[tab] ?? NavigationPath() }
        set { stacks[tab] = newValue }
    }
}

struct RecordKey: Hashable {
    let resource: String
    let id: Int
}

extension NavItem {
    /// Whether a target is this destination or one of its related lists.
    func leads(to target: AppTarget) -> Bool { self.target == target || tabs.contains { $0.target == target } }
}

extension AppTarget {
    /// A stack route for targets that are not a top-level destination.
    var route: Route {
        switch self {
        case .resource(let name, let id, let create):
            if let id { return .record(name, id) }
            return create ? .create(name, prefill: nil) : .list(name)
        case .reports(let id?): return .report(id)
        case .file(let id): return .file(id, nil)
        default: return .target(self)
        }
    }
}
