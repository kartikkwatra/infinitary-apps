package com.getinfinitary.releasecheck

import com.getinfinitary.kit.EnglishWords
import com.getinfinitary.kit.PhoneFrame
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSaid
import com.getinfinitary.kit.PhoneWords
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.serialization.json.JsonArray
import java.io.File
import kotlin.system.exitProcess

/**
 * The release build check (docs/android-build.md, "The release build check"), run on the kit after R8 shrank and renamed
 * it with the release build's rules. Outside request #1955: a Play build could not find its saved facts' table, so it
 * refused every board with a start wait saved with its fact and showed no card label or line saved with one.
 *
 * Arguments: a board the computer answered, from a task record holding a crewmate's follow-up whose start wait carries
 * its fact, and `PhoneWords.generated.json`, the desktop's own words for every saved fact.
 */
object ReleaseBuildCheck {
    @JvmStatic
    fun main(args: Array<String>) {
        val (board, words) = args.map(::File)
        EnglishWords.use()
        val failures = mutableListOf<String>()

        // The board as the session reads it: one result frame, read by the request it answers.
        val answer = board.readText()
        val frame = "{\"t\":\"result\",\"id\":1,\"ok\":true,\"value\":$answer}"
        runCatching { PhoneFrame.read(frame, mapOf(1 to PhoneRequest.`board`.raw), "Studio").board() }.fold({ read ->
            val sent = PhoneJson.parse(answer)["tasks"].list
            if (read.tasks.size != sent.size) failures += "The board read ${read.tasks.size} of its ${sent.size} rows"
            for (row in sent.filter { it["queueWait"]?.get("said") != null }) {
                val key = row["key"].text
                // The computer's line and the phone's say the same wait before the gap and "since" that each words in its own clock.
                val wait = row["queueWait"]["line"].text!!.substringBefore("\u2003")
                val shown = read.tasks.single { it.key == key }.queueWait?.line
                if (shown?.substringBefore("\u2003") != wait) failures += "$key's start wait reads \"$shown\", not \"$wait\""
            }
        }, { failures += "The board was refused: ${generateSequence(it) { cause -> cause.cause }.joinToString(" <- ")}" })

        val cases = PhoneJson.parse(words.readText()) as JsonArray
        for (sample in cases) {
            val said = PhoneSaid.read(sample["said"]!!)
            val worded = runCatching { PhoneWords.word(said) }
            if (worded.getOrNull() != sample["words"].text) {
                failures += "${said.m} words as ${worded.fold({ "\"$it\"" }, { it.toString() })}, not \"${sample["words"].text}\""
            }
        }

        if (failures.isEmpty()) {
            println("The kit, its words as ${PhoneWords::class.java.name}, worded ${cases.size} saved facts and read the board with its saved start wait.")
            return
        }
        System.err.println("The kit, its words as ${PhoneWords::class.java.name}, failed ${failures.size} reads:\n" + failures.take(20).joinToString("\n"))
        exitProcess(1)
    }
}
