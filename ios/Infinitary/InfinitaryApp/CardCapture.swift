@preconcurrency import AVFoundation
import InfinitaryKit
import SwiftUI
@preconcurrency import WebKit

/// One card body's camera and microphone on this device (docs/live-prototype-security.md, "Camera and microphone"). The
/// card's page keeps the desk the Mac keeps (`ios/Infinitary/CardRuntime/cardCapture.ts`) and opens the devices; this
/// draws what it says, asks the system, lets WebKit open them only while a capture runs, and alone knows a press.
@MainActor @Observable final class CardCapture {
    struct Kinds: Equatable { var camera = false, microphone = false }
    struct Choice: Equatable, Identifiable { let id: String, label: String }
    enum Microphone: String { case on, offered, call, dictation }
    struct On: Equatable {
        var kinds = Kinds()
        var opening = false
        var since: Date?
        var microphone = Microphone.on
        var cameras: [Choice] = [], microphones: [Choice] = []
        var camera = "", hears = ""
        /// The devices open now: a microphone a call took is not.
        var open: Kinds { Kinds(camera: kinds.camera, microphone: kinds.microphone && microphone == .on) }
    }
    enum Shut { case off, managed }

    private(set) var asking: Kinds?
    private(set) var on: On?
    private(set) var shut: Shut?
    /// How loud the microphone is, 0 to 1, read by the drawn bars on each frame and never observed.
    @ObservationIgnored private(set) var level = 0.0
    /// The row shows on the card's face; the workspace's chip stands in while it does not.
    var rowSeen = false
    var shows: Bool { asking != nil || on != nil || shut != nil }

    private let card: String
    @ObservationIgnored private weak var view: WKWebView?
    @ObservationIgnored private var cut: () -> Void = {}
    /// The card is the shown one, open, on screen and at rest, as its pane says.
    @ObservationIgnored private var paneFront = false
    @ObservationIgnored private var front = false
    /// WebKit's permission ask is granted only while this stands: from the page's `capture-begin` to its end.
    @ObservationIgnored private var allowed: (id: Int, kinds: Kinds)?
    @ObservationIgnored private var begun = 0
    @ObservationIgnored private var pressedAt: ContinuousClock.Instant?
    @ObservationIgnored private var tappedAt: ContinuousClock.Instant?
    @ObservationIgnored private var looking: Task<Void, Never>?
    @ObservationIgnored private var watching: [NSKeyValueObservation] = []

    init(card: String) { self.card = card }

    // MARK: the page

    /// The card's own page's address: WebKit offers no camera to a page without one. It is on the scheme the page's own
    /// script and pictures come over, which WebKit blocks in a page on `https`. Nothing is ever fetched from it.
    static let address = URL(string: "app-frame://card/")!
    /// A card's sends wait for a press once any page of it had a capture.
    var used: Bool { PhoneCaptures.shared.used.contains(card) }

    #if DEBUG
    /// The phone check's simulators have no camera and hear the microphone of the computer they run on; there
    /// `INFINITARY_TEST_CAPTURE_DEVICES` (`1`) has WebKit open its own stand-in devices in their place. The web view, the
    /// app's rules and what the card receives stay the real ones, and a release build has no such switch.
    static func standIn(_ preferences: WKPreferences) {
        guard ProcessInfo.processInfo.environment["INFINITARY_TEST_CAPTURE_DEVICES"] == "1" else { return }
        preferences.setValue(true, forKey: "mockCaptureDevicesEnabled")
    }
    #endif

    /// `cut` takes the body's page away at once, for one that does not answer.
    func attach(_ view: WKWebView, cut: @escaping () -> Void) {
        self.view = view; self.cut = cut
        // A phone call or another app that takes a device mutes WebKit's capture before any other word reaches the app.
        watching = [
            view.observe(\.cameraCaptureState) { [weak self] view, _ in
                MainActor.assumeIsolated { if view.cameraCaptureState == .muted { self?.stop() } }
            },
            view.observe(\.microphoneCaptureState) { [weak self] view, _ in
                MainActor.assumeIsolated { if view.microphoneCaptureState == .muted { self?.stop() } }
            },
        ]
    }

    /// The page is about to draw the body: it hears how things stand before the body's code can ask.
    func pageLoaded() {
        view.map { PhoneCaptures.shared.joined(self, $0) }
        drawn(.object([:]))
        tell(["do": "awake", "awake": PhoneCaptures.shared.awake])
        tell(["do": "call", "on": PhoneCaptures.shared.calling])
        tell(["do": "front", "front": front])
    }

    /// The body closed, or its page went.
    func gone() {
        closeDevices()
        looking?.cancel(); looking = nil
        watching = []
        asking = nil; on = nil; shut = nil; level = 0; pressedAt = nil; allowed = nil
        PhoneCaptures.shared.left(self)
        view = nil
    }

    private func tell(_ order: [String: Any]) {
        view?.callAsyncJavaScript("void window.phoneCard?.capture(order)", arguments: ["order": order], in: nil, in: .page, completionHandler: nil)
    }

    // MARK: the person's presses on the row, the chip and the menu

    func allow() { pressedAt = nil; tell(["do": "allow"]) }
    func notNow() { tell(["do": "not-now"]) }
    func turnOnMicrophone() { tell(["do": "microphone"]) }
    func pick(_ kind: String, _ id: String) { tell(["do": "pick", "kind": kind, "id": id]) }
    /// Every ending: WebKit's own stop first, since a page on its way to the background may never run again.
    func stop() {
        closeDevices()
        tell(["do": "stop"])
    }
    private func closeDevices() {
        allowed = nil
        guard let view else { return }
        if view.cameraCaptureState != .none { view.setCameraCaptureState(.none) }
        if view.microphoneCaptureState != .none { view.setMicrophoneCaptureState(.none) }
    }

    // MARK: what turns it off

    func pane(front: Bool) { paneFront = front; look() }

    /// Whether the card is in front with nothing over it. A sheet or a full screen over the card has no word of its own
    /// to the card under it, so this is read again while the card asks or captures, and until what covers it goes.
    func look() {
        let now = paneFront && view?.window != nil && !covered
        defer { keepLooking() }
        guard now != front else { return }
        front = now
        if !now, on != nil { closeDevices() }
        tell(["do": "front", "front": now])
        PhoneCaptures.shared.fronted(self, now)
    }
    private var covered: Bool {
        guard let over = view?.window?.rootViewController?.presentedViewController, !over.isBeingDismissed, !(over is UIAlertController) else { return false }
        // A question or a small menu leaves the card and its row in sight. UIKit presents a menu as a form sheet that has no
        // sheet controller, which every real sheet has.
        return switch over.modalPresentationStyle {
        case .popover: false
        case .automatic, .pageSheet, .formSheet: over.sheetPresentationController != nil
        default: true
        }
    }
    private func keepLooking() {
        let needed = asking != nil || on != nil || (paneFront && !front && PhoneCaptures.shared.awake)
        guard needed != (looking != nil) else { return }
        looking?.cancel(); looking = nil
        guard needed else { return }
        looking = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard let self, !Task.isCancelled else { return }
                self.look()
            }
        }
    }

    func awake(_ awake: Bool) {
        if !awake { closeDevices() }
        tell(["do": "awake", "awake": awake])
        look()
    }

    /// How long an ending waits for the page before the page goes whole.
    private static let endsWithin = Duration.seconds(2)
    /// A call with the first mate takes the microphone; returns once a page that has it let it go. A body whose script
    /// loops keeps its page from answering, so that page goes whole.
    func call(_ on: Bool) async {
        guard on, allowed?.kinds.microphone == true, let view else { tell(["do": "call", "on": on]); return }
        let closed = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            var waiting: CheckedContinuation<Bool, Never>? = done
            let settle = { @MainActor (closed: Bool) in waiting?.resume(returning: closed); waiting = nil }
            Task {
                _ = try? await view.callAsyncJavaScript("await window.phoneCard?.capture(order)", arguments: ["order": ["do": "call", "on": true]],
                                                        in: nil, contentWorld: .page)
                if view.microphoneCaptureState != .none { await view.setMicrophoneCaptureState(.none) }
                settle(true)
            }
            Task { try? await Task.sleep(for: Self.endsWithin); settle(false) }
        }
        if !closed { closeDevices(); cut() }
    }

    // MARK: what the page asks

    /// Answers the card page's own messages; nil when the message is not one of these.
    func answer(_ type: String, _ payload: PhoneJSON) async -> Any? {
        switch type {
        case "capture-begin":
            return await begin(Kinds(camera: payload["camera"] == .bool(true), microphone: payload["microphone"] == .bool(true)))
        case "capture-end":
            if let id = payload["id"].numeric, allowed?.id == Int(id) { closeDevices() }
            return true
        case "capture-view": drawn(payload["view"]); return true
        case "capture-level": level = max(0, min(1, payload["level"].numeric ?? 0)); return true
        case "press": return press(take: payload["take"] == .bool(true))
        default: return nil
        }
    }

    private func begin(_ kinds: Kinds) async -> [String: Any] {
        let locked: [String: Any] = ["ok": false, "why": "locked"]
        guard front, PhoneCaptures.shared.awake else { return locked }
        for (wanted, media) in [(kinds.camera, AVMediaType.video), (kinds.microphone, .audio)] where wanted {
            switch AVCaptureDevice.authorizationStatus(for: media) {
            case .authorized: continue
            case .restricted: return ["ok": false, "why": "managed"]
            case .notDetermined: if await AVCaptureDevice.requestAccess(for: media) { continue }
            default: break
            }
            return ["ok": false, "why": "off"]
        }
        look()
        // The system's question may have stood while the person left the card or the app.
        guard front, PhoneCaptures.shared.awake else { return locked }
        begun += 1
        allowed = (begun, kinds)
        PhoneCaptures.shared.used.insert(card)
        return ["ok": true, "id": begun]
    }

    /// Only the app's own card page, only during a capture the person allowed, and never the card's frame.
    func grants(_ origin: WKSecurityOrigin, _ frame: WKFrameInfo, _ type: WKMediaCaptureType) -> Bool {
        guard let allowed, front, PhoneCaptures.shared.awake, frame.isMainFrame,
              origin.protocol == Self.address.scheme, origin.host == Self.address.host else { return false }
        return switch type {
        case .camera: allowed.kinds.camera
        case .microphone: allowed.kinds.microphone
        case .cameraAndMicrophone: allowed.kinds.camera && allowed.kinds.microphone
        @unknown default: false
        }
    }

    private func drawn(_ view: PhoneJSON) {
        func kinds(_ value: PhoneJSON) -> Kinds { Kinds(camera: value["camera"] == .bool(true), microphone: value["microphone"] == .bool(true)) }
        func choices(_ value: PhoneJSON) -> [Choice] {
            value.list.compactMap { one in one["id"].text.map { Choice(id: $0, label: one["label"].text ?? "") } }
        }
        let asks = view["asking"], runs = view["on"]
        asking = asks["cardId"].text == nil ? nil : kinds(asks)
        if runs["cardId"].text == nil {
            on = nil; level = 0
        } else {
            on = On(kinds: kinds(runs), opening: runs["opening"] == .bool(true),
                    since: runs["elapsed"].numeric.map { Date(timeIntervalSinceNow: -$0 / 1000) },
                    microphone: Microphone(rawValue: runs["microphoneState"].text ?? "") ?? .on,
                    cameras: choices(runs["choices"]["camera"]), microphones: choices(runs["choices"]["microphone"]),
                    camera: runs["picked"]["camera"].text ?? "", hears: runs["picked"]["microphone"].text ?? "")
        }
        shut = switch view["shut"]["why"].text { case "off": .off; case "managed": .managed; default: nil }
        keepLooking()
        PhoneCaptures.shared.changed(self)
    }

    // MARK: a press in the body

    /// How long a press answers for what the body sends after it, as a browser's own user activation does.
    private static let pressStands = Duration.seconds(5)
    /// A finger's lift on the body that never moved far enough to scroll: the person's own, which no page can make.
    func tapped() { tappedAt = .now; pressedAt = tappedAt }
    func keyed() { pressedAt = .now }
    fileprivate func framePressed(_ kind: String) {
        switch kind {
        case "key": pressedAt = .now
        // VoiceOver and Full Keyboard Access press with a click alone. One after a finger's lift is that same press.
        case "click": if tappedAt.map({ .now - $0 > .seconds(1) }) ?? true { pressedAt = .now }
        default: break
        }
    }
    private func press(take: Bool) -> Bool {
        let pressed = pressedAt.map { .now - $0 < Self.pressStands } ?? false
        if take { pressedAt = nil }
        return pressed
    }
}

/// Every card body's camera and microphone in the app: which one is on, for the chip, and what turns them all off.
@MainActor @Observable final class PhoneCaptures {
    static let shared = PhoneCaptures()
    /// The card with a device on, or waiting for its microphone back.
    private(set) var running: CardCapture?
    /// The card in front, which the View menu's commands speak to.
    private(set) var front: CardCapture?
    @ObservationIgnored var used: Set<String> = []
    @ObservationIgnored private(set) var awake = UIApplication.shared.applicationState != .background
    @ObservationIgnored private(set) var calling = false
    @ObservationIgnored private var bodies: [ObjectIdentifier: Weak] = [:]
    private struct Weak { weak var capture: CardCapture? }

    private init() {
        let centre = NotificationCenter.default
        func on(_ name: Notification.Name, _ act: @escaping @MainActor (Notification) -> Void) {
            centre.addObserver(forName: name, object: nil, queue: .main) { note in
                nonisolated(unsafe) let note = note
                MainActor.assumeIsolated { act(note) }
            }
        }
        // Leaving the app and locking the device both put it in the background; the system's own permission question only
        // makes it inactive, which ends nothing.
        on(UIApplication.didEnterBackgroundNotification) { [weak self] _ in self?.woke(false) }
        on(UIApplication.protectedDataWillBecomeUnavailableNotification) { [weak self] _ in self?.woke(false) }
        on(UIApplication.didBecomeActiveNotification) { [weak self] _ in self?.woke(true) }
        // A phone call, or another app that takes the sound.
        on(AVAudioSession.interruptionNotification) { [weak self] note in
            guard note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue else { return }
            self?.running?.stop()
        }
    }

    fileprivate func joined(_ capture: CardCapture, _ view: WKWebView) { bodies[ObjectIdentifier(capture)] = Weak(capture: capture) }
    fileprivate func left(_ capture: CardCapture) {
        bodies[ObjectIdentifier(capture)] = nil
        if running === capture { running = nil; stayAwake() }
        if front === capture { front = nil }
    }
    fileprivate func fronted(_ capture: CardCapture, _ isFront: Bool) {
        if isFront { front = capture } else if front === capture { front = nil }
    }
    fileprivate func changed(_ capture: CardCapture) {
        if capture.on != nil { if running !== capture { running = capture } } else if running === capture { running = nil }
        stayAwake()
    }

    private func woke(_ awake: Bool) {
        guard awake != self.awake else { return }
        self.awake = awake
        for body in bodies.values { body.capture?.awake(awake) }
    }

    /// The first mate's call has the microphone, or let it go; returns once no card holds it.
    func call(_ on: Bool) async {
        guard on != calling else { return }
        calling = on
        for body in bodies.values { await body.capture?.call(on) }
    }
    /// The screen stays on during a call and while a card watches or listens, since nobody touches it then.
    func stayAwake() { UIApplication.shared.isIdleTimerDisabled = onCall || running != nil }
    @ObservationIgnored var onCall = false { didSet { stayAwake() } }
}

/// Tells the app of a press in a card's body that no finger's lift on the view shows: a key, words that come with no key
/// as dictation's and a menu's Paste do, an option picked from the system's list, or VoiceOver's or a keyboard's click. It
/// runs in a world of its own, which the body's code can neither see nor call.
@MainActor enum CardPresses {
    static let world = WKContentWorld.world(name: "card-presses")
    static let handler = "cardPresses"

    // A script can make WebKit send a click it calls trusted, by clicking a label, and an input, by `execCommand`. Each runs
    // inside the script, so no microtask runs between this window's first two listeners; a person's own has an empty stack
    // under it, and the microtask runs.
    static let script = WKUserScript(source: """
    (() => {
      if (window === window.top || window.parent !== window.top) return;
      const say = (kind) => { try { window.webkit.messageHandlers.\(handler).postMessage(kind); } catch {} };
      const hear = (type, kind) => {
        let own = false;
        addEventListener(type, () => { own = false; queueMicrotask(() => { own = true; }); }, true);
        addEventListener(type, (event) => { if (event.isTrusted && own) say(kind); own = false; }, true);
      };
      hear("click", "click");
      hear("input", "key");
      addEventListener("keydown", (event) => { if (event.isTrusted && !event.repeat && event.key !== "Escape") say("key"); }, true);
    })();
    """, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world)
}

@MainActor final class CardPressesReader: NSObject, WKScriptMessageHandler {
    private weak var capture: CardCapture?
    init(_ capture: CardCapture) { self.capture = capture }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard !message.frameInfo.isMainFrame, let kind = message.body as? String else { return }
        capture?.framePressed(kind)
    }
}

/// Holds an open card's sound for a press, in WebKit's place (docs/live-prototype-security.md, "Sound"). WebKit's own rule
/// lets sound start with no press only in a document that holds a device itself, and a capture's is held by the card's
/// page, never by its frame; and the rule is set only as a view is made. So the view starts without it, and this keeps
/// it: in every frame under the page, before any of the frame's code, sound waits for a press in that frame, or in the
/// card's own frame for a capture. A clip needs a network address, which `default-src 'none'` refuses, so sound comes from
/// an audio context, from speech or from media a script writes itself.
@MainActor enum CardSoundHold {
    // The body's code runs in this same world after it and can replace any prototype's function. So everything used after
    // the first run is taken here by value, the proxy's handler inherits nothing, and the page's word is a plain string
    // from the top window, whose message no frame can make.
    static let script = WKUserScript(source: """
    (() => {
      if (window === window.top) return;
      const call = Reflect.apply, make = Reflect.construct;
      const get = (owner, name) => Object.getOwnPropertyDescriptor(owner.prototype, name).get;
      const activation = navigator.userActivation, pressed = get(UserActivation, "hasBeenActive");
      const from = get(MessageEvent, "source"), told = get(MessageEvent, "data"), stop = Event.prototype.stopImmediatePropagation;
      let capturing = false;
      const may = () => capturing || call(pressed, activation, []);
      addEventListener("message", (event) => {
        if (!event.isTrusted || call(from, event, []) !== window.top) return;
        const word = call(told, event, []);
        if (word !== "inf-capturing" && word !== "inf-captured") return;
        capturing = word === "inf-capturing";
        call(stop, event, []);
      }, true);
      const put = (owner, name, value) => Object.defineProperty(owner, name, { value, writable: true, configurable: true });

      const { resume: ownResume, suspend } = AudioContext.prototype, state = get(BaseAudioContext, "state");
      const Held = new Proxy(AudioContext, { __proto__: null, construct(own, args, target) {
        const context = make(own, args, target);
        if (!may()) call(suspend, context, []);
        return context;
      } });
      put(AudioContext.prototype, "constructor", Held);
      put(window, "AudioContext", Held);
      put(AudioContext.prototype, "resume", function resume() {
        if (may()) return call(ownResume, this, []);
        return new Promise((done) => this.addEventListener("statechange", () => { if (this.state === "running") done(); }));
      });
      // WebKit names a context held before it ever ran "interrupted", where a page looks for "suspended".
      Object.defineProperty(BaseAudioContext.prototype, "state", { configurable: true, enumerable: true, get() {
        const now = call(state, this, []);
        return now === "interrupted" && !may() ? "suspended" : now;
      } });

      const { speak: ownSpeak } = SpeechSynthesis.prototype;
      put(SpeechSynthesis.prototype, "speak", function speak(words) { if (may()) call(ownSpeak, this, [words]); });

      const source = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "srcObject"), stream = get(MediaStream, "id");
      Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { ...source, set(next) {
        // Only a stream reads its id. What it carries is a capture's or a held context's, so it needs no hold of its own.
        if (next && !may()) try { call(stream, next, []); } catch { throw new DOMException("Sound waits for a press.", "NotAllowedError"); }
        call(source.set, this, [next]);
      } });
    })();
    """, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page)
}
