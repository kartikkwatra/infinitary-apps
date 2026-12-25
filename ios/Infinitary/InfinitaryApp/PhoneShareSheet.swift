import SwiftUI
import UIKit
import WebKit
import InfinitaryKit

/// The Share sheet (docs/card-links.md, "Sharing from the app"), as the Mac's SharePanel.tsx: the finished page, the
/// words to hide, the private details found, pictures left out, the name people see, what stays on the computer and
/// how long the link lasts. Nothing leaves until Create link, or Update link on a card already shared; every other
/// control only asks the computer for the preview again. The computer builds, seals and sends; the phone only names
/// the card and the choices.
struct PhoneShareSheet: View {
    let session: ReadOnlySession
    let opening: PhoneShareOpening
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @Environment(\.shownColorTheme) private var colorTheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var host = PhoneSharePreviewHost()
    @State private var preview: PhoneSharePreview?
    @State private var choices: PhoneShareChoices?
    @State private var link: PhoneCardLink?
    @State private var refusal: PhoneCardLinkRefusal?
    @State private var busy = false
    @State private var copied = false
    /// A choice changed since the link's copy was sent, so Update link has something to send.
    @State private var dirty = false
    @State private var word = ""
    @State private var name = ""
    @State private var createFrame: CGRect = .zero
    @FocusState private var nameFocused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneTheme.space5) {
                    PhoneNoteLine(PhoneMessages.cardShareLead())
                    if preview?.scripts == true {
                        PhoneNoteLine(PhoneMessages.cardShareScripts(), color: PhoneTheme.warning).accessibilityIdentifier("share-scripts")
                    }
                    page
                    if let preview, let choices { sections(preview, choices) }
                    if let link { linkSection(link) }
                    if let refusal {
                        Text(PhoneCardLinks.refusalWords(refusal)).font(PhoneFont.caption).foregroundStyle(PhoneTheme.danger)
                            .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("share-refusal")
                            .accessibilityAddTraits(.updatesFrequently)
                    }
                    foot
                }
                .padding(PhoneTheme.space5).frame(maxWidth: 560).frame(maxWidth: .infinity)
                .accessibilityElement(children: .contain).accessibilityIdentifier("share-sheet")
            }
            .phoneTitle(PhoneMessages.cardShareTitle())
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(PhoneMessages.cardShareClose()) { dismiss() }.accessibilityIdentifier("share-close")
                }
            }
        }
        .font(PhoneFont.body).foregroundStyle(PhoneTheme.text).tint(PhoneTheme.accent)
        .onKeyPress(.escape) { dismiss(); return .handled }
        .phoneSheetSurface()
        // The first preview needs the card stylesheet, which the page reads from the card host once it has loaded.
        .task(id: host.style != nil) { if host.style != nil && preview == nil { await build(nil) } }
        // The preview is refused only for a card that offers no Share; a closed share service answers only a press, so
        // the sheet reads the card's state as it opens and says so at once, as the touch menu's closed row does.
        .task { if case .closed = PhoneCardShareMenu(await session.cardShareState(opening.cardID)) { refusal = .closed } }
        .onChange(of: preview) { _, _ in draw() }
        .onChange(of: scheme) { _, _ in draw() }
        .onChange(of: nameFocused) { _, focused in if !focused { nameEnded() } }
        .onDisappear { host.close() }
    }

    /// One page view throughout: before the first preview it loads out of sight, so the card stylesheet the first
    /// preview is built with is the host's own.
    @ViewBuilder private var page: some View {
        if preview == nil && refusal == nil { PhoneNoteLine(PhoneMessages.cardShareReading()).accessibilityIdentifier("share-reading") }
        let shown = preview != nil
        PhoneSharePreviewView(host: host)
            .frame(height: shown ? min(max(host.height, 48), UIScreen.main.bounds.height / 2) : 1)
            .clipShape(RoundedRectangle(cornerRadius: PhoneTheme.cardRadius, style: .continuous))
            .overlay { if shown { RoundedRectangle(cornerRadius: PhoneTheme.cardRadius, style: .continuous).strokeBorder(PhoneTheme.line) } }
            .opacity(shown ? 1 : 0)
            .accessibilityHidden(!shown)
            .accessibilityLabel(PhoneMessages.cardSharePreview())
            .accessibilityIdentifier("share-preview")
    }

    @ViewBuilder private func sections(_ preview: PhoneSharePreview, _ choices: PhoneShareChoices) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(PhoneMessages.cardShareHideHeading())
            PhoneNoteLine(PhoneMessages.cardShareHideLead())
            HStack(spacing: PhoneTheme.space2) {
                Button(PhoneMessages.cardShareHideSelection()) { hide(host.selection) }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("share-hide-selection")
                TextField(PhoneMessages.cardShareHideWords(), text: $word)
                    .textFieldStyle(.roundedBorder).submitLabel(.done)
                    .onSubmit { hide(word); word = "" }
                    .onChange(of: word) { _, typed in if typed.count > PhoneContract.shareHiddenWord { word = String(typed.prefix(PhoneContract.shareHiddenWord)) } }
                    .accessibilityLabel(PhoneMessages.cardShareHideWords()).accessibilityIdentifier("share-hide-field")
            }
            ForEach(choices.hide, id: \.self) { hidden in
                HStack(spacing: PhoneTheme.space2) {
                    Text(hidden).font(PhoneFont.mono).foregroundStyle(PhoneTheme.secondary).accessibilityIdentifier("share-hidden-word")
                    Spacer(minLength: 0)
                    Button(PhoneMessages.cardShareUnhide()) { change { $0.hide.removeAll { $0 == hidden } } }
                        .font(PhoneFont.caption).frame(minHeight: 44)
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("share-hide")
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(PhoneMessages.cardShareDetailsHeading())
            PhoneNoteLine(preview.details.isEmpty ? PhoneMessages.cardShareDetailsNone() : PhoneMessages.cardShareDetailsLead())
            ForEach(preview.details) { detail in
                HStack(spacing: PhoneTheme.space3) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(PhoneCardLinks.kindWords(detail.kind)) · \(PhoneMessages.cardShareDetailCount(count: detail.count))")
                            .font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                        Text(detail.kind == "key" ? PhoneMessages.cardShareKeyNeverShown() : detail.text ?? "")
                            .font(PhoneFont.mono).foregroundStyle(PhoneTheme.text).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("share-detail")
                    }
                    Spacer(minLength: 0)
                    if detail.kind != "key" {
                        Toggle(isOn: Binding(get: { detail.shown }, set: { on in
                            change { $0.show = on ? $0.show + [detail.id] : $0.show.filter { $0 != detail.id } }
                        })) { Text(PhoneMessages.cardShareDetailShow(text: detail.text ?? "")) }
                            .labelsHidden().accessibilityLabel(PhoneMessages.cardShareDetailShow(text: detail.text ?? ""))
                    }
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("share-details")
        if !preview.pictures.isEmpty {
            VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                PhoneSectionLabel(PhoneMessages.cardSharePicturesHeading())
                PhoneNoteLine(PhoneMessages.cardSharePicturesLead())
                ForEach(Array(preview.pictures.enumerated()), id: \.element.file) { index, picture in
                    Toggle(isOn: Binding(get: { picture.leftOut }, set: { out in
                        change { $0.leaveOut = out ? $0.leaveOut + [picture.file] : $0.leaveOut.filter { $0 != picture.file } }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(picture.alt.isEmpty ? PhoneMessages.cardSharePictureNumber(number: PhoneCardLinks.number(index + 1)) : picture.alt)
                                .font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                            Text(PhoneMessages.cardSharePictureLeaveOut()).font(PhoneFont.caption)
                        }
                    }
                }
            }
            .accessibilityElement(children: .contain).accessibilityIdentifier("share-pictures")
        }
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(PhoneMessages.cardShareName())
            PhoneNoteLine(PhoneMessages.cardShareNameLead())
            TextField(PhoneMessages.cardShareName(), text: $name)
                .textFieldStyle(.roundedBorder).focused($nameFocused).submitLabel(.done)
                .onChange(of: name) { _, typed in if typed.count > PhoneContract.shareName { name = String(typed.prefix(PhoneContract.shareName)) } }
                .onSubmit { nameFocused = false }
                .accessibilityLabel(PhoneMessages.cardShareName()).accessibilityIdentifier("share-name")
        }
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(PhoneMessages.cardShareStaysHeading())
            PhoneNoteLine(PhoneMessages.cardShareStays())
            if !preview.files.isEmpty { PhoneNoteLine(PhoneMessages.cardShareStaysFiles(names: preview.files.joined(separator: ", "))) }
            if preview.recordings { PhoneNoteLine(PhoneMessages.cardShareStaysRecordings()) }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("share-stays")
        if link == nil { lengthMenu(choices, allowance: session.cardLinks?.allowance ?? preview.allowance) }
        PhoneNoteLine(PhoneCardLinks.allowanceWords(session.cardLinks?.allowance ?? preview.allowance))
            .accessibilityIdentifier("share-allowance")
    }

    /// Link lasts: the lengths open now as an inline picker inside a menu, then the longer ones as buttons held off, since
    /// a menu picker draws no single choice unavailable.
    private func lengthMenu(_ choices: PhoneShareChoices, allowance: PhoneCardLinkAllowance) -> some View {
        let lengths = PhoneCardLinks.dayLengths(allowance)
        let picked = min(choices.days, allowance.days)
        let words = PhoneMessages.cardShareDayCount(count: picked)
        return Menu {
            Picker(PhoneMessages.cardShareDays(), selection: Binding(get: { picked }, set: { days in change { $0.days = days } })) {
                ForEach(lengths.filter(\.open)) { Text($0.words).tag($0.days) }
            }
            .pickerStyle(.inline)
            ForEach(lengths.filter { !$0.open }) { length in
                Button(length.words) {}.disabled(true)
            }
        } label: {
            HStack(spacing: 4) {
                Text(words)
                Image(systemName: "chevron.up.chevron.down").imageScale(.small)
            }
        }
        .accessibilityLabel(PhoneMessages.cardShareDays()).accessibilityValue(words)
        .accessibilityIdentifier("share-days")
    }

    private func linkSection(_ link: PhoneCardLink) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            Text(link.url).font(PhoneFont.mono).foregroundStyle(PhoneTheme.text).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("share-link-url")
            PhoneNoteLine(PhoneCardLinks.untilWords(link))
            Toggle(PhoneMessages.cardShareShowDecision(), isOn: Binding(get: { link.showDecision }, set: { on in showDecision(on) }))
                .disabled(busy).accessibilityIdentifier("share-show-decision")
            PhoneNoteLine(PhoneMessages.cardShareShowDecisionLead())
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("share-link")
    }

    private var foot: some View {
        PhoneChoiceRow {
            if let link {
                Button(PhoneMessages.cardShareEnd()) { end(link) }.buttonStyle(PhoneChoiceStyle(.danger))
                    .disabled(busy).accessibilityIdentifier("share-end")
                Button(PhoneMessages.cardShareUpdate()) { update(link) }.buttonStyle(PhoneChoiceStyle(.secondary))
                    .disabled(busy || preview == nil || !(link.changed || dirty)).accessibilityIdentifier("share-update")
                Button(copied ? PhoneMessages.cardShareCopied() : PhoneMessages.cardShareCopyLink()) {
                    UIPasteboard.general.string = link.url
                    copied = true
                }
                .buttonStyle(PhoneChoiceStyle(.primary)).accessibilityIdentifier("share-copy")
            } else {
                Button(PhoneMessages.cardShareCreate(), action: create).buttonStyle(PhoneChoiceStyle(.primary))
                    .disabled(busy || preview == nil || refusal == .disabled || refusal == .closed)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { createFrame = $0 }
                    .accessibilityIdentifier("share-create")
            }
        }
    }

    private func look(seen: String? = nil) -> [String: Any] {
        var fields: [String: Any] = ["style": host.style ?? "", "language": PhoneWords.language]
        if let seen { fields["seen"] = seen }
        return fields
    }

    private func build(_ next: PhoneShareChoices?) async {
        switch await session.sharePreview(opening.cardID, choices: next, look: look()) {
        case .made(let made):
            preview = made
            choices = made.choices
            if !nameFocused { name = made.choices.name ?? "" }
            link = made.link
        case .refused(let why): refusal = why
        }
    }

    private func change(_ edit: (inout PhoneShareChoices) -> Void) {
        guard var next = choices else { return }
        edit(&next)
        choices = next
        if link != nil { dirty = true }
        Task { await build(next) }
    }

    private func hide(_ text: String) {
        guard let hidden = choices?.hide, let next = PhoneCardLinks.hide(hidden, text) else { return }
        change { $0.hide = next }
    }

    private func nameEnded() {
        guard let next = typedChoices(), next != choices else { return }
        choices = next
        if link != nil { dirty = true }
        Task { await build(next) }
    }

    /// The name field writes into the choices only when it loses focus, and pressing Create link or Update link takes
    /// no focus, so both read the typed name from here.
    private func typedChoices() -> PhoneShareChoices? {
        guard var next = choices else { return nil }
        next.name = name.isEmpty ? nil : name
        return next
    }

    /// A card revised while the sheet was open: the computer refused to send what the author has not seen, so the page is
    /// drawn again from the card as it is now.
    private func refused(_ why: PhoneCardLinkRefusal) {
        refusal = why
        if why == .changed { Task { await build(choices) } }
    }

    private func create() {
        guard let choices = typedChoices() else { return }
        self.choices = choices
        busy = true; refusal = nil
        let from = createFrame
        Task {
            switch await session.createCardLink(opening.cardID, choices: choices, look: look(seen: preview?.digest)) {
            case .made(let made):
                link = made; dirty = false
                PhoneShareActivity.share(made.url, from: from)
            case .refused(let why): refused(why)
            }
            busy = false
        }
    }

    private func update(_ current: PhoneCardLink) {
        guard let choices = typedChoices() else { return }
        self.choices = choices
        busy = true; refusal = nil
        Task {
            switch await session.updateCardLink(current.id, choices: choices, look: look(seen: preview?.digest)) {
            case .made(let made): link = made; dirty = false
            case .refused(let why):
                refused(why)
                if why == .gone { link = nil }
            }
            busy = false
        }
    }

    private func end(_ current: PhoneCardLink) {
        busy = true; refusal = nil
        Task {
            switch await session.endCardLink(current.id) {
            case .made: link = nil
            case .refused(let why): refusal = why
            }
            busy = false
        }
    }

    private func showDecision(_ on: Bool) {
        guard let current = link else { return }
        busy = true
        Task {
            switch await session.showCardLinkDecision(current.id, on) {
            case .made(let made): link = made
            case .refused(let why): refusal = why
            }
            busy = false
        }
    }

    private func draw() {
        guard let preview else { return }
        host.draw(preview, theme: scheme == .dark ? "dark" : "light", colorTheme: colorTheme,
                  textScale: PhoneTextSize.scale(for: typeSize))
    }
}

/// The phone's own share sheet with the new link, as a popover from Create link on an iPad.
@MainActor enum PhoneShareActivity {
    static func share(_ url: String, from rect: CGRect) {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive }),
              let window = scene.windows.first(where: \.isKeyWindow) ?? scene.windows.first,
              var top = window.rootViewController else { return }
        while let presented = top.presentedViewController, !presented.isBeingDismissed { top = presented }
        let activity = UIActivityViewController(activityItems: [URL(string: url) ?? url], applicationActivities: nil)
        if let popover = activity.popoverPresentationController {
            popover.sourceView = window
            popover.sourceRect = rect == .zero ? CGRect(x: window.bounds.midX, y: window.bounds.midY, width: 0, height: 0) : rect
        }
        top.present(activity, animated: true)
    }
}

/// The Share sheet's finished page, drawn by the card host as the Mac's PreviewFrame draws it: the copy's markup in a
/// sandboxed frame with no script of the card's own. The page reports only its height and the words the author selects.
@MainActor @Observable final class PhoneSharePreviewHost: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    var height: CGFloat = 48
    /// The card stylesheet, which the computer builds the copy under; nil until the page has loaded.
    private(set) var style: String?
    /// The words last selected on the page, empty once the selection clears.
    private(set) var selection = ""
    @ObservationIgnored private var view: WKWebView?
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var waiting: PhoneJSON?

    func makeView() -> WKWebView {
        if let view { return view }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(PhoneShareAssets(), forURLScheme: "app-frame")
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cardHost")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.allowsLinkPreview = false
        view.isOpaque = false; view.backgroundColor = .clear; view.scrollView.backgroundColor = .clear
        view.scrollView.minimumZoomScale = 1; view.scrollView.maximumZoomScale = 1
        self.view = view
        view.loadHTMLString(CardWebHost.pageHTML, baseURL: nil)
        return view
    }

    func close() {
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "cardHost", contentWorld: .page)
        view?.stopLoading(); view?.navigationDelegate = nil; view = nil
    }

    func draw(_ preview: PhoneSharePreview, theme: String, colorTheme: PhoneDrawnTheme?, textScale: Double) {
        let value: PhoneJSON = .object(["title": .string(preview.title), "html": .string(preview.html), "theme": .string(theme),
                                        "colorTheme": colorTheme?.frameValue ?? .null, "language": .string(PhoneWords.language),
                                        "textScale": .number(textScale)])
        waiting = value
        send()
    }

    private func send() {
        guard loaded, let view, let waiting, let argument = try? waiting.foundation else { return }
        self.waiting = nil
        selection = ""
        view.callAsyncJavaScript("await window.phoneCard.preview(value)", arguments: ["value": argument], in: nil, in: .page, completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.callAsyncJavaScript("return window.phoneCard.stylesheet()", arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            if case .success(let value) = result, let style = value as? String { self.style = style }
            self.loaded = true
            self.send()
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url?.absoluteString ?? ""
        // Only the parent page and its one srcdoc child, as a card's body: even a meta refresh cannot leave the page.
        decisionHandler((url == "about:blank" || url == "about:srcdoc") && navigationAction.navigationType == .other ? .allow : .cancel)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        // The opaque child can see WebKit's handler too. It may never call the native host directly.
        guard message.frameInfo.isMainFrame, message.webView === view,
              let payload = try? PhoneJSON.read(message.body), let type = payload["type"].text else {
            // i18n-exempt: a refusal to a frame that may never call the host, not shown
            replyHandler(nil, "This frame has no native access."); return
        }
        switch type {
        case "drawn": height = max(48, min(100_000, payload["height"].numeric ?? 48)); replyHandler(true, nil)
        case "preview-selection": selection = payload["text"].text ?? ""; replyHandler(true, nil)
        default: replyHandler(true, nil)
        }
    }
}

/// The preview page's own files: the card host's script and the app's fonts, never the computer's files.
@MainActor final class PhoneShareAssets: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, url.scheme == "app-frame", url.pathComponents.count == 2 else {
            urlSchemeTask.didFailWithError(PhoneError.invalidReply); return
        }
        let name = url.lastPathComponent
        var found: (URL, String)?
        if url.host == "runtime", name == "CardHost.generated.js" {
            found = Bundle.main.url(forResource: "CardHost.generated", withExtension: "js").map { ($0, "text/javascript") }
        } else if url.host == "fonts", name.range(of: "^[a-z0-9-]+\\.woff2$", options: .regularExpression) != nil {
            found = Bundle.main.url(forResource: String(name.dropLast(6)), withExtension: "woff2").map { ($0, "font/woff2") }
        }
        guard let (file, type) = found, let data = try? Data(contentsOf: file) else { urlSchemeTask.didFailWithError(PhoneError.invalidReply); return }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": type, "Content-Length": String(data.count), "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff",
        ])!
        urlSchemeTask.didReceive(response); urlSchemeTask.didReceive(data); urlSchemeTask.didFinish()
    }
}

struct PhoneSharePreviewView: UIViewRepresentable {
    let host: PhoneSharePreviewHost
    func makeUIView(context: Context) -> WKWebView { host.makeView() }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
