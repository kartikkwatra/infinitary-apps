import InfinitaryKit
import SwiftUI

/// A shared item's own page, over the side of Community it was opened from: its picture, what is in it, its versions and
/// addresses, Report, and what else the same person shares. A file of it opens over the page as text.
struct PhoneCommunityItemPage: View {
    let item: PhoneCommunityPage.Item
    let community: PhoneCommunity
    let active: Bool
    let press: (PhoneCommunityPage.Press) -> Void
    let back: () -> Void
    @Environment(\.openURL) private var openURL
    /// The lists a press opened whole.
    @State private var whole: Set<String> = []

    private static let retryStop = "community-item-retry", reportStop = "community-report", moreStop = "community-show-more-by"

    private var facts: [PhoneCommunityPage.Fact] { item.parts.flatMap(\.facts) }

    private var stops: [PhoneStop] {
        var stops = item.presses.map { press in PhoneStop(id: Self.stop(press, item), press: { self.press(press) }) }
        if item.notice?.retry != nil { stops.append(PhoneStop(id: Self.retryStop, press: retry)) }
        for fact in facts {
            stops += doors(fact).map { door in PhoneStop(id: Self.stop(door), press: { open(door) }) }
            if let link = fact.link { stops.append(PhoneStop(id: Self.stop(fact), press: { open(link.url) })) }
            if closed(fact.id, fact.rest) { stops.append(PhoneStop(id: Self.stop(fact), press: { openWhole(fact.id) })) }
        }
        if let report = item.report { stops.append(PhoneStop(id: Self.reportStop, press: { open(report.url) })) }
        if let more = item.more {
            stops += shown(more.doors, "more", more.rest).map { door in PhoneStop(id: Self.stop(door), press: { open(door) }) }
            if closed("more", more.rest) { stops.append(PhoneStop(id: Self.moreStop, press: { openWhole("more") })) }
        }
        return stops
    }

    private static func stop(_ press: PhoneCommunityPage.Press, _ item: PhoneCommunityPage.Item) -> String { "community-\(press.kind.rawValue)-\(item.id)" }
    private static func stop(_ door: PhoneCommunityPage.Door) -> String { door.file.map { "community-file-\($0)" } ?? "community-open-\(door.id)" }
    private static func stop(_ fact: PhoneCommunityPage.Fact) -> String { "community-fact-\(fact.id)" }

    var body: some View {
        PhoneStopsPage(stops: stops, active: active, back: back) { ring in
            VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                PhonePageName(item.name)
                if let by = item.by { PhoneNoteLine(by).accessibilityIdentifier("community-item-by") }
                if let line = item.line {
                    Text(line).font(PhoneFont.body).foregroundStyle(PhoneTheme.text)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("community-item-line")
                }
                stands(ring)
            }
            if let pictures = item.pictures {
                PhoneCommunityPicture(pictures: pictures, name: item.name, id: item.id, community: community, whole: true)
            }
            if let notice = item.notice {
                VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                    PhoneNoteLine(notice.text).accessibilityIdentifier("community-item-notice")
                    if let label = notice.retry {
                        Button(label, action: retry).buttonStyle(PhoneChoiceStyle(.secondary))
                            .accessibilityIdentifier(Self.retryStop).phoneStop(Self.retryStop, ring, outset: 4)
                    }
                }
            }
            ForEach(item.parts) { part in self.part(part, ring) }
            if let report = item.report {
                Button(report.label) { open(report.url) }.buttonStyle(PhoneChoiceStyle(.secondary))
                    .accessibilityLabel(report.name).accessibilityIdentifier(Self.reportStop).phoneStop(Self.reportStop, ring, outset: 4)
            }
            if let more = item.more { self.more(more, ring) }
        }
    }

    /// The item's button or the word in place of one, then its adds, and why the last press came to nothing.
    @ViewBuilder private func stands(_ ring: PhoneStopRing) -> some View {
        if item.adds != nil || item.state != nil || !item.presses.isEmpty {
            PhoneFlowRow(spacing: PhoneTheme.space3, wrapOversize: true) {
                ForEach(item.presses, id: \.kind) { press in
                    let id = Self.stop(press, item)
                    Button(press.label) { self.press(press) }.buttonStyle(PhoneChoiceStyle(.primary))
                        .disabled(!community.canPress || community.pressing.contains(item.id))
                        .accessibilityLabel(press.name).accessibilityIdentifier(id).phoneStop(id, ring, outset: 4)
                }
                if let state = item.state {
                    Text(state).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary).accessibilityIdentifier("community-item-state")
                }
                if let adds = item.adds {
                    Text(adds).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary).accessibilityIdentifier("community-item-adds")
                }
            }
            .padding(.top, PhoneTheme.space2)
        }
        if let error = item.error {
            PhoneNoteLine(error, color: PhoneTheme.warning).accessibilityIdentifier("community-item-error")
        }
    }

    private func part(_ part: PhoneCommunityPage.Item.Part, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(part.label)
            PhoneList { ForEach(part.facts) { fact($0, ring) } }
            if let note = part.note { PhoneNoteLine(note).accessibilityIdentifier("community-item-note") }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("community-part-\(part.id)")
    }

    private func fact(_ fact: PhoneCommunityPage.Fact, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2 / 2) {
            VStack(alignment: .leading, spacing: PhoneTheme.space2 / 2) {
                Text(fact.term).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                ForEach(Array(shown(fact.lines ?? [], fact.id, fact.doors == nil ? fact.rest : nil).enumerated()), id: \.offset) { _, line in
                    Text(line).font(PhoneFont.body).foregroundStyle(PhoneTheme.text).fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine).accessibilityIdentifier("community-says-\(fact.id)")
            ForEach(doors(fact)) { door in
                Button { open(door) } label: { PhoneCommunityDoorLook(door: door) }.buttonStyle(PhoneRowStyle())
                    .accessibilityIdentifier(Self.stop(door)).phoneStop(Self.stop(door), ring, outset: 4)
            }
            if let link = fact.link {
                Button { open(link.url) } label: {
                    Text(link.label).font(PhoneFont.callout).foregroundStyle(PhoneTheme.accent).multilineTextAlignment(.leading)
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityAddTraits(.isLink).accessibilityRemoveTraits(.isButton)
                .accessibilityIdentifier(Self.stop(fact)).phoneStop(Self.stop(fact), ring, outset: 4)
            }
            if closed(fact.id, fact.rest), let rest = fact.rest {
                Button(rest.label) { openWhole(fact.id) }.buttonStyle(PhoneChoiceStyle(.secondary))
                    .accessibilityIdentifier(Self.stop(fact)).phoneStop(Self.stop(fact), ring, outset: 4)
                    .padding(.top, PhoneTheme.space2)
            }
        }
        .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func more(_ more: PhoneCommunityPage.Item.More, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(more.label)
            PhoneList {
                ForEach(shown(more.doors, "more", more.rest)) { door in
                    Button { open(door) } label: {
                        PhoneCommunityDoorLook(door: door).padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space2)
                    }
                    .buttonStyle(PhoneRowStyle()).accessibilityIdentifier(Self.stop(door)).phoneStop(Self.stop(door), ring)
                }
            }
            if closed("more", more.rest), let rest = more.rest {
                Button(rest.label) { openWhole("more") }.buttonStyle(PhoneChoiceStyle(.secondary))
                    .accessibilityIdentifier(Self.moreStop).phoneStop(Self.moreStop, ring, outset: 4)
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("community-more-by")
    }

    private func closed(_ list: String, _ rest: PhoneCommunityPage.Rest?) -> Bool { rest != nil && !whole.contains(list) }

    private func shown<Each>(_ all: [Each], _ list: String, _ rest: PhoneCommunityPage.Rest?) -> [Each] {
        guard let rest, !whole.contains(list) else { return all }
        return Array(all.prefix(rest.shown))
    }

    private func doors(_ fact: PhoneCommunityPage.Fact) -> [PhoneCommunityPage.Door] { shown(fact.doors ?? [], fact.id, fact.rest) }

    private func openWhole(_ list: String) { whole.insert(list) }

    private func open(_ door: PhoneCommunityPage.Door) {
        if let file = door.file { community.read(file: file) } else if let other = door.open { Task { await community.open(other) } }
    }

    private func open(_ address: String) { if let url = URL(string: address) { openURL(url) } }

    private func retry() { Task { await community.lookAgain() } }
}

/// A line that opens something: its name, what it is for, and a chevron.
private struct PhoneCommunityDoorLook: View {
    let door: PhoneCommunityPage.Door

    var body: some View {
        HStack(spacing: PhoneTheme.space3) {
            VStack(alignment: .leading, spacing: 2) {
                Text(door.name).font(door.file != nil && door.line == nil && door.name == door.file ? PhoneFont.data : PhoneFont.body)
                    .foregroundStyle(PhoneTheme.text)
                if let line = door.line { Text(line).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary) }
            }
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            PhoneSymbol.rowChevron.foregroundStyle(PhoneTheme.muted).accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
    }
}

/// A file of a shared item, as it was read: plain words that can be selected and never run.
struct PhoneCommunityFilePage: View {
    let file: PhoneCommunity.File
    let back: () -> Void

    /// Sixty lines at a time: one Text of a long file lays out all of it before the page shows.
    private var chunks: [String] {
        let lines = file.text.split(separator: "\n", omittingEmptySubsequences: false)
        return stride(from: 0, to: lines.count, by: 60).map { lines[$0..<min($0 + 60, lines.count)].joined(separator: "\n") }
    }

    var body: some View {
        PhoneStopsPage(stops: [], back: back) { _ in
            PhonePageName(file.name)
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(Array(chunks.enumerated()), id: \.offset) { _, chunk in
                    Text(chunk).font(PhoneFont.mono).foregroundStyle(PhoneTheme.text).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .accessibilityElement(children: .contain).accessibilityIdentifier("community-file-text")
        }
    }
}

/// A shared panel's picture in the phone's theme, asked for as it comes into view. Until it is read, and for good where
/// there is none, the panel's name stands in its place.
struct PhoneCommunityPicture: View {
    let pictures: PhoneCommunityPage.Pictures
    let name: String
    let id: String
    let community: PhoneCommunity
    /// Its own page shows all of it, and what it shows; a tile, its top.
    var whole = false
    @Environment(\.colorScheme) private var scheme
    @State private var seen = false
    @State private var drawn: Drawn?

    private struct Drawn { let sha256: String; let image: UIImage }
    private struct Want: Hashable { let sha256: String?; let seen: Bool; let reading: Int }

    private var theme: PhoneCommunityPage.Pictures.Theme? { pictures.themes.first { $0.theme == (scheme == .dark ? "dark" : "light") } }
    private var image: UIImage? { drawn.flatMap { $0.sha256 == theme?.sha256 ? $0.image : nil } }
    private var ratio: CGFloat {
        guard whole, let theme, theme.width > 0, theme.height > 0 else { return 4 / 3 }
        return CGFloat(theme.width) / CGFloat(theme.height)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneTheme.surface.aspectRatio(ratio, contentMode: .fit)
                .overlay(alignment: .top) {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill()
                            .accessibilityLabel(pictures.alt).accessibilityIdentifier("community-picture-\(id)")
                    }
                }
                .overlay {
                    if image == nil {
                        Text(name).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary).multilineTextAlignment(.center)
                            .padding(PhoneTheme.space3).accessibilityHidden(whole).accessibilityIdentifier("community-plain-\(id)")
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: PhoneTheme.controlRadius, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: PhoneTheme.controlRadius, style: .continuous).strokeBorder(PhoneTheme.line) }
                .frame(maxWidth: whole ? 440 : .infinity, alignment: .leading)
            if whole, image != nil, let caption = pictures.caption {
                PhoneNoteLine(caption).accessibilityIdentifier("community-picture-caption")
            }
        }
        .onScrollVisibilityChange(threshold: 0.01) { if $0 { seen = true } }
        .task(id: Want(sha256: theme?.sha256, seen: seen, reading: image == nil ? community.readings : 0)) {
            guard let sha256 = theme?.sha256, image == nil, seen || community.pictureRead(sha256) != nil,
                  let bytes = await community.picture(sha256, of: id), let read = UIImage(data: bytes) else { return }
            let ready = await read.byPreparingForDisplay() ?? read
            if !Task.isCancelled { drawn = Drawn(sha256: sha256, image: ready) }
        }
    }
}

/// Tiles of one width, each line as tall as its tallest: two beside each other on a phone and more on an iPad, or one
/// where the text is set too large for two.
struct PhoneTileGrid: Layout {
    var least: CGFloat
    var spacing: CGFloat

    private func columns(_ width: CGFloat) -> Int { max(1, Int((width + spacing) / (least + spacing))) }

    private func heights(_ width: CGFloat, _ subviews: Subviews) -> (tile: CGFloat, lines: [CGFloat]) {
        let count = columns(width)
        let tile = (width - spacing * CGFloat(count - 1)) / CGFloat(count)
        let lines = stride(from: 0, to: subviews.count, by: count).map { start in
            subviews[start..<min(start + count, subviews.count)].map { $0.sizeThatFits(ProposedViewSize(width: tile, height: nil)).height }.max() ?? 0
        }
        return (tile, lines)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? least * 2 + spacing
        let lines = heights(width, subviews).lines
        return CGSize(width: width, height: lines.reduce(0, +) + spacing * CGFloat(max(0, lines.count - 1)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let count = columns(bounds.width), (tile, lines) = heights(bounds.width, subviews)
        var y = bounds.minY
        for (line, height) in lines.enumerated() {
            for column in 0..<count where line * count + column < subviews.count {
                subviews[line * count + column].place(at: CGPoint(x: bounds.minX + CGFloat(column) * (tile + spacing), y: y),
                                                      proposal: ProposedViewSize(width: tile, height: height))
            }
            y += height + spacing
        }
    }
}
