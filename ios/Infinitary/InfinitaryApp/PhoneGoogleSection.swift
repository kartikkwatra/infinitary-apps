import InfinitaryKit
import SafariServices
import SwiftUI
import UniformTypeIdentifiers

/// INF-3454's phone part, the captain's choices where=settings ("A Google row in the phone's Settings, showing who is
/// signed in, with Sign in and Sign out") and how=catch ("Catch it in the app, with pasting the address as the
/// fallback, like the computers"); docs/ios.md, "Google in Settings". The sign-in and Google's keys stay on the
/// computer: this row shows its notice and page, and passes the browser's return back. INF-6342, the captain's choice
/// setup-on-phone ("Bring the client file setup to the phone itself"): the row shows the computer's client states, and
/// its setup opens Google's page and hands the client file it makes to the computer, which keeps its secret.
struct PhoneGoogleSection: View {
    let session: ReadOnlySession
    @Bindable var google: PhoneGoogle
    @State private var address = ""
    /// The account whose sign-out waits for its confirm.
    @State private var signingOut: PhoneIntegrations.Row?
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    private var mac: String { session.mac.name }
    /// The setup and Google's notice share one sheet, so a kept file swaps one for the other.
    private var sheet: Binding<PhoneGoogleSheet?> {
        Binding(get: {
            switch google.stage {
            case .setup: .setup
            case .notice: .notice
            default: nil
            }
        }, set: { if $0 == nil { google.declineSetup(); google.declineNotice() } })
    }
    private var pageUp: Binding<Bool> {
        Binding(get: { google.showing != nil }, set: { if !$0 { google.showing = nil } })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            Text(PhoneGoogleWords.name).font(PhoneFont.headline)
            switch google.stage {
            case .waiting(let page, let caught): waiting(page: page, caught: caught)
            case .idle, .notice, .setup: standing
            }
            if let problem = google.problem {
                Text(problem).font(PhoneFont.callout).foregroundStyle(PhoneTheme.warning)
                    .accessibilityIdentifier("google-problem")
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("google-section")
        // Back from Google Cloud, the computer checks Google again (docs/ios.md, "Google in Settings").
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, google.returning { Task { await google.returned() } }
        }
        .onChange(of: google.cleared) { _, said in
            if let said { AccessibilityNotification.Announcement(said).post() }
        }
        .sheet(item: sheet) { shown in
            switch shown {
            case .setup: PhoneGoogleSetup(google: google, computer: mac)
            case .notice: PhoneGoogleNotice(google: google)
            }
        }
        .sheet(isPresented: pageUp) {
            if let url = google.showing { PhoneSignInPageView(url: url).ignoresSafeArea() }
        }
        .confirmationDialog(PhoneMessages.phoneGoogleSignOutAsk(computer: mac), isPresented: signOutAsked, titleVisibility: .visible,
                            presenting: signingOut) { row in
            Button(PhoneMessages.phoneGoogleSignOut(), role: .destructive) { Task { await google.signOut(row) } }
                .accessibilityIdentifier("google-sign-out-confirm")
        } message: { row in
            // Removing one account deletes the Google content read through every one, so with another standing it says so.
            Text(google.rows.count > 1
                 ? PhoneMessages.integrationsGoogleRemoveOthers(account: row.account ?? PhoneGoogleWords.name)
                 : PhoneMessages.phoneGoogleSignOutWarning())
        }
    }

    private var signOutAsked: Binding<Bool> {
        Binding(get: { signingOut != nil }, set: { if !$0 { signingOut = nil } })
    }

    @ViewBuilder private var standing: some View {
        if google.rows.isEmpty {
            Text(PhoneMessages.phoneGoogleInvite(computer: mac))
                .font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
        }
        // One row per Google account, the first account first (docs/ios.md, "Google in Settings").
        ForEach(google.rows, id: \.id) { row in account(row) }
        if google.homeTakesReturn {
            PhoneChoiceRow {
                if google.rows.isEmpty, google.addNeedsSetup {
                    Button(PhoneMessages.integrationsGoogleSetUp()) { address = ""; google.begin() }
                        .buttonStyle(PhoneChoiceStyle(.primary))
                        .disabled(google.busy || !session.canChange)
                        .accessibilityIdentifier("google-set-up")
                } else if google.rows.isEmpty {
                    signIn(PhoneMessages.phoneGoogleSignIn())
                } else if google.canAdd {
                    Button(PhoneMessages.phoneGoogleAddAccount()) { address = ""; google.begin() }
                        .buttonStyle(PhoneChoiceStyle(.secondary))
                        .disabled(google.busy || !session.canChange)
                        .accessibilityIdentifier("google-add-account")
                }
            }
        } else if google.rows.isEmpty {
            Text(PhoneGoogleWords.updateThere(mac)).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                .accessibilityIdentifier("google-update-there")
        }
    }

    /// One Google account's row: who is signed in, its client state and next step, and its sign-out.
    @ViewBuilder private func account(_ row: PhoneIntegrations.Row) -> some View {
        let state = google.clientState(of: row)
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            Text(row.account.map { PhoneMessages.phoneGoogleSignedInAs(account: $0, computer: mac) } ?? PhoneMessages.phoneGoogleSignedIn(computer: mac))
                .font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                .accessibilityIdentifier("google-account")
            if let state {
                Text(state.words).font(PhoneFont.callout)
                    .foregroundStyle(state.tone == .danger ? PhoneTheme.danger
                                     : state.tone == .warning ? PhoneTheme.warning : PhoneTheme.secondary)
                    .accessibilityIdentifier("google-client-state")
                Text(google.waitingDetail(of: row) ?? state.detail).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    .accessibilityIdentifier("google-client-detail")
            } else if row.health == "needs_reauth" {
                Text(PhoneMessages.phoneGoogleSignInAgainNeeded()).font(PhoneFont.callout).foregroundStyle(PhoneTheme.warning)
            }
            if let cleared = google.cleared, google.returnRow == row.id, state?.next.link == nil {
                Text(cleared).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    .accessibilityIdentifier("google-client-cleared")
            }
            PhoneChoiceRow {
                if let state {
                    Button(google.checking && google.returnRow == row.id ? PhoneMessages.integrationsGoogleChecking() : state.nextWords) {
                        address = ""
                        switch state.next {
                        case .open(let link), .turnOn(let link): google.pressedGoogleCloud(row); openURL(link)
                        case .setUpAgain: google.beginSetup(row)
                        case .signInAgain: google.begin(row)
                        }
                    }
                    .buttonStyle(PhoneChoiceStyle(state.tone == .quiet ? .secondary : .primary))
                    .disabled(google.checking || (state.next.link == nil && (google.busy || !session.canChange || !google.homeTakesReturn)))
                    .accessibilityIdentifier("google-client-next")
                } else if row.health == "needs_reauth" { signIn(PhoneMessages.phoneGoogleSignInAgain(), row: row) }
                Button(PhoneMessages.phoneGoogleSignOut()) { signingOut = row }
                    .buttonStyle(PhoneChoiceStyle(.secondary))
                    .disabled(google.busy || !session.canChange)
                    .accessibilityIdentifier("google-sign-out")
            }
            if let other = google.other, other.connection == row.id { offer(other, row: row) }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("google-row-\(row.id)")
    }

    /// A sign-in on this row came back as another account: the row stays, and the person adds that account or lets it go.
    @ViewBuilder private func offer(_ other: PhoneIntegrations.OtherAccount, row: PhoneIntegrations.Row) -> some View {
        Text(PhoneMessages.integrationsGoogleOtherAccountLead(account: other.account, row: row.account ?? PhoneGoogleWords.name))
            .font(PhoneFont.callout).foregroundStyle(PhoneTheme.text)
            .accessibilityIdentifier("google-other-account")
        PhoneChoiceRow {
            Button(PhoneMessages.integrationsGoogleOtherAccountAdd(account: other.account)) { Task { await google.answerOther(add: true) } }
                .buttonStyle(PhoneChoiceStyle(.primary)).disabled(google.busy || !session.canChange)
                .accessibilityIdentifier("google-other-add")
            Button(PhoneMessages.integrationsGoogleOtherAccountNotNow()) { Task { await google.answerOther(add: false) } }
                .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(google.busy || !session.canChange)
                .accessibilityIdentifier("google-other-not-now")
        }
    }

    private func signIn(_ words: String, row: PhoneIntegrations.Row? = nil) -> some View {
        Button(words) { address = ""; google.begin(row) }
            .buttonStyle(PhoneChoiceStyle(.primary))
            .disabled(google.busy || !session.canChange || !google.homeTakesReturn)
            .accessibilityIdentifier("google-sign-in")
    }

    @ViewBuilder private func waiting(page: PhoneSignInPage?, caught: Bool) -> some View {
        Text(PhoneGoogleWords.waiting).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
            .accessibilityIdentifier("google-waiting")
        PhoneChoiceRow {
            Button(PhoneGoogleWords.again) { google.openAgain() }
                .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(page == nil)
                .accessibilityIdentifier("google-open-again")
            Button(PhoneGoogleWords.stop) { Task { await google.cancel() } }
                .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(google.busy)
                .accessibilityIdentifier("google-cancel")
        }
        if page != nil, !caught {
            Text(PhoneGoogleWords.pasteLead).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
            TextField(PhoneGoogleWords.pastePlaceholder, text: $address)
                .textFieldStyle(.phone).keyboardType(.URL)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.send).onSubmit(send)
                .accessibilityLabel(PhoneGoogleWords.pasteLabel)
                .accessibilityIdentifier("google-paste")
            if let refused = google.refused {
                Text(refused).font(PhoneFont.callout).foregroundStyle(PhoneTheme.danger)
                    .accessibilityIdentifier("google-paste-refused")
            }
            PhoneChoiceRow {
                Button(PhoneGoogleWords.send(mac), action: send)
                    .buttonStyle(PhoneChoiceStyle(.primary))
                    .disabled(google.busy || address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("google-paste-send")
            }
        }
    }

    private func send() { Task { await google.paste(address) } }
}

private enum PhoneGoogleSheet: Identifiable {
    case setup, notice
    var id: Self { self }
}

/// The setup of the person's own Google client, in the computer's Settings words: Google's page opens in the browser,
/// where the person makes a Desktop app client, and the file Google gives for it is chosen or pasted here. The file
/// goes to the computer whole, which keeps its secret in Secrets; the field clears either way.
private struct PhoneGoogleSetup: View {
    let google: PhoneGoogle
    let computer: String
    @Environment(\.openURL) private var openURL
    @State private var file = ""
    @State private var chosen: String?
    @State private var choosing = false
    @State private var unread: String?

    private var refused: Bool { google.client?.refused != nil }
    private var filled: Bool { !file.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneTheme.space4) {
                    if refused {
                        Text(PhoneMessages.integrationsGoogleStoppedDetail()).font(PhoneFont.callout)
                            .foregroundStyle(PhoneTheme.danger).accessibilityIdentifier("google-setup-refused")
                    }
                    Text(PhoneMessages.integrationsGoogleSetupLead()).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    step(1, PhoneMessages.integrationsGoogleSetupStepPage())
                    VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                        ForEach([PhoneMessages.integrationsGoogleSetupStepName(), PhoneMessages.integrationsGoogleSetupStepPolicy(),
                                 PhoneMessages.integrationsGoogleSetupStepContinue()], id: \.self) { line in
                            Text("• " + line)
                        }
                        Text(PhoneMessages.integrationsGoogleSetupStepLeave())
                    }
                    .font(PhoneFont.callout).foregroundStyle(PhoneTheme.text).padding(.leading, PhoneTheme.space4)
                    .accessibilityIdentifier("google-setup-page-steps")
                    PhoneChoiceRow {
                        Button(PhoneMessages.integrationsGoogleSetupOpenPage()) {
                            if let url = URL(string: PhoneGoogleWords.setupPage) { openURL(url) }
                        }
                        .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("google-setup-page")
                    }
                    step(2, PhoneMessages.phoneGoogleSetupStepFile())
                    SecureField(PhoneMessages.integrationsGoogleSetupField(), text: $file)
                        .textFieldStyle(.phone).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .onChange(of: file) { if chosen != nil, $1.isEmpty { chosen = nil } }
                        .accessibilityLabel(PhoneMessages.integrationsGoogleSetupField())
                        .accessibilityIdentifier("google-setup-file")
                    PhoneChoiceRow {
                        Button(PhoneMessages.integrationsGoogleSetupChoose()) { choosing = true }
                            .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(google.busy)
                            .accessibilityIdentifier("google-setup-choose")
                    }
                    if let chosen {
                        Text(PhoneMessages.integrationsGoogleSetupChosen(name: chosen)).font(PhoneFont.callout)
                            .foregroundStyle(PhoneTheme.secondary).accessibilityIdentifier("google-setup-chosen")
                    }
                    if let problem = unread ?? google.setupProblem {
                        Text(problem).font(PhoneFont.callout).foregroundStyle(PhoneTheme.danger)
                            .accessibilityIdentifier("google-setup-problem")
                    }
                    Text(PhoneMessages.phoneGoogleSetupStays(computer: computer)).font(PhoneFont.callout)
                        .foregroundStyle(PhoneTheme.secondary)
                    PhoneChoiceRow {
                        Button(google.busy ? PhoneMessages.integrationsGoogleSetupKeeping() : PhoneMessages.integrationsGoogleSetupKeep()) {
                            let text = file
                            file = ""; chosen = nil; unread = nil
                            Task { await google.keepClient(text) }
                        }
                        .buttonStyle(PhoneChoiceStyle(.primary)).disabled(!filled || google.busy)
                        .accessibilityIdentifier("google-setup-keep")
                        Button(PhoneMessages.integrationsSignInCancel()) { google.declineSetup() }
                            .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("google-setup-cancel")
                    }
                }.padding(PhoneTheme.space5).frame(maxWidth: .infinity, alignment: .leading)
            }
            .phoneTitle(PhoneMessages.integrationsGoogleSetupTitle())
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.json]) { take($0) }
        .font(PhoneFont.body).foregroundStyle(PhoneTheme.text).tint(PhoneTheme.accent)
        .presentationDragIndicator(.visible).phoneSheetSurface()
    }

    private func step(_ number: Int, _ words: String) -> some View {
        (Text("\(number). ").bold() + Text(words)).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text)
    }

    /// Google's client file is a few hundred bytes; a larger file is not one, and is never read.
    private func take(_ result: Result<URL, Error>) {
        unread = nil
        guard case .success(let url) = result else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size <= PhoneGoogleWords.clientFileBytes, let text = try? String(contentsOf: url, encoding: .utf8) else {
            unread = PhoneMessages.integrationsGoogleClientFileNotJson()
            return
        }
        file = text
        chosen = url.lastPathComponent
    }
}

/// Google's notice, word for word as the computer's Settings shows it; nothing is asked of the computer until Accept.
private struct PhoneGoogleNotice: View {
    let google: PhoneGoogle

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneTheme.space4) {
                    Text(PhoneGoogleWords.noticeLead).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    ForEach(PhoneGoogleWords.noticeGroups, id: \.heading) { group in
                        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                            Text(group.heading).font(PhoneFont.headline)
                            ForEach(Array(group.items.enumerated()), id: \.offset) { _, item in
                                (item.name.map { Text("\($0). ").bold() } ?? Text("")) + Text(item.text)
                            }
                            .font(PhoneFont.callout).foregroundStyle(PhoneTheme.text)
                        }
                    }
                    Text(PhoneGoogleWords.noticeClosing).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    if let problem = google.problem {
                        Text(problem).font(PhoneFont.callout).foregroundStyle(PhoneTheme.danger)
                            .accessibilityIdentifier("google-notice-problem")
                    }
                    PhoneChoiceRow {
                        Button(PhoneGoogleWords.accept) { google.accept() }
                            .buttonStyle(PhoneChoiceStyle(.primary)).disabled(google.busy)
                            .accessibilityIdentifier("google-accept")
                        Button(PhoneGoogleWords.cancel) { google.declineNotice() }
                            .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(google.busy)
                            .accessibilityIdentifier("google-notice-cancel")
                        if google.clientReplaceable {
                            Button(PhoneMessages.integrationsGoogleClientReplace()) { google.replaceClient() }
                                .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(google.busy)
                                .accessibilityIdentifier("google-replace-client")
                        }
                        if google.clientRemovable {
                            Button(google.busy ? PhoneMessages.integrationsGoogleClientRemoving() : PhoneMessages.integrationsGoogleClientRemove()) {
                                Task { await google.removeClient() }
                            }
                            .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(google.busy)
                            .accessibilityIdentifier("google-remove-client")
                        }
                    }
                }.padding(PhoneTheme.space5).frame(maxWidth: .infinity, alignment: .leading)
            }
            .phoneTitle(PhoneGoogleWords.noticeTitle)
        }
        .font(PhoneFont.body).foregroundStyle(PhoneTheme.text).tint(PhoneTheme.accent)
        .presentationDragIndicator(.visible).phoneSheetSurface()
    }
}

/// Google's page in a browser inside the app, so the app stays open to catch the return. Google refuses its sign-in in
/// an app's own web view, so this is the system's browser view.
private struct PhoneSignInPageView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
