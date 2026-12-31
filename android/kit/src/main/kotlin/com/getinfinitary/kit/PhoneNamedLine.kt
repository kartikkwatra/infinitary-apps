package com.getinfinitary.kit

/**
 * One sentence worded around a list and, only when it leaves names out, every name it stands for, as the Mac's
 * `NamedLine` (src/shared/namedList.ts; docs/named-lists.md). `NamedLines` draws the rows behind a button.
 */
data class PhoneNamedLine(val text: String, val rows: List<String> = emptyList()) {
    companion object {
        /** `namedLine`: `rows` words each name for its row, such as a key with its title. */
        fun naming(names: List<String>, rows: List<String> = names, say: (String) -> String): PhoneNamedLine =
            PhoneNamedLine(say(PhoneFormats.fewNames(names)), if (names.size > PhoneContract.namesInSentence) rows else emptyList())

        /** `fewSentences`: whole sentences about one thing, three and then how many more, with `rows` telling every one. */
        internal fun sentences(sentences: List<String>, separator: String): PhoneNamedLine {
            val more = sentences.size - PhoneContract.namesInSentence
            val shown = if (more > 0) sentences.take(PhoneContract.namesInSentence) + PhoneMessages.uiNamesMore(count = more) else sentences
            return PhoneNamedLine(shown.joinToString(separator), if (more > 0) sentences else emptyList())
        }

        /** `namedLinesText`: the lines as one text, for a dialog, which has no rows to open. */
        fun text(lines: List<PhoneNamedLine>): String = lines.joinToString(" ") { it.text }
    }
}
