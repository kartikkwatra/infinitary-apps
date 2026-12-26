import {
  RecognizerClient,
  RecognizerError,
  type RecognizerPlace,
  type RecognizerResponse,
  recognizerPlaceFor,
  type SpeechAbilityRequest,
  type SpeechAbilityResponse,
  type StartRecognizer,
} from "@shared/voiceRecognizer";
import { utilityProcess } from "electron";
import { hostEnv } from "../../core/hostEnv";
import { stopsWithoutWaiting } from "../host/stopWithoutWaiting";
import { hasGraphicsCard } from "./graphicsCard";

/** The slice of a forked utility process the voice helper uses. */
export type VoiceHelperProcess = {
  postMessage: (message: unknown) => void;
  on: (
    event: "message",
    listener: (message: RecognizerResponse | SpeechAbilityResponse) => void,
  ) => void;
  once: (event: "exit", listener: (code: number) => void) => void;
  kill: () => boolean;
};

export type VoiceHelperOptions = {
  /** The built helper entry (out/main/voiceHelper.js, from ./voiceHelperEntry.ts). */
  entryPath: string;
  /** Where the downloaded model lives (userData/models). */
  modelsDir: string;
  /** Electron's `utilityProcess.fork` in the app; a stand-in in tests. */
  fork?: (entryPath: string, args: string[], env: NodeJS.ProcessEnv) => VoiceHelperProcess;
  /**
   * What the helper starts with to run on another card than the one its
   * speech library chose, or null where there is none (`otherCardEnv`,
   * ./graphicsCard.ts); asked once, when a card first cannot hold the model.
   */
  otherCard?: () => NodeJS.ProcessEnv | null;
};

const forkUtility = (
  entryPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): VoiceHelperProcess =>
  stopsWithoutWaiting(
    utilityProcess.fork(entryPath, args, {
      serviceName: "Infinitary Voice",
      stdio: "inherit",
      env,
    }),
  );

/**
 * Starts the voice helper process: Whisper in a process of its own, so the
 * model's graphics work and memory stay out of the window and out of the
 * process that draws every window frame. Recordings reach it in messages,
 * in memory only (D-13).
 */
export function voiceHelperStarter(
  options: VoiceHelperOptions,
  extraEnv: NodeJS.ProcessEnv = {},
): StartRecognizer {
  const fork = options.fork ?? forkUtility;
  return (events) => {
    const child = fork(options.entryPath, [options.modelsDir], hostEnv(extraEnv));
    let exited = false;
    child.on("message", (message) => {
      if (message.type !== "ability") events.message(message);
    });
    child.once("exit", () => {
      exited = true;
      events.failed(new Error("The voice helper stopped working."));
    });
    return {
      post: (request) => {
        if (exited) throw new Error("The voice helper stopped working.");
        child.postMessage(request);
      },
      stop: () => {
        if (!exited) child.kill();
      },
    };
  };
}

/**
 * The voice helper as the main process holds it: started on the first
 * recording, ended after three idle minutes, started again on the next.
 * When the card the speech library chose cannot hold the model and the
 * computer has another, the helper starts again on that one, the request
 * runs there, and every later one stays there for this run
 * (docs/architecture.md section 8, "A graphics card too small for the
 * model").
 */
export class VoiceHelper {
  private client: RecognizerClient;
  private onOtherCard = false;

  constructor(private readonly options: VoiceHelperOptions) {
    this.client = new RecognizerClient(voiceHelperStarter(options));
  }

  /** Loads the model and primes the graphics card once per helper. */
  warmUp(): Promise<void> {
    return this.run((client) => client.warmUp());
  }

  /** Transcribes 16 kHz mono PCM to text. */
  transcribe(audio: Float32Array): Promise<string> {
    return this.run((client) => client.transcribe(audio));
  }

  /** Ends the helper now; anything pending fails. */
  release(): void {
    this.client.release();
  }

  private async run<T>(call: (client: RecognizerClient) => Promise<T>): Promise<T> {
    const client = this.client;
    try {
      return await call(client);
    } catch (error) {
      // Another request moved the helper while this one waited on the old
      // card, whose stop failed it: it runs on the new one.
      if (client !== this.client) return this.run(call);
      const failure = error instanceof RecognizerError ? error.failure : null;
      if (failure !== "graphics-memory" || this.onOtherCard) throw error;
      const env = this.options.otherCard?.() ?? null;
      if (!env) throw error;
      // Moving once is the bound: the other card is the last there is.
      this.onOtherCard = true;
      this.client = new RecognizerClient(voiceHelperStarter(this.options, env));
      client.release(new Error("The voice helper moved to another graphics card."));
      return this.run(call);
    }
  }
}

export function createVoiceHelper(options: VoiceHelperOptions): VoiceHelper {
  return new VoiceHelper(options);
}

/** How long the helper has to say what its library can do before the window's recognizer stands in. */
export const SPEECH_ABILITY_TIMEOUT_MS = 10_000;

/**
 * Asks the voice helper what its speech library can do on this computer
 * (`SpeechAbilityRequest`): a helper started for this one question and ended
 * once it answers, which loads the library and opens no graphics device.
 * Resolves the providers the library lists, or null where it has no build
 * here, the helper stopped, or it did not answer in time.
 */
export function askSpeechAbility(
  options: VoiceHelperOptions,
  timeoutMs = SPEECH_ABILITY_TIMEOUT_MS,
): Promise<string[] | null> {
  const fork = options.fork ?? forkUtility;
  return new Promise((resolve) => {
    let child: VoiceHelperProcess | null = null;
    let settled = false;
    const settle = (providers: string[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child?.kill();
      resolve(providers);
    };
    const timer = setTimeout(() => settle(null), timeoutMs);
    try {
      child = fork(options.entryPath, [options.modelsDir], hostEnv());
    } catch {
      settle(null);
      return;
    }
    const question: SpeechAbilityRequest = { id: 0, type: "ability" };
    child.on("message", (message) => {
      if (message.type === "ability" && message.id === question.id) settle(message.providers);
    });
    child.once("exit", () => settle(null));
    child.postMessage(question);
  });
}

/**
 * Where this computer transcribes (docs/architecture.md section 8, "Where
 * speech runs"), from what it can do rather than which system it is
 * (`recognizerPlaceFor`): settled once per run, on the first ask. A computer
 * with no graphics card settles it without starting anything; otherwise the
 * voice helper says what its library lists.
 */
export function speechPlace(options: VoiceHelperOptions): () => Promise<RecognizerPlace> {
  let place: Promise<RecognizerPlace> | null = null;
  return () => {
    place ??= (async () => {
      const graphicsCard = hasGraphicsCard();
      const providers = graphicsCard ? await askSpeechAbility(options) : null;
      return recognizerPlaceFor({ providers, graphicsCard });
    })();
    return place;
  };
}
