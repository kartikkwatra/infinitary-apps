import InfinitaryKit
import SwiftUI

/// A task record's Timeline tab on the phone (docs/ios.md, "Talk and tasks"): the Mac's `TaskTimelineView`
/// (src/renderer/src/cards/TaskTimelineView.tsx), drawn from the detail read's clock (`PhoneTaskTime`). The whole's
/// length, the clock's two ends, then one row per lane on one shared track with its total in mono, the picked lane's
/// stretches under the lanes, and the line saying lanes can overlap. A press on a lane picks it, as resting the pointer
/// on it or focusing it does on the Mac; each lane is a button, so the keyboard reaches it too.
struct PhoneTaskTimelineView: View {
    let time: PhoneTaskTime
    /// How a total is worded, the phone's own words unless a test words it in another language.
    var length: (Double) -> String = { PhoneTaskTime.length($0) }
    @State private var picked: PhoneTaskTime.Lane?
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Large text leaves no room beside the track, so each lane's name and total sit on a line above its track.
    private var stacked: Bool { typeSize >= .xxxLarge }
    private var trackStart: CGFloat { stacked ? 4 : Self.label + PhoneTheme.space2 + 4 }

    var body: some View {
        let whole = time.wholeWords
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            (Text(whole.before).foregroundStyle(PhoneTheme.secondary)
                + Text(whole.length).font(PhoneFont.data).foregroundStyle(PhoneTheme.text)
                + Text(whole.after).foregroundStyle(PhoneTheme.secondary))
                .font(PhoneFont.summary).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("task-time-whole")
            ClockEnds {
                Text(time.moment(time.from))
                Text(time.end()).multilineTextAlignment(.trailing).accessibilityIdentifier("task-time-clock-end")
                if !stacked { totals(nil).frame(height: 0) }
            }.font(PhoneFont.micro).foregroundStyle(PhoneTheme.muted)
                .padding(.leading, trackStart).padding(.trailing, 4)
                .accessibilityHidden(true)
            VStack(spacing: 0) {
                ForEach(time.lanes, id: \.lane) { lane in row(lane) }
            }.accessibilityElement(children: .contain).accessibilityLabel(PhoneMessages.taskTimeTitle())
            if let lane = time.lanes.first(where: { $0.lane == picked }) {
                Text(time.stretches(lane)).font(PhoneFont.micro).foregroundStyle(PhoneTheme.muted)
                    .fixedSize(horizontal: false, vertical: true).padding(.leading, trackStart)
                    .accessibilityIdentifier("task-time-stretches")
            }
            Text(PhoneMessages.taskTimeOverlap()).font(PhoneFont.caption).foregroundStyle(PhoneTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }.accessibilityElement(children: .contain).accessibilityIdentifier("task-timeline")
    }

    /// The label column and the totals column's narrowest, as the Mac's grid keeps them, narrowed to a phone's width.
    private static let label: CGFloat = 116
    private static let total: CGFloat = 64

    private func row(_ lane: PhoneTaskTime.LaneRead) -> some View {
        let current = picked == lane.lane
        return Button { picked = current ? nil : lane.lane } label: {
            Group {
                if stacked {
                    VStack(alignment: .leading, spacing: 4) {
                        NameAndTotal {
                            name(lane)
                            total(lane, wraps: true)
                        }
                        track(lane)
                    }.padding(.vertical, 6)
                } else {
                    HStack(spacing: PhoneTheme.space2) {
                        name(lane).frame(width: Self.label, alignment: .leading)
                        track(lane)
                        totals(lane)
                    }.padding(.vertical, 4)
                }
            }.padding(.horizontal, 4).frame(minHeight: 44)
                .background(current ? PhoneTheme.raised : .clear, in: RoundedRectangle(cornerRadius: 6))
                .contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityElement(children: .ignore).accessibilityLabel(PhoneTaskTime.laneRead(lane))
            // Merging the children into one element drops the Button's own trait, so VoiceOver and XCUITest would read an Other.
            .accessibilityAddTraits(current ? [.isButton, .isSelected] : .isButton).accessibilityIdentifier("task-time-lane-\(lane.lane.rawValue)")
    }

    private func name(_ lane: PhoneTaskTime.LaneRead) -> some View {
        Text(lane.lane.words).font(PhoneFont.summary).foregroundStyle(PhoneTheme.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func total(_ lane: PhoneTaskTime.LaneRead, wraps: Bool = false) -> some View {
        Text(length(lane.totalMs)).font(PhoneFont.data).foregroundStyle(PhoneTheme.secondary).lineLimit(wraps ? nil : 1)
            .accessibilityIdentifier("task-time-total")
    }

    /// `lane`'s total in the totals' column, which is as wide as the widest total and never narrower than `total`, so
    /// every total stands whole, a long language's `23 godz. 59 min` too, and every row's track ends at one edge. Each
    /// row lays out every total unseen to take that width; nil lays out only the unseen ones.
    private func totals(_ lane: PhoneTaskTime.LaneRead?) -> some View {
        ZStack(alignment: .trailing) {
            ForEach(time.lanes, id: \.lane) { total($0).fixedSize().hidden() }
            if let lane { total(lane).fixedSize() }
        }.frame(minWidth: Self.total, alignment: .trailing)
    }

    /// The lane's stretches as bars on the shared track, each at its place in the whole.
    private func track(_ lane: PhoneTaskTime.LaneRead) -> some View {
        GeometryReader { box in
            ZStack(alignment: .leading) {
                ForEach(lane.spans, id: \.from) { span in
                    let place = time.place(span)
                    bar(lane.lane).frame(width: max(2, place.width * box.size.width))
                        .offset(x: place.start * box.size.width)
                }
            }.frame(width: box.size.width, height: box.size.height, alignment: .leading)
        }.frame(height: 10).background(PhoneTheme.surface).clipShape(RoundedRectangle(cornerRadius: 3))
            .environment(\.layoutDirection, .leftToRight)
            .flipsForRightToLeftLayoutDirection(true)
    }

    /// Each lane's mark, the Mac's colors: Working the accent, Merging outlined in it, Nothing recorded dashed.
    @ViewBuilder private func bar(_ lane: PhoneTaskTime.Lane) -> some View {
        switch lane {
        case .working: Rectangle().fill(PhoneTheme.accent)
        case .checks: Rectangle().fill(PhoneTheme.secondary)
        case .review: Rectangle().fill(PhoneTheme.idle)
        case .waitingOnYou: Rectangle().fill(PhoneTheme.warning)
        case .waitingOnWork, .waitingForStart, .waitingInLine: Rectangle().fill(PhoneTheme.muted)
        case .merging: Rectangle().fill(PhoneTheme.accentDim).overlay(Rectangle().strokeBorder(PhoneTheme.accent, lineWidth: 1))
        case .nothingRecorded: Rectangle().strokeBorder(PhoneTheme.lineStrong, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
        }
    }
}

/// A stacked lane's name and its total on one line, the name wrapping in what the total leaves, while the total leaves
/// the name a third of the row. A longer total, such as Polish's `23 godz. 59 min` at the largest text, which can be
/// wider than the row, goes under the name and wraps there, so neither ends in an ellipsis.
private struct NameAndTotal: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = frames(room: proposal.width, subviews)
        return CGSize(width: proposal.width ?? frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        // The room it was measured in, not `bounds`, whose rounding could leave the name a hair less than it was measured in.
        for (view, frame) in zip(subviews, frames(room: proposal.width ?? bounds.width, subviews)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }

    /// The name's frame, then the total's.
    private func frames(room: CGFloat?, _ subviews: Subviews) -> [CGRect] {
        guard subviews.count == 2 else { return [] }
        let name = subviews[0], total = subviews[1], gap = PhoneTheme.space2
        let line = total.sizeThatFits(.unspecified)
        guard let room else {
            let named = name.sizeThatFits(.unspecified)
            return [CGRect(origin: .zero, size: named), CGRect(x: named.width + gap, y: 0, width: line.width, height: line.height)]
        }
        if line.width + gap <= room * 2 / 3 {
            let width = room - gap - line.width
            let named = CGSize(width: width, height: name.sizeThatFits(.init(width: width, height: nil)).height)
            return [CGRect(origin: .zero, size: named), CGRect(x: room - line.width, y: 0, width: line.width, height: line.height)]
        }
        let named = CGSize(width: room, height: name.sizeThatFits(.init(width: room, height: nil)).height)
        let under = CGSize(width: room, height: total.sizeThatFits(.init(width: room, height: nil)).height)
        return [CGRect(origin: .zero, size: named), CGRect(origin: CGPoint(x: 0, y: named.height + 4), size: under)]
    }
}

/// The clock's two ends, then, beside the track, the totals' column laid out unseen. The end sits over the track's end.
/// Where the two ends do not fit over the track, as a long language's Now beside a small phone's narrow track, or a
/// ten-day task's two dates, the end reaches over the totals' column rather than break a word, and a date that is still
/// too long wraps between its words. Android's is the clock's `Layout` in `TimelineContent` (TaskTimeline.kt).
private struct ClockEnds: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = frames(room: proposal.width, subviews)
        return CGSize(width: proposal.width ?? frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        // The room it was measured in, not `bounds`, whose rounding could leave a date a hair less than it was measured in.
        for (view, frame) in zip(subviews, frames(room: proposal.width ?? bounds.width, subviews)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }

    /// The start's frame, the end's, then the totals' column's when it is there.
    private func frames(room: CGFloat?, _ subviews: Subviews) -> [CGRect] {
        guard subviews.count >= 2 else { return [] }
        let start = subviews[0], end = subviews[1], gap = PhoneTheme.space2
        let column = subviews.count > 2 ? subviews[2].sizeThatFits(.unspecified).width : 0
        let first = start.sizeThatFits(.unspecified), last = end.sizeThatFits(.unspecified)
        guard let room else {
            return [CGRect(origin: .zero, size: first), CGRect(x: first.width + gap, y: 0, width: last.width, height: last.height)]
                + (subviews.count > 2 ? [CGRect(x: first.width + gap + last.width + gap, y: 0, width: column, height: 0)] : [])
        }
        let track = column > 0 ? room - gap - column : room
        // Each end keeps at least half the room, so a date wraps between its words before a word breaks.
        let endWidth = min(last.width, max(room / 2, room - gap - first.width))
        let endSize = CGSize(width: endWidth, height: end.sizeThatFits(.init(width: endWidth, height: nil)).height)
        let startWidth = min(first.width, room - gap - endWidth)
        let startSize = CGSize(width: startWidth, height: start.sizeThatFits(.init(width: startWidth, height: nil)).height)
        let right = startWidth + gap + endWidth <= track ? track : room
        return [CGRect(origin: .zero, size: startSize), CGRect(x: right - endWidth, y: 0, width: endWidth, height: endSize.height)]
            + (subviews.count > 2 ? [CGRect(x: room - column, y: 0, width: column, height: 0)] : [])
    }
}
