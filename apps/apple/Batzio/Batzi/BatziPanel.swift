import BatzioKit
import PhotosUI
import SwiftUI

struct BatziPanel: View {
    @Environment(AppModel.self) private var app
    @State private var importing = false
    @State private var photos: [PhotosPickerItem] = []
    #if os(iOS)
    @State private var scanning = false
    #endif

    private var batzi: BatziModel { app.batzi }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if batzi.messages.isEmpty { intro }
                    ForEach(batzi.messages) { MessageView(message: $0).id($0.id) }
                }
                .padding(16)
            }
            .keyboardLeavesOnScroll()
            .onChange(of: batzi.messages.last?.text) {
                if let last = batzi.messages.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } }
            }
        }
        .bzBar(edge: .bottom) { composer }
        #if os(macOS)
        .bzBar(edge: .top) {
            HStack {
                Image("CoinFront").resizable().scaledToFit().frame(width: 22, height: 22).accessibilityHidden(true)
                Text(verbatim: "Batzi").font(.headline)
                Spacer()
                history.menuStyle(.borderlessButton).labelStyle(.iconOnly).fixedSize()
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        #else
        .bzPage()
        .navigationTitle(Text(verbatim: "Batzi"))
        .inlineTitle()
        .toolbar { ToolbarItem(placement: .bzTrailing) { history } }
        #endif
        .fileImporter(isPresented: $importing, allowedContentTypes: dropTypes, allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            let files = ItemLoader.uploads(from: urls)
            Task { await batzi.attach(files.uploads) }
        }
        .onChange(of: photos) {
            let items = photos
            photos = []
            Task {
                var files: [UploadFile] = []
                for (i, item) in items.enumerated() {
                    if let data = try? await item.loadTransferable(type: Data.self) {
                        files.append(UploadFile(name: "photo-\(i + 1).jpg", mimeType: "image/jpeg", data: data))
                    }
                }
                await batzi.attach(files)
            }
        }
        #if os(iOS)
        .fullScreenCover(isPresented: $scanning) {
            DocumentScanner { file in Task { await batzi.attach([file.upload]) } }.ignoresSafeArea()
        }
        #endif
        .onDrop(of: dropTypes, isTargeted: nil) { providers in
            Task { await batzi.attach(await ItemLoader.uploads(from: providers).uploads) }
            return true
        }
    }

    private var history: some View {
        Menu {
            Button(L("New chat"), systemImage: "plus") { batzi.newChat() }
            if !batzi.threads.isEmpty {
                Section(L("Recent")) {
                    ForEach(batzi.threads.prefix(12)) { t in
                        Button(t.title) { Task { await batzi.load(thread: t.id) } }
                    }
                }
            }
        } label: {
            Label(L("Recent"), systemImage: "clock.arrow.circlepath")
        }
        .task { await batzi.loadThreads() }
    }

    private var intro: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                Text(L("Hi, I’m Batzi.")).font(.title2.bold())
                Text(L("Tell me what happened, drop a receipt or ask about your numbers. I keep the books, you keep your sanity.")).foregroundStyle(.secondary)
            }
            CellGroup {
                ForEach(app.bootstrap?.examples ?? [], id: \.self) { e in
                    RowButton(chevron: false) {
                        batzi.draft = e
                        app.wantsTell = true
                    } content: {
                        Text(e).multilineTextAlignment(.leading)
                    }
                }
            }
            if !(app.bootstrap?.agent ?? false) {
                Label(BatziModel.unavailable(onDevice: app.prefs.isOnDevice), systemImage: app.prefs.isOnDevice ? "wifi.slash" : "key")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let plan = batzi.plan { PlanView(plan: plan).padding(.horizontal, 6).padding(.top, 8) }
            if !batzi.attachments.isEmpty || batzi.uploading {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(batzi.attachments) { f in
                            Label(f.name, systemImage: "paperclip")
                                .font(.footnote)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(Color.bzAccent, in: .capsule)
                                .foregroundStyle(Color.bzAccentForeground)
                        }
                        if batzi.uploading { ProgressView().controlSize(.small) }
                    }
                }
            }
            HStack(alignment: .bottom, spacing: 4) {
                Menu {
                    Button(L("Choose files"), systemImage: "doc") { importing = true }
                    #if os(iOS)
                    if DocumentScanner.isAvailable { Button(L("Scan a document"), systemImage: "doc.viewfinder") { scanning = true } }
                    #endif
                } label: {
                    Label(L("Attach files"), systemImage: "paperclip").modifier(ComposerIcon())
                }
                .menuStyle(.button)
                .menuIndicator(.hidden)
                PhotosPicker(selection: $photos, maxSelectionCount: 10, matching: .images) {
                    Image(systemName: "photo").modifier(ComposerIcon())
                        .accessibilityLabel(L("Photos"))
                }
                TellField()
            }
            .buttonStyle(.plain)
        }
        .padding(6)
        .bzFloating(in: .rect(cornerRadius: 24, style: .continuous))
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .animation(.snappy, value: batzi.plan)
    }
}

private struct ComposerIcon: ViewModifier {
    func body(content: Content) -> some View {
        content
            .labelStyle(.iconOnly)
            .foregroundStyle(.secondary)
            #if os(macOS)
            .frame(width: 28, height: 28)
            #else
            .frame(width: 40, height: 36)
            #endif
            .contentShape(.rect)
    }
}

private struct MessageView: View {
    let message: BatziModel.Message

    private var mine: Bool { message.role == "user" }

    var body: some View {
        VStack(alignment: mine ? .trailing : .leading, spacing: 6) {
            if !message.updates.isEmpty && message.streaming {
                Label(message.updates.last ?? "", systemImage: "gearshape.2").font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(message.files) { Label($0.name, systemImage: "paperclip").font(.footnote).foregroundStyle(.secondary) }
            if !message.text.isEmpty || message.streaming {
                Group {
                    if message.text.isEmpty { ProgressView().controlSize(.small) } else {
                        Text((try? AttributedString(markdown: message.text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(message.text))
                            .textSelection(.enabled)
                    }
                }
                .foregroundStyle(mine ? Color.bzPrimaryForeground : Color.primary)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(mine ? Color.bzPrimary : Color.bzCell, in: .rect(cornerRadius: 18, style: .continuous))
            }
            ForEach(message.tools) { ToolOutcomeView(tool: $0) }
            if message.refused {
                Text(L("Batzi declined this one.")).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(mine ? .leading : .trailing, 32)
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
    }
}

private struct ToolOutcomeView: View {
    @Environment(AppModel.self) private var app
    let tool: ToolOutcome

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label {
                Text(tool.title).font(.headline)
            } icon: {
                Image(systemName: tool.pending ?? false ? "hand.raised.fill" : tool.ok ? "checkmark.circle.fill" : "xmark.octagon.fill")
                    .foregroundStyle(tool.pending ?? false ? Color.bzWarning : tool.ok ? Color.bzSuccess : Color.bzDestructive)
            }
            if let summary = tool.summary { Text(summary).font(.subheadline).foregroundStyle(.secondary) }
            FlowLayout {
                if tool.pending ?? false {
                    Button(L("Yes, do it")) { Task { await app.batzi.confirm(tool, approve: true) } }.buttonStyle(.filled)
                    Button(L("No")) { Task { await app.batzi.confirm(tool, approve: false) } }.buttonStyle(.tinted)
                }
                if let record = tool.record {
                    Button(record.label ?? L("Open")) { app.open(record) }.buttonStyle(.tinted)
                }
            }
        }
        .padding(BZLayout.cellInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .bzCell()
    }
}
