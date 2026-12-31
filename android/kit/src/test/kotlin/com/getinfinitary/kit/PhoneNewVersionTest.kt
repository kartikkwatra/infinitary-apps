package com.getinfinitary.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/**
 * The approved plan's offer: "The card that shows your finished change also has Share new version", on every phone that
 * shows the card, and nothing on a card whose change touched nothing shared. The iPhone kit's `PhoneNewVersionTests`
 * states the same facts.
 */
class PhoneNewVersionTest {
    @Before fun words() = EnglishWords.use()

    private val panel = mapOf("kind" to "panel", "id" to "reading-list", "name" to "Reading list", "version" to "1.2.0")

    @Test fun offersEachSharedItemTheCardChanged() {
        val runbook = mapOf("kind" to "runbook", "id" to "release-checklist", "name" to "Release checklist", "version" to "2.0.0", "preparing" to true)
        val offers = PhoneNewVersion.list(json(mapOf("id" to "done", "newVersions" to listOf(panel, runbook))))
        assertEquals(
            listOf(
                "Reading list has changed since you shared version 1.2.0.",
                "A new version of Release checklist is being shared. A card asks you before anything is public.",
            ),
            offers.map { it.line },
        )
        assertEquals(listOf(false, true), offers.map { it.preparing })
        assertEquals(json(mapOf("kind" to "panel", "id" to "reading-list", "card" to "done")), offers.first().ask("done"))
    }

    @Test fun offersNothingOnAnOrdinaryCard() = assertEquals(emptyList<PhoneNewVersion>(), PhoneNewVersion.list(json(mapOf("id" to "done"))))

    @Test fun saysWhyAPressStartedNothing() {
        assertNull(PhoneNewVersion.refusal(json(mapOf("started" to true, "taskId" to "t1"))))
        assertEquals(PhoneMessages.`listingShareNotYours`(), PhoneNewVersion.refusal(json(mapOf("started" to false, "why" to "not-yours"))))
        assertEquals(
            PhoneMessages.`listingShareRunbookOff`(PhoneMessages.`settingsRunbookShareName`()),
            PhoneNewVersion.refusal(json(mapOf("started" to false, "why" to "runbook-off"))),
        )
        assertEquals(PhoneMessages.`listingShareFailed`(), PhoneNewVersion.refusal(null))
    }
}
