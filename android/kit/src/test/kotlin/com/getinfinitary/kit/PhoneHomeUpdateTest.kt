package com.getinfinitary.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * INF-4012's direction 1, the captain's "1 and 2 together", as the iPhone's `PhoneHomeUpdateTests` hold it: the phone
 * sees the computer's own update and presses Update or Update later, even while it only reads across a version split.
 */
class PhoneHomeUpdateTest {
    @Before fun words() = EnglishWords.use()

    private val offered = PhoneHomeUpdate(
        version = "0.7.2-alpha.585", offered = "0.7.2-alpha.590", step = "offered",
        stops = PhoneHomeUpdate.Stops(listOf("Fix the footer", "Plan the release"), 1),
    )

    /** The computer's answer, as `src/shared/homeUpdate.ts` shapes it, reads whole. */
    @Test fun readsTheComputersAnswer() {
        val answer = PhoneJson.parse(
            """{"version":"0.7.2-alpha.585","channel":"alpha","offered":"0.7.2-alpha.590","step":"offered","waitingFor":[],"stops":{"tasks":["Fix the footer","Plan the release"],"jobs":1},"problem":null}""",
        )
        assertEquals(offered, PhoneHomeUpdate.read(answer))
    }

    /**
     * The answer of a computer with `home-update-check`: when its release source last answered, whose background jobs
     * stop, and the computers that follow it.
     */
    @Test fun readsWhenItCheckedAndWhoFollows() {
        val update = PhoneHomeUpdate.read(
            PhoneJson.parse(
                """{"version":"0.7.2-alpha.585","channel":"alpha","offered":"0.7.2-alpha.590","step":"offered","waitingFor":[],"stops":{"tasks":["Fix the footer"],"jobs":4,"jobsBy":[{"task":"Fix the footer","jobs":4}]},"problem":null,"checkedAt":1797517200000,"channelChoice":"alpha","followers":[{"id":"device-macbook","name":"MacBook Pro","version":"0.7.2-alpha.585","step":"same"},{"id":"device-studio","name":"Studio PC","version":"0.7.1","step":"behind","byHand":true}]}""",
            ),
        )
        assertEquals(1_797_517_200_000.0, update.checkedAt)
        assertEquals(listOf(PhoneHomeUpdate.JobsBy("Fix the footer", 4)), update.stops.jobsBy)
        assertEquals(
            listOf(PhoneHomeUpdate.Follower("MacBook Pro", "same"), PhoneHomeUpdate.Follower("Studio PC", "behind", byHand = true)),
            update.followers,
        )
    }

    /**
     * INF-14651's plan, part 2: the line reads "Version … is available. Checked 3h ago." under the message box and on
     * the computer's row alike.
     */
    @Test fun saysWhenTheComputerLastChecked() {
        val now = 1_797_528_000_000.0
        val checked = offered.copy(checkedAt = now - 3 * 3_600_000)
        assertEquals("Version 0.7.2-alpha.590 is available. Checked 3h ago.", checked.line("Mac mini", checks = true, now = now))
        assertEquals("Version 0.7.2-alpha.590 is available. Checked 3h ago.", checked.status("Mac mini", checks = true, now = now))
        assertEquals(
            "Version 0.7.2-alpha.590 is available. Checked just now.",
            offered.copy(checkedAt = now - 20_000).line("Mac mini", checks = true, now = now),
        )
    }

    /** A failed check keeps the update known before. */
    @Test fun aFailedCheckKeepsTheKnownUpdate() {
        assertEquals(
            "Updates could not be checked on Mac mini. Version 0.7.2-alpha.590 is still available.",
            offered.line("Mac mini", checks = true, now = 0.0, checkFailed = true),
        )
        assertTrue(offered.offersUpdate)
        val current = PhoneHomeUpdate(version = "1", offered = null, step = "current")
        assertFalse(PhoneHomeUpdate.answered(current.copy(checkedAt = 5.0), 5.0))
        assertTrue(PhoneHomeUpdate.answered(current.copy(checkedAt = 6.0), 5.0))
        assertTrue(PhoneHomeUpdate.answered(current.copy(checkedAt = 6.0), null))
        assertFalse(PhoneHomeUpdate.answered(current, null))
    }

    /** A computer too old to answer a check says where the version came from and that checking from here waits for it. */
    @Test fun anOlderComputerSaysItChecksByItself() {
        assertEquals(
            "Version 0.7.2-alpha.590 is available, from Mac mini's own check every 4 hours. Checking from here works once Mac mini runs a newer Infinitary.",
            offered.status("Mac mini", checks = false, now = 0.0),
        )
    }

    @Test fun offersOnlyWhatTheComputerInstallsFromAfar() {
        assertTrue(offered.offersUpdate && !offered.offersLater)
        val elsewhere = PhoneHomeUpdate(
            version = "0.7.2-alpha.585", offered = null, step = "elsewhere",
            problem = "This copy is updated at the computer itself, not from afar.",
        )
        assertFalse(elsewhere.offersUpdate)
        assertEquals(elsewhere.problem, elsewhere.line("Mac mini", checks = true, now = 0.0))
        val saving = PhoneHomeUpdate(
            version = "0.7.2-alpha.585", offered = "0.7.2-alpha.590", step = "saving", waitingFor = listOf("Fix the footer", "Plan the release"),
        )
        assertTrue(saving.offersLater && !saving.offersUpdate && saving.aboutToRestart && saving.underWay)
        // The captain's choice on the saving line: a count, with the names in a closed list on the computer's row.
        assertEquals("Saving work on Mac mini. Waiting for 2 running tasks to finish what they are running.", saving.line("Mac mini", checks = true, now = 0.0))
    }

    /**
     * Outside issue 3530's rule: an update waits for a message typed or dictated on the computer, and the phone says so,
     * with Update later.
     */
    @Test fun saysTheUpdateWaitsForWordsNotYetSent() {
        val waiting = PhoneHomeUpdate.read(
            PhoneJson.parse(
                """{"version":"0.7.2-alpha.585","channel":"alpha","offered":"0.7.2-alpha.590","step":"saving","waitingFor":[],"words":true,"stops":{"tasks":[],"jobs":0},"problem":null}""",
            ),
        )
        assertEquals(
            "The update on Mac mini waits until the message or reply being typed or dictated there is sent or cleared.",
            waiting.line("Mac mini", checks = true, now = 0.0),
        )
        assertTrue(waiting.offersLater && !waiting.offersUpdate)
    }

    /**
     * The captain's "this gigantic text blob is bad UX": the open lines carry counts, the computers that follow and that
     * nothing undoes it, and the names wait for the closed list.
     */
    @Test fun confirmsAgainstTheWorkItStops() {
        val update = offered.copy(
            stops = offered.stops.copy(jobsBy = listOf(PhoneHomeUpdate.JobsBy("Fix the footer", 1))),
            followers = listOf(
                PhoneHomeUpdate.Follower("MacBook Pro", "same"), PhoneHomeUpdate.Follower("Studio PC", "away"),
                PhoneHomeUpdate.Follower("Office PC", "behind", byHand = true), PhoneHomeUpdate.Follower("Old laptop", "unreachable"),
            ),
        )
        val confirm = update.confirm("Mac mini")
        assertEquals("Update Mac mini to 0.7.2-alpha.590?", confirm.title)
        assertEquals(
            listOf(
                "2 running tasks finish what they are running, for up to 2 minutes, then carry on after the restart.",
                "1 background job stops at the restart.",
                "MacBook Pro and Studio PC follow by themselves after.",
                "If the new version does not start, someone needs to be at Mac mini. It cannot be undone from here.",
            ),
            confirm.lines,
        )
        assertEquals(listOf("Fix the footer", "Plan the release"), confirm.tasks)
        assertEquals(3, confirm.listed)
        val idle = PhoneHomeUpdate(version = "0.7.2-alpha.585", offered = "0.7.2-alpha.590", step = "offered").confirm("Mac mini")
        assertEquals(
            listOf(
                "No crewmate is running work there now.",
                "If the new version does not start, someone needs to be at Mac mini. It cannot be undone from here.",
            ),
            idle.lines,
        )
        assertEquals(0, idle.listed)
    }

    /** A step this phone does not know shows the version alone and offers nothing. */
    @Test fun showsTheVersionForAStepItDoesNotKnow() {
        val later = PhoneHomeUpdate(version = "0.7.2-alpha.585", offered = "0.7.2-alpha.590", step = "verifying")
        assertNull(later.line("Mac mini", checks = true, now = 0.0))
        assertEquals("0.7.2-alpha.585", later.status("Mac mini", checks = true, now = 0.0))
        assertFalse(later.offersUpdate || later.underWay)
        val current = PhoneHomeUpdate(version = "0.7.2-alpha.585", offered = null, step = "current")
        assertEquals("0.7.2-alpha.585, up to date.", current.status("Mac mini", checks = true, now = 0.0))
    }

    /** The computer answers by the change's name, or by the major that folds it in. */
    @Test fun knowsWhichComputersAnswer() {
        assertTrue(PhoneHomeUpdate.supported("15.2.0", setOf(PhoneContract.homeUpdate)))
        assertFalse(PhoneHomeUpdate.supported("15.2.0", emptySet()))
        assertTrue(PhoneHomeUpdate.supported("${PhoneContract.homeUpdateFolded}.0.0", emptySet()))
        assertFalse(PhoneHomeUpdate.supported(null, emptySet()))
        assertTrue(PhoneHomeUpdate.checks("15.2.0", setOf(PhoneContract.homeUpdate, PhoneContract.homeUpdateChecks)))
        assertFalse(PhoneHomeUpdate.checks("15.2.0", setOf(PhoneContract.homeUpdate)))
        assertTrue(PhoneHomeUpdate.checks("${PhoneContract.homeUpdateFolded}.0.0", emptySet()))
    }

    /** Update, Update later and Check for updates, with no arguments, are the changes a reading-only phone sends beside plain words. */
    @Test fun sendsTheUpdateAsksWhileReading() {
        assertTrue(PhoneSessionHomeUpdate.homeUpdateAsk(PhoneRequest.`homeUpdateInstall`.raw, emptyList()))
        assertTrue(PhoneSessionHomeUpdate.homeUpdateAsk(PhoneRequest.`homeUpdateLater`.raw, emptyList()))
        assertTrue(PhoneSessionHomeUpdate.homeUpdateAsk(PhoneRequest.`homeUpdateCheck`.raw, emptyList()))
        assertFalse(PhoneSessionHomeUpdate.homeUpdateAsk(PhoneRequest.`homeUpdateInstall`.raw, listOf(kotlinx.serialization.json.JsonPrimitive("0.7.2-alpha.590"))))
        assertFalse(PhoneSessionHomeUpdate.homeUpdateAsk(PhoneRequest.`homeUpdate`.raw, emptyList()))
    }
}
