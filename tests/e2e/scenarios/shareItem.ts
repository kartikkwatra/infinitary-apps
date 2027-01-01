import { WRITE_ANSWERED_LEAD } from "../../../src/core/orchestrator/deliveryWakes";
import { FINISHED_REPORT_WORDS } from "../../../src/core/orchestrator/reportWakes";
import { SHARE_COMMAND } from "../../../src/shared/listingShare";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { shellAnswers } from "../browserScript";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { calledTool, providerToolCalls, sinceLastUser } from "../providerRequest";

/**
 * The crewmate of a share started from Settings (docs/listing-share.md).
 * Hermetic replay of the host's part, not a claim that a live model follows
 * the Share runbook: the stand-in copies the item from the folder its brief or
 * the share command's list names, adds what every share needs, has a panel
 * drawn from the answers it makes up, drafts it, and puts what the app
 * answered on a card - the kept share, the reason it was stopped, or the
 * sign-in it lacks. After the click it follows the listing until it is live.
 * A new version starts from the files the share command writes. Where both
 * sides changed one place it takes the captain's side, and says so in words
 * once the draft refuses to pass that over in silence.
 * One started by Bring it in works out both sides with the share command and
 * offers both choices on one card, the second a new version made the same way.
 * One started by Take back in Community asks to take the listing back, and
 * finishes once it is.
 */

/** Whether the captain's click was told: a write as sent, one that only brings changes in as gone through. */
const clicked = (words: string) =>
  words.includes(WRITE_ANSWERED_LEAD) || words.includes("the captain's click on ask");

export const SHARE_ASKED = "share my tokyo clock panel so anyone can add it";
const ASKED_GOAL = `Share the captain's panel "Tokyo" for others to add, with the share-item skill.`;
/** What it says each panel does, and the answers it makes up for its pictures, by the panel's folder. */
const PANELS: Record<string, { line: string; samples: unknown; meantPublic?: string }> = {
  "tokyo-clock": { line: "Shows the time in Tokyo.", samples: {} },
  "open-work": {
    line: "Lists every open task.",
    // The integration its manifest asks for, whose name the app holds as the person's own.
    meantPublic: "stand-in",
    samples: {
      reads: [
        {
          read: "tasks.board",
          answer: {
            seq: 1,
            at: 0,
            projects: [],
            tasks: ["Water the tomatoes", "Book the ferry", "Send the invitations"].map(
              (title, at) => ({ id: `made-up-${at}`, title }),
            ),
          },
        },
      ],
      store: { note: "Ferry at noon" },
      integrations: [
        { name: "stand-in", action: "count_items", answer: { text: "Four letters wait" } },
      ],
    },
  },
};
const LICENSE = "MIT License\n\nCopyright (c) 2026 octo\n";
export const cardTitles = {
  ask: (name: string) => `Share ${name} publicly?`,
  next: (name: string, version: string) => `Share ${name} ${version}`,
  blocked: (name: string) => `${name} is not ready to share`,
  signIn: (name: string) => `Sign in to GitHub to share ${name}`,
  live: (name: string) => `${name} is live`,
  takeBack: (name: string) => `Take ${name} back?`,
  bring: (name: string) => `Bring GitHub's changes into ${name}?`,
};

/** What it says a new version brings, to people and on its card. */
export const VERSION_WORDS = {
  note: "The clock repaints more often, so it is never far behind.",
  changed: "The clock repaints every ten seconds instead of every thirty.",
  clash:
    "You made the clock repaint every ten seconds, and someone every sixty. This version keeps your ten.",
};

/** What it says bringing GitHub's changes in does, by the kind of the item. */
export const BRING_WORDS = {
  panel: "A page now says how to add the clock.",
  runbook: "The guide now sets a limit of five books.",
  reach: "It reads and changes nothing more than before.",
};
const call = (scripted: ScriptedCall): ScenarioAnswer => ({ calls: [scripted] });
const bash = (command: string) => call({ name: "bash", args: { command } });
const report = (text: string, more: Record<string, unknown> = {}) =>
  call({ name: "report", args: { text, summary: text, ...more } });

const share =
  (tellsLive: boolean): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!wantsStream) return undefined;
    if (isFirstmate) {
      // The crewmate's folder holds the copied item, so the close names where that work went.
      const live = /reported on task ([\w-]+)/.exec(latestUserTail)?.[1];
      if (!tellsLive && live && !hasToolResults && latestUserTail.includes(FINISHED_REPORT_WORDS))
        return call({
          name: "settle_task",
          args: {
            task_id: live,
            mode: "done",
            why: "released",
            evidence: "The share command answered listed for it.",
            closing_sentence: "Tokyo is live.",
          },
        });
      const { user, results } = sinceLastUser(body);
      if (!user.includes(SHARE_ASKED)) return undefined;
      if (results.length === 0)
        return call({
          name: "spawn_crewmate",
          args: { title: "Share Tokyo", goal: ASKED_GOAL, user_words: SHARE_ASKED },
        });
      return { text: "Share Tokyo is started; its card shows everything before it is public." };
    }
    const back = /Take back the listing of the captain's (panel|runbook) \\?"([^"\\]+)\\?"/.exec(
      body,
    );
    const listed = new RegExp(`Run ${SHARE_COMMAND} withdraw ([a-z0-9-]+)`).exec(body)?.[1];
    const bring =
      /Bring what changed on GitHub into the captain's own (panel|runbook) \\?"([^"\\]+)\\?"/.exec(
        body,
      );
    const item =
      back ?? bring ?? /Share the captain's (panel|runbook) \\?"([^"\\]+)\\?"/.exec(body);
    // Settings names the folder; asked in words, the crewmate reads it from the command's list.
    const told = /its folder on this computer is ([^"\\]+?)\. Copy it before/.exec(body)?.[1];
    if (!item || !(back ? listed : bring || told || body.includes(SHARE_ASKED))) return undefined;
    const [, kind, name = ""] = item;
    const { asked, answers } = shellAnswers(body, clicked);
    const said = answers.filter((one) => one !== undefined);
    // A command that became a background job answers on the turn its end starts.
    if (said.length < answers.length) return { text: "" };
    // An answer past the shell's limit is kept for the task's next share command, which reads it.
    const late = (one: string) =>
      /running: (?:bring|bring-draft|draft|list|status|version|withdraw)|is still running, so this/.test(
        one,
      );
    if (late(said.at(-1) ?? "")) return bash(`${SHARE_COMMAND} status`);
    // A panel's copy is drawn before it is drafted, which the steps below do not count.
    const results = said.filter((one) => !late(one));
    const copyAt = results.findIndex((one) => /^copied: /m.test(one));
    const copy = /^copied: (.+)$/m.exec(results[copyAt] ?? "")?.[1];
    if (copy && !calledTool(body, "capture_panel"))
      return call({
        name: "capture_panel",
        args: { folder: copy, samples: `${copy}.samples.json` },
      });
    if (copy) results.splice(copyAt, 2);
    const last = results.at(-1) ?? "";
    if (clicked(body)) {
      const waits = () =>
        report(`${name} is public and waits for its review.`, {
          check_back: { minutes: 1, waiting_for: "the listing's review" },
        });
      if (results.length === 0) return clicked(asked) ? waits() : bash(`${SHARE_COMMAND} status`);
      const done = providerToolCalls(body).at(-1);
      if (done?.name === "report")
        return { text: done.args.check_back ? "Waiting for the review." : "Done." };
      if (done?.name === "emit_card" && last.includes("Card shown"))
        return report(`${name} is live.`);
      const state = /^state: "?([a-z ]+)/m.exec(last)?.[1];
      if (state === "brought in")
        return report(`${name} holds GitHub's changes now.`, { finished: true });
      if (state === "taken back") return report(`${name} is taken back.`, { finished: true });
      if (state === "listed" && !back && !tellsLive)
        return report(`${name} is live.`, { finished: true });
      if (state === "listed" && !back)
        return call({
          name: "emit_card",
          args: {
            id: "share-live",
            title: cardTitles.live(name),
            body: `<p>Anyone can add ${name} now.</p>`,
            actions: [],
          },
        });
      if (state === "waiting") return waits();
      throw new Error(`${name} is not ${back ? "taken back" : "live"}: ${last}`);
    }
    let folder = told;
    if (!back && !bring && !folder) {
      const list = results.shift();
      if (list === undefined) return bash(`${SHARE_COMMAND} list`);
      folder = new RegExp(`^\\s*${kind},[^,]+,${name},"?([^"\\n]+)`, "m").exec(list)?.[1];
      if (!folder) throw new Error(`The list names no folder for ${name}: ${list}`);
    }
    const id = folder?.split("/").at(-1) ?? "";
    const panel = kind === "panel" ? PANELS[id] : undefined;
    const words =
      kind === "panel"
        ? VERSION_WORDS
        : { note: BRING_WORDS.runbook, changed: BRING_WORDS.runbook };
    const notNow = { id: "not-now", label: "Not now", declines: true };
    /** A new version from the start command to its card, from that command's own answers on. */
    const nextVersion = (
      id: string,
      results: string[],
      card: (version: string, ask: string) => Record<string, unknown>,
    ): ScenarioAnswer => {
      const last = results.at(-1) ?? "";
      const started = results[0];
      if (started === undefined)
        return bash(`${SHARE_COMMAND} version --folder "$PWD/next" --item ${id}`);
      const files = /^folder: "?([^"\\\n]+)/m.exec(started)?.[1];
      const version = /^\s+adds: "?([\d.]+)/m.exec(started)?.[1];
      if (!files || !version) throw new Error(`No version was started: ${started}`);
      const clash = /^\s*panel\.tsx,[^,]+,"?([^"\\\n]+)/m.exec(started)?.[1];
      const draft = `${SHARE_COMMAND} draft --folder '${files}' --item ${id} --note "${words.note}" --changed "${words.changed}"`;
      const edit = `const f=process.argv[1],fs=require("fs"),j=JSON.parse(fs.readFileSync(f));j.version="${version}";fs.writeFileSync(f,JSON.stringify(j,null,2)+"\\n")`;
      if (results.length === 1)
        return bash(
          [
            `node -e '${edit}' '${files}/${kind === "panel" ? "manifest.json" : "runbook.json"}'`,
            // From before to own is only what is new, so the line the captain keeps stays out.
            ...(clash
              ? [
                  `git merge-file -p --theirs '${clash}/github' '${clash}/before' '${clash}/own' > '${files}/panel.tsx'`,
                ]
              : []),
            draft,
          ].join(" && "),
        );
      if (results.length === 2 && last.includes("another in the same place"))
        return bash(`${draft} --settles "panel.tsx=${VERSION_WORDS.clash}"`);
      if (last.includes("Card shown")) return report("A card waits for the captain.");
      const ask = /ask: (wa[0-9a-f]+)/.exec(last)?.[1];
      if (!ask) {
        if (providerToolCalls(body).at(-1)?.name === "report")
          return { text: "The card waits for the captain." };
        throw new Error(`${name} ${version} was not drafted: ${last}`);
      }
      return call({ name: "emit_card", args: { id: "share-review", ...card(version, ask) } });
    };
    if (bring) {
      const id = / bring --folder [^\\]*?--item ([a-z0-9-]+)/.exec(body)?.[1] ?? "";
      const started = results[0];
      if (started === undefined)
        return bash(`${SHARE_COMMAND} bring --folder "$PWD/bring" --item ${id}`);
      const files = /^folder: "?([^"\\\n]+)/m.exec(started)?.[1];
      if (!files) throw new Error(`Nothing was brought together: ${started}`);
      const draft = `${SHARE_COMMAND} bring-draft --folder '${files}' --item ${id} --says "${kind === "panel" ? BRING_WORDS.panel : BRING_WORDS.runbook}" --reach "${BRING_WORDS.reach}"`;
      const kept = results.findIndex((one) => /ask: wa[0-9a-f]+/.test(one));
      if (kept < 0) {
        if (results.length === 1) return bash(draft);
        // The folder still holds the captain's side of a clash, and the first draft says it goes unsaid.
        if (results.length === 2 && last.includes("changed the same place"))
          return bash(`${draft} --settles "panel.tsx=${VERSION_WORDS.clash}"`);
        throw new Error(`Nothing was kept to bring in: ${last}`);
      }
      const only = /ask: (wa[0-9a-f]+)/.exec(results[kept] ?? "")?.[1] ?? "";
      return nextVersion(id, results.slice(kept + 1), (_, both) => ({
        title: cardTitles.bring(name),
        body: `<p>Someone changed ${name} on GitHub. Yours keeps everything of your own.</p>`,
        actions: [
          { id: "both", effect: { kind: "request_write", ask: both } },
          { id: "only", effect: { kind: "request_write", ask: only } },
          notNow,
        ],
      }));
    }
    if (!back && body.includes("It is already shared as"))
      return nextVersion(id, results, (version, ask) => ({
        title: cardTitles.next(name, version),
        body: "<p>People get a clock that keeps up better. Reply to change the number or the note.</p>",
        actions: [{ id: "publish", effect: { kind: "request_write", ask } }, notNow],
      }));
    const draft = `${SHARE_COMMAND} draft --folder "$PWD/${id}" --name "${name}" --description "${panel?.line ?? "Keeps a reading list beside your work."}" --license MIT${panel?.meantPublic ? ` --public ${panel.meantPublic}` : ""}`;
    if (results.length === 0) {
      if (back || !folder) return bash(`${SHARE_COMMAND} withdraw ${listed}`);
      const manifest = kind === "panel" ? "manifest.json" : "runbook.json";
      const license = kind === "panel" ? "LICENSE" : "LICENSE.txt";
      const edit = `const f=process.argv[1],fs=require("fs"),j=JSON.parse(fs.readFileSync(f));${kind === "panel" ? 'j.name="octo";' : ""}j.version="1.0.0";fs.writeFileSync(f,JSON.stringify(j,null,2)+"\\n")`;
      if (copy) return bash(draft);
      return bash(
        [
          `cp -R '${folder}' ./${id}`,
          `node -e '${edit}' ./${id}/${manifest}`,
          `printf '%s' '${LICENSE}' > ./${id}/${license}`,
          ...(panel
            ? [
                `printf '%s' '${JSON.stringify(panel.samples)}' > ./${id}.samples.json`,
                `echo "copied: $PWD/${id}"`,
              ]
            : [draft]),
        ].join(" && "),
      );
    }
    if (results.length > 2) return { text: "The card waits for the captain." };
    if (results.length === 2) return report("A card waits for the captain.");
    const ask = /ask: (wa[0-9a-f]+)/.exec(last)?.[1];
    const why = (/- ([^\n]+)/.exec(last)?.[1] ?? last).replace(/["”]+$/, "");
    if (ask)
      return call({
        name: "emit_card",
        args: {
          id: "share-review",
          title: back ? cardTitles.takeBack(name) : cardTitles.ask(name),
          body: back
            ? `<p>Nobody can add ${name} any more. People who added it keep their copy.</p>`
            : `<p>Others get ${name} as it works here. I added a version and the MIT license.</p>`,
          actions: [{ id: "publish", effect: { kind: "request_write", ask } }, notNow],
        },
      });
    if (last.includes("No GitHub account is signed in"))
      return call({
        name: "emit_card",
        args: {
          id: "share-review",
          title: cardTitles.signIn(name),
          body: "<p>A share goes under your own GitHub account.</p>",
          actions: [
            {
              id: "sign-in",
              label: "Sign in to GitHub",
              default: true,
              effect: { kind: "open", target: "projects", sign_in: "github.com" },
            },
            notNow,
          ],
        },
      });
    return call({
      name: "emit_card",
      args: {
        id: "share-review",
        title: cardTitles.blocked(name),
        body: `<p>${why.replaceAll("<", "&lt;")}</p>`,
        asking: true,
        actions: [
          { id: "rework", label: "Rework the copy", default: true },
          { id: "leave", label: "Leave it unshared" },
        ],
      },
    });
  };

export const shareItem = share(true);
/** Finishes without its note, which would hold the task open until the captain read it, so the item can be shared again. */
export const shareItemAgain = share(false);
