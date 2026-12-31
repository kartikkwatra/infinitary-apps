import InfinitaryKit
import SwiftUI

/// Sentences that name a few of a list and count the rest, as the Mac's `NamedLines` (docs/named-lists.md): while none
/// leaves a name out they read on as one text, and otherwise each stands on its own line with a button under it that
/// opens every name as a row. `scroll` keeps the open rows inside a short box, for a bar with buttons under it.
struct PhoneNamedLines: View {
    let lines: [PhoneNamedLine]
    let id: String
    var color = PhoneTheme.secondary
    var scroll = false

    var body: some View {
        if lines.allSatisfy(\.rows.isEmpty) {
            Text(PhoneNamedLine.text(lines)).foregroundStyle(color).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(id)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    Text(line.text).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(index == 0 ? id : "\(id)-\(index)")
                    if !line.rows.isEmpty { PhoneNamesMore(rows: line.rows, id: "\(id)-more-\(index)", scroll: scroll) }
                }
            }
        }
    }
}

/// The button under a sentence that leaves names out, and every name once it is pressed.
struct PhoneNamesMore: View {
    let rows: [String]
    let id: String
    var scroll = false
    @State private var open = false
    @ScaledMetric(relativeTo: .callout) private var boxHeight = 180.0

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PhoneNamesToggle(count: rows.count, open: $open, id: id)
            if open {
                if scroll { ScrollView { list }.frame(maxHeight: boxHeight) } else { list }
            }
        }
    }

    private var list: some View { PhoneNameRows(names: rows, id: "\(id)-rows") }
}

/// Show all N, or Show fewer once open.
struct PhoneNamesToggle: View {
    let count: Int
    @Binding var open: Bool
    let id: String

    var body: some View {
        Button { open.toggle() } label: {
            Text(open ? PhoneMessages.uiListShowFewer() : PhoneMessages.uiNamesShowAll(count: count))
                .font(PhoneFont.callout).foregroundStyle(PhoneTheme.accent)
                .frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier(id)
    }
}

/// Every name of a list, one to a row.
struct PhoneNameRows: View {
    let names: [String]
    let id: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(names.enumerated()), id: \.offset) { _, name in
                Text(name).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain).accessibilityIdentifier(id)
    }
}

/// A few task keys, each its own link, and the rest behind Show all.
struct PhoneKeyRow<Key: View>: View {
    let keys: [String]
    let id: String
    @ViewBuilder let link: (String) -> Key
    @State private var open = false

    var body: some View {
        let folds = keys.count > PhoneContract.namesInSentence
        VStack(alignment: .leading, spacing: 0) {
            PhoneFlowRow(spacing: PhoneTheme.space3) {
                ForEach(folds && !open ? Array(keys.prefix(PhoneContract.namesInSentence)) : keys, id: \.self) { link($0) }
            }
            if folds { PhoneNamesToggle(count: keys.count, open: $open, id: "\(id)-more") }
        }
    }
}

/// A list of files as one row that says its count and opens to one name a row, as the Mac's `NamesFold`: a list a
/// sentence would name whole starts open.
struct PhoneNamesFold: View {
    let label: String
    let names: [String]
    let id: String
    @State private var open: Bool

    init(label: String, names: [String], id: String) {
        self.label = label
        self.names = names
        self.id = id
        _open = State(initialValue: names.count <= PhoneContract.namesInSentence)
    }

    var body: some View {
        DisclosureGroup(isExpanded: $open) { PhoneNameRows(names: names, id: "\(id)-rows") } label: {
            HStack(spacing: PhoneTheme.space2) {
                Text(label).font(PhoneFont.callout).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Text(PhoneCardLinks.number(names.count)).font(PhoneFont.mono)
            }.foregroundStyle(PhoneTheme.secondary)
        }.tint(PhoneTheme.muted).accessibilityIdentifier(id)
    }
}
