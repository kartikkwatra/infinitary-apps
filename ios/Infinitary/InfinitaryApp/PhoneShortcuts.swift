import AppIntents
import InfinitaryKit
import SwiftUI

/// INF-7418, piece 2 of INF-7404's approved plan (docs/ios.md, "Shortcuts"): three actions Shortcuts, Siri and Spotlight
/// offer. Message your first mate sends over the phone's own pinned connection without opening the app; Check what's
/// waiting answers from the computer when it answers in time, otherwise from the Home Screen widget's record, and Open a
/// waiting card opens one from that record. None answers a card or merges. The captain's pick, unlocked only: every
/// action asks for Face ID or the passcode first.
///
/// Their fixed words are keyed by message name in the app's own `Localizable.strings`, and their phrases by the English
/// phrase in `AppShortcuts.strings`, both written by `scripts/generate-messages.ts` from the catalog.
struct PhoneShortcutsProvider: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: MessageFirstMateIntent(),
                    // i18n-exempt: a phrase iOS keys its translations by, checked against the catalog's English
                    phrases: ["Message my first mate in \(.applicationName)"],
                    shortTitle: "phoneShortcutMessageTitle", systemImageName: "bubble.left")
        AppShortcut(intent: CheckWaitingIntent(),
                    // i18n-exempt: a phrase iOS keys its translations by, checked against the catalog's English
                    phrases: ["Check what’s waiting in \(.applicationName)", "What’s waiting in \(.applicationName)"],
                    shortTitle: "phoneShortcutCheckTitle", systemImageName: "tray")
        AppShortcut(intent: OpenWaitingCardIntent(),
                    // i18n-exempt: a phrase iOS keys its translations by, checked against the catalog's English
                    phrases: ["Open a waiting card in \(.applicationName)", "Open my \(.applicationName) card"],
                    shortTitle: "phoneShortcutOpenTitle", systemImageName: "rectangle.portrait.on.rectangle.portrait")
    }
}

/// Sends one message to the first mate of the computer the app shows, and says so only once that computer accepted it.
struct MessageFirstMateIntent: AppIntent {
    static let title: LocalizedStringResource = "phoneShortcutMessageTitle"
    static let description = IntentDescription("phoneShortcutMessageDescription")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static let openAppWhenRun = false

    @Parameter(title: "phoneShortcutMessageWords", requestValueDialog: IntentDialog("phoneShortcutMessageAsk"))
    var words: String

    @Dependency private var model: PhoneModel

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let session = model.shortcutSession() else { return .result(dialog: "\(PhoneMessages.phoneWidgetJoin())") }
        let sent = await PhoneShortcut.send(words, on: session)
        return .result(dialog: "\(PhoneShortcut.said(sent, computer: session.mac.name))")
    }
}

/// Says what waits and what works on the computer the app shows, shows the medium widget's view of it and hands the
/// counts and waiting cards to the shortcut's next action: fresh facts when that computer answers within
/// `PhoneShortcut.checkLimit`, otherwise the record's, with the time they were true.
struct CheckWaitingIntent: AppIntent {
    static let title: LocalizedStringResource = "phoneShortcutCheckTitle"
    static let description = IntentDescription("phoneShortcutCheckDescription")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static let openAppWhenRun = false

    @Dependency private var model: PhoneModel

    @MainActor func perform() async throws -> some IntentResult & ReturnsValue<WaitingGlanceEntity> & ProvidesDialog & ShowsSnippetView {
        let fresh = await model.shortcutGlance()
        let glance = fresh ?? PhoneGlanceStore.shown()
        let now = Date()
        return .result(value: WaitingGlanceEntity(glance),
                       dialog: "\(PhoneShortcut.said(glance, live: fresh != nil, now: now))",
                       view: GlanceSnippet(glance: glance, now: now))
    }
}

/// Opens Infinitary on a waiting card from the widget's record, the newest unless one is picked, as a notification's
/// tap opens it.
struct OpenWaitingCardIntent: AppIntent {
    static let title: LocalizedStringResource = "phoneShortcutOpenTitle"
    static let description = IntentDescription("phoneShortcutOpenDescription")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static let openAppWhenRun = true

    @Parameter(title: "phoneShortcutOpenCard")
    var card: WaitingCardEntity?

    @Dependency private var model: PhoneModel

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
        let glance = PhoneGlanceStore.shown()
        guard let computer = glance?.computer else { return .result(dialog: "\(PhoneMessages.phoneWidgetJoin())") }
        guard let opened = card ?? glance?.cards.first.map({ WaitingCardEntity(id: $0.id, computer: computer.pin, title: $0.title, subtitle: nil) }) else {
            model.open(.home)
            return .result(dialog: "\(PhoneMessages.cardOverlayNothing())")
        }
        model.open(.card(id: opened.id, computer: opened.computer))
        // Siri speaks what opened; on screen the card itself shows.
        return .result(dialog: "\(opened.title)")
    }
}

/// A card waiting on the captain, as the widget's record lists it: its ids, its title, and its key and project beneath.
struct WaitingCardEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "phoneShortcutCardType")
    static let defaultQuery = WaitingCardQuery()

    let id: String
    let computer: String
    let title: String
    let subtitle: String?

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: subtitle.map { "\($0)" })
    }

    static func all() -> [WaitingCardEntity] { of(PhoneGlanceStore.shown()) }

    static func of(_ glance: PhoneGlance?) -> [WaitingCardEntity] {
        guard let glance, let computer = glance.computer else { return [] }
        return glance.cards.map { card in
            WaitingCardEntity(id: card.id, computer: computer.pin, title: card.title,
                              subtitle: [card.key, card.project].compactMap { $0 }.joined(separator: PhoneWords.factGap).nilIfEmpty)
        }
    }
}

struct WaitingCardQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [WaitingCardEntity] {
        WaitingCardEntity.all().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [WaitingCardEntity] { WaitingCardEntity.all() }
}

/// What Check what's waiting hands the next action in a shortcut: the counts it says and the waiting cards it names.
struct WaitingGlanceEntity: TransientAppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "phoneShortcutGlanceType")

    @Property(title: "phoneShortcutGlanceWaiting") var waiting: Int
    @Property(title: "phoneShortcutGlanceWorking") var working: Int
    @Property(title: "phoneShortcutGlanceCards") var cards: [WaitingCardEntity]
    var computer: String?

    init() { waiting = 0; working = 0; cards = [] }

    init(_ glance: PhoneGlance?) {
        self.init()
        guard let glance, let computer = glance.computer else { return }
        self.computer = computer.name
        waiting = glance.waiting
        working = glance.working
        cards = WaitingCardEntity.of(glance)
    }

    var displayRepresentation: DisplayRepresentation {
        guard let computer else { return DisplayRepresentation(title: "\(PhoneMessages.phoneWidgetJoin())") }
        return DisplayRepresentation(title: "\(PhoneMessages.phoneShortcutWaiting(computer: computer, count: waiting))",
                                     subtitle: "\(PhoneMessages.phoneShortcutWorking(count: working))")
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// The medium widget's view of the record, as Check what's waiting shows it under its words.
struct GlanceSnippet: View {
    let glance: PhoneGlance?
    let now: Date
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let colors = GlanceColors(glance?.colors, dark: scheme == .dark)
        Group {
            if let glance, let computer = glance.computer {
                GlanceMedium(facts: GlanceFacts(glance: glance, computer: computer, now: now))
            } else {
                GlanceJoin()
            }
        }
        .foregroundStyle(colors.text)
        .environment(\.glanceColors, colors)
        .environment(\.glanceOpens, false)
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 170, maxHeight: 170)
        .background(colors.background)
    }
}
