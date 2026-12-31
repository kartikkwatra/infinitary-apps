import Foundation
import Testing
@testable import InfinitaryKit

/// INF-4012's direction 1, the captain's "1 and 2 together": the phone sees the computer's own update and presses
/// Update or Update later, even while it only reads across a version split.
struct PhoneHomeUpdateTests {
    private let offered = PhoneHomeUpdate(version: "0.7.2-alpha.585", offered: "0.7.2-alpha.590", step: "offered",
                                          stops: .init(tasks: ["Fix the footer", "Plan the release"], jobs: 1))

    /// The computer's answer, as `src/shared/homeUpdate.ts` shapes it, decodes whole.
    @Test func readsTheComputersAnswer() throws {
        let json = #"{"version":"0.7.2-alpha.585","channel":"alpha","offered":"0.7.2-alpha.590","step":"offered","waitingFor":[],"stops":{"tasks":["Fix the footer","Plan the release"],"jobs":1},"problem":null}"#
        let update = try JSONDecoder().decode(PhoneHomeUpdate.self, from: Data(json.utf8))
        #expect(update == offered)
    }

    /// The answer of a computer with `home-update-check`: when its release source last answered, whose background jobs
    /// stop, and the computers that follow it.
    @Test func readsWhenItCheckedAndWhoFollows() throws {
        let json = #"{"version":"0.7.2-alpha.585","channel":"alpha","offered":"0.7.2-alpha.590","step":"offered","waitingFor":[],"stops":{"tasks":["Fix the footer"],"jobs":4,"jobsBy":[{"task":"Fix the footer","jobs":4}]},"problem":null,"checkedAt":1797517200000,"channelChoice":"alpha","followers":[{"id":"device-macbook","name":"MacBook Pro","version":"0.7.2-alpha.585","step":"same"},{"id":"device-studio","name":"Studio PC","version":"0.7.1","step":"behind","byHand":true}]}"#
        let update = try JSONDecoder().decode(PhoneHomeUpdate.self, from: Data(json.utf8))
        #expect(update.checkedAt == 1_797_517_200_000)
        #expect(update.stops.jobsBy == [.init(task: "Fix the footer", jobs: 4)])
        #expect(update.followers == [.init(name: "MacBook Pro", step: "same"), .init(name: "Studio PC", step: "behind", byHand: true)])
    }

    /// INF-14651's plan, part 2: the line reads "Version … is available. Checked 3h ago." under the message box and on
    /// the computer's row alike.
    @Test func saysWhenTheComputerLastChecked() {
        var checked = offered
        let now = 1_797_528_000_000.0
        checked.checkedAt = now - 3 * 3_600_000
        #expect(checked.line(name: "Mac mini", checks: true, now: now) == "Version 0.7.2-alpha.590 is available. Checked 3h ago.")
        #expect(checked.status(name: "Mac mini", checks: true, now: now) == "Version 0.7.2-alpha.590 is available. Checked 3h ago.")
        checked.checkedAt = now - 20_000
        #expect(checked.line(name: "Mac mini", checks: true, now: now) == "Version 0.7.2-alpha.590 is available. Checked just now.")
    }

    /// A failed check keeps the update known before.
    @Test func aFailedCheckKeepsTheKnownUpdate() {
        #expect(offered.line(name: "Mac mini", checks: true, now: 0, checkFailed: true)
            == "Updates could not be checked on Mac mini. Version 0.7.2-alpha.590 is still available.")
        #expect(offered.offersUpdate)
        #expect(!PhoneHomeUpdate.answered(PhoneHomeUpdate(version: "1", offered: nil, step: "current", checkedAt: 5), since: 5))
        #expect(PhoneHomeUpdate.answered(PhoneHomeUpdate(version: "1", offered: nil, step: "current", checkedAt: 6), since: 5))
        #expect(PhoneHomeUpdate.answered(PhoneHomeUpdate(version: "1", offered: nil, step: "current", checkedAt: 6), since: nil))
        #expect(!PhoneHomeUpdate.answered(PhoneHomeUpdate(version: "1", offered: nil, step: "current"), since: nil))
    }

    /// A computer too old to answer a check says where the version came from and that checking from here waits for it.
    @Test func anOlderComputerSaysItChecksByItself() {
        #expect(offered.status(name: "Mac mini", checks: false, now: 0)
            == "Version 0.7.2-alpha.590 is available, from Mac mini's own check every 4 hours. Checking from here works once Mac mini runs a newer Infinitary.")
    }

    @Test func offersOnlyWhatTheComputerInstallsFromAfar() {
        #expect(offered.offersUpdate && !offered.offersLater)
        let elsewhere = PhoneHomeUpdate(version: "0.7.2-alpha.585", offered: nil, step: "elsewhere",
                                        problem: "This copy is updated at the computer itself, not from afar.")
        #expect(!elsewhere.offersUpdate)
        #expect(elsewhere.line(name: "Mac mini", checks: true, now: 0) == elsewhere.problem)
        let saving = PhoneHomeUpdate(version: "0.7.2-alpha.585", offered: "0.7.2-alpha.590", step: "saving",
                                     waitingFor: ["Fix the footer", "Plan the release"])
        #expect(saving.offersLater && !saving.offersUpdate && saving.aboutToRestart && saving.underWay)
        // The captain's choice on the saving line: a count, with the names in a closed list on the computer's row.
        #expect(saving.line(name: "Mac mini", checks: true, now: 0)
            == "Saving work on Mac mini. Waiting for 2 running tasks to finish what they are running.")
    }

    /// Outside issue 3530's rule: an update waits for a message typed or dictated on the computer, and the phone says so,
    /// with Update later.
    @Test func saysTheUpdateWaitsForWordsNotYetSent() throws {
        let json = #"{"version":"0.7.2-alpha.585","channel":"alpha","offered":"0.7.2-alpha.590","step":"saving","waitingFor":[],"words":true,"stops":{"tasks":[],"jobs":0},"problem":null}"#
        let waiting = try JSONDecoder().decode(PhoneHomeUpdate.self, from: Data(json.utf8))
        #expect(waiting.line(name: "Mac mini", checks: true, now: 0)
            == "The update on Mac mini waits until the message or reply being typed or dictated there is sent or cleared.")
        #expect(waiting.offersLater && !waiting.offersUpdate)
    }

    /// The captain's "this gigantic text blob is bad UX": the open lines carry counts, the computers that follow and
    /// that nothing undoes it, and the names wait for the closed list.
    @Test func confirmsAgainstTheWorkItStops() {
        var update = offered
        update.stops.jobsBy = [.init(task: "Fix the footer", jobs: 1)]
        update.followers = [.init(name: "MacBook Pro", step: "same"), .init(name: "Studio PC", step: "away"),
                            .init(name: "Office PC", step: "behind", byHand: true), .init(name: "Old laptop", step: "unreachable")]
        let confirm = update.confirm(name: "Mac mini")
        #expect(confirm.title == "Update Mac mini to 0.7.2-alpha.590?")
        #expect(confirm.lines == [
            "2 running tasks finish what they are running, for up to 2 minutes, then carry on after the restart.",
            "1 background job stops at the restart.",
            "MacBook Pro and Studio PC follow by themselves after.",
            "If the new version does not start, someone needs to be at Mac mini. It cannot be undone from here.",
        ])
        #expect(confirm.tasks == ["Fix the footer", "Plan the release"] && confirm.listed == 3)
        let idle = PhoneHomeUpdate(version: "0.7.2-alpha.585", offered: "0.7.2-alpha.590", step: "offered").confirm(name: "Mac mini")
        #expect(idle.lines == [
            "No crewmate is running work there now.",
            "If the new version does not start, someone needs to be at Mac mini. It cannot be undone from here.",
        ])
        #expect(idle.listed == 0)
    }

    /// A step this phone does not know shows the version alone and offers nothing.
    @Test func showsTheVersionForAStepItDoesNotKnow() {
        let later = PhoneHomeUpdate(version: "0.7.2-alpha.585", offered: "0.7.2-alpha.590", step: "verifying")
        #expect(later.line(name: "Mac mini", checks: true, now: 0) == nil && later.status(name: "Mac mini", checks: true, now: 0) == "0.7.2-alpha.585")
        #expect(!later.offersUpdate && !later.underWay)
        let current = PhoneHomeUpdate(version: "0.7.2-alpha.585", offered: nil, step: "current")
        #expect(current.status(name: "Mac mini", checks: true, now: 0) == "0.7.2-alpha.585, up to date.")
    }

    /// The computer answers by the change's name, or by the major that folds it in.
    @Test func knowsWhichComputersAnswer() {
        #expect(PhoneHomeUpdate.supported(homeVersion: "15.2.0", changes: [PhoneContract.homeUpdate]))
        #expect(!PhoneHomeUpdate.supported(homeVersion: "15.2.0", changes: []))
        #expect(PhoneHomeUpdate.supported(homeVersion: "\(PhoneContract.homeUpdateFolded).0.0", changes: []))
        #expect(!PhoneHomeUpdate.supported(homeVersion: nil, changes: []))
        #expect(PhoneHomeUpdate.checks(homeVersion: "15.2.0", changes: [PhoneContract.homeUpdate, PhoneContract.homeUpdateChecks]))
        #expect(!PhoneHomeUpdate.checks(homeVersion: "15.2.0", changes: [PhoneContract.homeUpdate]))
        #expect(PhoneHomeUpdate.checks(homeVersion: "\(PhoneContract.homeUpdateFolded).0.0", changes: []))
    }

    /// Update, Update later and Check for updates, with no arguments, are the changes a reading-only phone sends beside plain words.
    @MainActor @Test func sendsTheUpdateAsksWhileReading() {
        #expect(ReadOnlySession.homeUpdateAsk("inf:home-update:install", []))
        #expect(ReadOnlySession.homeUpdateAsk("inf:home-update:later", []))
        #expect(ReadOnlySession.homeUpdateAsk("inf:home-update:check", []))
        #expect(!ReadOnlySession.homeUpdateAsk("inf:home-update:install", ["0.7.2-alpha.590"]))
        #expect(!ReadOnlySession.homeUpdateAsk("inf:update:install", []))
    }
}
