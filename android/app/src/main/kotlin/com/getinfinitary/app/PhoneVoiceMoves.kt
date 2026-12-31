package com.getinfinitary.app

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneRecord
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneTaskFiles
import com.getinfinitary.kit.PhoneVoiceMove
import com.getinfinitary.kit.PhoneVoiceMoveRefusal
import com.getinfinitary.kit.PhoneVoiceMoved
import com.getinfinitary.kit.PhoneVoiceMoves
import com.getinfinitary.kit.isNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/** Runs a voice's Show a section on the shown card; the function it is given says why the section is no longer the front card's. */
internal typealias ShowsSection = suspend (PhoneVoiceMove, () -> String?) -> PhoneVoiceMoved

/**
 * The shown card's scroller, which a call's voice scrolls or brings to a section, as [CardTurnKeys] holds its turn: the card
 * registers while it is shown, and [press] and [section] answer null while none is.
 */
internal object CardScrollKeys {
    private var scroll: ((Int) -> Boolean)? = null
    private var shows: ShowsSection? = null

    /** Scrolls the shown card one way, 1 down or -1 up, and answers whether it moved; null with no card shown. */
    fun press(way: Int): Boolean? = scroll?.invoke(way)

    /** Brings the section [move] names to the top of the shown card, or refuses with [refusal]'s words or the card's own. */
    suspend fun section(move: PhoneVoiceMove, refusal: () -> String?): PhoneVoiceMoved? = shows?.invoke(move, refusal)

    @Composable
    fun Register(active: Boolean, onSection: ShowsSection, onScroll: (Int) -> Boolean) {
        val current by rememberUpdatedState(onScroll)
        val currentSection by rememberUpdatedState(onSection)
        DisposableEffect(active) {
            if (!active) return@DisposableEffect onDispose {}
            val entry: (Int) -> Boolean = { current(it) }
            scroll = entry
            shows = { move, refusal -> currentSection(move, refusal) }
            onDispose { if (scroll === entry) { scroll = null; shows = null } }
        }
    }
}

/** A record tab a call's voice asked for, by its task's id, and the record open with its tabs, which a voice move steps from. */
internal object RecordVoiceTabs {
    data class Shown(val task: String, val tabs: List<String>, val tab: String)
    val asked = MutableStateFlow<Pair<String, String>?>(null)
    var shown: Shown? = null
}

/**
 * A call's voice moving through this window's cards (docs/live-voice.md, "From a phone"): each move runs as the person's
 * own chevron, New, minus, card turn, scroll or record tab does here, and says what it came to, with the card in front once
 * the move landed. A move this phone has no view for is refused in English words the voice hears. The workspace keeps
 * what it reads current.
 */
internal class PhoneVoiceMover(private val session: PhoneSession, private val scope: CoroutineScope) {
    /** Home's row, a past card alone while one shows. */
    var stage: List<PhoneCard> = emptyList()
    /** The computer's card Home shows, none for a panel's own card or while another tab covers Home. */
    var front: () -> String? = { null }
    var pagerKeys: PagerKeys? = null
    var focus: ProjectFocus? = null
    /** The window offers the card's size control, as a side panel shares it with Home. */
    var sizeOffered = false
    var maximized = false
    var maximize: (Boolean) -> Unit = {}
    /**
     * Brings Home forward, out from under a sheet or another tab. For a card the voice brings forward (`true`) a task's record
     * beside Home closes too: while one is open the computer hears of its task and not of the card (`PhoneMessageHint`).
     */
    var home: (Boolean) -> Unit = {}
    /** Opens a task's record by its id. */
    var openRecord: (String) -> Unit = {}

    val run: suspend (PhoneVoiceMove) -> PhoneVoiceMoved = { move(it) }

    private suspend fun move(move: PhoneVoiceMove): PhoneVoiceMoved {
        val no = PhoneVoiceMoveRefusal
        return when (move.move) {
            "cards.next", "cards.previous" -> {
                val ids = stage.filter { !it.isPast }.map { it.id }
                if (ids.size < 2) return PhoneVoiceMoved.Refused(no.noOtherCard)
                val at = ids.indexOf(front()).coerceAtLeast(0)
                val next = ids[(at + (if (move.move == "cards.next") 1 else -1) + ids.size) % ids.size]
                home(true); session.show(next)
                landed { front() == next }
            }
            "cards.next-new" -> {
                val before = front()
                val fresh = pagerKeys?.fresh
                if (fresh == null) {
                    // "N new" leaves with Home's row, so with another tab open the first new card comes forward by its id.
                    val next = stage.firstOrNull { it.panelEntryId == null && !it.isPast && !it.currentUpdateSeen }?.id
                        ?: return PhoneVoiceMoved.Refused(no.noNewCard)
                    home(true); session.show(next)
                    return landed { front() == next }
                }
                home(true); fresh()
                landed { front() != before }
            }
            "cards.go-to" -> goTo(move)
            "message.scroll-card-down", "message.scroll-card-up" -> {
                val card = front() ?: return PhoneVoiceMoved.Refused(no.noCard)
                home(false)
                when (CardScrollKeys.press(if (move.move == "message.scroll-card-down") 1 else -1)) {
                    null -> PhoneVoiceMoved.Refused(no.noCard)
                    true -> PhoneVoiceMoved.Ran(card)
                    false -> PhoneVoiceMoved.Refused(no.scrollsNoFurther)
                }
            }
            "cards.show-section" -> {
                val refusal = { PhoneVoiceMoves.sectionRefusal(move, front()?.let { id -> stage.firstOrNull { it.id == id } }) }
                refusal()?.let { return PhoneVoiceMoved.Refused(it) }
                home(false)
                CardScrollKeys.section(move, refusal) ?: PhoneVoiceMoved.Refused(no.noCard)
            }
            "cards.maximize" -> {
                val card = front() ?: return PhoneVoiceMoved.Refused(no.noCard)
                if (!sizeOffered) return PhoneVoiceMoved.Refused(no.fullSize)
                home(false); maximize(!maximized)
                PhoneVoiceMoved.Ran(card)
            }
            "cards.thread" -> {
                val card = front() ?: return PhoneVoiceMoved.Refused(no.noCard)
                home(false)
                if (CardTurnKeys.press()) PhoneVoiceMoved.Ran(card) else PhoneVoiceMoved.Refused(no.noThread)
            }
            "cards.minimize" -> {
                val card = front() ?: return PhoneVoiceMoved.Refused(no.noCard)
                home(false)
                if (!CardAsideKeys.press()) return PhoneVoiceMoved.Refused(no.noCard)
                landed { front() != card }
            }
            "cards.minimize-all" -> {
                // The voice only brings cards back, as on the Mac: it never puts every card aside.
                val aside = session.cards.value.filter { it.minimized && !it.isPast }.map { it.id }
                if (aside.isEmpty()) return PhoneVoiceMoved.Refused(no.nothingPutAside)
                for (id in aside) scope.launch { runCatching { session.bringBack(id) } }
                landed { session.cards.value.none { it.id in aside && it.minimized } }
            }
            "cards.next-tab", "cards.previous-tab" -> recordTab { record ->
                val at = record.tabs.indexOf(record.tab).coerceAtLeast(0)
                val step = if (move.move == "cards.next-tab") 1 else -1
                record.tabs[(at + step + record.tabs.size) % record.tabs.size]
            }
            else -> {
                if (!move.move.startsWith("cards.show-")) return PhoneVoiceMoved.Refused(no.noCard)
                val asked = move.move.removePrefix("cards.show-")
                recordTab { record -> asked.takeIf { it in record.tabs } }
            }
        }
    }

    /**
     * Opens the record of the card's task at the tab [pick] chooses from its tabs and the one shown, which is Info unless
     * that task's record is already open.
     */
    private fun recordTab(pick: (RecordVoiceTabs.Shown) -> String?): PhoneVoiceMoved {
        val no = PhoneVoiceMoveRefusal
        val id = front() ?: return PhoneVoiceMoved.Refused(no.noCard)
        val taskId = session.cards.value.firstOrNull { it.id == id }?.taskId
        val task = taskId?.let { t -> session.taskBoard.value?.tasks?.firstOrNull { it.id == t } }
            ?: return PhoneVoiceMoved.Refused(no.noTask)
        val tabs = PhoneRecord.tabs(task, files = PhoneTaskFiles.list(task.cards.orEmpty()).count).map { it.id }
        val shown = RecordVoiceTabs.shown?.takeIf { it.task == task.id }
            ?: RecordVoiceTabs.Shown(task.id, tabs.ifEmpty { listOf("info") }, "info")
        val tab = pick(shown) ?: return PhoneVoiceMoved.Refused(no.noTab)
        RecordVoiceTabs.asked.value = task.id to tab
        openRecord(task.id)
        return PhoneVoiceMoved.Ran(id)
    }

    /**
     * Brings forward the card the call named, by its id, wherever it stands, as the Mac's window does: put aside it
     * comes back, held back by the project focus it is let through.
     */
    private suspend fun goTo(move: PhoneVoiceMove): PhoneVoiceMoved {
        val no = PhoneVoiceMoveRefusal
        if (move.cardId == null && move.card.isNullOrBlank()) return PhoneVoiceMoved.Refused(no.sayWhichCard)
        val open = session.cards.value.filter { !it.isPast && it.value["ended"].isNull }
        val id = PhoneVoiceMoves.goTo(move, open.map { it.id to it.title })
        val target = open.firstOrNull { it.id == id }
            ?: return PhoneVoiceMoved.Refused(no.notOnThisScreen(move.card ?: move.cardId.orEmpty()))
        if (target.awaiting != null && target.sentBackAt == null) return PhoneVoiceMoved.Refused(no.waitsOnItsAuthor(target.title))
        val from = when {
            target.minimized -> "aside"
            stage.none { it.id == target.id } -> "held-back"
            else -> null
        }
        if (target.minimized) scope.launch { runCatching { session.bringBack(target.id) } }
        if (from == "held-back") focus?.letThrough(target.id)
        home(true); session.show(target.id)
        return when (val ran = landed { front() == target.id }) {
            is PhoneVoiceMoved.Ran -> PhoneVoiceMoved.Ran(ran.card, from)
            else -> ran
        }
    }

    /** Waits for a move to land, up to two seconds as the Mac's window waits for a go-to's card, then answers with the card in front. */
    private suspend fun landed(done: () -> Boolean): PhoneVoiceMoved {
        val until = System.currentTimeMillis() + LAND_WAIT_MS
        while (!done() && System.currentTimeMillis() < until) delay(POLL_MS)
        return PhoneVoiceMoved.Ran(front())
    }

    private companion object {
        const val LAND_WAIT_MS = 2_000L
        const val POLL_MS = 50L
    }
}
