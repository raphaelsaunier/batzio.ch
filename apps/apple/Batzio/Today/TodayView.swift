import BatzioKit
import Charts
import SwiftUI

struct TodayView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Loader(id: "today") { api in
            try await api.get("/app/today") as TodayScreen
        } content: { today, refresh in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    if let weather = today.weather { HeroCard(weather: weather) }
                    if today.nudges.isEmpty {
                        EmptyState(title: L("All clear"), text: L("Nothing needs you right now. Go outside."))
                            .frame(maxWidth: .infinity)
                    } else {
                        CellGroup(L("Needs you"), footer: L("Only what Batzi can’t decide for you.")) {
                            ForEach(today.nudges) { NudgeRow(nudge: $0, first: $0.id == today.nudges.first?.id, refresh: refresh) }
                        }
                    }
                    if app.navigation.compact { MoreGroup() }
                    InboxGroup()
                    if !today.threads.isEmpty {
                        CellGroup(L("Recent chats with Batzi")) {
                            ForEach(today.threads.prefix(5)) { thread in
                                RowButton {
                                    app.openBatzi()
                                    Task { await app.batzi.load(thread: thread.id) }
                                } content: {
                                    Text(thread.title).lineLimit(1)
                                    Spacer(minLength: 0)
                                    Text(Fmt.date(thread.last)).font(.subheadline).foregroundStyle(.secondary).fixedSize()
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, app.navigation.compact ? 16 : 24)
                .padding(.vertical, app.navigation.compact ? 8 : 20)
                .frame(maxWidth: 820)
                .frame(maxWidth: .infinity)
            }
            .refreshable { await refresh() }
            .subtitle("\(today.greeting), \(today.name)")
        }
        .bzPage()
        .navigationTitle(L("Today"))
    }
}

/// The cash of today and of the next eight weeks.
struct HeroCard: View {
    let weather: MoneyWeather
    @ScaledMetric(relativeTo: .largeTitle) private var figure = 42

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text(L("Cash on {date}", ["date": today])).font(.subheadline)
                Text(Fmt.amount(weather.cash))
                    .font(.system(size: figure, weight: .bold))
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                Text(mood).font(.subheadline)
                HStack(spacing: 14) {
                    Label(Fmt.amount(weather.incoming), systemImage: "arrow.down.left")
                    Label(Fmt.amount(weather.outgoing), systemImage: "arrow.up.right")
                }
                .font(.footnote.monospacedDigit())
                .foregroundStyle(Color.bzHeroMuted)
                .padding(.top, 2)
            }
            .padding([.horizontal, .top], 20)
            CashLine(points: points)
                .frame(height: 104)
                .padding(.top, 12)
        }
        .foregroundStyle(Color.bzHeroForeground)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.bzHero)
        .clipShape(.rect(cornerRadius: BZLayout.cellRadius, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var today: String {
        Date.now.formatted(Date.FormatStyle(locale: I18n.formattingLocale).day().month(.wide))
    }

    /// Today's cash and the end of this week share a date; spread them apart.
    private var points: [CashPoint] {
        var out: [CashPoint] = []
        for w in weather.weeks {
            var d = Fmt.parseDate(w.week) ?? .now
            if let last = out.last?.date, d <= last { d = last.addingTimeInterval(3.5 * 86_400) }
            out.append(CashPoint(date: d, balance: w.balance))
        }
        return out
    }

    private var mood: String {
        switch weather.mood {
        case "sunny": L("Sunny: you are covered for the next 8 weeks.")
        case "cloudy": L("Cloudy: it gets tight around {date}.", ["date": Fmt.date(weather.low.week)])
        default: L("Rain ahead: money runs short around {date}.", ["date": Fmt.date(weather.low.week)])
        }
    }
}

struct CashPoint: Hashable {
    let date: Date
    let balance: Double
}

private struct CashLine: View {
    let points: [CashPoint]

    var body: some View {
        let values = points.map(\.balance)
        let lo = values.min() ?? 0, hi = values.max() ?? 0
        let spread = max(hi - lo, abs(hi) * 0.02, 1)
        let floor = lo - spread * 0.45
        let first = points.first?.date ?? .now, last = points.last?.date ?? .now
        // Runs on to the card's edges, so that a low at either end keeps its whole dot.
        let margin = last.timeIntervalSince(first) * 0.05
        let line = [CashPoint(date: first - margin, balance: points.first?.balance ?? 0)] + points + [CashPoint(date: last + margin, balance: points.last?.balance ?? 0)]
        Chart {
            ForEach(line, id: \.date) { p in
                AreaMark(x: .value(L("Week"), p.date), yStart: .value("CHF", floor), yEnd: .value("CHF", p.balance))
                    .foregroundStyle(Color.bzHeroFill)
                LineMark(x: .value(L("Week"), p.date), y: .value("CHF", p.balance))
                    .foregroundStyle(Color.bzHeroLine)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
            }
            if let low = points.min(by: { $0.balance < $1.balance }) {
                PointMark(x: .value(L("Week"), low.date), y: .value("CHF", low.balance))
                    .symbol {
                        Circle().fill(.white).stroke(Color.bzHeroLine, lineWidth: 2.5).frame(width: 11, height: 11)
                    }
            }
        }
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
        .chartXScale(domain: (first - margin)...(last + margin))
        .chartYScale(domain: floor...(hi + spread * 0.12))
        .accessibilityLabel(L("8 weeks ahead"))
    }
}

/// One thing to decide: what it is, a line of detail, and the button for it.
struct NudgeRow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    let nudge: Nudge
    /// The row with the page's one filled button.
    let first: Bool
    let refresh: () async -> Void
    @State private var busy: String?

    private var actions: [NudgeAction] {
        nudge.actions.filter { !($0.agent ?? false) || (app.bootstrap?.agent ?? false) }
    }

    private var main: NudgeAction? { actions.first { $0.primary ?? false } ?? actions.first }
    private var others: [NudgeAction] { actions.filter { $0 != main } }

    var body: some View {
        HStack(alignment: .center, spacing: 14) {
            BZImage(name: nudge.icon)
                .font(.title3)
                .foregroundStyle(nudge.tone == "info" ? Color.bzPrimary : Tone(name: nudge.tone).foreground)
                .frame(width: 26)
                .accessibilityHidden(true)
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 10) {
                    words
                    more
                    mainButton
                }
            } else if app.navigation.compact {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        words
                        Spacer(minLength: 0)
                        more
                        mainButton
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        title
                        BesideOrBelow {
                            detail
                            HStack(spacing: 12) {
                                more
                                mainButton
                            }
                        }
                    }
                }
            } else {
                BesideOrBelow(lines: 1.5) {
                    words
                    HStack(spacing: 12) {
                        if others.count == 1, let other = others.first {
                            Button(other.label) { Task { await run(other) } }.buttonStyle(.borderless).tint(.bzPrimary)
                        } else {
                            more
                        }
                        mainButton
                    }
                    .fixedSize()
                }
            }
        }
        .padding(.vertical, 12)
        .contentShape(.rect)
        .disabled(busy != nil)
        .contextMenu {
            ForEach(others, id: \.self) { a in Button(a.label) { Task { await run(a) } } }
        }
        .accessibilityElement(children: .contain)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            title
            detail
        }
    }

    /// With a single other way to go, tapping the words takes it.
    @ViewBuilder private var title: some View {
        if app.navigation.compact, others.count == 1, let other = others.first {
            Button { Task { await run(other) } } label: { Text(nudge.title).multilineTextAlignment(.leading) }
                .buttonStyle(.plain)
                .accessibilityHint(other.label)
        } else {
            Text(nudge.title)
        }
    }

    @ViewBuilder private var detail: some View {
        if let text = nudge.text { Text(text).font(.subheadline).foregroundStyle(.secondary) }
    }

    @ViewBuilder private var more: some View {
        if others.count > 1 {
            Menu {
                ForEach(others, id: \.self) { a in Button(a.label) { Task { await run(a) } } }
            } label: {
                Image(systemName: "ellipsis").frame(width: BZLayout.rowHeight, height: BZLayout.rowHeight).contentShape(.rect)
            }
            .menuIndicator(.hidden)
            .buttonStyle(.plain)
            .fixedSize()
            .accessibilityLabel(L("More actions"))
        }
    }

    @ViewBuilder private var mainButton: some View {
        if let main {
            Button { Task { await run(main) } } label: {
                BusyLabel(title: main.label, busy: busy == main.label).font(.subheadline.weight(.semibold))
            }
            .buttonStyle(BZButtonStyle(kind: first ? .filled : .tinted))
            .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
        }
    }

    private func run(_ action: NudgeAction) async {
        busy = action.label
        defer { busy = nil }
        do {
            switch action.kind {
            case "link":
                if let target = action.target {
                    if case .file(let id) = target { app.push(.file(id, nil)) } else { app.go(target) }
                }
            case "record_action":
                if let resource = action.resource, let id = action.id, let name = action.action {
                    let r: ActionResponse = try await app.api.send("POST", "/\(resource)/\(id)/\(name)")
                    if let m = r.message { app.toast(m) }
                    await refresh()
                }
            case "remind_overdue":
                let created: Int = try await app.api.send("POST", "/sales/reminders/run")
                app.toast(L("Reminders created: {n}", ["n": created]))
                await refresh()
            case "ask":
                app.openBatzi()
                await app.batzi.send(action.prompt ?? action.label)
            case "process_inbox":
                app.openBatzi()
                await app.batzi.process(fileId: action.fileId, inboxId: action.inboxId, prompt: action.prompt)
            case "dismiss_inbox":
                if let id = action.inboxId {
                    let _: JSONValue = try await app.api.send("PATCH", "/app/inbox/\(id)", body: ["status": "done"])
                    await refresh()
                }
            default:
                break
            }
        } catch {
            app.report(error)
        }
    }
}

/// The sections the phone's tab bar has no room for.
private struct MoreGroup: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        let items = app.navItems.filter { !app.isInTabBar($0) }
        CellGroup(L("More")) {
            ForEach(items.prefix(8)) { item in
                RowButton { app.push(.section(item.id)) } content: {
                    BZImage(name: item.icon).font(.title3).foregroundStyle(Color.bzPrimary).frame(width: 28)
                    Text(item.title)
                }
            }
            if items.count > 8 {
                RowButton { app.push(.menu) } content: { Text(L("See all")).foregroundStyle(Color.bzPrimary) }
            }
        }
    }
}

struct InboxGroup: View {
    @Environment(AppModel.self) private var app
    @State private var importing = false
    #if os(iOS)
    @State private var scanning = false
    #endif

    var body: some View {
        CellGroup(L("Inbox"), footer: L("Drop receipts, bills, bank statements or spreadsheets anywhere in Batzio, or forward them by email.")) {
            if let address = app.bootstrap?.inbox {
                HStack(spacing: 12) {
                    Text(address).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Button(L("Copy")) {
                        Clipboard.copy(address)
                        app.toast(L("Copied"))
                    }
                    .buttonStyle(.tinted)
                }
                .padding(.vertical, 8)
            }
            row(L("Choose files"), "doc.badge.plus") { importing = true }
            #if os(iOS)
            if DocumentScanner.isAvailable { row(L("Scan a document"), "doc.viewfinder") { scanning = true } }
            #endif
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: dropTypes, allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            let files = ItemLoader.uploads(from: urls)
            Task { await app.drop(files.uploads) }
        }
        #if os(iOS)
        .fullScreenCover(isPresented: $scanning) {
            DocumentScanner { file in Task { await app.drop([file.upload]) } }.ignoresSafeArea()
        }
        #endif
    }

    private func row(_ title: String, _ icon: String, action: @escaping () -> Void) -> some View {
        RowButton(chevron: false, action: action) {
            Image(systemName: icon).font(.title3).frame(width: 28)
            Text(title)
        }
        .foregroundStyle(Color.bzPrimary)
    }
}
