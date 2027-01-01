import Foundation

/// A task record's Timeline tab (docs/ios.md, "Talk and tasks"; the Mac's `TaskTimelineView` and `taskTimeWords`,
/// src/renderer/src/cards/): where the task's time went, as the detail read's `splitTime` sends it, or `time` from a
/// computer on an older app. The computer works the lanes out; the phone only draws them. The read stays raw JSON on
/// `PhoneTask`, so a newer computer's shape the phone cannot read leaves out the tab, never the record, and a lane the
/// phone does not know is left out of the tab.
/// `PhoneRecordRulesTests` replays the Mac's own words for the same lengths and lanes.
public struct PhoneTaskTime: Equatable, Sendable {
    /// The lanes in the order the Mac draws them (`TASK_TIME_LANES`, src/shared/taskTime.ts).
    public enum Lane: String, CaseIterable, Sendable {
        case working, checks, review
        case waitingOnYou = "waiting-on-you"
        case waitingOnWork = "waiting-on-work"
        case waitingForStart = "waiting-for-start"
        case waitingInLine = "waiting-in-line"
        case merging
        case nothingRecorded = "nothing-recorded"

        /// The lane's name (`laneWords`).
        public var words: String {
            switch self {
            case .working: PhoneMessages.taskTimeLaneWorking()
            case .checks: PhoneMessages.taskTimeLaneChecks()
            case .review: PhoneMessages.taskTimeLaneReview()
            case .waitingOnYou: PhoneMessages.taskTimeLaneWaitingOnYou()
            case .waitingOnWork: PhoneMessages.taskTimeLaneWaitingOnWork()
            case .waitingForStart: PhoneMessages.taskTimeLaneWaitingForStart()
            case .waitingInLine: PhoneMessages.taskTimeLaneWaitingInLine()
            case .merging: PhoneMessages.taskTimeLaneMerging()
            case .nothingRecorded: PhoneMessages.taskTimeLaneNothingRecorded()
            }
        }
    }

    /// One stretch of a lane, in epoch milliseconds.
    public struct Span: Equatable, Sendable {
        public let from: Double
        public let to: Double
    }

    public struct LaneRead: Equatable, Sendable {
        public let lane: Lane
        public let spans: [Span]
        public let totalMs: Double
    }

    /// When the task was created.
    public let from: Double
    /// When it closed, or when the computer read it while it is open.
    public let to: Double
    /// Whether `to` is the read's now: the task is still open.
    public let open: Bool
    /// Every lane the phone knows, in the Mac's order.
    public let lanes: [LaneRead]

    public init?(_ value: PhoneJSON) {
        guard let from = value["from"].numeric, let to = value["to"].numeric, case .bool(let open) = value["open"] else { return nil }
        let read = value["lanes"].list.compactMap { lane -> LaneRead? in
            guard let name = lane["lane"].text, let kind = Lane(rawValue: name), let total = lane["totalMs"].numeric else { return nil }
            let spans = lane["spans"].list.compactMap { span -> Span? in
                guard let from = span["from"].numeric, let to = span["to"].numeric else { return nil }
                return Span(from: from, to: to)
            }
            return LaneRead(lane: kind, spans: spans, totalMs: total)
        }
        guard !read.isEmpty else { return nil }
        self.from = from; self.to = max(from, to); self.open = open
        lanes = Lane.allCases.compactMap { kind in read.first { $0.lane == kind } }
    }

    /// The whole's length from created to closed or now.
    public var wholeMs: Double { to - from }

    /// The whole as the tab's first line says it, split where the length sits so the length can be drawn in mono:
    /// `("", "1h 35m", " from created to closed")`.
    public var wholeWords: (before: String, length: String, after: String) {
        let mark = "\u{0}"
        let sentence = open ? PhoneMessages.taskTimeWholeOpen(duration: mark) : PhoneMessages.taskTimeWholeClosed(duration: mark)
        let parts = sentence.components(separatedBy: mark)
        return (parts.first ?? "", Self.length(wholeMs), parts.count > 1 ? parts[1...].joined() : "")
    }

    /// A moment on the clock: the time alone when the whole is within a day, the month and day too past it.
    public func moment(_ at: Double, locale: Locale = PhoneFormats.locale) -> String {
        let date = Date(timeIntervalSince1970: at / 1000)
        return wholeMs < Self.day ? PhoneFormats.time(date, locale: locale) : PhoneFormats.monthDayTime(date, locale: locale)
    }

    /// The clock's right end: Now while the task is open.
    public func end(locale: Locale = PhoneFormats.locale) -> String { open ? PhoneMessages.taskTimeNow() : moment(to, locale: locale) }

    /// A lane as a reader hears it: `Working, 25m`.
    public static func laneRead(_ lane: LaneRead) -> String {
        PhoneMessages.taskTimeLaneRead(duration: length(lane.totalMs), lane: lane.lane.words)
    }

    /// A lane's stretches, as the Mac lists them under the clock: `9:00 AM to 9:25 AM, 25m`, a gap, the next.
    public func stretches(_ lane: LaneRead, locale: Locale = PhoneFormats.locale) -> String {
        lane.spans.map { span in
            PhoneMessages.taskTimeSpanRead(
                duration: Self.length(span.to - span.from), from: moment(span.from, locale: locale),
                to: open && span.to == to ? PhoneMessages.taskTimeNow() : moment(span.to, locale: locale))
        }.joined(separator: PhoneWords.factGap)
    }

    /// Where a stretch sits on the track, as fractions of the whole: its leading edge and its width.
    public func place(_ span: Span) -> (start: Double, width: Double) {
        let whole = max(1, wholeMs)
        return ((span.from - from) / whole, (span.to - span.from) / whole)
    }

    /// A length of time in whole minutes, rounded down: `0m`, `under 1m`, `35m`, `3h 12m`, `2d 4h` (`timeWords`).
    public static func length(_ ms: Double, locale: Locale = PhoneFormats.locale) -> String { length(ms, locale: locale, words: .phone) }

    /// The four messages a length is worded in, the phone's own or a test's in another language.
    struct LengthWords {
        let underMinute: () -> String
        let minutes: (_ minutes: String) -> String
        let hoursMinutes: (_ hours: String, _ minutes: String) -> String
        let daysHours: (_ days: String, _ hours: String) -> String

        static var phone: LengthWords {
            LengthWords(underMinute: { PhoneMessages.taskTimeUnderMinute() }, minutes: { PhoneMessages.taskTimeMinutes(minutes: $0) },
                        hoursMinutes: { PhoneMessages.taskTimeHoursMinutes(hours: $0, minutes: $1) },
                        daysHours: { PhoneMessages.taskTimeDaysHours(days: $0, hours: $1) })
        }
    }

    static func length(_ ms: Double, locale: Locale, words: LengthWords) -> String {
        func whole(_ number: Int) -> String { PhoneFormats.whole(number, locale: locale) }
        if ms <= 0 { return words.minutes(whole(0)) }
        let minutes = Int((ms / 60_000).rounded(.down))
        if minutes < 1 { return words.underMinute() }
        if minutes < 60 { return words.minutes(whole(minutes)) }
        let hours = minutes / 60
        return hours < 24 ? words.hoursMinutes(whole(hours), whole(minutes % 60)) : words.daysHours(whole(hours / 24), whole(hours % 24))
    }

    private static let day = 24.0 * 60 * 60 * 1000
}
