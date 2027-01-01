package com.getinfinitary.kit

import java.time.ZoneId

/**
 * A question's words, shared by a card's asked line and the conversation's question bubble, as the iPhone kit's
 * `phoneQuestionWords`: folded, whitespace runs together, save the gap between a click's words and what was written with
 * it; opened, the original paragraphs remain (INF-1963, INF-2219). Android's `\s` matches [FACT_GAP], the JVM's does not.
 */
fun phoneQuestionWords(text: String, open: Boolean): String {
    val words = if (open) text.trim() else text.trim().split(Regex("[\\s&&[^$FACT_GAP]]+")).joinToString(" ")
    return words.ifEmpty { PhoneMessages.`phoneAskedPicture`() }
}

/**
 * Where a card's work came from (INF-2326), as the Mac reads it: the person's message that filed or started it, a message
 * aimed at that work alone, their click, a reply under a card, an automation, or the nearest task it came from.
 */
enum class PhoneAskedKind { asked, said, chose, replied, automation, from }

/** A card's asked line, as the iPhone kit's `PhoneAsked`: when its source was sent and its words, whole (INF-1610). */
data class PhoneAsked(
    /** Epoch milliseconds. */
    val at: Double,
    val text: String,
    val kind: PhoneAskedKind = PhoneAskedKind.asked,
    /** A click's button words. */
    val choice: String? = null,
    /** The title of the card a click or reply was on (INF-2744). */
    val card: String? = null,
    /** The source card's id, which the line opens. */
    val cardId: String? = null,
    /** The nearest task's key, for a line from a task. */
    val key: String? = null,
    /** How many tasks the source sits behind; null on the card's own task. */
    val through: Int? = null,
) {
    /** The person's own words sit in the bubble; an automation's name and a task's title sit without it. */
    val inBubble: Boolean get() = kind != PhoneAskedKind.automation && kind != PhoneAskedKind.from

    /** The words the line shows: a click's button words, then what was written with it. */
    val shown: String
        get() {
            if (kind != PhoneAskedKind.chose) return text
            val written = text.trim()
            return if (written.isEmpty()) choice ?: "" else "${choice ?: ""}${FACT_GAP}$written"
        }

    fun words(open: Boolean): String = phoneQuestionWords(shown, open)

    /**
     * "You asked", a gap, "9:10 AM", with the date in front when it was not today, then "through 3 tasks" when the source is on
     * another task; "From INF-2081" for the nearest task.
     */
    fun label(now: Double = System.currentTimeMillis().toDouble(), zone: ZoneId = ZoneId.systemDefault()): String {
        if (kind == PhoneAskedKind.from) return PhoneMessages.`phoneAskedFrom`(key = key ?: "")
        val name = when (kind) {
            PhoneAskedKind.said -> PhoneMessages.`phoneAskedSaid`()
            PhoneAskedKind.chose -> card?.let { PhoneMessages.`phoneAskedChoseOn`(card = it) } ?: PhoneMessages.`phoneAskedChose`()
            PhoneAskedKind.replied -> card?.let { PhoneMessages.`phoneAskedRepliedOn`(card = it) } ?: PhoneMessages.`phoneAskedReplied`()
            PhoneAskedKind.automation -> PhoneMessages.`phoneAskedAutomation`()
            else -> PhoneMessages.`phoneAskedAsked`()
        }
        val time = PhoneFormats.time(at, zone)
        val `when` = if (PhoneFormats.sameDay(at, now, zone)) time
        else PhoneMessages.`phoneAskedDateTime`(date = PhoneFormats.monthDay(at, zone), time = time)
        val count = through ?: return PhoneMessages.`phoneAskedLabel`(name = name, `when` = `when`)
        return PhoneMessages.`phoneAskedLabelThrough`(count = count, name = name, `when` = `when`)
    }
}
