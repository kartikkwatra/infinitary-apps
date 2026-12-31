package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import java.text.NumberFormat

/**
 * The computer's own update as this phone reads and starts it (`inf:home-update:*`, the frozen shape in
 * src/shared/homeUpdate.ts), the iPhone's `PhoneHomeUpdate`. The requests are answered on every major, past the
 * read-only gate, so a phone and a computer on opposite sides of a release can still bring the computer up to date
 * (docs/android.md, "Updating the computer").
 */
data class PhoneHomeUpdate(
    /** The Infinitary version the computer runs. */
    val version: String,
    val channel: String = "alpha",
    /** The newer version Update installs now; null when the computer offers nothing from afar. */
    val offered: String?,
    /** Where the update stands, an open list: a word this phone does not know shows the version alone. */
    val step: String,
    val percent: Double? = null,
    val waitingFor: List<String> = emptyList(),
    /**
     * The update waits until the words written or dictated on the computer are sent or cleared; false otherwise, and from
     * a computer without `update-waits-for-words`.
     */
    val words: Boolean = false,
    val stops: Stops = Stops(emptyList(), 0),
    /** The computer's own words for why it cannot update from here, or what went wrong. */
    val problem: String? = null,
    /**
     * When the computer's release source last answered a check, in milliseconds since the epoch; absent before a first
     * answer and from a computer without `home-update-check`.
     */
    val checkedAt: Double? = null,
    /** Every computer that follows this computer's version; absent from a computer without `home-update-check`. */
    val followers: List<Follower> = emptyList(),
) {
    /** `jobsBy` is whose background jobs the restart stops, by task title; empty from an older computer, which says only the count. */
    data class Stops(val tasks: List<String>, val jobs: Int, val jobsBy: List<JobsBy> = emptyList())

    data class JobsBy(val task: String, val jobs: Int)

    /**
     * A computer that follows this one's version, as `homeFollowerSchema` in src/shared/homeUpdate.ts shapes it: `step` is
     * an open list (`HOME_FOLLOWER_STEPS`), and `byHand` says a person updates it in Settings → Devices.
     */
    data class Follower(val name: String, val step: String, val byHand: Boolean = false)

    /** The steps during which the update moves on by itself, so the phone reads again every few seconds. */
    val underWay: Boolean get() = step in setOf("starting", "downloading", "saving", "restarting", "resuming")

    /** The steps after which the computer quits to replace its copy: a connection that ends now is the restart. */
    val aboutToRestart: Boolean get() = step == "saving" || step == "restarting"

    /** Update starts the offered version: a newer one is offered, or the last try failed and it still is. */
    val offersUpdate: Boolean get() = offered != null && (step == "offered" || step == "failed")

    /** Update later lets the update go while it waits on running work or unsent words, as the computer's own notice does. */
    val offersLater: Boolean get() = step == "saving"

    /** When the computer's release source last answered, as the desktop's row says it: "Checked 3h ago." */
    internal fun checked(now: Double): String? {
        val at = checkedAt ?: return null
        if (now - at < 60_000) return PhoneMessages.`phoneHomeUpdateCheckedNow`()
        return PhoneMessages.`phoneHomeUpdateChecked`(`age` = PhoneFormats.relativeAge(at, now))
    }

    /**
     * The line under the message box, naming the computer; null when there is nothing to say there. [checks] is whether
     * the computer answers Check for updates ([PhoneHomeUpdate.checks]), and [checkFailed] whether the last one pressed
     * did not reach its release source, which keeps the version known before.
     */
    fun line(name: String, checks: Boolean, now: Double, checkFailed: Boolean = false): String? = when (step) {
        "offered" -> offered?.let {
            when {
                checkFailed -> PhoneMessages.`settingsHomeUpdateCheckFailed`(`name` = name) + " " +
                    PhoneMessages.`phoneHomeUpdateStillAvailable`(`version` = it)
                !checks -> PhoneMessages.`settingsHomeUpdateOwnCheck`(`name` = name, `version` = it)
                else -> listOfNotNull(PhoneMessages.`phoneHomeUpdateAvailable`(`version` = it), checked(now)).joinToString(" ")
            }
        }
        "elsewhere" -> problem
        "starting" -> PhoneMessages.`viewHomeUpdateStarting`(`name` = name)
        "downloading" -> offered?.let { PhoneMessages.`viewHomeUpdateDownloading`(`name` = name, `version` = it) }
        "saving" -> {
            val saving = PhoneMessages.`viewHomeUpdateSaving`(`name` = name)
            if (words) PhoneMessages.`viewHomeUpdateWaitingWords`(`name` = name)
            else if (waitingFor.isEmpty()) saving
            else saving + " " + PhoneMessages.`settingsHomeUpdateWaitingCount`(`count` = waitingFor.size)
        }
        "restarting" -> PhoneMessages.`viewHomeUpdateRestarting`(`name` = name)
        "resuming" -> PhoneMessages.`viewHomeUpdateResuming`(`name` = name)
        "failed" -> {
            val failed = PhoneMessages.`viewHomeUpdateFailed`(`name` = name)
            if (problem.isNullOrEmpty()) failed else "$failed $problem"
        }
        else -> null
    }

    /**
     * The Settings row's second line: the line above with when the computer last checked, or a computer that cannot
     * check from here saying so, that the computer is up to date, or the version alone for a step this phone does not know.
     */
    fun status(name: String, checks: Boolean, now: Double, checkFailed: Boolean = false): String {
        val later = if (checks) null else PhoneMessages.`settingsHomeUpdateChecksLater`(`name` = name)
        return when {
            step == "offered" && offered != null -> listOfNotNull(line(name, checks, now, checkFailed), later).joinToString(" ")
            step == "current" ->
                if (checkFailed) PhoneMessages.`settingsHomeUpdateCheckFailed`(`name` = name)
                else listOfNotNull(PhoneMessages.`viewHomeUpdateCurrent`(`version` = version), if (checks) checked(now) else later)
                    .joinToString(" ")
            step == "elsewhere" -> listOfNotNull(problem ?: version, if (checks) checked(now) else null).joinToString(" ")
            else -> line(name, checks, now, checkFailed) ?: version
        }
    }

    /** The computers that get this version by themselves after the update; one that needs a person is not among them. */
    val following: List<String>
        get() = followers.filter { it.step in FOLLOWING_STEPS && !it.byHand }.map { it.name }

    /**
     * What Update confirms against (the captain: "this gigantic text blob is bad UX that needs improvement"): the open
     * lines say only how many tasks finish first and how many background jobs stop, the computers that follow, and that
     * nothing undoes it from afar; the names wait in `tasks` and `jobsBy`, which the confirmation lists closed.
     */
    fun confirm(name: String): Confirm {
        val lines = buildList {
            add(
                if (stops.tasks.isEmpty()) PhoneMessages.`viewHomeUpdateConfirmNoTasks`()
                else PhoneMessages.`settingsHomeUpdateStopsTasks`(
                    `count` = stops.tasks.size,
                    `minutes` = NumberFormat.getIntegerInstance(PhoneFormats.locale).format(PhoneContract.homeUpdateSaveMinutes),
                ),
            )
            if (stops.jobs > 0) add(PhoneMessages.`settingsHomeUpdateStopsJobs`(`count` = stops.jobs))
            val following = following
            if (following.isNotEmpty()) {
                add(PhoneMessages.`settingsHomeUpdateConfirmFollowers`(`count` = following.size, `names` = PhoneFormats.list(following)))
            }
            add(PhoneMessages.`viewHomeUpdateConfirmNoUndo`(`name` = name))
        }
        return Confirm(
            title = PhoneMessages.`viewHomeUpdateConfirmTitle`(`name` = name, `version` = offered ?: version),
            lines = lines,
            tasks = stops.tasks,
            jobsBy = stops.jobsBy,
        )
    }

    /** `listed` is how many names the closed list holds; zero shows no list. */
    data class Confirm(val title: String, val lines: List<String>, val tasks: List<String>, val jobsBy: List<JobsBy>) {
        val listed: Int get() = tasks.size + jobsBy.size
    }

    companion object {
        /** The answer as the computer sends it; anything that is not one is an invalid reply. */
        fun read(value: JsonElement): PhoneHomeUpdate {
            val stops = value["stops"]
            return PhoneHomeUpdate(
                version = value["version"].text ?: throw PhoneError.InvalidReply,
                channel = value["channel"].text ?: "alpha",
                offered = value["offered"].text,
                step = value["step"].text ?: throw PhoneError.InvalidReply,
                percent = value["percent"].numeric,
                waitingFor = value["waitingFor"].list.mapNotNull { it.text },
                words = value["words"].flag,
                stops = Stops(
                    stops["tasks"].list.mapNotNull { it.text },
                    stops["jobs"].whole ?: 0,
                    stops["jobsBy"].list.mapNotNull { by ->
                        val task = by["task"].text ?: return@mapNotNull null
                        JobsBy(task, by["jobs"].whole ?: 0)
                    },
                ),
                problem = value["problem"].text,
                checkedAt = value["checkedAt"].numeric,
                followers = value["followers"].list.mapNotNull { follower ->
                    val name = follower["name"].text ?: return@mapNotNull null
                    Follower(name, follower["step"].text ?: "", follower["byHand"].flag)
                },
            )
        }

        /** The computer answers these requests when its welcome names the change, or it speaks the major that folded it in. */
        fun supported(homeVersion: String?, changes: Set<String>): Boolean =
            homeMajor(homeVersion) >= PhoneContract.homeUpdateFolded || PhoneContract.homeUpdate in changes

        /**
         * The computer answers Check for updates (`home-update-check`): by the name, or by the major that folds it in, as
         * `homeAnswersUpdate` in src/shared/contractFeatures.ts reads it.
         */
        fun checks(homeVersion: String?, changes: Set<String>): Boolean =
            homeMajor(homeVersion) >= PhoneContract.homeUpdateFolded || PhoneContract.homeUpdateChecks in changes

        private fun homeMajor(homeVersion: String?): Int = homeVersion?.substringBefore('.')?.toIntOrNull() ?: 0

        /** A check failed when no answer of the computer's release source came after [before], the last one known then. */
        fun answered(update: PhoneHomeUpdate?, before: Double?): Boolean {
            val at = update?.checkedAt ?: return false
            return before == null || at > before
        }

        private val FOLLOWING_STEPS = setOf("same", "behind", "getting", "waiting", "restarting", "away")

        /** How long a computer restarting for an update has to come back before the phone says it has not. */
        const val RESTART_PATIENCE_MS = 180_000L

        /** How often the phone reads the update again while it moves on by itself or the versions differ. */
        const val POLL_MS = 3_000L
    }
}
