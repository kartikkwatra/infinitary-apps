import SwiftUI

/// The card pane's sections, each a view with a name of its own, though the pane still draws them all.
///
/// SwiftUI writes a view's whole content into its type, and a `some View` property only hides that: used directly, the
/// pane's face, back and foot fold into one type about 50 levels deep. Swift builds a type by recursion on the main
/// thread, whose stack is 1 MB on a phone and 8 MB on a simulator, so one level too many closes the app as its first card
/// draws (docs/ios.md, "The main thread's stack"). A named struct ends the recursion at its name. One struct switching
/// over the sections, or a generic one taking a section as its content, would fold them together again.
struct PhoneCardFace: View {
    let pane: PhoneCardPane
    var body: some View { pane.front }
}

struct PhoneCardBack: View {
    let pane: PhoneCardPane
    var body: some View { pane.back }
}

struct PhoneCardBar: View {
    let pane: PhoneCardPane
    var body: some View { pane.measuredBar }
}

struct PhoneCardHeadRest: View {
    let pane: PhoneCardPane
    var body: some View { pane.headRest }
}

struct PhoneCardContent: View {
    let pane: PhoneCardPane
    var body: some View { pane.content }
}

struct PhoneCardFoot: View {
    let pane: PhoneCardPane
    var body: some View { pane.measuredFoot }
}

struct PhoneCardBackFoot: View {
    let pane: PhoneCardPane
    var body: some View { pane.backFoot }
}

struct PhoneCardReplyField: View {
    let pane: PhoneCardPane
    let side: PhoneCardPane.CardSide
    var body: some View { pane.replyField(side) }
}

struct PhoneCardChoices: View {
    let pane: PhoneCardPane
    let back: Bool
    var body: some View { pane.choiceRow(back: back) }
}
