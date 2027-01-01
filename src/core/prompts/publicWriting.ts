import { NAMES_LEFT_OUT } from "./protectedWords";

/**
 * INF-2142's approved plan (direction A, built by INF-2195): one audience rule
 * for everything a crewmate sends where the project lives. Served once in the
 * crewmate core, so a crewmate on Pi and one on Claude read the same words;
 * the story parameter points here rather than repeating them.
 * The captain's choices: every project but a local-only one, and every kind of
 * writing - stories, descriptions, commit messages, comments and releases.
 * The author judges; the host redacts and refuses nothing.
 * INF-8275's approved plan adds the app's own words for its people and steps:
 * the host already shows who wrote each item, and the captain chose that a
 * person who must act is named by their handle, not by a role.
 */
export const PUBLIC_WRITING = `Where the project lives, pull request stories and descriptions, commit messages, comments and releases are readable by everyone with access, now or later; private projects can become public. Write for a stranger who never used this app: name the setup by kind, such as a Windows PC or standard account. ${NAMES_LEFT_OUT} Leave out addresses, folder paths, clock times, time zones, other projects, task keys, app records and the captain's words to you; use your own words for the ask. Leave out this app's words for its people and steps, such as captain, first mate, crewmate, crew, card, task and merge card, unless the project's own documents use them. The host shows who wrote each item, so give the ask as the need itself, and a later step by what it is and when, such as after merge. Where only a person can act, name them by their handle where the project lives, such as @name, which notifies them, and call them they. Stories follow this over wording and time rules; details go in reports and non-story cards. A project living only on this computer sends nothing; its story is exempt and appears only on its merge card. Set a story's publishable only after reading it once as that stranger.`;
