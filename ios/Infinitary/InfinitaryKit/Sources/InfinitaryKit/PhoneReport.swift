import Foundation

/// A report of a model's words (docs/sharing.md, "A report of a model's words"; the computer's contract change
/// `output-report`): Report on a card the first mate or a crewmate wrote, or on the first mate's reply, sends Infinitary
/// Labs a few typed facts through the computer, never the words themselves. The phone names what is reported, the
/// reason and its own kind; the computer adds who wrote it and the kind of model, and alone sends it.
public enum PhoneReportReason: String, CaseIterable, Sendable {
    case offensive, sexual, violent, other
}

/// Who wrote the reported words.
public enum PhoneReportWriter: String, Decodable, Sendable {
    case firstmate, crewmate

    /// Who wrote a card a model wrote, the first mate's or a crewmate's, past ones too; nil for the app's own cards and a
    /// panel's, which hold no model's words.
    public init?(card: PhoneCard) {
        self.init(rawValue: card.author)
    }

    /// The first mate's reply holds words a model wrote: not the app's own problem line, nor a message withdrawn unread or
    /// interrupted.
    public static func wrote(_ reply: PhoneConversationRound.Reply?) -> Bool {
        guard let reply else { return false }
        return reply.problem != true && reply.withdrawn != true && reply.interrupted != true
    }
}

/// What is reported: a card, by its id, or the first mate's reply to the newest message.
public enum PhoneReportTarget: Hashable, Sendable {
    case card(String)
    case reply

    /// The computer's `outputReportTargetSchema`.
    public var argument: [String: Any] {
        switch self {
        case .card(let id): ["place": "card", "cardId": id]
        case .reply: ["place": "reply"]
        }
    }
}

/// The computer's preview (`outputReportPreviewSchema`): who wrote the words, the kind of model, and whether it can
/// send a report now.
public struct PhoneReportPreview: Decodable, Sendable, Equatable {
    public enum Model: Equatable, Sendable {
        /// A provider the app offers, by its own name, such as Claude.
        case named(String)
        /// A custom connection, whose own name never goes.
        case custom
        case unknown
    }

    public enum Sends: String, Decodable, Sendable {
        case yes
        /// An organization's policy turned Diagnostics off on the computer.
        case off
        /// The computer's build has no address to send to.
        case nowhere
    }

    public let writer: PhoneReportWriter
    public let model: Model
    public let sends: Sends

    private enum Keys: String, CodingKey { case writer, model, sends }
    private enum ModelKeys: String, CodingKey { case kind, name }

    public init(writer: PhoneReportWriter, model: Model, sends: Sends) {
        self.writer = writer; self.model = model; self.sends = sends
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        writer = try container.decode(PhoneReportWriter.self, forKey: .writer)
        sends = try container.decode(Sends.self, forKey: .sends)
        let model = try container.nestedContainer(keyedBy: ModelKeys.self, forKey: .model)
        switch try model.decode(String.self, forKey: .kind) {
        case "named": self.model = .named(try model.decode(String.self, forKey: .name))
        case "custom": self.model = .custom
        default: self.model = .unknown
        }
    }
}

/// How a send went (`OUTPUT_REPORT_OUTCOMES`): sent; failed, with nothing kept to try again; off or nowhere as in
/// `PhoneReportPreview.Sends`.
public enum PhoneReportOutcome: String, Decodable, Sendable {
    case sent, failed, off, nowhere
}

struct PhoneReportAnswer: Decodable, Sendable {
    let outcome: PhoneReportOutcome
}

public enum PhoneReport {
    /// The send's arguments, as the computer's `outputReportRequestSchema` reads them.
    public static func sendArguments(_ target: PhoneReportTarget, reason: PhoneReportReason,
                                     device: PhoneDiagnosticDevice) -> [Any] {
        [["target": target.argument, "reason": reason.rawValue, "device": device.rawValue]]
    }
}

/// What the Report sheet says under Send, and whether Send may be pressed. One line shows at a time: what was sent,
/// then why nothing can go, in the order a person can do something about it.
public struct PhoneReportGate: Equatable, Sendable {
    public enum Line: Equatable, Sendable {
        /// The computer is out of reach; Send waits for it.
        case outOfReach
        /// The computer is older than reports, or this phone may only read from it.
        case update
        case off
        case nowhere
        case sent
        case failed
        /// The sample sends nothing.
        case sample
    }

    public var sample = false
    public var inReach = false
    /// The computer's welcome lists `output-report`.
    public var homeTakes = false
    public var canChange = false
    /// The computer's preview, nil until it answers or when it could not.
    public var sends: PhoneReportPreview.Sends?
    public var outcome: PhoneReportOutcome?
    /// The sample's Send was pressed.
    public var sampleSent = false
    public var sending = false
    public var picked = false

    public init(sample: Bool = false, inReach: Bool = false, homeTakes: Bool = false, canChange: Bool = false,
                sends: PhoneReportPreview.Sends? = nil, outcome: PhoneReportOutcome? = nil, sampleSent: Bool = false,
                sending: Bool = false, picked: Bool = false) {
        self.sample = sample; self.inReach = inReach; self.homeTakes = homeTakes; self.canChange = canChange
        self.sends = sends; self.outcome = outcome; self.sampleSent = sampleSent; self.sending = sending; self.picked = picked
    }

    /// The report went, or the sample said it sends nothing: Send gives way to Done.
    public var done: Bool { outcome == .sent || (sample && sampleSent) }

    public var line: Line? {
        if outcome == .sent { return .sent }
        if sample { return sampleSent ? .sample : nil }
        if !inReach { return .outOfReach }
        if !homeTakes || !canChange { return .update }
        if sends == .off || outcome == .off { return .off }
        if sends == .nowhere || outcome == .nowhere { return .nowhere }
        if outcome == .failed { return .failed }
        return nil
    }

    /// A preview that never answered leaves Send to try, since the computer's own answer then says why.
    public var canSend: Bool {
        guard picked, !sending, !done else { return false }
        if sample { return true }
        return inReach && homeTakes && canChange && line != .off && line != .nowhere
    }
}

extension ReadOnlySession {
    /// Who wrote it and the kind of model: nil from the sample, a computer older than reports, one out of reach, or one
    /// that could not answer.
    public func reportPreview(_ target: PhoneReportTarget) async -> PhoneReportPreview? {
        guard !isSample, homeTakesReports, contact == "in-reach" else { return nil }
        return try? await request(.reportPreview, args: [target.argument])
    }

    /// Sends the report once. The sample sends nothing and answers nil; a lost or refused answer is `failed`, since
    /// nothing is kept to send again and the person may press Send again.
    public func sendReport(_ target: PhoneReportTarget, reason: PhoneReportReason,
                           device: PhoneDiagnosticDevice) async -> PhoneReportOutcome? {
        guard !isSample else { return nil }
        guard homeTakesReports, canChange else { return .failed }
        do {
            let answer: PhoneReportAnswer = try await request(.report, args: PhoneReport.sendArguments(target, reason: reason, device: device))
            return answer.outcome
        } catch {
            return .failed
        }
    }

    /// The sheet's gate as this session stands now.
    public func reportGate(sends: PhoneReportPreview.Sends?, outcome: PhoneReportOutcome?, sampleSent: Bool,
                           sending: Bool, picked: Bool) -> PhoneReportGate {
        PhoneReportGate(sample: isSample, inReach: contact == "in-reach", homeTakes: homeTakesReports, canChange: canChange,
                        sends: sends, outcome: outcome, sampleSent: sampleSent, sending: sending, picked: picked)
    }
}
