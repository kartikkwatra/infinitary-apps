import Foundation

/// A task's browser as its record's read carries it (`taskBrowserFactSchema`, src/shared/taskBrowser.ts). A field this
/// phone does not know changes nothing; Android's twin is `PhoneBrowserFact`.
public struct PhoneBrowserFact: Equatable, Sendable {
    /// Which browser a take, an answer or a return is about, so a stale screen never moves a newer one.
    public struct Handle: Equatable, Sendable {
        public let session: String, generation: Int
        public var payload: [String: Any] { ["session": session, "generation": generation] }
        public init(session: String, generation: Int) { self.session = session; self.generation = generation }
        init?(_ value: PhoneJSON) {
            guard let session = value["session"].text, let generation = value["generation"].numeric else { return nil }
            self.init(session: session, generation: Int(generation))
        }
    }
    public struct Page: Equatable, Sendable { public let site: String, title: String }
    public struct Ask: Equatable, Sendable { public let id: Int, kind: String, site: String, allowed: Bool }
    public struct Dialog: Equatable, Sendable { public let id: Int, kind: String, site: String, message: String, answer: String }
    public struct Reach: Equatable, Sendable { public let id: Int, site: String, port: String?, app: String?, allowed: Bool }

    public let value: PhoneJSON
    /// The person confirmed the hold it shows on this phone (`PhoneBrowserHolds`).
    var confirmed = false

    public init?(_ value: PhoneJSON) {
        guard ["open", "stopped"].contains(value["state"].text ?? "") else { return nil }
        self.value = value
    }

    public var open: Bool { value["state"].text == "open" }
    public var site: String { value["site"].text ?? "" }
    public var url: String { value["url"].text ?? "" }
    public var control: String? { open ? value["control"].text : nil }
    /// The person's, to use on this phone.
    public var held: Bool { control == "captain" && confirmed }
    /// The person's, by a take this phone has not confirmed.
    public var heldElsewhere: Bool { control == "captain" && !confirmed }
    /// Which of the person's holds of this browser it shows, from 1; nil on a computer from before the count.
    var hold: Int? { whole("hold") }
    /// The person's own click opened it on a page from the project, so there is no crewmate to hand it to.
    public var own: Bool { value["own"].flag }
    public var kept: Bool { value["kept"].flag }
    public var canHide: Bool { value["canHide"].flag }
    public var page: Int { whole("page") ?? 1 }
    public var pages: [Page] { value["pages"].list.map { Page(site: $0["site"].text ?? "", title: $0["title"].text ?? "") } }
    public var stopped: String? { open ? nil : value["stopped"].text ?? "gone" }
    public var handle: Handle? { Handle(value) }
    /// The site the return question names: the wider one its sign-in is kept under, else the page's own.
    public var ruleSite: String { value["keepAs"].text ?? site }
    /// The rule the return question starts at: a listed site's own, and Use it without asking for a new one.
    public var ruleStartsAutomatic: Bool { value["rule"].text != "ask" }
    public var ask: Ask? {
        let ask = value["ask"]
        guard let id = ask["id"].numeric, let kind = ask["kind"].text else { return nil }
        return Ask(id: Int(id), kind: kind, site: ask["site"].text ?? site, allowed: ask["allowed"].flag)
    }
    public var dialog: Dialog? {
        let dialog = value["dialog"]
        guard let id = dialog["id"].numeric, let kind = dialog["kind"].text else { return nil }
        return Dialog(id: Int(id), kind: kind, site: dialog["site"].text ?? site, message: dialog["message"].text ?? "",
                      answer: dialog["text"].text ?? "")
    }
    public var reach: Reach? {
        let reach = value["reach"]
        guard let id = reach["id"].numeric, reach["port"].text != nil || reach["app"].text != nil else { return nil }
        return Reach(id: Int(id), site: reach["site"].text ?? site, port: reach["port"].text,
                     app: reach["app"].text, allowed: reach["allowed"].flag)
    }
    private func whole(_ key: String) -> Int? { value[key].numeric.map { Int($0) } }

    /// Who drives it (the desktop's `browserDriverOf`): who holds it first, then the crewmate while its turn runs.
    public static func driver(_ detail: PhoneJSON) -> String {
        if let control = PhoneBrowserFact(detail["browser"])?.control { return control }
        if detail["workPosture"] != .null {
            return detail["workPosture"]["state"].text == "active" && detail["workPosture"]["reason"].text == "turn" ? "crewmate" : "nobody"
        }
        return ["running", "starting"].contains(detail["activity"].text ?? "") ? "crewmate" : "nobody"
    }

    /// Whether the page moved to another one, which unticks Hide this page; an address's part after # does not.
    public var pageKey: String {
        "\(value["session"].text ?? ""):\(whole("generation") ?? 0):\(page):\(url.split(separator: "#", omittingEmptySubsequences: false).first ?? "")"
    }

    /// The plain-http address its page rests on, for Open over http (the desktop's `heldHttpOffer`).
    public var httpOffer: String? {
        held && !value["unanswered"].flag && value["blocked"].text == "insecure" && !value["httpLocked"].flag ? url : nil
    }
    /// A plain-http address off the browser's own computer, which anyone on the network between can read (the desktop's
    /// `notSecureAddress`).
    public var notSecure: Bool {
        guard value["blocked"].text == nil, let page = URLComponents(string: url), page.scheme?.lowercased() == "http" else { return false }
        let host = (page.host ?? "").lowercased()
        if host == "localhost" || host.hasSuffix(".localhost") || ["::1", "[::1]"].contains(host) { return false }
        return host.range(of: #"^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$"#, options: .regularExpression) == nil
    }
    /// Open again is offered, never once the task has closed.
    public var opensAgain: Bool { !open && stopped != "task-closed" }

    /// Whether a page rests on the https form of an address the person typed, where one that did not open leaves it: what
    /// was said of that address then stays until the page moves on (the desktop's `onTypedHttps`).
    public static func rests(on url: String, typed: String) -> Bool {
        let schemed = typed.range(of: "^[A-Za-z][A-Za-z0-9+.-]*://", options: .regularExpression) != nil
        guard let page = URLComponents(string: url), page.scheme?.lowercased() == "https",
              let written = URLComponents(string: schemed ? typed : "http://" + typed)?.host else { return false }
        return written.lowercased() == page.host?.lowercased()
    }
}

/// The words beside the page, in the order the desktop's view picks them (`TaskBrowserView`).
public enum PhoneBrowserWords {
    public static func driver(_ driver: String) -> String {
        switch driver {
        case "crewmate": PhoneMessages.taskBrowserDriverCrewmate()
        case "waiting": PhoneMessages.taskBrowserDriverWaiting()
        case "taking": PhoneMessages.cardBrowserTaking()
        case "captain": PhoneMessages.taskBrowserDriverCaptain()
        default: PhoneMessages.taskBrowserDriverNobody()
        }
    }

    /// The one line under the row: nothing answers there, an address the browser refuses, or Google's own refusal.
    public static func notice(_ fact: PhoneBrowserFact, driver: String) -> String? {
        guard fact.open else { return nil }
        let site = fact.site, held = fact.held
        if fact.value["unanswered"].flag {
            if fact.value["starting"].flag { return PhoneMessages.cardBrowserUnansweredStarting(site: site) }
            return driver == "crewmate" ? PhoneMessages.cardBrowserUnansweredWorking(site: site) : PhoneMessages.cardBrowserUnansweredAsked(site: site)
        }
        if fact.value["policyBlocked"].flag { return PhoneMessages.cardBrowserBlockedPolicy(site: site) }
        switch fact.value["blocked"].text {
        case "local": return held ? PhoneMessages.cardBrowserBlockedLocalHeld(site: site) : PhoneMessages.cardBrowserBlockedLocal(site: site)
        case "private": return PhoneMessages.cardBrowserBlockedPrivate(site: site)
        case "insecure": return held ? PhoneMessages.cardBrowserBlockedInsecureHeld(site: site) : PhoneMessages.cardBrowserBlockedInsecure(site: site)
        default: break
        }
        if fact.value["googleRefused"].flag { return held ? PhoneMessages.cardBrowserGoogleRefusedHeld() : PhoneMessages.cardBrowserGoogleRefused() }
        return nil
    }

    /// What a passkey request, a move to another app or an allowed program came to: only while its site is on the page
    /// the person holds, and never beside an ask that still waits.
    public static func told(_ fact: PhoneBrowserFact) -> String? {
        guard fact.held, fact.ask == nil else { return nil }
        let told = fact.value["told"], reach = fact.reach.flatMap { $0.site == fact.site ? $0 : nil }
        if let site = told["site"].text, site == fact.site {
            return told["where"].text == "engine" ? PhoneMessages.cardBrowserToldEngine(site: site) : PhoneMessages.cardBrowserToldElsewhere(site: site)
        }
        if let reach { return reach.allowed && reach.port != nil ? PhoneBrowserWords.reach(reach) : nil }
        return fact.value["toldApp"]["site"].text.flatMap { $0 == fact.site ? PhoneMessages.cardBrowserToldApp(site: $0) : nil }
    }

    /// The question the page waits on, with its number and whether this phone can say yes: a passkey needs Chrome's own
    /// window on the browser's computer, so from here it takes only Not now, and none once that window shows it.
    public struct Question: Equatable, Sendable { public let id: Int, words: String, allows: Bool, declines: Bool }
    public static func question(_ fact: PhoneBrowserFact) -> Question? {
        guard fact.held else { return nil }
        if let ask = fact.ask {
            let passkey = ask.kind == "passkey"
            return Question(id: ask.id, words: PhoneBrowserWords.ask(ask), allows: !passkey, declines: !(passkey && ask.allowed))
        }
        guard let reach = fact.reach, reach.site == fact.site, !reach.allowed else { return nil }
        return Question(id: reach.id, words: PhoneBrowserWords.reach(reach), allows: true, declines: true)
    }

    /// The line for a card whose browser is no longer the task's (the desktop's `attachmentStanding`).
    public static func stale(_ fact: PhoneBrowserFact?, from: PhoneBrowserFact.Handle?) -> String? {
        guard let from, let handle = fact?.handle else { return nil }
        if handle.session != from.session { return PhoneMessages.cardBrowserStaleRestarted() }
        return handle.generation == from.generation ? nil : PhoneMessages.cardBrowserStaleReplaced()
    }

    public static func ask(_ ask: PhoneBrowserFact.Ask) -> String {
        switch ask.kind {
        case "camera": PhoneMessages.cardBrowserAskCamera(site: ask.site)
        case "microphone": PhoneMessages.cardBrowserAskMicrophone(site: ask.site)
        case "camera-microphone": PhoneMessages.cardBrowserAskCameraMicrophone(site: ask.site)
        case "notifications": PhoneMessages.cardBrowserAskNotifications(site: ask.site)
        case "clipboard": PhoneMessages.cardBrowserAskClipboard(site: ask.site)
        default: ask.allowed ? PhoneMessages.cardBrowserAskPasskeyShown(site: ask.site) : PhoneMessages.cardBrowserAskPasskey(site: ask.site)
        }
    }

    public static func reach(_ reach: PhoneBrowserFact.Reach) -> String {
        if let app = reach.app { return PhoneMessages.cardBrowserReachApp(app: app, site: reach.site) }
        let port = reach.port ?? ""
        return reach.allowed ? PhoneMessages.cardBrowserReachAllowed(port: port, site: reach.site)
            : PhoneMessages.cardBrowserReachPort(port: port, site: reach.site)
    }

    /// The stopped view's sentence and the line under it.
    public static func stopped(_ fact: PhoneBrowserFact) -> (lead: String, detail: String) {
        let kept = PhoneMessages.cardBrowserStoppedKept()
        if fact.value["quit"].flag { return (PhoneMessages.cardBrowserQuitLead(), kept) }
        switch fact.stopped {
        case "captain": return (PhoneMessages.cardBrowserStoppedCaptain(), kept)
        case "crewmate": return (PhoneMessages.cardBrowserStoppedCrewmate(), kept)
        case "idle": return (PhoneMessages.cardBrowserStoppedIdle(), kept)
        case "task-closed": return (PhoneMessages.cardBrowserStoppedTaskClosed(), PhoneMessages.cardBrowserStoppedTaskClosedDetail())
        default: return (PhoneMessages.cardBrowserStoppedGone(), kept)
        }
    }
}

/// The page's focused editable field: its kind picks the keyboard, its box keeps it in sight.
public struct PhoneBrowserField: Equatable, Sendable {
    public struct Box: Equatable, Sendable {
        public let x: Double, y: Double, width: Double, height: Double
        public init(x: Double, y: Double, width: Double, height: Double) { self.x = x; self.y = y; self.width = width; self.height = height }
    }
    public let kind: String
    public let box: Box?
    public init(kind: String, box: Box?) { self.kind = kind; self.box = box }
    /// The page names no field, so one of the same kind and size elsewhere is the same one, scrolled.
    public func scrolled(from other: PhoneBrowserField?) -> Bool {
        kind == other?.kind && box?.width == other?.box?.width && box?.height == other?.box?.height
    }
}

/// One picture of the page, kept in memory alone and only until the next one.
public struct PhoneBrowserPicture: Equatable, Sendable {
    /// What a picture says of the page's focus: the page did not answer in time, no field, or a field.
    public enum Focus: Equatable, Sendable { case unknown, none, field(PhoneBrowserField) }
    public let taskID: String
    public let jpeg: Data
    /// The page's own points, whatever the picture's pixels are.
    public let width: Double, height: Double
    public let focus: Focus
    public let sharp: Bool

    public init(taskID: String, jpeg: Data, width: Double, height: Double, focus: Focus, sharp: Bool) {
        self.taskID = taskID; self.jpeg = jpeg; self.width = width; self.height = height; self.focus = focus; self.sharp = sharp
    }

    /// Reads a frame's payload, or nil for a shape this phone does not know. Called off the main thread.
    static func read(_ payload: Any?) -> PhoneBrowserPicture? {
        guard let payload = payload as? [String: Any], let id = payload["taskId"] as? String,
              let text = payload["data"] as? String, let jpeg = Data(base64Encoded: text),
              let width = payload["width"] as? Double, let height = payload["height"] as? Double, width > 0, height > 0 else { return nil }
        var focus = Focus.unknown
        if let field = payload["field"] as? [String: Any], let kind = field["kind"] as? String {
            let box = field["box"] as? [String: Any]
            if let x = box?["x"] as? Double, let y = box?["y"] as? Double, let w = box?["width"] as? Double, let h = box?["height"] as? Double {
                focus = .field(PhoneBrowserField(kind: kind, box: .init(x: x, y: y, width: w, height: h)))
            } else { focus = .field(PhoneBrowserField(kind: kind, box: nil)) }
        } else if payload["field"] is NSNull { focus = .none }
        return PhoneBrowserPicture(taskID: id, jpeg: jpeg, width: width, height: height, focus: focus, sharp: payload["sharp"] as? Bool == true)
    }
}

/// Where the page's picture sits in its room, and which point of the page a touch is on. The page keeps its own size;
/// a pinch zooms the picture alone. Android's twin is `PhoneBrowserGlass`.
public struct PhoneBrowserGlass: Equatable, Sendable {
    public static let longestZoom = 5.0
    /// The page's own points.
    public var pageWidth: Double, pageHeight: Double
    /// The room the picture is drawn in, in the phone's points.
    public var roomWidth: Double, roomHeight: Double
    /// 1 fits the whole page in the room.
    public private(set) var zoom = 1.0
    /// The picture's top left corner in the room.
    public private(set) var x = 0.0, y = 0.0
    /// How much of the room's foot the keyboard covers.
    public private(set) var covered = 0.0

    public init(pageWidth: Double, pageHeight: Double, roomWidth: Double, roomHeight: Double) {
        self.pageWidth = max(1, pageWidth); self.pageHeight = max(1, pageHeight)
        self.roomWidth = max(1, roomWidth); self.roomHeight = max(1, roomHeight)
        settle()
    }

    public var scale: Double { min(roomWidth / pageWidth, roomHeight / pageHeight) * zoom }
    public var width: Double { pageWidth * scale }
    public var height: Double { pageHeight * scale }

    /// The page's point under a touch, or nil off the page's picture.
    public func point(atX touchX: Double, y touchY: Double) -> (x: Double, y: Double)? {
        let px = (touchX - x) / scale, py = (touchY - y) / scale
        guard px >= 0, py >= 0, px <= pageWidth, py <= pageHeight else { return nil }
        return (px, py)
    }

    /// A page or a room of another size keeps the zoom and puts the picture back in sight.
    public mutating func resize(pageWidth: Double, pageHeight: Double, roomWidth: Double, roomHeight: Double) {
        let next = PhoneBrowserGlass(pageWidth: pageWidth, pageHeight: pageHeight, roomWidth: roomWidth, roomHeight: roomHeight)
        guard next.pageWidth != self.pageWidth || next.pageHeight != self.pageHeight || next.roomWidth != self.roomWidth || next.roomHeight != self.roomHeight else { return }
        self.pageWidth = next.pageWidth; self.pageHeight = next.pageHeight; self.roomWidth = next.roomWidth; self.roomHeight = next.roomHeight
        settle()
    }

    /// Zooms by `factor` around a point of the room, which stays on the same point of the page while the page's edges allow.
    public mutating func zoom(by factor: Double, aroundX: Double, y aroundY: Double) {
        guard factor.isFinite, factor > 0 else { return }
        let px = (aroundX - x) / scale, py = (aroundY - y) / scale
        zoom = min(Self.longestZoom, max(1, zoom * factor))
        x = aroundX - px * scale; y = aroundY - py * scale
        settle()
    }

    /// Moves a zoomed picture as far as its edges allow.
    public mutating func pan(byX dx: Double, y dy: Double) { x += dx; y += dy; settle() }

    public mutating func fit() { zoom = 1; settle() }

    /// The keyboard covers the room's foot: the page keeps its size and the picture moves so the focused field stays
    /// above it. With no box the picture stays where it is.
    public mutating func show(_ box: PhoneBrowserField.Box?, above covered: Double) {
        self.covered = max(0, min(covered, roomHeight))
        settle()
        guard self.covered > 0, let box else { return }
        let free = roomHeight - self.covered, margin = min(12, free / 4)
        let top = y + box.y * scale, bottom = top + box.height * scale
        // A field taller than what is left shows its top, where its first line is.
        if bottom - top > free - 2 * margin || top < margin { y += margin - top }
        else if bottom > free - margin { y -= bottom - (free - margin) }
        settle()
        let left = x + box.x * scale, right = left + min(box.width * scale, roomWidth - 2 * margin)
        if width > roomWidth {
            if left < margin { x += margin - left } else if right > roomWidth - margin { x -= right - (roomWidth - margin) }
            settle()
        }
    }

    /// A picture smaller than its room sits in its middle; a larger one never leaves the room empty at an edge, but for
    /// the keyboard's part of the foot.
    private mutating func settle() {
        let free = roomHeight - covered
        x = width <= roomWidth ? (roomWidth - width) / 2 : min(0, max(roomWidth - width, x))
        if height <= free { y = (free - height) / 2 }
        else {
            let rest = max(0, (roomHeight - height) / 2)
            y = min(rest, max(free - height, y))
        }
    }
}

/// What the phone sends the page, as the desktop's view does (`taskBrowserInputSchema`).
public enum PhoneBrowserInput {
    public static let alt = 1, control = 2, meta = 4, shift = 8

    static func pointer(_ type: String, _ point: (x: Double, y: Double), clicks: Int, modifiers: Int = 0) -> [String: Any] {
        ["kind": "pointer", "type": type, "x": point.x, "y": point.y, "button": type == "move" ? "none" : "left",
         "clickCount": clicks, "modifiers": modifiers]
    }
    /// A tap: the pointer comes, presses and lets go, so a page that reads the hover first sees one.
    public static func tap(_ point: (x: Double, y: Double), clicks: Int = 1) -> [[String: Any]] {
        [pointer("move", point, clicks: 0), pointer("down", point, clicks: min(3, max(1, clicks))), pointer("up", point, clicks: min(3, max(1, clicks)))]
    }
    public static func wheel(_ point: (x: Double, y: Double), x: Double, y: Double) -> [String: Any] {
        ["kind": "wheel", "x": point.x, "y": point.y, "deltaX": min(10_000, max(-10_000, x)), "deltaY": min(10_000, max(-10_000, y)), "modifiers": 0]
    }

    /// A key the person pressed, down and up.
    public static func key(_ key: String, code: String, keyCode: Int, text: String? = nil, modifiers: Int = 0,
                           command: String? = nil, clipboard: String? = nil) -> [[String: Any]] {
        let pressed: [String: Any] = ["kind": "key", "key": String(key.prefix(32)), "code": String(code.prefix(32)),
                                      "keyCode": min(255, max(0, keyCode)), "modifiers": modifiers]
        var down = pressed, up = pressed
        down["type"] = "down"; up["type"] = "up"
        if let text { down["text"] = text }
        if let command { down["command"] = command }
        if let clipboard { down["clipboard"] = clipboard }
        return [down, up]
    }
    /// The keys that type no words, by the name a page knows them under.
    public static let named: [String: Int] = [
        "Backspace": 8, "Tab": 9, "Enter": 13, "Escape": 27, "PageUp": 33, "PageDown": 34, "End": 35, "Home": 36,
        "ArrowLeft": 37, "ArrowUp": 38, "ArrowRight": 39, "ArrowDown": 40, "Delete": 46,
    ]
    public static func press(_ name: String, modifiers: Int = 0) -> [[String: Any]] {
        guard let keyCode = named[name] else { return [] }
        return key(name, code: name, keyCode: keyCode, text: name == "Enter" ? "\r" : nil, modifiers: modifiers)
    }
    public static var returnKey: [[String: Any]] { press("Enter") }
    public static var tab: [[String: Any]] { press("Tab") }
    public static var backspace: [[String: Any]] { press("Backspace") }
    /// The editing keys as the page gets them, whatever system its computer or this device runs.
    public static func editing(_ command: String) -> [[String: Any]] {
        let letters = ["selectAll": ("a", 65), "copy": ("c", 67), "cut": ("x", 88), "undo": ("z", 90), "redo": ("z", 90)]
        guard let (letter, keyCode) = letters[command] else { return [] }
        // i18n-exempt: a page's own name for the key
        return key(letter, code: "Key" + letter.uppercased(), keyCode: keyCode, modifiers: command == "redo" ? meta | shift : meta, command: command)
    }

    /// Words the phone's keyboard, its Passwords or its clipboard gave, whole, as the desktop's paste carries them;
    /// each line's end in typed words is the Return key instead, so a form goes as it does on a keyboard.
    public static func words(_ text: String) -> [[String: Any]] {
        guard !text.isEmpty, text.utf16.count <= PhoneContract.browserPasteMax else { return [] }
        return key("v", code: "KeyV", keyCode: 86, modifiers: meta, command: "paste", clipboard: text)
    }
    public static func typed(_ text: String) -> [[String: Any]] {
        text == "\n" ? returnKey : text == "\t" ? tab : words(text)
    }

    public static func go(_ way: String) -> [String: Any] { ["kind": "go", "go": way] }
    public static func page(_ number: Int) -> [String: Any] { ["kind": "page", "page": number] }
    public static func open(_ address: String) -> [String: Any] { ["kind": "open", "url": address] }
    public static func overHttp(_ address: String) -> [String: Any] { ["kind": "http", "url": address] }
    public static func dialog(_ id: Int, accept: Bool, text: String?) -> [String: Any] {
        var input: [String: Any] = ["kind": "dialog", "id": id, "accept": accept]
        if let text, accept { input["text"] = String(text.prefix(PhoneContract.browserDialogTextMax)) }
        return input
    }
}
