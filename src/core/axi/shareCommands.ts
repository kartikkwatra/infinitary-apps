import { SHARE_COMMAND } from "@shared/listingShare";
import { encode } from "@toon-format/toon";
import { AxiError } from "axi-sdk-js";
import type { ShareAnswer } from "../listings/shareCommand";
import type { AxiArguments, TaskAxiCli } from "./cli";
import { renderReply } from "./keptReply";
import type { ChannelReply } from "./protocol";

/**
 * `infinitary-share-axi`, the share command (docs/listing-share.md, "The
 * command"): a crewmate checks a panel or runbook of the captain's, keeps a
 * draft for their click and follows it after. It never publishes anything
 * itself.
 */

export type ShareOpInput = {
  "share.list": Record<string, never>;
  "share.check": { folder: string; meantPublic: string[] };
  "share.version": { folder: string; item?: string };
  "share.draft": {
    folder: string;
    name?: string;
    description?: string;
    license?: string;
    repository?: string;
    meantPublic: string[];
    item?: string;
    sharesKept?: string[];
    note?: string;
    changed?: string[];
    settles?: { path: string; words: string }[];
  };
  "share.bring": { folder: string; item?: string };
  "share.bring-draft": {
    folder: string;
    item?: string;
    says: string[];
    reach: string;
    settles: { path: string; words: string }[];
  };
  "share.withdraw": { id: string };
  "share.status": { id?: string };
  "share.finish": Record<string, never>;
};
export type ShareOp = keyof ShareOpInput;

export type ShareReply = ChannelReply<ShareAnswer>;

export type ShareConnection = {
  call: <Op extends ShareOp>(
    command: string,
    op: Op,
    input: ShareOpInput[Op],
  ) => Promise<ShareReply>;
};

// i18n-exempt: the share command's answers are read by a crewmate, in English
const DESCRIPTION =
  "Share a panel or runbook of the captain's for others to add: check it, keep a draft for their click, and follow it until it is live. Nothing leaves the computer before that click.";

// i18n-exempt: the crewmate command's usage and refusals
const DRAFT_USAGE =
  'draft --folder <full path> [--name "<name>"] [--description "<one line>"] [--license <SPDX id>] [--note "<for people>"] [--changed "<sentence>"] [--settles "<path>=<words>"] [--repository <name>] [--public <word>] [--item <id>] [--share-kept <change>]';

// i18n-exempt: the crewmate command's usage and refusals
const BRING_USAGE =
  'bring-draft --folder <full path> --says "<sentence>" --reach "<sentence>" [--settles "<path>=<words>"] [--item <id>]';

// i18n-exempt: the share command's answers are read by a crewmate, in English
const HELP = [
  `Run \`${SHARE_COMMAND} list\` for the captain's own panels and runbooks, with their folders`,
  `Run \`${SHARE_COMMAND} check --folder <full path>\` for what blocks sharing it`,
  `Run \`${SHARE_COMMAND} version --folder <new folder> [--item <id>]\` for the files a new version of a shared one starts from`,
  `Run \`${SHARE_COMMAND} ${DRAFT_USAGE}\` to keep the share for the captain's click`,
  `Run \`${SHARE_COMMAND} bring --folder <new folder> [--item <id>]\` for the captain's own copy with what changed on GitHub since the last share`,
  `Run \`${SHARE_COMMAND} ${BRING_USAGE}\` to keep that for the captain's click, which writes it over their own copy`,
  `Run \`${SHARE_COMMAND} status [--id <id>]\` for where it stands and what the registry said`,
  `Run \`${SHARE_COMMAND} finish\` when a share stopped partway after the click`,
  `Run \`${SHARE_COMMAND} withdraw <id>\` to keep taking a listing back for the captain's click`,
  "Read the share-item skill for the steps and the card",
];

/** The bare command asks the app nothing, so status reads a kept answer. */
// i18n-exempt: a command line
const TOOL = { name: SHARE_COMMAND, reader: "status", runs: `${SHARE_COMMAND} status` };

function output(command: string, reply: ShareReply): string {
  return renderReply(TOOL, command, reply, HELP);
}

function required(args: AxiArguments, flag: string, what: string): string {
  const value = args.flags[flag];
  if (typeof value !== "string" || !value.trim())
    throw new AxiError(`Give ${what} with ${flag}.`, "VALIDATION_ERROR", HELP);
  return value.trim();
}

function optional(args: AxiArguments, flag: string): string | undefined {
  const value = args.flags[flag];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Each of these flags that was given, on one line, by its name without the dashes. */
function given<Name extends string>(args: AxiArguments, ...names: Name[]) {
  const said = names.map((name) => [name, optional(args, `--${name}`)?.replace(/\s+/g, " ")]);
  return Object.fromEntries(said.filter(([, value]) => value)) as Partial<Record<Name, string>>;
}

function values(args: AxiArguments, flag: string): string[] {
  const words = args.flags[flag];
  return Array.isArray(words) ? words.map((one) => one.trim()).filter(Boolean) : [];
}

const meantPublic = (args: AxiArguments) => values(args, "--public");

function settleOf(said: string): { path: string; words: string } {
  const at = said.indexOf("=");
  const [path, words] = [said.slice(0, at).trim(), said.slice(at + 1).trim()];
  if (at > 0 && path && words) return { path, words };
  throw new AxiError(
    // i18n-exempt: the crewmate command's usage and refusals
    'Write --settles as "<path>=<what each side did, and what your files do now>".',
    "VALIDATION_ERROR",
    HELP,
  );
}

export function shareAxi(
  version: string,
  connect: () => Promise<ShareConnection>,
): TaskAxiCli<ShareConnection> {
  // i18n-exempt: the share command's answers are read by a crewmate, in English
  return {
    name: SHARE_COMMAND,
    description: DESCRIPTION,
    version,
    connect,
    bare: "what this command is for and how to use it",
    home: async () =>
      `${encode({ command: SHARE_COMMAND, purpose: DESCRIPTION })}\n${encode({ help: HELP })}\n`,
    commands: {
      list: {
        usage: "list",
        description:
          "The panels and runbooks in the captain's own workspace: kind, id, name, folder.",
        run: async (_args, connection) =>
          output("list", await connection.call("list", "share.list", {})),
      },
      check: {
        usage: "check --folder <full path> [--public <word>]",
        description:
          "Everything that blocks sharing the folder, each with its file and what to do: what the registry refuses, a panel's picture that is missing, keys, and personal details the app knows. A word the captain means to be public passes once named with --public, which may repeat; a key never does.",
        flags: { "--folder": "value", "--public": "values" },
        run: async (args, connection) =>
          output(
            "check",
            await connection.call("check", "share.check", {
              folder: required(args, "--folder", "the panel's or runbook's folder"),
              meantPublic: meantPublic(args),
            }),
          ),
      },
      version: {
        usage: "version --folder <new folder> [--item <id>]",
        description:
          "Write the files a new version starts from into a new folder of yours: GitHub's copy as it is now, with only what changed in the captain's own since the last share. It answers what changed on each side, what they keep to themselves, where both sides changed one place, the next version numbers, and the made-up samples its pictures were drawn from.",
        flags: { "--folder": "value", "--item": "value" },
        run: async (args, connection) => {
          const item = optional(args, "--item");
          // i18n-exempt: the crewmate command's usage and refusals
          return output(
            "version",
            await connection.call("version", "share.version", {
              folder: required(args, "--folder", "a new folder of your own"),
              ...(item ? { item } : {}),
            }),
          );
        },
      },
      draft: {
        usage: DRAFT_USAGE,
        description:
          "Check the folder, copy its files as they will be public, write the listing and keep both for the captain's click. It answers the ask your card sends, and what the card shows under your words. --item names the captain's own item your folder is a copy of, when its name is another. A change the captain kept to themself stops the draft, which names it and the lines it found, and --share-kept with that name lets that one change out, only on their own words. A first share needs --name, --description and --license; a new version keeps the listing's own, and needs --note, one or two sentences for the people who added it, and --changed, one plain sentence per change, which may repeat. A version that loses anything GitHub gained, or anything the captain changed in their own, since the last share is refused until --settles names that file and says what each side did and what the version does.",
        flags: {
          "--folder": "value",
          "--name": "value",
          "--description": "value",
          "--license": "value",
          "--repository": "value",
          "--public": "values",
          "--item": "value",
          "--share-kept": "values",
          "--note": "value",
          "--changed": "values",
          "--settles": "values",
        },
        run: async (args, connection) => {
          const repository = optional(args, "--repository");
          const item = optional(args, "--item");
          const kept = args.flags["--share-kept"];
          const changed = values(args, "--changed");
          const settles = values(args, "--settles").map(settleOf);
          // i18n-exempt: the crewmate command's usage and refusals
          return output(
            "draft",
            await connection.call("draft", "share.draft", {
              folder: required(args, "--folder", "the panel's or runbook's folder"),
              ...given(args, "name", "description", "license", "note"),
              ...(changed.length > 0 ? { changed } : {}),
              ...(settles.length > 0 ? { settles } : {}),
              ...(repository ? { repository } : {}),
              ...(item ? { item } : {}),
              ...(Array.isArray(kept) ? { sharesKept: kept } : {}),
              meantPublic: meantPublic(args),
            }),
          );
        },
      },
      bring: {
        usage: "bring --folder <new folder> [--item <id>]",
        description:
          "Write the captain's own copy, as it is now with what changed on GitHub since the last share, into a new folder of yours, and beside it every changed file as it was, as GitHub has it and as the captain has it. It answers the commit messages, what the captain has not shared yet, what they keep to themself and where both sides changed one place. The captain's own copy stays as it is.",
        flags: { "--folder": "value", "--item": "value" },
        run: async (args, connection) => {
          const item = optional(args, "--item");
          // i18n-exempt: the crewmate command's usage and refusals
          return output(
            "bring",
            await connection.call("bring", "share.bring", {
              folder: required(args, "--folder", "a new folder of your own"),
              ...(item ? { item } : {}),
            }),
          );
        },
      },
      "bring-draft": {
        usage: BRING_USAGE,
        description:
          "Hold the folder to both sides and keep it for the captain's click, which writes it over their own copy and publishes nothing. --says is one plain sentence on what a change does, and may repeat; --reach says whether it reads or changes more than before. Both come from the files, never from a commit message alone. A file that leaves out or alters what GitHub changed or what the captain has is refused until --settles names it and says what each side did and what the file holds now. It answers what the files ask for beyond before, and the ask your card sends.",
        flags: {
          "--folder": "value",
          "--item": "value",
          "--says": "values",
          "--reach": "value",
          "--settles": "values",
        },
        run: async (args, connection) => {
          const item = optional(args, "--item");
          // i18n-exempt: the crewmate command's usage and refusals
          return output(
            "bring-draft",
            await connection.call("bring-draft", "share.bring-draft", {
              folder: required(args, "--folder", "the folder `bring` wrote"),
              ...(item ? { item } : {}),
              says: values(args, "--says"),
              reach: given(args, "reach").reach ?? "",
              settles: values(args, "--settles").map(settleOf),
            }),
          );
        },
      },
      withdraw: {
        usage: "withdraw <id>",
        description:
          "Keep taking the captain's own listing back for their click. Copies people already added stay with them.",
        run: async (args, connection) => {
          const [id] = args.positional;
          if (!id) throw new AxiError("Name the listing by its id.", "VALIDATION_ERROR", HELP);
          return output("withdraw", await connection.call("withdraw", "share.withdraw", { id }));
        },
      },
      status: {
        usage: "status [--id <id>]",
        description:
          "Where this task's share, or a named listing of the captain's, stands: waiting for the click, stopped partway, waiting for the registry's review, listed or closed, with what the registry wrote.",
        flags: { "--id": "value" },
        run: async (args, connection) => {
          const id = optional(args, "--id");
          return output(
            "status",
            await connection.call("status", "share.status", id ? { id } : {}),
          );
        },
      },
      finish: {
        usage: "finish",
        description:
          "Go on with a share that stopped partway after the captain's click, from where it stopped, making nothing twice.",
        run: async (_args, connection) =>
          output("finish", await connection.call("finish", "share.finish", {})),
      },
    },
  };
}
