import { join } from "node:path";
import zlib from "node:zlib";
import { expect, it, vi } from "vitest";
import { codexStandInRuntime, startCodexStandIn } from "../../../tests/helpers/codexDialect";
import { customPicture } from "../../../tests/helpers/customPictures";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { catalogRefreshesSettled } from "./modelRuntime";

// #1800: synchronous compression blocks input. Small chunks wait on the busy thread
// too often for pictures, but the maximum wastes space on concurrent short requests.
it("sizes asynchronous zstd chunks to the Codex request between 16 KiB and 1 MiB", async () => {
  const service = await startCodexStandIn(() => ({ text: "Done.", stop: "complete" }));
  try {
    const store = join(scratchDir("codex-compression-"), "store");
    const provider = "fm-codex-standin";
    const id = "gpt-6.1-sol";
    const runtime = await codexStandInRuntime(service.url, store, provider, id);
    const model = runtime.getModel(provider, id);
    if (!model) throw new Error("The Codex stand-in has no model.");
    const text = "Describe the picture’s contrast.";
    const encodings: (string | null)[] = [];
    using blocking = vi.spyOn(zlib, "zstdCompressSync");
    using compress = vi.spyOn(zlib, "zstdCompress");
    for (const side of [32, 256, 1024]) {
      const data = customPicture(side, side);
      const reply = await runtime
        .streamSimple(
          { ...model, input: ["text", "image"] },
          {
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text },
                  { type: "image", mimeType: "image/png", data },
                ],
                timestamp: 0,
              },
            ],
          },
          {
            transport: "sse",
            fetch: (url, init) => {
              encodings.push(new Headers(init?.headers).get("content-encoding"));
              return fetch(url, init);
            },
          },
        )
        .result();
      expect(reply.stopReason).toBe("stop");
      const raw = service.requests.at(-1)?.raw;
      expect(raw?.includes(text)).toBe(true);
      expect(raw?.includes(data)).toBe(true);
    }
    expect(encodings).toEqual(["zstd", "zstd", "zstd"]);
    expect(blocking).not.toHaveBeenCalled();
    expect(compress.mock.calls.map(([, options]) => options.chunkSize)).toEqual([
      16 << 10,
      service.requests[1]?.raw.length,
      1 << 20,
    ]);
  } finally {
    await catalogRefreshesSettled();
    await service.close();
  }
});
