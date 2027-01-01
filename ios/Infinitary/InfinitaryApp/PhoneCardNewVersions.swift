import InfinitaryKit
import SwiftUI

/// Share new version on a card that shows a finished change (docs/listing-share.md, "Offered when a change is finished"),
/// as the Mac's `CardNewVersions` draws it: one row for each shared panel or runbook the card's own work changed, between
/// the card and its buttons. The press answers nothing, so the note keeps its Got it.
extension PhoneCardPane {
    func newVersionRows(_ offers: [PhoneNewVersion]) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            ForEach(offers) { offer in
                // A row of the line and its button while both fit, else the button under it, so a long name is never cut.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: PhoneTheme.space3) {
                        newVersionLine(offer).lineLimit(1)
                        Spacer(minLength: 0)
                        newVersionButton(offer)
                    }
                    VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                        newVersionLine(offer).fixedSize(horizontal: false, vertical: true)
                        newVersionButton(offer).frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
            }
        }
        // The View menu's command presses the shown card's first one still to press.
        .onChange(of: messageContext.newVersionAsk) { _, asked in
            guard asked == card.id, shown else { return }
            messageContext.newVersionAsk = nil
            if let offer = offers.first(where: { !$0.preparing }) { shareNewVersion(offer) }
        }
    }

    private func newVersionLine(_ offer: PhoneNewVersion) -> some View {
        Text(offer.line).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
            .accessibilityIdentifier("card-new-version-line-\(offer.item)")
    }

    @ViewBuilder private func newVersionButton(_ offer: PhoneNewVersion) -> some View {
        if !offer.preparing {
            Button { if !endsTypingInstead() { shareNewVersion(offer) } } label: {
                HStack(spacing: 6) {
                    Text(PhoneMessages.communityShareNewVersion())
                    if pending == newVersionID(offer) { ProgressView().controlSize(.mini).accessibilityLabel(PhoneMessages.phoneCommonSending()) }
                }
            }
            .buttonStyle(PhoneChoiceStyle(replyTyping ? .muted : .secondary))
            .disabled(host.changing || !session.canChange || !host.cardReady)
            .accessibilityLabel(PhoneMessages.communityShareNewVersionNamed(name: offer.name))
            .accessibilityIdentifier("card-new-version-\(offer.item)")
        }
    }

    private func newVersionID(_ offer: PhoneNewVersion) -> String { "new-version:\(offer.id)" }

    private func shareNewVersion(_ offer: PhoneNewVersion) {
        guard session.canChange, host.cardReady else { return }
        perform {
            pending = newVersionID(offer)
            defer { pending = nil }
            side.refused = PhoneNewVersion.refusal(try await session.request(.share, args: [offer.ask(card: card.id)], as: PhoneJSON.self))
        }
    }
}
