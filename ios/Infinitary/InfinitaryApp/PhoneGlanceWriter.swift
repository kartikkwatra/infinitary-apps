import InfinitaryKit
import SwiftUI
import UIKit
import WidgetKit

/// INF-7417, piece 1 of INF-7404's approved plan (docs/ios.md, "The Home Screen widget"): the app's slot of the widget's
/// record. While a computer shows and its board is read, each change of what Home shows writes the slot and asks iOS
/// to draw the widget again; leaving or forgetting the computer shown, or showing none, writes a record that names no
/// computer, so the widget keeps no card of a computer the phone let go of.
@MainActor final class PhoneGlanceWriter {
    /// The colors last drawn, kept for a record that names no computer.
    private(set) var colors: PhoneGlance.Colors?
    private let save: (PhoneGlance) throws -> Void
    private let forgetPushed: () throws -> Void
    private let read: (PhoneGlance.Slot) throws -> PhoneGlance?
    private let redraw: () -> Void

    init(save: @escaping (PhoneGlance) throws -> Void = { try PhoneGlanceStore.save($0, in: .app) },
         forgetPushed: @escaping () throws -> Void = { try PhoneGlanceStore.forget(.push) },
         read: @escaping (PhoneGlance.Slot) throws -> PhoneGlance? = { try PhoneGlanceStore.read($0) },
         redraw: @escaping () -> Void = { WidgetCenter.shared.reloadAllTimelines() }) {
        self.save = save
        self.forgetPushed = forgetPushed
        self.read = read
        self.redraw = redraw
    }

    /// Writes `facts`, what Home shows of the computer shown, stamped with when that computer was last heard: a write
    /// made while it is out of reach, or as the app leaves, never tells the widget old facts were true just now.
    func shown(_ facts: PhoneGlance, heard: Date?, now: Date = Date()) {
        if let colors = facts.colors { self.colors = colors }
        // A board the session never heard has no time its facts were true; the last record stays, with its own.
        guard let heard else { return }
        var record = facts
        record.at = min(heard, now).timeIntervalSince1970
        keep(record)
    }

    /// No computer shows: the widget says to open Infinitary, and the push slot is emptied (`PhoneGlanceStore.showNone`).
    func none(now: Date = Date()) {
        keep { try PhoneGlanceStore.showNone(.none(at: now.timeIntervalSince1970, colors: colors), saveApp: save,
                                             forgetPushed: forgetPushed) }
    }

    /// A computer the app does not show was forgotten: the widget's record lets go of it (`PhoneGlanceStore.forgot`).
    /// A slot the Keychain cannot read or empty now is replaced by the next record of the computer shown or by `none`.
    func forgot(computer pin: String) {
        try? PhoneGlanceStore.forgot(pin, shown: { try read(.app) }, kept: { try read(.push) },
                                     showNone: { none() }, forgetPushed: forgetPushed)
    }

    private func keep(_ glance: PhoneGlance) {
        keep { try save(glance) }
    }

    private func keep(_ write: () throws -> Void) {
        // A write the Keychain refuses, such as before the first unlock, is tried again at the next change.
        do { try write() } catch { return }
        redraw()
    }

    /// The app's colors in each base, as the window draws them under the phone's own Theme: a look that sets its base
    /// draws in that base whatever the device's appearance, so both of the record's palettes hold it.
    static func colors(_ look: PhoneLook) -> PhoneGlance.Colors {
        func palette(_ base: UIUserInterfaceStyle) -> PhoneGlance.Palette {
            let traits = UITraitCollection { traits in
                traits.userInterfaceStyle = look.style == .unspecified ? base : look.style
                traits[PhoneColorThemeTrait.self] = look.traitValue
            }
            let p = PhoneTheme.palette(traits)
            return PhoneGlance.Palette(background: hex(p.background), surface: hex(p.surface), line: hex(p.line), text: hex(p.text),
                                       secondary: hex(p.secondary), muted: hex(p.muted), accent: hex(p.accent), hot: hex(p.hot),
                                       wire: hex(p.wire), wireDim: hex(p.wireDim))
        }
        return PhoneGlance.Colors(dark: palette(.dark), light: palette(.light))
    }

    static func hex(_ color: UIColor) -> String {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: &a)
        func byte(_ x: CGFloat) -> String { String(format: "%02x", Int((min(max(x, 0), 1) * 255).rounded())) }
        return "#" + byte(r) + byte(g) + byte(b) + byte(a)
    }
}

/// Watches what the widget shows of the computer shown, apart from Home's own views, so a change of it redraws only
/// this empty view. Leaving the app writes the record again, stamped with the last time the computer was heard.
struct PhoneGlanceWatch: View {
    let session: ReadOnlySession
    let writer: PhoneGlanceWriter
    @Environment(PhoneAppearance.self) private var appearance: PhoneAppearance?
    @Environment(\.scenePhase) private var phase

    var body: some View {
        let facts = Self.facts(session, colors: appearance.map { PhoneGlanceWriter.colors($0.look) })
        Color.clear.frame(width: 0, height: 0).accessibilityHidden(true)
            .onChange(of: facts, initial: true) { _, facts in if let facts { writer.shown(facts, heard: session.heardAt) } }
            .onChange(of: phase) { _, phase in
                if phase == .background, let facts { writer.shown(facts, heard: session.heardAt) }
            }
    }

    /// What the widget shows of `session`'s computer, drawn in `colors`. It reads the session's record and never its
    /// board, which changes at every push while the crew works: a body reading the board would run again over every
    /// task at each one, on the main thread (docs/ios.md, "Smooth while the crew works").
    static func facts(_ session: ReadOnlySession, colors: PhoneGlance.Colors?) -> PhoneGlance? {
        guard var facts = session.glance else { return nil }
        facts.colors = colors
        return facts
    }
}

/// INF-7417: a widget tap that opens a place in the app rather than a card: a working task's record in Tasks, Home ready
/// to type, or Home. The workspace of the computer it names takes it once and lets the model drop it.
struct PhoneGlanceOpening: Equatable {
    enum Place: Equatable { case task(String), message, home }
    let place: Place
    let id = UUID()
    var taken: @MainActor () -> Void = {}
    static func == (a: Self, b: Self) -> Bool { a.id == b.id }
}

extension EnvironmentValues {
    @Entry var phoneGlanceOpening: PhoneGlanceOpening? = nil
}
