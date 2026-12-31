package com.getinfinitary.app

import android.app.Application
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.getinfinitary.kit.CommunityHome
import com.getinfinitary.kit.PhoneCommunity
import com.getinfinitary.kit.PhoneCommunityPage
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.get
import com.getinfinitary.kit.text
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.util.Base64

/**
 * INF-17153's approved plan, "Community on the phone apps": "A phone that may only read, or is out of reach, sends no
 * add; the link rows work without the computer", and the approved plan for its tabs: "Yes, Find, Added and Mine on both
 * apps." PhoneCommunityTest owns what is sent; this owns what each side and an item's page offer.
 * Fixture: the pages the Settings script answers for the phone check's shared list, what it added and every way an item the
 * person made can stand (tests/helpers/phoneSettings.ts).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class CommunityScreensTest : PhoneScreenFixture() {
    private val asked = mutableListOf<String>()

    /** The fingerprints of the pictures asked for, in order. */
    private val drawn = mutableListOf<String>()

    /** The computer, which answers only for the two pictures the shared clock has. */
    private fun community(changes: Boolean) = PhoneCommunity(object : CommunityHome {
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            assertEquals(PhoneRequest.`listingPicture`, channel)
            val sha256 = args.single()["sha256"].text.orEmpty()
            drawn += sha256
            val theme = when (sha256) { "1".repeat(64) -> "dark"; "2".repeat(64) -> "light"; else -> return PhoneJson.obj("png" to JsonNull) }
            val png = File("../../tests/fixtures/panel-pictures/preview-$theme.png").readBytes()
            return PhoneJson.obj("png" to JsonPrimitive(Base64.getEncoder().encodeToString(png)))
        }
        override val canChange = changes
        override val name = mac.name
        override fun reach(side: PhoneCommunity.Side) = PhoneCommunity.Reach.Older
        override val itemsReach = PhoneCommunity.Reach.Older
        override val picturesReach = PhoneCommunity.Reach.Ready
    }, script = null)

    private fun draw(dark: Boolean, page: @Composable () -> Unit) = compose.setContent {
        PhoneLook(dark = dark) {
            Column(
                Modifier.fillMaxSize().background(LocalPalette.current.panel).verticalScroll(rememberScrollState()).padding(PhoneTheme.space4),
            ) { page() }
        }
    }

    private fun show(json: String, changes: Boolean = true, dark: Boolean = false): PhoneCommunity {
        val page = PhoneJson.format.decodeFromString(PhoneCommunityPage.serializer(), json)
        val community = community(changes)
        draw(dark) { CommunityPage(page, community, changes, open = {}) { press, row -> asked += "${press.kind} ${press.item} ${press.id} on $row" } }
        return community
    }

    private fun showItem(json: String, changes: Boolean = true, dark: Boolean = false) {
        val item = PhoneJson.format.decodeFromString(PhoneCommunityPage.Item.serializer(), json)
        val community = community(changes)
        draw(dark) {
            var whole by remember { mutableStateOf(listOf<String>()) }
            CommunityItemPage(item, community, changes, whole, { whole = whole + it }, open = {}) { press, row -> asked += "${press.kind} ${press.item} ${press.id} on $row" }
        }
    }

    private fun showsPicture(id: String) = until { compose.onAllNodesWithTag("community-picture-$id", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }

    private fun opens(tag: String): String? {
        compose.onNodeWithTag(tag).performScrollTo().performClick()
        val opened = shadowOf(context).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, opened?.action)
        return opened?.dataString
    }

    private fun press(tag: String) = compose.onNodeWithTag(tag).performScrollTo().performClick()

    @Test fun addAndUpdateAskForTheirOwnItem() {
        show(FIND_PAGE)
        picture("settings-community-light")
        compose.onNodeWithTag("community-item-tokyo-clock").performScrollTo()
        showsPicture("tokyo-clock")
        picture("settings-community-panels-light")
        press("community-add-evening-recap")
        press("community-update-standup-notes")
        assertEquals(listOf("add runbook evening-recap on evening-recap", "update runbook standup-notes on standup-notes"), asked)
    }

    @Test fun theSwitchChoosesASide() {
        val community = show(FIND_PAGE)
        press("community-sides-mine")
        compose.runOnIdle { assertEquals(PhoneCommunity.Side.Mine, community.side.value) }
    }

    @Test fun removeAsksFirst() {
        show(ADDED_PAGE)
        picture("settings-community-added-light")
        press("community-turn-on-added-panel-world-clocks")
        press("community-remove-added-runbook-evening-recap")
        assertEquals(listOf("turn-on panel world-clocks on added-panel-world-clocks"), asked)
        compose.onNodeWithTag("community-remove-keep").performClick()
        press("community-remove-added-runbook-evening-recap")
        compose.onNodeWithTag("community-remove-confirm").performClick()
        assertEquals("remove runbook evening-recap on added-runbook-evening-recap", asked.last())
        assertEquals(2, asked.size)
    }

    @Test fun eachMadeItemOffersWhatItsStateAllows() {
        show(MINE_PAGE)
        picture("settings-community-mine-light")
        press("community-share-mine-runbook-weekly-budget")
        press("community-take-back-mine-runbook-release-checklist")
        assertEquals(
            listOf("share runbook weekly-budget on mine-runbook-weekly-budget", "take-back runbook release-checklist on mine-runbook-release-checklist"),
            asked,
        )
        for (id in listOf("reading-list", "bill-reminder", "inbox-sweeper")) for (kind in listOf("share", "take-back")) {
            compose.onNodeWithTag("community-$kind-mine-runbook-$id").assertDoesNotExist()
        }
    }

    @Test fun aSideWithNothingSaysSo() {
        show(EMPTY_PAGE)
        picture("settings-community-empty")
        compose.onNodeWithTag("community-empty-runbook").assertTextEquals("You added no runbooks yet.")
        compose.onNodeWithTag("community-links").assertDoesNotExist()
    }

    @Test fun anOlderComputerSaysSoInPlaceOfTheRows() {
        show(OLDER_PAGE)
        picture("settings-community-older")
        compose.onNodeWithTag("community-notice").assertTextEquals("Update Infinitary on Test Mac mini to see what you added and made.")
        compose.onNodeWithTag("community-section-runbook").assertDoesNotExist()
    }

    @Test @Config(qualifiers = "+night") fun findInDark() {
        show(FIND_PAGE, dark = true)
        picture("settings-community-dark")
        compose.onNodeWithTag("community-item-tokyo-clock").performScrollTo()
        showsPicture("tokyo-clock")
        picture("settings-community-panels-dark")
        compose.onNodeWithTag("community-add-world-clocks").assertIsEnabled()
    }

    @Test @Config(qualifiers = "+night") fun mineInDark() {
        show(MINE_PAGE, dark = true)
        picture("settings-community-mine-dark")
        compose.onNodeWithTag("community-share-mine-runbook-weekly-budget").assertIsEnabled()
    }

    @Test @Config(qualifiers = WIDE) fun findOnAWideTablet() {
        show(FIND_PAGE)
        picture("settings-community-wide")
        compose.onNodeWithTag("community-add-world-clocks").assertIsEnabled()
    }

    @Test fun everyPressIsOffWhereNothingMayChangeAndALinkStillOpens() {
        show(FIND_PAGE, changes = false)
        picture("settings-community-read-only")
        for (tag in listOf("add-evening-recap", "update-standup-notes", "add-world-clocks")) compose.onNodeWithTag("community-$tag").assertIsNotEnabled()
        // src/shared/releaseTracking.ts, STAR_PAGE_URL.
        assertEquals("https://github.com/infinitary-labs/infinitary-apps", opens("community-github"))
    }

    @Test fun theOrderMenuOffersEachOrder() {
        show(FIND_PAGE)
        press("community-order")
        for ((order, words) in listOf("newest" to "Newest", "added" to "Most added", "updated" to "Recently updated")) {
            compose.onNodeWithTag("community-order-$order").assertTextEquals(words)
        }
    }

    // INF-19745's approved plan: "each runbook should show what's in it. each panel should have a preview image", with
    // Report on every item's page.

    @Test fun aRunbooksPageShowsWhatIsInIt() {
        showItem(RECAP_ITEM)
        picture("settings-community-item-light")
        press("community-add-evening-recap")
        assertEquals(listOf("add runbook evening-recap on evening-recap"), asked)
        compose.onNodeWithTag("community-file-guide.md").assertDoesNotExist()
        press("community-fact-files")
        compose.onNodeWithTag("community-file-guide.md").assertExists()
        assertEquals("https://github.com/ana-r/desk/tree/${"c".repeat(40)}/evening-recap", opens("community-fact-repository"))
        assertEquals(
            "https://github.com/infinitary-labs/infinitary-apps/issues/new?template=listing-report.yml&listing=evening-recap&version=1.0.0",
            opens("community-report"),
        )
    }

    @Test fun aPanelsPageShowsItsPictureInThePhonesTheme() {
        showItem(CLOCK_ITEM)
        showsPicture("tokyo-clock")
        picture("settings-community-panel-light")
        compose.onNodeWithTag("community-picture-tokyo-clock").assertContentDescriptionEquals("Picture of Tokyo clock")
        compose.onNodeWithTag("community-picture-caption").assertTextEquals("Made-up data, as this panel draws it.")
        assertEquals(listOf("2".repeat(64)), drawn)
    }

    @Test @Config(qualifiers = "+night") fun aPanelsPageInDark() {
        showItem(CLOCK_ITEM, dark = true)
        showsPicture("tokyo-clock")
        picture("settings-community-panel-dark")
        assertEquals(listOf("1".repeat(64)), drawn)
    }

    @Test fun aPanelWithNoPictureShowsItsName() {
        showItem(WORLD_ITEM)
        picture("settings-community-panel-plain")
        compose.onNodeWithTag("community-plain-world-clocks").assertExists()
        compose.onNodeWithTag("community-picture-caption").assertDoesNotExist()
        compose.onNodeWithTag("community-item-retry").performScrollTo().assertIsEnabled()
        assertEquals(emptyList<String>(), drawn)
    }

    @Test fun anOlderComputerSaysSoInPlaceOfWhatIsInIt() {
        showItem(OLDER_ITEM)
        picture("settings-community-item-older")
        compose.onNodeWithTag("community-item-notice").assertTextEquals("Update Infinitary on Test Mac mini to see what is in it.")
        compose.onNodeWithTag("community-part-inside").assertDoesNotExist()
        compose.onNodeWithTag("community-report").assertExists()
    }

    @Test fun aPageThatMayNotChangeStillReports() {
        showItem(RECAP_ITEM, changes = false)
        compose.onNodeWithTag("community-add-evening-recap").assertIsNotEnabled()
        compose.onNodeWithTag("community-report").performScrollTo().assertIsEnabled()
    }

    @Test @Config(qualifiers = "+night") fun anItemsPageInDark() {
        showItem(RECAP_ITEM, dark = true)
        picture("settings-community-item-dark")
        compose.onNodeWithTag("community-add-evening-recap").assertIsEnabled()
    }

    @Test @Config(qualifiers = WIDE) fun anItemsPageOnAWideTablet() {
        showItem(CLOCK_ITEM)
        showsPicture("tokyo-clock")
        picture("settings-community-panel-wide")
        compose.onNodeWithTag("community-add-tokyo-clock").assertIsEnabled()
    }
}

private val FIND_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"find"},
  "find": {
    "label": "Find a runbook or panel",
    "kinds": {"name":"Which kind","choices":[{"value":"all","label":"All"},{"value":"runbook","label":"Runbooks"},{"value":"panel","label":"Panels"}],"value":"all"},
    "order": {"name":"Order","choices":[{"value":"newest","label":"Newest"},{"value":"added","label":"Most added"},{"value":"updated","label":"Recently updated"}],"value":"newest"}
  },
  "sections": [
    {
      "id": "runbook",
      "label": "Newest runbooks",
      "rows": [
        {
          "id": "evening-recap",
          "name": "Evening recap",
          "lines": ["by ana-r\u2003v1.0.0","Gathers what each task did today into one evening note."],
          "facts": ["20 adds","1 skill","1 card part"],
          "open": {"id":"evening-recap","kind":"runbook","name":"Evening recap","author":"ana-r"},
          "presses": [{"kind":"add","id":"evening-recap","item":"runbook","label":"Add","name":"Add Evening recap"}]
        },
        {
          "id": "standup-notes",
          "name": "Standup notes",
          "lines": ["by ana-r\u2003v1.1.0","Gathers what each task did yesterday into one morning note."],
          "facts": ["140 adds"],
          "open": {"id":"standup-notes","kind":"runbook","name":"Standup notes","author":"ana-r"},
          "presses": [{"kind":"update","id":"standup-notes","item":"runbook","label":"Update","name":"Update Standup notes to version 1.1.0"}]
        }
      ],
      "more": {"label":"Show all 27 runbooks","alone":true}
    },
    {
      "id": "panel",
      "label": "Newest panels",
      "rows": [
        {
          "id": "tokyo-clock",
          "name": "Tokyo clock",
          "lines": ["by ana-r\u2003v1.0.0","The time in Tokyo, beside your own."],
          "facts": ["1,200 adds"],
          "pictures": {
            "alt": "Picture of Tokyo clock",
            "themes": [
              {"theme":"dark","sha256":"1111111111111111111111111111111111111111111111111111111111111111","width":640,"height":460},
              {"theme":"light","sha256":"2222222222222222222222222222222222222222222222222222222222222222","width":640,"height":460}
            ]
          },
          "open": {"id":"tokyo-clock","kind":"panel","name":"Tokyo clock","author":"ana-r"},
          "state": "Added",
          "presses": []
        },
        {
          "id": "world-clocks",
          "name": "World clocks",
          "lines": ["by ana-r\u2003v1.0.0","Four cities in one row."],
          "facts": ["Fewer than 10 adds"],
          "pictures": {"alt":"Picture of World clocks","themes":[]},
          "open": {"id":"world-clocks","kind":"panel","name":"World clocks","author":"ana-r"},
          "error": "Its files could not be fetched. Try again later.",
          "presses": [{"kind":"add","id":"world-clocks","item":"panel","label":"Add","name":"Add World clocks"}]
        }
      ],
      "more": {"label":"Show all 14 panels","alone":true}
    }
  ],
  "links": {
    "label": "GitHub, Discord and X",
    "open": "Open",
    "rows": [
      {
        "id": "github",
        "title": "Infinitary on GitHub",
        "line": "Star the project to help other people find it.",
        "url": "https://github.com/infinitary-labs/infinitary-apps",
        "name": "Open GitHub"
      },
      {"id":"discord","title":"Discord","line":"Join to ask questions and see what people build.","url":"https://discord.gg/Wsy2NpnZDu","name":"Open Discord"},
      {"id":"x","title":"X","line":"Follow for news and new releases.","url":"https://x.com/getinfinitary","name":"Open X"}
    ]
  }
}
"""

private val ADDED_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"added"},
  "sections": [
    { "id":"runbook","label":"Runbooks", "rows": [
      { "id":"added-runbook-evening-recap","name":"Evening recap","lines":["By ana-r\u2003https://github.com/ana-r/desk/evening-recap\u2003version 1.0.0"], "presses": [
        {"kind":"remove","id":"evening-recap","item":"runbook","label":"Remove","name":"Remove Evening recap","ask":{"question":"Remove Evening recap? Its files and its panels' saved data go with it.","confirm":"Remove","keep":"Keep"}}
      ] },
      { "id":"added-runbook-standup-notes","name":"Standup notes","lines":["By ana-r\u2003https://github.com/ana-r/desk/standup-notes\u2003version 1.0.0","Version 1.1.0 is in Community."], "presses": [
        {"kind":"update","id":"standup-notes","item":"runbook","label":"Update","name":"Update Standup notes to version 1.1.0"},
        {"kind":"remove","id":"standup-notes","item":"runbook","label":"Remove","name":"Remove Standup notes","ask":{"question":"Remove Standup notes? Its files and its panels' saved data go with it.","confirm":"Remove","keep":"Keep"}}
      ] }
    ] },
    { "id":"panel","label":"Panels", "rows": [
      { "id":"added-panel-world-clocks","name":"World clocks","lines":["By ana-r\u2003https://github.com/ana-r/desk/world-clocks\u2003version 1.0.0"],"error":"Stopped: it was withdrawn from Community as harmful. It does nothing until you turn it back on.", "presses": [
        {"kind":"turn-on","id":"world-clocks","item":"panel","label":"Turn back on","name":"Turn World clocks back on"},
        {"kind":"remove","id":"world-clocks","item":"panel","label":"Remove","name":"Remove World clocks","ask":{"question":"Remove World clocks? Its files and saved data go with it.","confirm":"Remove","keep":"Keep"}}
      ] }
    ] }
  ]
}
"""

private val MINE_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"mine"},
  "sections": [
    { "id":"runbook","label":"Runbooks", "rows": [
      { "id":"mine-runbook-release-checklist","name":"Release checklist","lines":["Shared as version 1.1.0."], "presses": [
        {"kind":"share","id":"release-checklist","item":"runbook","label":"Share new version","name":"Share a new version of Release checklist"},
        {"kind":"take-back","id":"release-checklist","item":"runbook","label":"Take back","name":"Take Release checklist back"}
      ] },
      { "id":"mine-runbook-weekly-budget","name":"Weekly budget","lines":["Not shared."], "presses": [
        {"kind":"share","id":"weekly-budget","item":"runbook","label":"Share","name":"Share Weekly budget"}
      ] },
      { "id":"mine-runbook-reading-list","name":"Reading list","lines":["Being shared. A card asks you before anything is public."], "presses": [
      ] },
      { "id":"mine-runbook-bill-reminder","name":"Bill reminder","lines":["Being taken back. A card asks you before anything changes."], "presses": [
      ] },
      { "id":"mine-runbook-trip-planner","name":"Trip planner","lines":["You took it back. People who added it keep their copy."], "presses": [
        {"kind":"share","id":"trip-planner","item":"runbook","label":"Share new version","name":"Share a new version of Trip planner"}
      ] },
      { "id":"mine-runbook-garden-log","name":"Garden log","lines":["Its files are gone from your repository, so Community no longer offers it."], "presses": [
        {"kind":"share","id":"garden-log","item":"runbook","label":"Share new version","name":"Share a new version of Garden log"}
      ] },
      { "id":"mine-runbook-inbox-sweeper","name":"Inbox sweeper","lines":["Withdrawn from Community as harmful."], "presses": [
      ] },
      { "id":"mine-runbook-news-digest","name":"News digest","lines":["Sign in to GitHub in Settings to see whether it is shared."], "presses": [
        {"kind":"share","id":"news-digest","item":"runbook","label":"Share","name":"Share News digest"}
      ] }
    ] },
    { "id":"panel","label":"Panels","empty":"You made no panels yet. Ask the first mate to make one.", "rows": [
    ] }
  ]
}
"""

private val EMPTY_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"added"},
  "sections": [
    { "id":"runbook","label":"Runbooks","empty":"You added no runbooks yet.", "rows": [
    ] },
    { "id":"panel","label":"Panels","empty":"You added no panels yet.", "rows": [
    ] }
  ]
}
"""

private val OLDER_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"mine"},
  "notice": {"text":"Update Infinitary on Test Mac mini to see what you added and made."},
  "sections": [
  ]
}
"""

private val RECAP_ITEM = """
{
  "id": "evening-recap",
  "kind": "runbook",
  "name": "Evening recap",
  "author": "ana-r",
  "by": "by ana-r",
  "line": "Gathers what each task did today into one evening note.",
  "adds": "20 adds",
  "presses": [{"kind":"add","id":"evening-recap","item":"runbook","label":"Add","name":"Add Evening recap"}],
  "parts": [
    {
      "id": "inside",
      "label": "What is in it",
      "facts": [
        {"id":"guide","term":"First mate uses it when","lines":["When the day's tasks are done."]},
        {
          "id": "skills",
          "term": "1 skill",
          "doors": [{"id":"skills/write-recap/SKILL.md","name":"write-recap","file":"skills/write-recap/SKILL.md","line":"Write the evening note from the day's tasks."}]
        },
        {"id":"parts","term":"1 card part","doors":[{"id":"parts/recap.html","name":"parts/recap.html","file":"parts/recap.html"}]},
        {
          "id": "files",
          "term": "All files",
          "doors": [
            {"id":"runbook.json","name":"runbook.json","file":"runbook.json"},
            {"id":"guide.md","name":"guide.md","file":"guide.md"},
            {"id":"skills/write-recap/SKILL.md","name":"skills/write-recap/SKILL.md","file":"skills/write-recap/SKILL.md"},
            {"id":"parts/recap.html","name":"parts/recap.html","file":"parts/recap.html"}
          ],
          "rest": {"shown":0,"label":"4 files"}
        }
      ],
      "note": "It supplies guidance, HTML parts and pictures, and runs nothing."
    },
    {
      "id": "about",
      "label": "About",
      "facts": [
        {"id":"adds","term":"Adds","lines":["20, 10 of them in the last 30 days"]},
        {"id":"versions","term":"Version","lines":["1.0.0, shared Dec 24, 2026"]},
        {"id":"license","term":"License","lines":["MIT"]},
        {
          "id": "repository",
          "term": "Repository",
          "link": {"label":"github.com/ana-r/desk","url":"https://github.com/ana-r/desk/tree/cccccccccccccccccccccccccccccccccccccccc/evening-recap"}
        }
      ]
    }
  ],
  "report": {
    "label": "Report",
    "name": "Report Evening recap",
    "url": "https://github.com/infinitary-labs/infinitary-apps/issues/new?template=listing-report.yml&listing=evening-recap&version=1.0.0"
  },
  "more": {
    "label": "More by ana-r",
    "doors": [
      {"id":"tokyo-clock","name":"Tokyo clock","line":"The time in Tokyo, beside your own.","open":{"id":"tokyo-clock","kind":"panel","name":"Tokyo clock","author":"ana-r"}},
      {"id":"world-clocks","name":"World clocks","line":"Four cities in one row.","open":{"id":"world-clocks","kind":"panel","name":"World clocks","author":"ana-r"}}
    ]
  },
  "back": "Find"
}
"""

private val CLOCK_ITEM = """
{
  "id": "tokyo-clock",
  "kind": "panel",
  "name": "Tokyo clock",
  "author": "ana-r",
  "by": "by ana-r",
  "line": "The time in Tokyo, beside your own.",
  "adds": "1,200 adds",
  "presses": [{"kind":"add","id":"tokyo-clock","item":"panel","label":"Add","name":"Add Tokyo clock"}],
  "pictures": {
    "alt": "Picture of Tokyo clock",
    "themes": [
      {"theme":"dark","sha256":"1111111111111111111111111111111111111111111111111111111111111111","width":640,"height":460},
      {"theme":"light","sha256":"2222222222222222222222222222222222222222222222222222222222222222","width":640,"height":460}
    ],
    "caption": "Made-up data, as this panel draws it."
  },
  "parts": [
    {
      "id": "inside",
      "label": "What is in it",
      "facts": [
        {"id":"reads","term":"Reads","lines":["Your tasks"]},
        {"id":"uses","term":"Uses","lines":["Nothing"]},
        {"id":"changes","term":"Changes","lines":["Nothing"]},
        {"id":"keeps","term":"Keeps","lines":["A little data of its own"]}
      ]
    },
    {
      "id": "about",
      "label": "About",
      "facts": [
        {"id":"adds","term":"Adds","lines":["1,200, 90 of them in the last 30 days"]},
        {"id":"versions","term":"Version","lines":["1.0.0, shared Dec 24, 2026"]},
        {"id":"license","term":"License","lines":["MIT"]},
        {
          "id": "repository",
          "term": "Repository",
          "link": {"label":"github.com/ana-r/desk","url":"https://github.com/ana-r/desk/tree/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/tokyo-clock"}
        }
      ]
    }
  ],
  "report": {
    "label": "Report",
    "name": "Report Tokyo clock",
    "url": "https://github.com/infinitary-labs/infinitary-apps/issues/new?template=listing-report.yml&listing=tokyo-clock&version=1.0.0"
  },
  "more": {
    "label": "More by ana-r",
    "doors": [
      {
        "id": "evening-recap",
        "name": "Evening recap",
        "line": "Gathers what each task did today into one evening note.",
        "open": {"id":"evening-recap","kind":"runbook","name":"Evening recap","author":"ana-r"}
      }
    ]
  },
  "back": "Find"
}
"""

private val WORLD_ITEM = """
{
  "id": "world-clocks",
  "kind": "panel",
  "name": "World clocks",
  "author": "ana-r",
  "by": "by ana-r",
  "line": "Four cities in one row.",
  "adds": "Fewer than 10 adds",
  "presses": [{"kind":"add","id":"world-clocks","item":"panel","label":"Add","name":"Add World clocks"}],
  "pictures": {"alt":"Picture of World clocks","themes":[],"caption":"Made-up data, as this panel draws it."},
  "notice": {"text":"Its files could not be fetched. Try again later.","retry":"Try again"},
  "parts": [
    {
      "id": "about",
      "label": "About",
      "facts": [
        {"id":"versions","term":"Version","lines":["1.0.0, shared Dec 24, 2026"]},
        {"id":"license","term":"License","lines":["MIT"]},
        {
          "id": "repository",
          "term": "Repository",
          "link": {"label":"github.com/ana-r/desk","url":"https://github.com/ana-r/desk/tree/0000000000000000000000000000000000000000/world-clocks"}
        }
      ]
    }
  ],
  "report": {
    "label": "Report",
    "name": "Report World clocks",
    "url": "https://github.com/infinitary-labs/infinitary-apps/issues/new?template=listing-report.yml&listing=world-clocks&version=1.0.0"
  },
  "more": {
    "label": "More by ana-r",
    "doors": [
      {
        "id": "evening-recap",
        "name": "Evening recap",
        "line": "Gathers what each task did today into one evening note.",
        "open": {"id":"evening-recap","kind":"runbook","name":"Evening recap","author":"ana-r"}
      }
    ]
  },
  "back": "Find"
}
"""

private val OLDER_ITEM = """
{
  "id": "evening-recap",
  "kind": "runbook",
  "name": "Evening recap",
  "author": "ana-r",
  "by": "by ana-r",
  "line": "Gathers what each task did today into one evening note.",
  "adds": "20 adds",
  "presses": [{"kind":"add","id":"evening-recap","item":"runbook","label":"Add","name":"Add Evening recap"}],
  "notice": {"text":"Update Infinitary on Test Mac mini to see what is in it."},
  "parts": [
    {
      "id": "about",
      "label": "About",
      "facts": [
        {"id":"adds","term":"Adds","lines":["20, 10 of them in the last 30 days"]},
        {"id":"versions","term":"Version","lines":["1.0.0"]},
        {"id":"license","term":"License","lines":["MIT"]},
        {
          "id": "repository",
          "term": "Repository",
          "link": {"label":"github.com/ana-r/desk","url":"https://github.com/ana-r/desk/tree/cccccccccccccccccccccccccccccccccccccccc/evening-recap"}
        }
      ]
    }
  ],
  "report": {
    "label": "Report",
    "name": "Report Evening recap",
    "url": "https://github.com/infinitary-labs/infinitary-apps/issues/new?template=listing-report.yml&listing=evening-recap&version=1.0.0"
  },
  "back": "Find"
}
"""
