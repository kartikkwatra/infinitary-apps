import InfinitaryKit
import LocalAuthentication
import SwiftUI
import UIKit

/// A task's browser to show over the app: from a request card's press, a card's browser strip or the task's record.
struct PhoneBrowserOpening: Identifiable, Equatable {
    let task: String
    /// The card it was opened from, whose steps and reply sit under the page.
    var card: String?
    /// The browser that card names, which may no longer be the task's.
    var from: PhoneBrowserFact.Handle?
    var id: String { task }

    init(task: String, card: PhoneCard? = nil) {
        self.task = task; self.card = card?.id
        let attachment = card?.value["attachment"] ?? .null
        if let session = attachment["session"].text, let generation = attachment["generation"].numeric {
            from = .init(session: session, generation: Int(generation))
        }
    }
}

extension PhoneBrowserGate {
    /// Face ID, a fingerprint or the passcode, asked afresh each time: no earlier answer is reused.
    static let phone = PhoneBrowserGate {
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = 0
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            return problem?.code == LAError.passcodeNotSet.rawValue ? .noLock : .no
        }
        let yes = (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: PhoneMessages.phoneBrowserConfirm())) == true
        return yes ? .yes : .no
    }
}

extension ReadOnlySession {
    func browserPage(_ task: String) -> PhoneBrowserPage { browserPage(task, gate: .phone) }
}

/// Reads and shows a task's browser while a view of it is in front: `viewer` names the view, since the record's tab and
/// the full screen share one page.
struct PhoneBrowserWatch: ViewModifier {
    let page: PhoneBrowserPage
    let session: ReadOnlySession
    let viewer: String
    let active: Bool
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        let watching = active && phase == .active && session.contact == "in-reach"
        content
            .task(id: watching) {
                guard watching else { await page.hide(viewer); return }
                await page.show(viewer)
                await session.follow(poll: .seconds(1)) { await page.refresh() }
            }
            .onDisappear { Task { await page.hide(viewer) } }
    }
}

/// The app switcher photographs the app as it leaves the front, and that picture holds no page.
private struct PhoneBrowserCover: ViewModifier {
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content.overlay { if phase != .active { PhoneTheme.background.ignoresSafeArea().accessibilityIdentifier("browser-cover") } }
    }
}

/// A task's browser over the whole screen (docs/ios.md, "A task's browser"): who drives it, its page, and while the
/// person holds it their touches, keys and answers.
struct PhoneBrowserScreen: View {
    let opening: PhoneBrowserOpening
    let session: ReadOnlySession
    let close: () -> Void
    @State private var page: PhoneBrowserPage
    @State private var keyboard = false
    @State private var zoomed = false
    @State private var typing = false
    @State private var address = ""
    @State private var returning = false
    @State private var asking = false
    @FocusState private var addressFocused: Bool
    @Environment(\.scenePhase) private var phase

    init(opening: PhoneBrowserOpening, session: ReadOnlySession, close: @escaping () -> Void) {
        self.opening = opening; self.session = session; self.close = close
        _page = State(initialValue: session.browserPage(opening.task))
    }

    private var card: PhoneCard? { opening.card.flatMap { id in session.cards.first { $0.id == id } } }
    private var fact: PhoneBrowserFact? { page.fact }

    var body: some View {
        VStack(spacing: 0) {
            topRow
            if let fact, fact.open { driverRow(fact); lines(fact) } else if let refusal = page.refusal { line(refusal, id: "browser-refusal") }
            content
            if let card { cardLine(card) }
        }
        .background(PhoneTheme.background)
        // The page keeps its size under the keyboard, and its picture moves instead.
        .ignoresSafeArea(.keyboard)
        .modifier(PhoneBrowserCover())
        .modifier(PhoneBrowserWatch(page: page, session: session, viewer: "screen", active: true))
        .onAppear { page.onCopied = { UIPasteboard.general.string = $0 } }
        .onChange(of: page.held) { _, held in if !held { keyboard = false; typing = false; returning = false } }
        .sheet(isPresented: $returning) { PhoneBrowserReturnSheet(page: page, giveBack: giveBack) }
        .sheet(isPresented: $asking) { if let card { PhoneBrowserCardSheet(card: card, session: session) } }
        // Contained, or this name would replace the name of everything inside it.
        .accessibilityElement(children: .contain).accessibilityIdentifier("browser-screen")
    }

    // MARK: The top

    private var topRow: some View {
        HStack(spacing: PhoneTheme.space2) {
            Button(PhoneMessages.phoneCommonClose(), action: close)
                .font(PhoneFont.callout).foregroundStyle(PhoneTheme.accent).buttonStyle(.plain).frame(minHeight: 44)
                .keyboardShortcut("w", modifiers: .command).accessibilityIdentifier("browser-close")
            Group {
                if typing { addressField } else { siteName }
            }.frame(maxWidth: .infinity)
            // A stopped browser has no menu, and its place stays so the site's name keeps the middle.
            if let fact, fact.open { menu(fact) } else { Color.clear.frame(width: 44, height: 44).accessibilityHidden(true) }
        }.padding(.horizontal, PhoneTheme.space4)
    }

    private var siteName: some View {
        Button {
            guard page.held else { return }
            address = fact?.url ?? ""; typing = true; addressFocused = true
        } label: {
            HStack(spacing: PhoneTheme.space2) {
                if fact?.notSecure == true {
                    Text(PhoneMessages.cardBrowserNotSecure()).font(PhoneFont.caption).foregroundStyle(PhoneTheme.warning)
                        .accessibilityIdentifier("browser-not-secure")
                }
                Text(fact?.site ?? PhoneMessages.phoneCardBrowser()).font(PhoneFont.headline).foregroundStyle(PhoneTheme.text)
                    .lineLimit(1).truncationMode(.middle)
            }.frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        // Disabled, the system would dim the site's name, which the person reads while they watch.
        .buttonStyle(.plain).allowsHitTesting(page.held).accessibilityRemoveTraits(page.held ? [] : .isButton)
        .keyboardShortcut("l", modifiers: .command)
        .accessibilityIdentifier("browser-site")
    }

    private var addressField: some View {
        TextField(PhoneMessages.cardBrowserAddress(), text: $address)
            .textFieldStyle(.phone).keyboardType(.URL).textContentType(.URL)
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .submitLabel(.go).focused($addressFocused)
            .onSubmit { let typed = address; typing = false; Task { await page.open(typed) } }
            .onChange(of: addressFocused) { _, focused in if !focused { typing = false } }
            // The whole address starts selected, so typing replaces it, as the desktop's does. SwiftUI puts the caret down
            // after this notice, so the selection waits for the next turn.
            .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidBeginEditingNotification)) { began in
                guard let field = began.object as? UITextField else { return }
                DispatchQueue.main.async {
                    guard addressFocused else { return }
                    field.selectedTextRange = field.textRange(from: field.beginningOfDocument, to: field.endOfDocument)
                }
            }
            .accessibilityIdentifier("browser-address")
    }

    private func menu(_ fact: PhoneBrowserFact) -> some View {
        Menu {
            if page.held {
                Button(PhoneMessages.cardBrowserBack()) { move(PhoneBrowserInput.go("back")) }.keyboardShortcut("[", modifiers: .command)
                Button(PhoneMessages.cardBrowserForward()) { move(PhoneBrowserInput.go("forward")) }.keyboardShortcut("]", modifiers: .command)
                Button(PhoneMessages.cardBrowserReload()) { move(PhoneBrowserInput.go("reload")) }.keyboardShortcut("r", modifiers: .command)
                if fact.pages.count > 1 {
                    Picker(PhoneMessages.phoneCardBrowser(), selection: Binding(get: { fact.page }, set: { move(PhoneBrowserInput.page($0)) })) {
                        ForEach(Array(fact.pages.enumerated()), id: \.offset) { at, one in
                            Text(one.title.isEmpty ? one.site : one.title).tag(at + 1)
                        }
                    }
                }
            }
            if zoomed { Button(PhoneMessages.cardBrowserFit()) { zoomed = false } }
            Button(PhoneMessages.cardBrowserCopyAddress()) { UIPasteboard.general.string = fact.url }
            Button(PhoneMessages.cardBrowserStop(), role: .destructive) { Task { await page.stop() } }.disabled(!session.canChange)
        } label: {
            Image(systemName: "ellipsis").font(PhoneFont.headline).foregroundStyle(PhoneTheme.accent).frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(PhoneMessages.cardBrowserMore()).accessibilityIdentifier("browser-menu")
    }

    private func move(_ input: [String: Any]) { Task { await page.move(input) } }

    // MARK: Who drives, and the lines under it

    private func driverRow(_ fact: PhoneBrowserFact) -> some View {
        ViewThatFits(in: .horizontal) {
            // The stack shares its room evenly, which would fold the button's words onto two lines beside empty space.
            HStack(spacing: PhoneTheme.space3) { driverWords; Spacer(minLength: 0); controls(fact).fixedSize() }
            VStack(alignment: .leading, spacing: 0) { driverWords.padding(.top, PhoneTheme.space2); controls(fact) }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, PhoneTheme.space4)
        .background(PhoneBrowserDriverMark.tint(page.driver))
        .overlay(alignment: .bottom) { Rectangle().fill(PhoneTheme.line).frame(height: 1) }
    }

    private var driverWords: some View { PhoneBrowserDriverMark(driver: page.driver) }

    private func controls(_ fact: PhoneBrowserFact) -> some View {
        HStack(spacing: PhoneTheme.space2) {
            if page.held && !typing {
                Button { keyboard.toggle() } label: {
                    Image(systemName: keyboard ? "keyboard.chevron.compact.down" : "keyboard").font(PhoneFont.callout)
                        .foregroundStyle(PhoneTheme.secondary).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(keyboard ? PhoneMessages.phoneAppHideKeyboard() : PhoneMessages.phoneBrowserShowKeyboard())
                .accessibilityIdentifier("browser-keyboard")
            }
            PhoneBrowserControl(page: page, session: session) {} giveBack: { if fact.own { giveBack() } else { returning = true } }
        }
    }

    @ViewBuilder private func lines(_ fact: PhoneBrowserFact) -> some View {
        if let words = PhoneBrowserWords.stale(fact, from: opening.from) { line(words, id: "browser-stale") }
        if session.contact != "in-reach" { line(PhoneMessages.phoneBrowserOutOfReach(computer: session.mac.name), id: "browser-reach") }
        if let words = PhoneBrowserWords.notice(fact, driver: page.driver) {
            line(words, id: "browser-notice", http: fact.httpOffer)
        }
        if let refusal = page.refusal { line(refusal, id: "browser-refusal", http: page.overHttp) }
        if let question = PhoneBrowserWords.question(fact) {
            VStack(alignment: .leading, spacing: 0) {
                words(question.words).padding(.top, PhoneTheme.space2).accessibilityIdentifier("browser-question")
                if question.allows || question.declines {
                    PhoneChoiceRow {
                        if question.declines {
                            Button(PhoneMessages.cardBrowserNotNow()) { Task { await page.answer(question.id, "not-now") } }
                                .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("browser-not-now")
                        }
                        if question.allows {
                            Button(PhoneMessages.cardBrowserAllowOnce()) { Task { await page.answer(question.id, "allow") } }
                                .buttonStyle(PhoneChoiceStyle(.primary)).accessibilityIdentifier("browser-allow")
                        }
                    }.disabled(page.busy || !session.canChange)
                }
            }.padding(.horizontal, PhoneTheme.space4)
        } else if let told = PhoneBrowserWords.told(fact) { line(told, id: "browser-told") }
        if fact.heldElsewhere { line(PhoneMessages.phoneBrowserHeldElsewhere(), id: "browser-elsewhere") }
        if fact.held && !fact.own { line(PhoneMessages.cardBrowserCrewmateCannotSee(), id: "browser-hidden") }
    }

    private func words(_ text: String) -> some View {
        Text(text).font(PhoneFont.summary).foregroundStyle(PhoneTheme.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func line(_ text: String, id: String, http: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            words(text).accessibilityIdentifier(id)
            if let http {
                Button(PhoneMessages.cardBrowserOpenOverHttp()) { Task { await page.open(http, http: true) } }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(!page.held || !session.canChange).accessibilityIdentifier("browser-http")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space2)
    }

    // MARK: The page

    @ViewBuilder private var content: some View {
        if let fact, fact.open {
            PhoneBrowserSurface(page: page, takesInput: true, keysAway: fact.dialog != nil || typing || returning || asking || phase != .active,
                                keyboard: $keyboard, zoomed: $zoomed)
                .overlay { if page.picture == nil && session.contact == "in-reach" { ProgressView().tint(PhoneTheme.secondary) } }
                .overlay(alignment: .top) {
                    if page.held, let dialog = fact.dialog { PhoneBrowserDialogView(dialog: dialog, page: page).id(dialog.id) }
                }
                .background(PhoneTheme.surface)
                .ignoresSafeArea(.keyboard)
        } else { PhoneBrowserAbsent(page: page, session: session).frame(maxHeight: .infinity) }
    }

    private func giveBack() {
        let id = card?.id
        let words = id.flatMap { session.cardDrafts.words[$0] }?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        Task {
            guard await page.returnControl(words: words) else { return }
            returning = false
            if let id, !words.isEmpty { session.cardDrafts.type(id, words: "") }
            // A request's card goes with Return control, so the app under it is what comes next.
            if id != nil { close() }
        }
    }

    // MARK: The request's card

    /// The card's steps and reply behind one line under the page, as the desktop's narrow window folds them.
    private func cardLine(_ card: PhoneCard) -> some View {
        Button { asking = true } label: {
            HStack(spacing: PhoneTheme.space2) {
                Text(card.title).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text).lineLimit(2).multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                PhoneSymbol.rowChevron.foregroundStyle(PhoneTheme.muted)
            }.padding(.horizontal, PhoneTheme.space4).frame(minHeight: 52).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .background(PhoneTheme.background)
        .overlay(alignment: .top) { Rectangle().fill(PhoneTheme.line).frame(height: 1) }
        .accessibilityIdentifier("browser-card")
    }
}

/// Who drives the browser, in the desktop's words and colors.
struct PhoneBrowserDriverMark: View {
    let driver: String

    static func tint(_ driver: String) -> Color {
        switch driver {
        case "waiting": PhoneTheme.warning.opacity(0.14)
        case "captain": PhoneTheme.captain.opacity(0.14)
        default: .clear
        }
    }
    private var dot: Color {
        switch driver {
        case "crewmate", "taking": PhoneTheme.accent
        case "waiting": PhoneTheme.warning
        case "captain": PhoneTheme.captain
        default: PhoneTheme.idle
        }
    }
    var body: some View {
        HStack(spacing: PhoneTheme.space2) {
            Circle().fill(dot).frame(width: 8, height: 8).accessibilityHidden(true)
            Text(PhoneBrowserWords.driver(driver)).font(PhoneFont.summary).foregroundStyle(PhoneTheme.text)
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("browser-driver")
        }
    }
}

/// Take control, or Return control while the person holds the page.
struct PhoneBrowserControl: View {
    let page: PhoneBrowserPage
    let session: ReadOnlySession
    let taken: () -> Void
    let giveBack: () -> Void

    var body: some View {
        if page.held {
            Button(page.fact?.own == true ? PhoneMessages.cardBrowserClosePage() : PhoneMessages.cardBrowserReturnControl(), action: giveBack)
                .buttonStyle(PhoneChoiceStyle(.primary)).disabled(page.busy || !session.canChange).accessibilityIdentifier("browser-return")
        } else {
            // Filled only while the crewmate waits on the person, as the desktop draws it.
            Button(PhoneMessages.cardBrowserTakeControl()) { Task { await page.takeControl(); if page.held { taken() } } }
                .buttonStyle(PhoneChoiceStyle(primary: page.driver == "waiting")).disabled(page.busy || page.driver == "taking" || !session.canChange)
                .accessibilityIdentifier("browser-take")
        }
    }
}

/// What stands in the page's place: an older computer's update words, no browser, or why it stopped and Open again.
struct PhoneBrowserAbsent: View {
    let page: PhoneBrowserPage
    let session: ReadOnlySession

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space3) {
            // What a computer can show is known only once it has answered.
            if session.contact == "in-reach", let update = page.needsUpdate {
                Text(update).foregroundStyle(PhoneTheme.text).accessibilityIdentifier("browser-update")
            } else if let fact = page.fact, !fact.open {
                let words = PhoneBrowserWords.stopped(fact)
                Text(words.lead).foregroundStyle(PhoneTheme.text).accessibilityIdentifier("browser-stopped")
                Text(words.detail).font(PhoneFont.summary).foregroundStyle(PhoneTheme.secondary)
                if fact.opensAgain {
                    Button(PhoneMessages.cardBrowserOpenAgain()) { Task { await page.openAgain() } }
                        .buttonStyle(PhoneChoiceStyle(.primary)).disabled(page.busy || !session.canChange).accessibilityIdentifier("browser-open-again")
                    Text(PhoneMessages.cardBrowserOpenAgainCaption()).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                }
            } else if page.read {
                Text(PhoneMessages.cardBrowserNone(place: page.place)).foregroundStyle(PhoneTheme.secondary).accessibilityIdentifier("browser-none")
            } else if session.contact == "in-reach" { ProgressView() }
            else { Text(PhoneMessages.phoneBrowserOutOfReach(computer: session.mac.name)).foregroundStyle(PhoneTheme.secondary) }
        }
        .font(PhoneFont.callout).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: PhoneColumn.width, alignment: .leading).padding(PhoneTheme.space4)
    }
}

/// The return question: what later tasks may do with the site's sign-in, and a page kept from the crewmate.
private struct PhoneBrowserReturnSheet: View {
    @Bindable var page: PhoneBrowserPage
    let giveBack: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var height: CGFloat = 280

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneTheme.space4) {
                    if let fact = page.fact, fact.kept {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(PhoneMessages.cardBrowserRuleLegend(place: page.place, site: fact.ruleSite))
                                .font(PhoneFont.callout).foregroundStyle(PhoneTheme.text).padding(.bottom, 4)
                                .accessibilityIdentifier("browser-rule")
                            rule(PhoneMessages.cardBrowserRuleAutomatic(), true, id: "browser-rule-automatic")
                            rule(PhoneMessages.cardBrowserRuleAsk(), false, id: "browser-rule-ask")
                        }
                    }
                    if page.fact?.canHide == true {
                        Toggle(isOn: $page.hidePage) { Text(PhoneMessages.cardBrowserHidePage()).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text) }
                            .tint(PhoneTheme.accent).accessibilityIdentifier("browser-hide-page")
                    }
                    Text(PhoneMessages.cardBrowserReturnNotice()).font(PhoneFont.summary).foregroundStyle(PhoneTheme.secondary)
                    if let refusal = page.refusal {
                        Text(refusal).font(PhoneFont.summary).foregroundStyle(PhoneTheme.warning).accessibilityIdentifier("browser-return-refusal")
                    }
                    PhoneChoiceRow {
                        Button(PhoneMessages.cardBrowserReturnControl(), action: giveBack).buttonStyle(PhoneChoiceStyle(.primary))
                            .disabled(page.busy).keyboardShortcut(.defaultAction).accessibilityIdentifier("browser-return-confirm")
                    }
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: PhoneColumn.width, alignment: .leading)
                .padding(PhoneTheme.space5).frame(maxWidth: .infinity)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 + 64 }
            }
            .phoneTitle(PhoneMessages.cardBrowserReturnControl())
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(PhoneMessages.phoneCommonCancel()) { dismiss() }.keyboardShortcut(.cancelAction).accessibilityIdentifier("browser-return-cancel")
                }
            }
        }
        .presentationDetents([.height(height), .large]).phoneSheetSurface()
        // Never the system's glass: the page behind may be white under the dark look, and its color would show through the words.
        .presentationBackground(PhoneTheme.panel)
    }

    private func rule(_ words: String, _ value: Bool, id: String) -> some View {
        Button { page.automatic = value } label: {
            HStack(spacing: PhoneTheme.space3) {
                Image(systemName: page.automatic == value ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(page.automatic == value ? PhoneTheme.accent : PhoneTheme.secondary)
                Text(words).foregroundStyle(PhoneTheme.text)
            }.font(PhoneFont.callout).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(page.automatic == value ? .isSelected : []).accessibilityIdentifier(id)
    }
}

/// A page's dialog over its picture, which takes no touch while it shows.
private struct PhoneBrowserDialogView: View {
    let dialog: PhoneBrowserFact.Dialog
    let page: PhoneBrowserPage
    @State private var text: String
    @State private var answering = false
    @FocusState private var focused: Bool

    init(dialog: PhoneBrowserFact.Dialog, page: PhoneBrowserPage) {
        self.dialog = dialog; self.page = page; _text = State(initialValue: dialog.answer)
    }

    var body: some View {
        ZStack(alignment: .top) {
            PhoneTheme.background.opacity(0.6)
            VStack(alignment: .leading, spacing: PhoneTheme.space3) {
                Text(PhoneMessages.cardBrowserDialogSays(site: dialog.site)).font(PhoneFont.headline).foregroundStyle(PhoneTheme.text)
                    .accessibilityAddTraits(.isHeader)
                ViewThatFits(in: .vertical) { message; ScrollView { message } }
                if dialog.kind == "prompt" {
                    TextField(PhoneMessages.cardBrowserDialogAnswer(), text: $text).textFieldStyle(.phone)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().focused($focused).submitLabel(.done)
                        .onSubmit { answer(true) }.accessibilityIdentifier("browser-dialog-answer")
                }
                PhoneChoiceRow {
                    if dialog.kind != "alert" {
                        Button(PhoneMessages.cardBrowserDialogCancel()) { answer(false) }.buttonStyle(PhoneChoiceStyle(.secondary))
                            .keyboardShortcut(.cancelAction).accessibilityIdentifier("browser-dialog-cancel")
                    }
                    Button(PhoneMessages.cardBrowserDialogOk()) { answer(true) }.buttonStyle(PhoneChoiceStyle(.primary))
                        .keyboardShortcut(.defaultAction).accessibilityIdentifier("browser-dialog-ok")
                }.disabled(answering)
            }
            .padding(PhoneTheme.space4)
            .background(PhoneTheme.panel, in: RoundedRectangle(cornerRadius: PhoneTheme.cardRadius, style: .continuous))
            .frame(maxWidth: 420).padding(PhoneTheme.space4)
        }
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal).accessibilityIdentifier("browser-dialog")
        .onAppear { focused = dialog.kind == "prompt" }
    }

    private var message: some View {
        Text(dialog.message).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary).frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("browser-dialog-message")
    }

    private func answer(_ accept: Bool) {
        guard !answering else { return }
        answering = true
        Task { await page.answerDialog(dialog.id, accept: accept, text: dialog.kind == "prompt" ? text : nil); answering = false }
    }
}

/// The request card's own steps, thread and reply, over the page.
private struct PhoneBrowserCardSheet: View {
    let card: PhoneCard
    let session: ReadOnlySession
    /// Made as the sheet appears: the page behind draws this view anew with each picture, and a body made in `init` would
    /// join the card's draft every time.
    @State private var host: CardWebHost?
    @State private var sending = false
    @State private var problem: String?
    @FocusState private var typing: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    private var words: Binding<String> {
        Binding(get: { session.cardDrafts.words[card.id] ?? "" }, set: { session.cardDrafts.type(card.id, words: $0) })
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneTheme.space4) {
                    Text(card.title).font(PhoneFont.title).foregroundStyle(PhoneTheme.text).accessibilityAddTraits(.isHeader)
                    if let host {
                        CardWebView(host: host).frame(height: host.height)
                            .accessibilityElement(children: .contain).accessibilityIdentifier("browser-card-body")
                    }
                    PhoneCardThread(messages: PhoneCardPane.messages(card, session), working: false)
                }.padding(PhoneTheme.space4).frame(maxWidth: PhoneColumn.width).frame(maxWidth: .infinity)
            }
            .safeAreaInset(edge: .bottom) { if card.takesReplies { reply } }
            .phoneTitle(PhoneCardWords.threadCard)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(PhoneMessages.phoneCommonClose()) { dismiss() }.keyboardShortcut(.cancelAction).accessibilityIdentifier("browser-card-close")
                }
            }
        }
        .phoneSheetSurface()
        .presentationBackground(PhoneTheme.panel)
        .onAppear {
            guard host == nil else { return }
            let made = PhoneCardPane.bodyHost(card, session, session.cardDrafts.fill(card.id))
            made.onLink = { openURL($0) }
            host = made
        }
        .onChange(of: typing) { _, holds in session.cardDrafts.typing(card.id, holds) }
        .onDisappear { session.cardDrafts.typing(card.id, false); host?.close(); host = nil }
        .task { await session.follow { try? await session.readThread(card.id) } }
    }

    private var reply: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            if let problem { Text(problem).font(PhoneFont.caption).foregroundStyle(PhoneTheme.warning) }
            HStack(alignment: .bottom, spacing: PhoneTheme.space2) {
                TextField(PhoneCardWords.replyHint, text: words, axis: .vertical).lineLimit(1...5)
                    .textFieldStyle(.phone).focused($typing).accessibilityIdentifier("browser-card-reply")
                Button(PhoneMessages.phoneCommonSend(), action: send).buttonStyle(PhoneChoiceStyle(.primary))
                    .disabled(sending || !session.canChange || words.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .keyboardShortcut(.return, modifiers: .command).accessibilityIdentifier("browser-card-send")
            }
        }.padding(PhoneTheme.space4).background(PhoneTheme.panel)
    }

    private func send() {
        let text = words.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let host, !text.isEmpty, text.utf16.count <= PhoneLimits.reply else { return }
        sending = true; problem = nil
        Task {
            defer { sending = false }
            do {
                let snapshot = try await host.submissionReading()
                let before = PhoneIntentLedger.captainMessages(session.threads[card.id])
                let answers = PhoneCardPane.sendable(snapshot.value["answers"].list, session)
                words.wrappedValue = ""
                try await session.change(.reply(card: card.id, text: text, before: before), .reply,
                                         [.string(card.id), .object(["text": .string(text), "answers": .array(answers)]),
                                          card.submission(reading: snapshot.value, fresh: snapshot.fresh), .bool(false)],
                                         restore: { words.wrappedValue = text })
            } catch { problem = error.localizedDescription }
        }
    }
}

/// The record's Browser tab: the page as it is now and who drives it. The full screen takes the touches.
struct PhoneBrowserTab: View {
    let task: PhoneTask
    let session: ReadOnlySession
    let open: () -> Void
    @State private var page: PhoneBrowserPage
    @State private var keyboard = false
    @State private var zoomed = false
    /// The full screen or a sheet over the record watches instead.
    let covered: Bool

    init(task: PhoneTask, session: ReadOnlySession, covered: Bool, open: @escaping () -> Void) {
        self.task = task; self.session = session; self.covered = covered; self.open = open
        _page = State(initialValue: session.browserPage(task.id))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space3) {
            if let fact = page.fact, fact.open {
                Text(fact.site).font(PhoneFont.headline).foregroundStyle(PhoneTheme.text).lineLimit(1).truncationMode(.middle)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: PhoneTheme.space3) { PhoneBrowserDriverMark(driver: page.driver); Spacer(minLength: 0); control.fixedSize() }
                    VStack(alignment: .leading, spacing: PhoneTheme.space2) { PhoneBrowserDriverMark(driver: page.driver); control }
                }
                if let notice = PhoneBrowserWords.notice(fact, driver: page.driver) {
                    Text(notice).font(PhoneFont.summary).foregroundStyle(PhoneTheme.secondary).fixedSize(horizontal: false, vertical: true)
                }
                if fact.heldElsewhere {
                    Text(PhoneMessages.phoneBrowserHeldElsewhere()).font(PhoneFont.summary).foregroundStyle(PhoneTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let refusal = page.refusal {
                    Text(refusal).font(PhoneFont.summary).foregroundStyle(PhoneTheme.warning).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("browser-refusal")
                }
                Button(action: open) {
                    PhoneBrowserSurface(page: page, takesInput: false, keysAway: true, keyboard: $keyboard, zoomed: $zoomed)
                        .allowsHitTesting(false)
                        .aspectRatio(page.picture.map { $0.width / $0.height } ?? 1.6, contentMode: .fit)
                        .background(PhoneTheme.surface)
                        .overlay { if page.picture == nil { ProgressView().tint(PhoneTheme.secondary) } }
                        .clipShape(RoundedRectangle(cornerRadius: PhoneTheme.controlRadius, style: .continuous))
                        .contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("browser-tab-page")
            } else {
                if let refusal = page.refusal { Text(refusal).font(PhoneFont.summary).foregroundStyle(PhoneTheme.warning) }
                PhoneBrowserAbsent(page: page, session: session).padding(-PhoneTheme.space4)
            }
        }
        .modifier(PhoneBrowserCover())
        .modifier(PhoneBrowserWatch(page: page, session: session, viewer: "tab", active: !covered))
    }

    /// The page opens over the record as soon as it is the person's.
    @ViewBuilder private var control: some View {
        if page.held {
            Button(PhoneMessages.phoneCardOpenBrowser(), action: open).buttonStyle(PhoneChoiceStyle(.primary)).accessibilityIdentifier("browser-tab-open")
        } else { PhoneBrowserControl(page: page, session: session, taken: open) {} }
    }
}
