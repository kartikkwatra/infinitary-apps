import InfinitaryKit
import SwiftUI
import UIKit

/// The page's picture, and while the person holds it their touches and keys on their way to it (docs/ios.md, "A task's
/// browser"). The picture alone zooms and moves; the page keeps its own size.
struct PhoneBrowserSurface: UIViewRepresentable {
    let page: PhoneBrowserPage
    /// The full screen gives the page this phone's room and takes input; the record's tab only shows the picture.
    let takesInput: Bool
    /// A dialog, an address being typed or a sheet over the page has the keys instead.
    let keysAway: Bool
    @Binding var keyboard: Bool
    @Binding var zoomed: Bool

    func makeUIView(context: Context) -> PhoneBrowserGlassView {
        let view = PhoneBrowserGlassView(page: page, takesInput: takesInput)
        view.onKeyboard = { up in if keyboard != up { keyboard = up } }
        view.onZoomed = { now in if zoomed != now { zoomed = now } }
        return view
    }
    func updateUIView(_ view: PhoneBrowserGlassView, context: Context) {
        view.show(page.picture, field: page.field, held: takesInput && page.held && !keysAway, keyboard: keyboard)
        if !zoomed { view.fitIfZoomed() }
        view.accessibilityLabel = page.held ? PhoneMessages.cardBrowserPageYours(site: page.fact?.site ?? "")
            : PhoneMessages.cardBrowserPageWatching(site: page.fact?.site ?? "")
    }
    static func dismantleUIView(_ view: PhoneBrowserGlassView, coordinator: ()) { view.stop() }
}

@MainActor final class PhoneBrowserGlassView: UIView, UIGestureRecognizerDelegate, @preconcurrency UIEditMenuInteractionDelegate {
    private let page: PhoneBrowserPage
    private let takesInput: Bool
    private let image = UIImageView()
    private let keys = PhoneBrowserKeys()
    private var glass: PhoneBrowserGlass?
    private var shown: PhoneBrowserPicture?
    private var waiting: PhoneBrowserPicture?
    private var decoding = false
    private var held = false
    private var field: PhoneBrowserField?
    private var covered: CGFloat = 0
    /// The room the page was last laid out for.
    private var room = CGSize.zero
    private var lastTap: (at: TimeInterval, point: CGPoint, count: Int)?
    private var coast: (link: CADisplayLink, point: (x: Double, y: Double), velocity: CGPoint)?
    private lazy var menu = UIEditMenuInteraction(delegate: self)
    var onKeyboard: ((Bool) -> Void)?
    var onZoomed: ((Bool) -> Void)?

    init(page: PhoneBrowserPage, takesInput: Bool) {
        self.page = page; self.takesInput = takesInput
        super.init(frame: .zero)
        clipsToBounds = true
        isAccessibilityElement = true
        accessibilityIdentifier = "browser-page"
        accessibilityTraits = takesInput ? [.image, .allowsDirectInteraction] : .image
        image.contentMode = .scaleToFill
        addSubview(image)
        guard takesInput else { return }
        keys.page = page
        keys.glass = self
        page.onFinishWords = { [weak keys] in keys?.finish() }
        addSubview(keys)
        addInteraction(menu)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        let pan = UIPanGestureRecognizer(target: self, action: #selector(panned))
        pan.maximumNumberOfTouches = 1
        pan.allowedScrollTypesMask = .all
        let move = UIPanGestureRecognizer(target: self, action: #selector(moved))
        move.minimumNumberOfTouches = 2
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched))
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(heldDown))
        for gesture in [tap, pan, move, pinch, hold] as [UIGestureRecognizer] { gesture.delegate = self; addGestureRecognizer(gesture) }
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardMoved),
                                               name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    }
    required init?(coder: NSCoder) { nil }

    /// Two fingers pinch and move at once; every other pair waits its turn.
    func gestureRecognizer(_ one: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        (one is UIPinchGestureRecognizer && (other as? UIPanGestureRecognizer)?.minimumNumberOfTouches == 2)
            || (other is UIPinchGestureRecognizer && (one as? UIPanGestureRecognizer)?.minimumNumberOfTouches == 2)
    }

    // MARK: The picture

    func show(_ picture: PhoneBrowserPicture?, field: PhoneBrowserField?, held: Bool, keyboard: Bool) {
        if picture != shown {
            if picture == nil { shown = nil; waiting = nil; image.image = nil } else { waiting = picture; decode() }
        }
        self.held = held
        let moved = self.field != field
        let another = field.map { !$0.scrolled(from: self.field) } ?? (self.field != nil)
        self.field = field
        guard takesInput else { return }
        keys.take(held: held, field: field, wanted: keyboard)
        // The person's own hide stays until the page's focus moves to another field.
        if another { DispatchQueue.main.async { [weak self] in self?.focusMoved() } }
        place(animated: moved)
    }

    private func focusMoved() {
        guard held else { return }
        onKeyboard?(field != nil)
        place(animated: true)
    }

    /// The newest picture alone is drawn: one that comes while another decodes takes the waiting one's place.
    private func decode() {
        guard !decoding, let next = waiting else { return }
        waiting = nil; decoding = true
        Task { [weak self] in
            let drawn = await Task.detached(priority: .userInitiated) { UIImage(data: next.jpeg)?.preparingForDisplay() }.value
            guard let self else { return }
            decoding = false
            // The page may have gone while this one decoded.
            if page.picture != nil, let drawn { shown = next; image.image = drawn; place(animated: false) }
            decode()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        place(animated: false)
        layPageOut()
    }

    /// The page keeps its size while the keyboard is up, unless the phone turned.
    private func layPageOut() {
        guard takesInput, bounds.width > 0, bounds.height > 0, covered == 0 || bounds.width != room.width else { return }
        room = bounds.size
        Task { [page, room] in await page.fits(width: room.width, height: room.height) }
    }

    private func place(animated: Bool) {
        guard let shown, bounds.width > 0, bounds.height > 0 else { return }
        var next = glass ?? PhoneBrowserGlass(pageWidth: shown.width, pageHeight: shown.height, roomWidth: bounds.width, roomHeight: bounds.height)
        next.resize(pageWidth: shown.width, pageHeight: shown.height, roomWidth: bounds.width, roomHeight: bounds.height)
        let covers = held ? covered : 0
        if next.covered != covers || animated { next.show(held ? field?.box : nil, above: covers) }
        glass = next
        let frame = CGRect(x: next.x, y: next.y, width: next.width, height: next.height)
        guard image.frame != frame else { return }
        if animated && !UIAccessibility.isReduceMotionEnabled { UIView.animate(withDuration: PhoneTheme.quickSeconds) { self.image.frame = frame } }
        else { image.frame = frame }
    }

    func fitIfZoomed() { if glass?.zoom != 1 { glass?.fit(); place(animated: false) } }

    @objc private func keyboardMoved(_ note: Notification) {
        guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect, let window else { return }
        let over = window.convert(frame, from: window.screen.coordinateSpace).intersection(convert(bounds, to: window))
        covered = over.isNull ? 0 : over.height
        place(animated: true)
        layPageOut()
    }

    // MARK: Touches

    private func point(_ at: CGPoint) -> (x: Double, y: Double)? { glass?.point(atX: at.x, y: at.y) }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        endCoast()
        let at = gesture.location(in: self)
        guard held, let point = point(at) else { return }
        let now = CACurrentMediaTime()
        // A second tap in the same place selects a word, and a third its line, as a mouse's clicks do.
        let count = lastTap.map { now - $0.at < 0.35 && hypot(at.x - $0.point.x, at.y - $0.point.y) < 24 ? $0.count % 3 + 1 : 1 } ?? 1
        lastTap = (now, at, count)
        page.send(PhoneBrowserInput.tap(point, clicks: count))
        if field != nil { onKeyboard?(true) }
    }

    @objc private func panned(_ gesture: UIPanGestureRecognizer) {
        let moved = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        guard held else {
            glass?.pan(byX: moved.x, y: moved.y); place(animated: false)
            return
        }
        switch gesture.state {
        case .began: endCoast(); fallthrough
        case .changed: wheel(at: gesture.location(in: self), moved)
        case .ended:
            guard let point = point(gesture.location(in: self)) else { return }
            startCoast(point, gesture.velocity(in: self))
        default: break
        }
    }

    private func wheel(at: CGPoint, _ moved: CGPoint) {
        guard let glass, let point = point(at) else { return }
        page.scroll(point, x: -moved.x / glass.scale, y: -moved.y / glass.scale)
    }

    /// The page goes on scrolling as the finger left it, and slows as a list on this phone does.
    private func startCoast(_ point: (x: Double, y: Double), _ velocity: CGPoint) {
        guard hypot(velocity.x, velocity.y) > 200, !UIAccessibility.isReduceMotionEnabled else { return }
        let link = CADisplayLink(target: PhoneBrowserTick { [weak self] in self?.coasted($0) }, selector: #selector(PhoneBrowserTick.tick))
        coast = (link, point, velocity)
        link.add(to: .main, forMode: .common)
    }
    private func coasted(_ seconds: Double) {
        guard var now = coast, held, let glass else { return endCoast() }
        page.scroll(now.point, x: -now.velocity.x * seconds / glass.scale, y: -now.velocity.y * seconds / glass.scale)
        let slowed = pow(UIScrollView.DecelerationRate.normal.rawValue, seconds * 1000)
        now.velocity = CGPoint(x: now.velocity.x * slowed, y: now.velocity.y * slowed)
        coast = now
        if hypot(now.velocity.x, now.velocity.y) < 20 { endCoast() }
    }
    private func endCoast() { coast?.link.invalidate(); coast = nil }

    @objc private func moved(_ gesture: UIPanGestureRecognizer) {
        let by = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        glass?.pan(byX: by.x, y: by.y); place(animated: false)
    }

    @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
        endCoast()
        let at = gesture.location(in: self)
        glass?.zoom(by: gesture.scale, aroundX: at.x, y: at.y)
        gesture.scale = 1
        place(animated: false)
        onZoomed?((glass?.zoom ?? 1) > 1)
    }

    @objc private func heldDown(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began, held, point(gesture.location(in: self)) != nil else { return }
        endCoast()
        menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: gesture.location(in: self)))
    }

    /// iOS's own Copy, Paste and Select All, found on the responder chain: its Paste needs no question from iOS.
    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
                             suggestedActions: [UIMenuElement]) -> UIMenu? { UIMenu(children: suggestedActions) }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        takesInput && held && keys.offers(action)
    }
    override func copy(_ sender: Any?) { keys.copy(sender) }
    override func cut(_ sender: Any?) { keys.cut(sender) }
    override func paste(_ sender: Any?) { keys.paste(sender) }
    override func selectAll(_ sender: Any?) { keys.selectAll(sender) }

    // MARK: Keys with no keyboard up

    override var canBecomeFirstResponder: Bool { takesInput && held }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = presses
        for press in presses {
            if held, let key = press.key, let inputs = PhoneBrowserKeys.inputs(key) ?? PhoneBrowserKeys.words(key) { page.send(inputs); rest.remove(press) }
        }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    func stop() { endCoast(); keys.take(held: false, field: nil, wanted: false); NotificationCenter.default.removeObserver(self) }
}

/// A display link keeps its target, so this one lets the view go.
@MainActor private final class PhoneBrowserTick: NSObject {
    private let run: (Double) -> Void
    init(_ run: @escaping (Double) -> Void) { self.run = run }
    @objc func tick(_ link: CADisplayLink) { run(link.targetTimestamp - link.timestamp) }
}

/// The phone's keyboard for the page: an empty field that hands on whatever is committed to it and keeps nothing, so
/// autofill, dictation and every language's keyboard work as in any field. It holds the keys while a field of the page
/// wants a keyboard, and the page's view holds them otherwise: an iPad lays its shortcuts bar over the foot of the screen
/// for any text field with the keys, even one that shows no keyboard.
@MainActor final class PhoneBrowserKeys: UITextField, UITextFieldDelegate {
    weak var page: PhoneBrowserPage?
    weak var glass: PhoneBrowserGlassView?
    private var held = false
    private var kind: String?
    /// The kind of field the keyboard should show for, or nil for none.
    private var wanted: String?
    private var turning = false

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        // Drawn by nothing and read by nobody: the page's own picture shows what was typed.
        alpha = 0.02; tintColor = .clear; textColor = .clear
        isAccessibilityElement = false
        accessibilityIdentifier = "browser-keys"
        autocorrectionType = .no; spellCheckingType = .no; autocapitalizationType = .none
        smartQuotesType = .no; smartDashesType = .no; smartInsertDeleteType = .no
        inlinePredictionType = .no
        delegate = self
        addTarget(self, action: #selector(changed), for: .editingChanged)
    }
    required init?(coder: NSCoder) { nil }

    func take(held: Bool, field: PhoneBrowserField?, wanted: Bool) {
        if !held, self.held { finish() }
        self.held = held
        self.wanted = held && wanted ? field?.kind ?? "text" : nil
        if !held { empty() }
        guard !turning, held != hasKeys || self.wanted != kind else { return }
        turning = true
        // Letting the keys go inside a SwiftUI update, as the address field takes them, updates it again without end.
        DispatchQueue.main.async { [weak self] in self?.turn() }
    }

    private var hasKeys: Bool { isFirstResponder || glass?.isFirstResponder == true }

    private func turn() {
        turning = false
        guard held else {
            if isFirstResponder { resignFirstResponder() }
            if glass?.isFirstResponder == true { glass?.resignFirstResponder() }
            return
        }
        guard window != nil, wanted != kind || !hasKeys else { return }
        kind = wanted
        guard let kind else { glass?.becomeFirstResponder(); return }
        dress(kind)
        if isFirstResponder { reloadInputViews() } else { becomeFirstResponder() }
    }

    /// The keyboard and what iOS may offer for a field of this kind, so saved passwords and texted codes are one tap.
    private func dress(_ kind: String) {
        isSecureTextEntry = kind == "password"
        returnKeyType = kind == "search" ? .search : kind == "multiline" ? .default : .go
        switch kind {
        case "email": keyboardType = .emailAddress; textContentType = .username
        case "password": keyboardType = .default; textContentType = .password
        case "code": keyboardType = .numbersAndPunctuation; textContentType = .oneTimeCode
        case "number": keyboardType = .numbersAndPunctuation; textContentType = nil
        case "phone": keyboardType = .phonePad; textContentType = .telephoneNumber
        case "search": keyboardType = .webSearch; textContentType = nil
        default: keyboardType = .default; textContentType = nil
        }
    }

    /// Words still being composed stay in the field until its keyboard commits them.
    @objc private func changed() {
        guard markedTextRange == nil, let text, !text.isEmpty else { return }
        empty()
        page?.send(PhoneBrowserInput.typed(text))
    }
    /// The keyboard hears of the clearing: without it iOS still holds the words already sent, and puts them back in place
    /// of an accent that waits for its letter.
    private func empty() {
        inputDelegate?.textWillChange(self)
        text = ""
        inputDelegate?.textDidChange(self)
    }
    /// Words still being composed belong to the field they were typed for, so they go to the page before a tap, a hidden
    /// keyboard or Return control takes them past it.
    func finish() {
        if markedTextRange != nil { unmarkText() }
        changed()
    }
    @discardableResult override func resignFirstResponder() -> Bool { finish(); return super.resignFirstResponder() }
    override func deleteBackward() {
        if markedTextRange != nil || text?.isEmpty == false { super.deleteBackward() } else { page?.send(PhoneBrowserInput.backspace) }
    }
    func textFieldShouldReturn(_ field: UITextField) -> Bool { page?.send(PhoneBrowserInput.returnKey); return false }

    func offers(_ action: Selector) -> Bool {
        switch action {
        case #selector(copy(_:)), #selector(selectAll(_:)), #selector(cut(_:)): held
        case #selector(paste(_:)): held && UIPasteboard.general.hasStrings
        default: false
        }
    }
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool { offers(action) }
    override func copy(_ sender: Any?) { page?.send(PhoneBrowserInput.editing("copy")) }
    override func cut(_ sender: Any?) { page?.send(PhoneBrowserInput.editing("cut")) }
    override func selectAll(_ sender: Any?) { page?.send(PhoneBrowserInput.editing("selectAll")) }
    override func paste(_ sender: Any?) { if let words = UIPasteboard.general.string { page?.send(PhoneBrowserInput.words(words)) } }

    // MARK: A hardware keyboard

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = presses
        for press in presses { if let key = press.key, let inputs = Self.inputs(key), held, markedTextRange == nil { page?.send(inputs); rest.remove(press) } }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    /// The keys that type no words. The rest go through the field, where a language's keyboard may still compose them.
    static func inputs(_ key: UIKey) -> [[String: Any]]? {
        let flags = key.modifierFlags
        if flags.contains(.command) {
            guard key.charactersIgnoringModifiers.lowercased() == "z" else { return nil }
            return PhoneBrowserInput.editing(flags.contains(.shift) ? "redo" : "undo")
        }
        let names: [UIKeyboardHIDUsage: String] = [
            .keyboardEscape: "Escape", .keyboardTab: "Tab", .keyboardPageUp: "PageUp", .keyboardPageDown: "PageDown",
            .keyboardEnd: "End", .keyboardHome: "Home", .keyboardLeftArrow: "ArrowLeft", .keyboardUpArrow: "ArrowUp",
            .keyboardRightArrow: "ArrowRight", .keyboardDownArrow: "ArrowDown", .keyboardDeleteForward: "Delete",
        ]
        guard let name = names[key.keyCode] else { return nil }
        let modifiers = (flags.contains(.alternate) ? PhoneBrowserInput.alt : 0) | (flags.contains(.control) ? PhoneBrowserInput.control : 0)
            | (flags.contains(.shift) ? PhoneBrowserInput.shift : 0)
        return PhoneBrowserInput.press(name, modifiers: modifiers)
    }

    /// What a key types while no field of this phone's holds the keys to type it.
    static func words(_ key: UIKey) -> [[String: Any]]? {
        switch key.keyCode {
        case .keyboardReturnOrEnter, .keypadEnter: return PhoneBrowserInput.returnKey
        case .keyboardDeleteOrBackspace: return PhoneBrowserInput.backspace
        default:
            // A key that types nothing, such as F5, names itself in its characters.
            guard key.modifierFlags.isDisjoint(with: [.command, .control]), !key.characters.isEmpty,
                  !key.characters.hasPrefix("UIKeyInput") else { return nil }
            return PhoneBrowserInput.typed(key.characters)
        }
    }
}
