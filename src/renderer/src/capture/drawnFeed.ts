import { loudness } from "../voice/callLevels";
import type { StartFeed } from "./captureFeed";

/**
 * One open device's pictures or sound on their way to a card, where the
 * browser reads no frames off a track (WebKit has no
 * MediaStreamTrackProcessor): a picture is taken off a video nobody sees and
 * sound out of an audio worklet. The rules are `startFeed`'s own: the next
 * picture is read only once the card took the last one, and sound waits in
 * the port, up to a second of it.
 */

const SOUND_WAITING_MAX_S = 1;
/** How many samples go to the card at once: about 20 ms. */
const SOUND_PIECE = 1024;

/** The worklet's own code, which runs on the audio thread and so comes as a file of its own. */
const LISTENER = `registerProcessor("listener", class extends AudioWorkletProcessor {
  constructor() { super(); this.kept = []; this.filled = 0; }
  process([input]) {
    if (!input.length) return true;
    if (this.kept.length !== input.length) { this.kept = input.map(() => new Float32Array(${SOUND_PIECE})); this.filled = 0; }
    input.forEach((samples, channel) => this.kept[channel].set(samples, this.filled));
    this.filled += input[0].length;
    if (this.filled < ${SOUND_PIECE}) return true;
    const samples = new Float32Array(${SOUND_PIECE} * input.length);
    this.kept.forEach((one, channel) => samples.set(one, channel * ${SOUND_PIECE}));
    this.filled = 0;
    this.port.postMessage({ samples, channels: input.length, at: currentTime }, [samples.buffer]);
    return true;
  }
});`;

type Heard = { samples: Float32Array<ArrayBuffer>; channels: number; at: number };

const pictures = (track: MediaStreamTrack, send: Parameters<StartFeed>[2]) => {
  let stopped = false;
  let took: (() => void) | null = null;
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  const next = () => {
    if (!stopped) video.requestVideoFrameCallback((_now, { mediaTime }) => void draw(mediaTime));
  };
  const draw = async (seconds: number) => {
    const picture = await createImageBitmap(video).catch(() => null);
    if (picture && stopped) picture.close();
    else if (picture) {
      const drawn = new Promise<void>((resolve) => {
        took = resolve;
      });
      send({ type: "picture", picture, at: Math.round(seconds * 1_000_000) }, [picture]);
      await drawn;
    }
    next();
  };
  next();
  void video.play().catch(() => {});
  return {
    taken: () => {
      took?.();
      took = null;
    },
    stop: () => {
      stopped = true;
      took?.();
      took = null;
      video.srcObject = null;
    },
  };
};

const sounds = (
  track: MediaStreamTrack,
  send: Parameters<StartFeed>[2],
  heard: (level: number) => void,
) => {
  let stopped = false;
  let waiting = 0;
  const context = new AudioContext();
  const listen = async () => {
    const module = URL.createObjectURL(new Blob([LISTENER], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(module);
    } finally {
      URL.revokeObjectURL(module);
    }
    if (stopped) return;
    const listener = new AudioWorkletNode(context, "listener");
    listener.port.onmessage = ({ data }: MessageEvent<Heard>) => {
      if (stopped) return;
      heard(loudness(data.samples.subarray(0, SOUND_PIECE)));
      if ((waiting * SOUND_PIECE) / context.sampleRate >= SOUND_WAITING_MAX_S) return;
      waiting += 1;
      send(
        {
          type: "sound",
          samples: data.samples,
          channels: data.channels,
          rate: context.sampleRate,
          at: Math.round(data.at * 1_000_000),
        },
        [data.samples.buffer],
      );
    };
    context.createMediaStreamSource(new MediaStream([track])).connect(listener);
    // WebKit runs a node only on the way to the speaker; this one writes nothing there.
    listener.connect(context.destination);
    await context.resume();
  };
  void listen().catch(() => {});
  return {
    taken: () => {
      waiting = Math.max(0, waiting - 1);
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      void context.close().catch(() => {});
    },
  };
};

export const startDrawnFeed: StartFeed = (kind, track, send, heard) =>
  kind === "camera" ? pictures(track, send) : sounds(track, send, heard);
