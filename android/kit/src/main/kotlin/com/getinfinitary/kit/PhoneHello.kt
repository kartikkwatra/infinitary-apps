package com.getinfinitary.kit

/** What this phone says of itself as a connection opens. */
internal object PhoneHello {
    /** The contract changes this phone understands, which the computer reads in its hello. */
    val CHANGES = listOf(
        PhoneContract.frameParts, PhoneContract.cardAnswerSkipped, PhoneContract.cardDrafts,
        PhoneContract.cardAnsweredByCrewmate, PhoneContract.catchUpShown, PhoneContract.removalNotice,
        PhoneContract.planStepsInBody, PhoneContract.sentPictures, PhoneContract.sentFiles, PhoneContract.cardLabelFacts, PhoneContract.pastCardFiles,
        PhoneContract.secretsAsk, PhoneContract.secretsBring,
        // A picked voice from a later provider, which a computer calls no pick for a phone that does not list it.
        PhoneContract.liveVoiceSources,
        // The call's voice moves this phone's cards and lights a button it waits on the captain's yes for.
        PhoneContract.callVoiceMoves, PhoneContract.callVoiceHeldPresses,
        PhoneContract.crewmateTranscriptTails, // A read naming the revision it holds gets only the lines after it.
        // A past card's `carried`, the notes, pictures and files that went with its closing choice, which the computer
        // leaves out for a phone that does not list it.
        PhoneContract.choiceAttachments,
        // A card line's notes come as notes for the thread to draw; a phone without this reads them folded into words.
        PhoneContract.cardAnnotations,
        // A panel that reads the computer's settings is sent to a phone that says it reads them.
        PhoneContract.settingsCurrent,
        PhoneGoogleWords.signInReturn, PhoneGoogleWords.accounts,
        // The look's crew grouping, which a computer leaves out of the look for a phone that does not list it, and
        // No grouping in it, which a computer sends a phone that does not list it as by computer.
        PhoneContract.crewGrouping,
        PhoneContract.crewGroupingNone,
        // A phone that lists it is asked to dial a move's addresses before the move.
        PhoneContract.homeMoveReachPhone,
        // Which stop a waiting automation rule has, so Settings names Use on for one it keeps out, and each
        // integration row's Use on, which the settings pages read.
        PhoneContract.integrationUseOn,
    )
}
