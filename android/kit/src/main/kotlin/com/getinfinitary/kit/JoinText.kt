package com.getinfinitary.kit

/**
 * What a scanned code or a pasted text is, read before anything joins (docs/android.md, "Joining"): any `infinitary:`
 * text is a [Link] for [JoinLink.parse], whose damaged and unsupported words stay its own; one of Infinitary's own
 * download addresses is a [Download]; anything else is [Other]. The iPhone kit's `JoinText` reads every text the same way.
 */
enum class JoinText {
    Link, Download, Other;

    companion object {
        private const val SCHEME = "infinitary:"

        // JoinLink.parse trims the same way, so every text it accepts starts with the scheme here. Only ASCII letters
        // fold, as the iPhone's reader folds them, so a Unicode case rule never sorts a text apart on the two phones.
        fun read(text: String): JoinText {
            val trimmed = text.trim()
            val head = trimmed.take(SCHEME.length).map { if (it in 'A'..'Z') it + ('a' - 'A') else it }.joinToString("")
            if (head == SCHEME) return Link
            val address = trimmed.removeSuffix("/")
            val downloads = listOf(PhoneContract.getAppPage, PhoneContract.appStorePage, PhoneContract.googlePlayPage, PhoneContract.downloadsPage)
            return if (downloads.any { it.removeSuffix("/") == address }) Download else Other
        }
    }
}
