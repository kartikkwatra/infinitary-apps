import fs, { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import {
  type RecognizerLogLine,
  type RecognizerRequest,
  type RecognizerResponse,
  WHISPER_MODEL_ID,
} from "@shared/voiceRecognizer";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

const createSession = vi.fn(async (_weights: string) => ({}));

// ONNX Runtime ships no native build for an Intel Mac, and Linux arm64's lists no graphics provider.
// transformers.js loads the package with Node's own loader, which vitest's mock does not reach, so
// its stand-in goes in Node's module cache, where the helper finds it too.
const nativeRequire = createRequire(import.meta.url);
const onnxRuntime = nativeRequire.resolve("onnxruntime-node");
nativeRequire.cache[onnxRuntime] = {
  id: onnxRuntime,
  filename: onnxRuntime,
  loaded: true,
  exports: {
    InferenceSession: { create: createSession },
    Tensor: class {},
    env: {},
    listSupportedBackends: () => [{ name: "webgpu", bundled: true }],
  },
} as unknown as NodeJS.Module;

/** A models folder laid out as the download leaves it, with a few bytes for each weights file. */
function modelsFolder(): string {
  const models = scratchDir("infinitary-voice-helper-entry-");
  const model = join(models, WHISPER_MODEL_ID);
  mkdirSync(join(model, "onnx"), { recursive: true });
  const files = {
    "config.json": { model_type: "whisper" },
    "generation_config.json": {},
    "preprocessor_config.json": {
      feature_extractor_type: "WhisperFeatureExtractor",
      feature_size: 128,
      n_fft: 400,
      sampling_rate: 16_000,
    },
    "tokenizer.json": {
      added_tokens: [],
      normalizer: null,
      pre_tokenizer: null,
      post_processor: null,
      decoder: null,
      model: { type: "BPE", vocab: {}, merges: [] },
    },
    "tokenizer_config.json": { tokenizer_class: "WhisperTokenizer" },
    "onnx/encoder_model_fp16.onnx": "encoder weights",
    "onnx/decoder_model_merged_q4.onnx": "decoder weights",
  };
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(model, name), JSON.stringify(body));
  return models;
}

/** Starts the helper on `models` as the main process does, and answers its reply to `request`. */
async function startAndAsk(
  models: string,
  request: RecognizerRequest,
): Promise<RecognizerResponse> {
  let hear = (_: { data: RecognizerRequest }) => {};
  const answer = new Promise<RecognizerResponse>((resolve) => {
    Object.assign(process, {
      argv: [...process.argv, models],
      parentPort: {
        on: (_: "message", listener: typeof hear) => {
          hear = listener;
        },
        postMessage: (message: RecognizerResponse | RecognizerLogLine) => {
          if (message.type !== "log") resolve(message);
        },
      },
    });
  });
  await import("./voiceHelperEntry");
  hear({ data: request });
  return answer;
}

it("#2655: hands the speech library its weights by path and reads none of them into JavaScript memory", async () => {
  const models = modelsFolder();
  const opened = vi.spyOn(fs, "createReadStream");

  expect(await startAndAsk(models, { id: 1, type: "init" })).toEqual({ id: 1, type: "ready" });

  const onnx = join(models, WHISPER_MODEL_ID, "onnx");
  // The library opens both sessions at once, so either may come first.
  expect(createSession.mock.calls.map(([weights]) => weights).sort()).toEqual([
    join(onnx, "decoder_model_merged_q4.onnx"),
    join(onnx, "encoder_model_fp16.onnx"),
  ]);
  const read = opened.mock.calls.map(([path]) => basename(String(path)));
  expect(read).toContain("config.json");
  expect(read.filter((name) => name.endsWith(".onnx"))).toEqual([]);
});
