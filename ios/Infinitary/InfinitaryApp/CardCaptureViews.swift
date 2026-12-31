import InfinitaryKit
import SwiftUI

// A card's camera and microphone as the phone draws them (the Mac's CaptureControls.tsx): the row above the card's body
// where the captain allows and stops them, and the chip over the page while the row is out of sight.

private extension CardCapture.Kinds {
    var asks: String {
        camera && microphone ? PhoneMessages.captureAsksBoth() : camera ? PhoneMessages.captureAsksCamera() : PhoneMessages.captureAsksMicrophone()
    }
}

private extension CardCapture.On {
    var words: String {
        if opening { return PhoneMessages.captureOpening() }
        guard kinds.microphone else { return PhoneMessages.captureOnCamera() }
        return switch microphone {
        case .on: kinds.camera ? PhoneMessages.captureOnBoth() : PhoneMessages.captureOnMicrophone()
        case .call: kinds.camera ? PhoneMessages.captureCallBoth() : PhoneMessages.captureCallMicrophone()
        case .dictation: kinds.camera ? PhoneMessages.captureDictationBoth() : PhoneMessages.captureDictationMicrophone()
        case .offered: kinds.camera ? PhoneMessages.captureFreeBoth() : PhoneMessages.captureFreeMicrophone()
        }
    }
}

private struct CardCaptureMarks: View {
    let kinds: CardCapture.Kinds
    var body: some View {
        HStack(spacing: 4) {
            if kinds.camera { Image(systemName: "video") }
            if kinds.microphone { Image(systemName: "mic") }
        }
        .font(.system(size: 14, weight: .medium)).foregroundStyle(PhoneTheme.secondary).accessibilityHidden(true)
    }
}

private struct CardCaptureTimer: View {
    let since: Date?
    var body: some View {
        if let since {
            TimelineView(.periodic(from: since, by: 1)) { clock in
                Text(PhoneCall.length(max(0, clock.date.timeIntervalSince(since))))
                    .font(PhoneFont.data).monospacedDigit().foregroundStyle(PhoneTheme.secondary).lineLimit(1).fixedSize()
            }.accessibilityIdentifier("capture-time")
        }
    }
}

/// How loud the microphone is, up fast and down slowly. Under reduced motion the bars rest.
private struct CardCaptureBars: View {
    let capture: CardCapture
    @State private var drawn = Drawn()
    @Environment(\.accessibilityReduceMotion) private var still
    private static let weights = [0.55, 1, 0.8, 0.45]
    @MainActor private final class Drawn {
        private var level = 0.0
        func step(_ to: Double) -> Double { level += (to - level) * (to > level ? 0.35 : 0.1); return level }
    }
    var body: some View {
        TimelineView(.animation(paused: still)) { _ in
            let level = drawn.step(capture.level)
            HStack(spacing: 2) {
                ForEach(Self.weights, id: \.self) { weight in
                    Capsule().fill(PhoneTheme.accent).frame(width: 2, height: still ? 3 : 3 + 10 * min(1, level * weight * 1.6))
                }
            }.frame(height: 14)
        }.accessibilityHidden(true)
    }
}

/// The row above a card's body for its camera and microphone.
struct CardCaptureRow: View {
    let capture: CardCapture
    /// The face shows, so a row in the scroller's room is a row the captain can see.
    let facing: Bool
    @State private var inRoom = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            if let on = capture.on { row(on: true) { running(on) } }
            if let asking = capture.asking { row(on: false) { asks(asking) } }
            if let shut = capture.shut { row(on: false) { closed(shut) } }
        }
        .onScrollVisibilityChange(threshold: 0.5) { inRoom = $0 }
        .onChange(of: inRoom && facing, initial: true) { _, seen in capture.rowSeen = seen }
        .onDisappear { capture.rowSeen = false }
        // Nothing in the body says the row came or changed, so VoiceOver does.
        .onChange(of: said, initial: true) { _, said in if let said { AccessibilityNotification.Announcement(said).post() } }
    }

    private var said: String? {
        if let asking = capture.asking { return asking.asks }
        if let on = capture.on { return on.words }
        return capture.shut.map { $0 == .off ? PhoneMessages.phoneCaptureShutOff() : PhoneMessages.phoneCaptureShutManaged() }
    }

    private func row(on: Bool, @ViewBuilder _ content: () -> some View) -> some View {
        let shape = RoundedRectangle(cornerRadius: PhoneTheme.controlRadius, style: .continuous)
        return content()
            .padding(.leading, PhoneTheme.space3).padding(.trailing, PhoneTheme.space2).padding(.vertical, PhoneTheme.space2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(PhoneTheme.raised, in: shape)
            .overlay(shape.strokeBorder(on ? PhoneTheme.accent : PhoneTheme.lineStrong))
            .accessibilityElement(children: .contain).accessibilityLabel(PhoneMessages.captureControls())
            .accessibilityIdentifier(on ? "capture-on" : "capture-row")
    }

    private func words(_ words: String) -> some View {
        Text(words).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text)
            .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("capture-words")
    }

    /// Words beside the buttons where both fit, and above them where they do not.
    private func beside(_ words: some View, _ buttons: some View) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PhoneTheme.space3) { words.lineLimit(1).fixedSize(); Spacer(minLength: 0); buttons }
            VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                words
                HStack { Spacer(minLength: 0); buttons }
            }
        }
    }

    private func asks(_ kinds: CardCapture.Kinds) -> some View {
        beside(HStack(alignment: .firstTextBaseline, spacing: PhoneTheme.space2) { CardCaptureMarks(kinds: kinds); words(kinds.asks) },
               HStack(spacing: PhoneTheme.space2) {
                   Button(PhoneMessages.captureNotNow()) { capture.notNow() }
                       .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("capture-not-now")
                   Button(PhoneMessages.captureAllow()) { capture.allow() }
                       .buttonStyle(PhoneChoiceStyle(.primary)).accessibilityIdentifier("capture-allow")
               })
    }

    private func running(_ on: CardCapture.On) -> some View {
        beside(HStack(spacing: PhoneTheme.space2) {
            Circle().fill(PhoneTheme.accent).frame(width: 8, height: 8).accessibilityHidden(true)
            words(on.words)
            if on.open.microphone { CardCaptureBars(capture: capture) }
            CardCaptureTimer(since: on.since)
        }, HStack(spacing: PhoneTheme.space2) {
            if on.open.camera, on.cameras.count > 1 {
                picker(PhoneMessages.capturePickCamera(), "arrow.triangle.2.circlepath.camera", "camera", on.cameras, on.camera)
            }
            if on.open.microphone, on.microphones.count > 1 {
                picker(PhoneMessages.capturePickMicrophone(), "mic", "microphone", on.microphones, on.hears)
            }
            if on.microphone == .offered {
                Button(PhoneMessages.captureTurnOnMicrophone()) { capture.turnOnMicrophone() }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("capture-microphone")
            }
            Button(PhoneMessages.captureStop()) { capture.stop() }
                .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("capture-stop-button")
        })
    }

    private func picker(_ label: String, _ symbol: String, _ kind: String, _ choices: [CardCapture.Choice], _ picked: String) -> some View {
        let name = { (at: Int) in choices[at].label.isEmpty ? PhoneMessages.captureUnnamedDevice(number: (at + 1).formatted()) : choices[at].label }
        return Menu {
            Picker(label, selection: Binding(get: { picked }, set: { capture.pick(kind, $0) })) {
                ForEach(Array(choices.enumerated()), id: \.element.id) { at, choice in Text(name(at)).tag(choice.id) }
            }
        } label: {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium)).foregroundStyle(PhoneTheme.secondary)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(label).accessibilityValue(choices.firstIndex { $0.id == picked }.map(name) ?? "")
        .accessibilityIdentifier("capture-pick-\(kind)")
    }

    private func closed(_ shut: CardCapture.Shut) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            words(shut == .off ? PhoneMessages.phoneCaptureShutOff() : PhoneMessages.phoneCaptureShutManaged())
            HStack(spacing: PhoneTheme.space2) {
                Spacer(minLength: 0)
                Button(PhoneMessages.captureClose()) { capture.notNow() }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("capture-close")
                if shut == .off, let url = URL(string: UIApplication.openSettingsURLString) {
                    Button(PhoneMessages.phoneCallOpenSettings()) { openURL(url) }
                        .buttonStyle(PhoneChoiceStyle(.primary)).accessibilityIdentifier("capture-settings")
                }
            }
        }
    }
}

/// A card's capture over the page while its row is scrolled or turned out of sight. It never steps aside with the top bar.
struct CardCaptureChip: View {
    let capture: CardCapture
    let on: CardCapture.On

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(PhoneTheme.accent).frame(width: 8, height: 8).accessibilityHidden(true)
            CardCaptureMarks(kinds: on.open)
            CardCaptureTimer(since: on.since)
            if on.open.microphone { CardCaptureBars(capture: capture) }
            Button { capture.stop() } label: {
                Image(systemName: "stop.fill").font(.system(size: 15, weight: .medium)).foregroundStyle(PhoneTheme.danger)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(PhoneMessages.captureStopCard()).accessibilityIdentifier("capture-chip-stop")
        }
        .padding(.leading, PhoneTheme.space4)
        .background(PhoneTheme.surface, in: Capsule()).overlay(Capsule().strokeBorder(PhoneTheme.accent.opacity(0.5)))
        .accessibilityElement(children: .contain).accessibilityLabel(on.words)
        .accessibilityIdentifier("capture-chip")
    }
}

/// Allow, Not now and Stop in the View menu that holding Command on an iPad lists, with no key of their own, as the Mac
/// gives them none (docs/keyboard.md, "A new feature").
struct CardCaptureCommands: Commands {
    var body: some Commands {
        let captures = PhoneCaptures.shared
        CommandGroup(after: .sidebar) {
            Button(PhoneMessages.commandCardsCaptureAllow()) { captures.front?.answerFromKeyboard() }
                .disabled(captures.front?.asking == nil && captures.front?.on?.microphone != .offered)
            Button(PhoneMessages.commandCardsCaptureNotNow()) { captures.front?.notNow() }
                .disabled(captures.front?.asking == nil)
            Button(PhoneMessages.commandCardsCaptureStop()) { captures.running?.stop() }.disabled(captures.running == nil)
        }
    }
}

private extension CardCapture {
    func answerFromKeyboard() { if asking != nil { allow() } else { turnOnMicrophone() } }
}
