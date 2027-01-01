import InfinitaryKit
import SwiftUI

/// Interrupting the first mate's turn from this phone (docs/composer.md, "Interrupting your first mate").

/// The message box's Interrupt: a neutral circle the size of send's, since send is the field's one accent. Pressed, it
/// rests dimmed until the turn ends.
struct PhoneInterruptButton: View {
    let session: ReadOnlySession
    let stopping: Bool

    var body: some View {
        Button { Task { await session.interruptFirstmate() } } label: {
            RoundedRectangle(cornerRadius: 3, style: .continuous).fill(PhoneTheme.secondary).frame(width: 11, height: 11)
                .frame(width: 32, height: 32).background(PhoneTheme.line, in: Circle())
                .frame(width: 44, height: 48).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(stopping).opacity(stopping ? 0.4 : 1)
            .accessibilityLabel(stopping ? PhoneMessages.shellInterrupting() : PhoneMessages.commandFirstmateInterrupt())
            .accessibilityIdentifier("interrupt-first-mate")
    }
}

/// The line under the message box once the first mate has said nothing for three minutes. It goes by itself at the first
/// mate's next sign of life. The app ends no turn on its own, so the line never says it will.
struct PhoneQuietNotice: View {
    let session: ReadOnlySession

    var body: some View {
        if let turn = session.firstmateTurn, !turn.isStopping, let minutes = turn.quietMinutes {
            HStack(spacing: PhoneTheme.space2) {
                Text(PhoneMessages.shellFirstmateQuiet(count: minutes)).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("first-mate-quiet")
                if session.canChange {
                    Button(PhoneMessages.shellFirstmateQuietInterrupt()) { Task { await session.interruptFirstmate() } }
                        .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize()
                        .accessibilityIdentifier("first-mate-quiet-interrupt")
                }
            }
        }
    }
}

/// Beside a reply that says Interrupted: puts that message back to the first mate. A phone that may change nothing draws none.
struct PhoneTryAgain: View {
    let session: ReadOnlySession
    let ask: String

    var body: some View {
        if session.canChange {
            Button { Task { await session.tryAgain(ask: ask) } } label: {
                Text(PhoneMessages.shellTryAgain()).foregroundStyle(PhoneTheme.accent).lineLimit(1).fixedSize()
                    .frame(minHeight: 24).contentShape(Rectangle().inset(by: -10))
            }.buttonStyle(.plain).accessibilityIdentifier("try-again")
        }
    }
}

extension View {
    /// Control-C in this field interrupts the turn, before the button shows too. A held key's repeats are spent and press
    /// nothing: the next turn can start under them, and one press ends one turn.
    func interruptsFirstmate(_ session: ReadOnlySession) -> some View {
        onKeyPress(phases: [.down, .repeat]) { press in
            // Some keyboards hand Control-C over as the character it types, end of text.
            let interrupts = press.modifiers == .control && (press.key.character.lowercased() == "c" || press.characters == "\u{3}")
            guard interrupts, session.canChange, session.firstmateTurn != nil else { return .ignored }
            if press.phase == .down { Task { await session.interruptFirstmate() } }
            return .handled
        }
    }

    /// Names the first of `hints` that fits this field whole, or the last when none does.
    func fittingHint(_ hints: [String], _ fits: @escaping (String) -> Void) -> some View {
        background {
            ViewThatFits(in: .horizontal) {
                ForEach(hints, id: \.self) { hint in
                    Text(hint).lineLimit(1).fixedSize().preference(key: PhoneFittingHint.self, value: hint)
                }
            }.frame(maxWidth: .infinity, alignment: .leading).hidden().accessibilityHidden(true)
        }.onPreferenceChange(PhoneFittingHint.self) { hint in if let hint { fits(hint) } }
    }
}

private struct PhoneFittingHint: PreferenceKey {
    static let defaultValue: String? = nil
    static func reduce(value: inout String?, nextValue: () -> String?) { value = value ?? nextValue() }
}

extension View {
    /// Gives a field of several lines its height again when its width changes. SwiftUI measures the UITextView it draws
    /// the field with before giving it the new width, and measures again only at the next typed letter, so a draft kept
    /// the lines it had beside Interrupt.
    func measuresAtItsWidth() -> some View { background { PhoneFieldMeasure() } }
}

private struct PhoneFieldMeasure: UIViewRepresentable {
    func makeUIView(context: Context) -> Watch { Watch() }
    func updateUIView(_ watch: Watch, context: Context) {}

    final class Watch: UIView {
        private var width: CGFloat = 0

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
        }
        @available(*, unavailable) required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard bounds.width != width else { return }
            width = bounds.width
            // The field takes its own new width later in this same layout.
            Task { [weak self] in self?.field()?.invalidateIntrinsicContentSize() }
        }

        /// The text view drawn over this view, found from the nearest ancestor that holds one.
        private func field() -> UITextView? {
            var place = superview
            while let at = place {
                if let field = held(in: at) { return field }
                place = at.superview
            }
            return nil
        }

        private func held(in view: UIView) -> UITextView? {
            if let field = view as? UITextView {
                return bounds.contains(field.convert(CGPoint(x: field.bounds.midX, y: field.bounds.midY), to: self)) ? field : nil
            }
            for child in view.subviews { if let field = held(in: child) { return field } }
            return nil
        }
    }
}
