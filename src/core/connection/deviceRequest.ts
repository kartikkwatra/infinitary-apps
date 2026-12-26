import { ownChannel } from "@shared/codeNames";
import type { ClientFrame } from "@shared/connection";
import { asksWhileReading } from "@shared/contractFeatures";
import { HOME } from "@shared/deviceNames";
import type { DeviceRole } from "@shared/devices";
import { HOME_MOVE_START_HERE } from "@shared/homeMove";
import {
  CORE_INVOKE_CHANNELS,
  type CoreInvokeChannel,
  invokeContract,
  isWorkInvokeChannel,
  PERSON_HERE_CHANNELS,
} from "@shared/ipc";
import type { BrowserViewer } from "../browser/browserViews";
import type { CoreActor, CoreDispatch } from "../dispatcher";
import type { LoopbackEnds } from "../placed/loopbackCaller";
import { whileAnswering } from "./answerNote";
import { automationFor } from "./automationCompatibility";
import { boardText } from "./boardText";
import {
  carriesFileKinds,
  decisionsFor,
  legacyCardSnapshot,
  lookFor,
  pastCardFor,
  threadAnswerFor,
  withoutFileKinds,
} from "./cardCompatibility";
import type { Client } from "./connectionState";
import type { ConnectionOptions, PairedDevice } from "./connectionTypes";
import { grokPicturesFor } from "./grokPicturesCompatibility";
import { resultText } from "./heldAnswers";
import { liveVoiceCatalogFor } from "./liveVoiceCatalogCompatibility";
import { liveVoiceSourcesFor } from "./liveVoiceSourcesCompatibility";
import { liveVoiceTriedFor } from "./liveVoiceTriedCompatibility";
import type { FrameAbout } from "./outbox";
import { phoneNamed } from "./phoneNamed";
import { reposFor } from "./projectFileCompatibility";
import { draftsFor } from "./reviewModelDraftCompatibility";
import { secretConsumersFor } from "./secretConsumersCompatibility";
import { readRequest } from "./stagedText";
import { withoutUnreadActions } from "./taskAllow";
import { type TerminalStepReads, terminalStepFor } from "./terminalStepCompatibility";
import { webSearchServicesFor } from "./webSearchServicesCompatibility";

// i18n-exempt: an error for a program, never shown.
const CREW_AT_DOOR_UNREAD = "Infinitary could not tell which program asked, so nothing changed.";

const CORE_CHANNELS = new Set<string>(CORE_INVOKE_CHANNELS);

/** What answering a device's request reaches of the connection's run. */
export type RequestAnswerSeams = {
  dispatch: CoreDispatch;
  options: Pick<ConnectionOptions, "crewAtDoor">;
  homeVersion: string;
  /** Why changes wait while the first mate moves to another computer; null otherwise. */
  movingNow: () => string | null;
  windowAsked: { stray(channel: string, args: unknown, client: Client): boolean };
  doorEnds: Pick<WeakMap<object, LoopbackEnds>, "get">;
  askerOf: (
    device: PairedDevice,
    role: DeviceRole,
    channel: CoreInvokeChannel,
    changes: readonly string[] | undefined,
    version: string,
    phone: boolean,
  ) => CoreActor | null;
  terminalReadsOf: (client: Client) => TerminalStepReads;
  send: (client: Client, frame: string, about?: FrameAbout) => void;
  settleCatchUp: (client: Client) => void;
  /** Keeps an answer's bytes toward what a reload reads first. */
  weigh: (channel: string, args: unknown, wholeBytes: number) => void;
  viewerOf: (client: Client) => BrowserViewer;
  homeName: () => string | undefined;
};

/**
 * A device's request (docs/connection.md, "Requests"): read in this home's
 * own spelling, refused or forwarded to the core as the asker its role makes
 * it, and answered as that device reads the answer. The connection's run
 * holds what this reads and hands it over as `RequestAnswerSeams`.
 */
export async function answerRequest(
  client: Client,
  asked: Extract<ClientFrame, { t: "invoke" }>,
  seams: RequestAnswerSeams,
): Promise<void> {
  const {
    dispatch,
    options,
    homeVersion,
    movingNow,
    windowAsked,
    doorEnds,
    askerOf,
    terminalReadsOf,
    send,
    settleCatchUp,
    weigh,
    viewerOf,
    homeName,
  } = seams;
  // Read in this home's own spelling, whichever the device wrote, with each string sent ahead in place.
  const { frame, refused } = readRequest(client, asked, ownChannel, CORE_CHANNELS);
  type Outcome = { ok: true; value: unknown } | { ok: false; error: string };
  const reply = (outcome: Outcome) =>
    refused ? answer(outcome) : whileAnswering(frame.channel, () => answer(outcome));
  const answer = (outcome: Outcome) => {
    let text: string;
    let wholeBytes: number;
    try {
      // A view that names the answer it holds hears only that it stands (`held-answers`).
      ({ text, wholeBytes } = resultText(
        frame.id,
        outcome,
        frame.held,
        frame.channel === "inf:tasks:board" ? boardText : undefined,
      ));
    } catch {
      text = JSON.stringify({
        t: "result",
        id: frame.id,
        ok: false,
        error: `The answer to ${frame.channel} could not be sent.`,
      });
      wholeBytes = Buffer.byteLength(text);
    }
    if (outcome.ok) weigh(frame.channel, frame.args, wholeBytes);
    send(client, text, "result");
    if (client.catchUp?.answered(frame.channel, text)) settleCatchUp(client);
  };
  if (refused) return reply({ ok: false, error: refused });
  const channel = frame.channel as CoreInvokeChannel;
  const actor = client.role
    ? askerOf(client.device, client.role, channel, client.changes, client.speaks, client.phone)
    : null;
  if (!actor) {
    reply({
      ok: false,
      error: isWorkInvokeChannel(channel)
        ? `${channel} is asked only by a computer that runs work.`
        : `${channel} is answered only on ${HOME.the}.`,
    });
    return;
  }
  // The first mate is moving to another computer (docs/devices.md,
  // "Moving the first mate"): work asked now is never answered here, so
  // the computer asks it again of the new home, which answers it once;
  // a change from a view is refused, and reads still answer. Start my
  // first mate here again passes: it is how the captain ends a move whose
  // destination never answers.
  const moving = movingNow();
  if (moving) {
    if (actor.kind === "device") return;
    if (invokeContract[channel].effect === "change" && channel !== HOME_MOVE_START_HERE) {
      reply({ ok: false, error: moving });
      return;
    }
  }
  if (actor.kind === "device" && !client.takesWork) {
    reply({
      ok: false,
      error: `${channel} is work, and a computer on contract ${client.speaks} takes no work from a home on ${homeVersion} until it is updated.`,
    });
    return;
  }
  // The version rule (docs/contract.md): outside the window a device
  // reads, and changes nothing until it is updated, but a paired view
  // still says plain words to the first mate (`READ_ONLY_ASKS`).
  if (
    client.access === "read" &&
    invokeContract[channel].effect === "change" &&
    !(client.role === "view" && asksWhileReading(channel, frame.args))
  ) {
    reply({
      ok: false,
      error: `${channel} changes something, and a device on contract ${client.speaks} only reads from a home on ${homeVersion} until it is updated.`,
    });
    return;
  }
  // Only the person at this computer answers its yes: a program the crew
  // started that reached the local door is refused (docs/managed-policy.md,
  // "A yes on this computer").
  if (client.local && PERSON_HERE_CHANNELS.has(channel) && options.crewAtDoor) {
    const ends = doorEnds.get(client.ws);
    const crew = ends ? await options.crewAtDoor(ends) : CREW_AT_DOOR_UNREAD;
    if (crew) return reply({ ok: false, error: crew });
  }
  if (windowAsked.stray(channel, frame.args, client))
    return reply({ ok: true, value: { ok: true } });
  try {
    // A paired view is the captain at another Mac: the same actor the
    // desktop adapter stamps, with the contract's reach as the limit, so
    // the words it types are his own words (the captain's pick, FI3-709).
    // A computer that runs work asks as itself, by the pairing it proved.
    const answered = await dispatch(
      channel,
      frame.args,
      actor,
      client.role === "view" ? viewerOf(client) : undefined,
    );
    const looked = lookFor(
      channel,
      channel.startsWith("inf:cards")
        ? withoutUnreadActions(draftsFor(channel, answered, client.changes), client.actionReads)
        : automationFor(
            channel,
            reposFor(
              channel,
              grokPicturesFor(
                channel,
                webSearchServicesFor(
                  channel,
                  liveVoiceSourcesFor(
                    channel,
                    liveVoiceTriedFor(
                      channel,
                      liveVoiceCatalogFor(
                        channel,
                        secretConsumersFor(channel, answered, client.changes),
                        client.changes,
                      ),
                      client.changes,
                    ),
                    client.changes,
                  ),
                  client.changes,
                ),
                client.changes,
              ),
              client.changes,
            ),
            client.changes,
          ),
      client.unreadLook,
    );
    const value = decisionsFor(
      channel,
      pastCardFor(channel, looked, client.changes, client.cardReads.modelEffort),
      client.changes,
    );
    const read =
      channel === "inf:cards:list"
        ? legacyCardSnapshot(value, client.cardReads)
        : threadAnswerFor(channel, value, client.cardReads, client.sharedCards);
    const kinds = phoneNamed(
      client,
      channel,
      client.cardReads.fileKinds || !carriesFileKinds(channel) ? read : withoutFileKinds(read),
      homeName(),
    );
    reply({
      ok: true,
      value: client.role === "view" ? terminalStepFor(kinds, terminalReadsOf(client)) : kinds,
    });
  } catch (error) {
    reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}
