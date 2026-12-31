import { writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Api, ClientIdentity, Model } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { customChatText, sendCustomStream } from "../../../tests/helpers/customApiDialect";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { questionSessionSpec } from "../session/questionSession";
import { createCustomApiTransport } from "./customApiTransport";
import { classifyWithProvider } from "./decisionModels";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { createPiSessionFactory } from "./session";

/**
 * The ask (INF-23537): OpenRouter's app rankings count the usage people make
 * through Infinitary as Infinitary's, never as Pi's, on every path that
 * reaches OpenRouter, and no other provider receives anything different.
 * Each path runs on a real socket to a local stand-in, which keeps the
 * headers that arrived. Live voice's own row is in call/voiceSources.test.ts.
 *
 * Formal verification (bounded check): "A request to OpenRouter names exactly
 * one app: the person's own when their headers name one, Infinitary
 * otherwise, and never Pi."
 */

const INFINITARY = {
  "http-referer": "https://getinfinitary.com",
  "x-openrouter-title": "Infinitary",
  "x-openrouter-categories": "personal-agent",
};
/** Pi's own name, as its sessions pass it with every turn. */
const PI = {
  userAgent: "detailed",
  version: "1.10.0",
  attribution: { name: "pi", url: "https://pi.dev", categories: ["cli-agent"] },
} satisfies ClientIdentity;
/** Every header OpenRouter reads an app from, `x-title` being the title's older name. */
const APP_HEADERS = {
  "HTTP-Referer": "https://their-app.example",
  "X-OpenRouter-Title": "Their app",
  "X-Title": "Their app",
  "X-OpenRouter-Categories": "research",
  "X-OpenRouter-App-Visibility": "hidden",
};
/** Every choice of those headers a person could set, in the documented spelling and in small letters. */
const OWN_HEADERS = [(name: string) => name, (name: string) => name.toLowerCase()].flatMap(
  (spell) =>
    Array.from({ length: 2 ** 5 - 1 }, (_, index) =>
      Object.fromEntries(
        Object.entries(APP_HEADERS)
          .filter((_header, bit) => ((index + 1) >> bit) & 1)
          .map(([name, value]) => [spell(name), value]),
      ),
    ),
);

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  await catalogRefreshesSettled();
});

type Arrived = { path: string; headers: IncomingHttpHeaders; body: string };

async function standIn(): Promise<{ base: string; arrived: Arrived[] }> {
  const arrived: Arrived[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    // Pi's catalog reads and its read of which models a key may use run in the
    // background and use no tokens, so OpenRouter ranks nothing by them.
    if (request.method === "GET" && !path.endsWith("/v1/models")) {
      response.writeHead(503).end();
      return;
    }
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      arrived.push({ path, headers: request.headers, body });
      if (path.endsWith("/chat/completions"))
        return sendCustomStream(response, customChatText("Done.", { input: 50_000, output: 5 }));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, arrived };
}

async function runtimeWith(base: string, providers: Record<string, object>, keys: string[] = []) {
  const dir = scratchDir("infinitary-openrouter-app-");
  const authPath = join(dir, "auth.json");
  const signIns = keys.map((id) => [id, { type: "api_key", key: "sk-pasted-by-the-person" }]);
  writeFileSync(authPath, JSON.stringify(Object.fromEntries(signIns)), { mode: 0o600 });
  const modelsPath = join(dir, "models.json");
  writeFileSync(modelsPath, JSON.stringify({ providers }));
  const runtime = await createModelRuntime({ authPath, modelsPath, catalogBaseUrl: base });
  return { dir, runtime };
}

/** The headers that name an app to any provider, as they arrived. */
const named = ({ headers }: Pick<Arrived, "headers">) =>
  Object.fromEntries(
    Object.entries(headers).filter(([name]) =>
      /^(http-referer|x-title|x-openrouter-.*|x-billing-invoke-origin|x-opencode-client)$/.test(
        name,
      ),
    ),
  );

/** One turn as Pi's own sessions send it, straight through the runtime. */
const complete = (runtime: ModelRuntime, model: Model<Api>) =>
  runtime.completeSimple(
    model,
    { messages: [{ role: "user", content: "What kind?", timestamp: 0 }] },
    { identity: PI, maxRetries: 0 },
  );

async function ask(runtime: ModelRuntime, dir: string, provider: string, id: string) {
  const session = await createPiSessionFactory({ agentDir: join(dir, "agent") }).open(
    questionSessionSpec({
      homeDir: dir,
      binding: { backend: "pi", runtime },
      model: { provider, id },
      instruction: "Answer with one word.",
    }),
  );
  try {
    await session.prompt("What kind?");
  } finally {
    session.dispose();
  }
}

describe("a request to OpenRouter", () => {
  it("names Infinitary on a crewmate's turns and on the summary between them", async () => {
    const { base, arrived } = await standIn();
    const id = "moonshotai/kimi-k3";
    const { dir, runtime } = await runtimeWith(
      base,
      {
        openrouter: {
          baseUrl: `${base}/api/v1`,
          modelOverrides: { [id]: { contextWindow: 64_000, maxTokens: 4_000 } },
        },
      },
      ["openrouter"],
    );
    const session = await createPiSessionFactory({ agentDir: join(dir, "agent") }).open(
      codingSpec({
        binding: { backend: "pi", runtime },
        cwd: dir,
        model: { provider: "openrouter", id },
      }),
    );
    try {
      // Three long messages: the third finds the window nearly full, so Pi summarizes first.
      for (const part of ["first", "second", "third"])
        await session.prompt(
          `Read the ${part} part.\n${"The checks passed on the branch.\n".repeat(1_500)}`,
        );
    } finally {
      session.dispose();
      await session.closed();
    }
    // Pi sends a summary with no tools and every turn with them.
    const summaries = arrived.filter(({ body }) => !JSON.parse(body).tools?.length);
    expect(summaries.length).toBeGreaterThan(0);
    expect(arrived.length).toBeGreaterThan(summaries.length + 1);
    for (const request of arrived) {
      expect(named(request)).toEqual(INFINITARY);
      expect(request.headers["user-agent"]).toMatch(/^pi\//);
    }
  });

  it("names Infinitary on a decision, a picture and a model in Anthropic's format", async () => {
    const { base, arrived } = await standIn();
    const { runtime } = await runtimeWith(base, { openrouter: { baseUrl: `${base}/api/v1` } }, [
      "openrouter",
    ]);
    const messages = runtime
      .getModels("openrouter")
      .find((model) => model.api === "anthropic-messages");
    const picture = runtime.getModelsOfType("image", "openrouter")[0];
    if (!messages || !picture) throw new Error("Pi's catalog lost a kind of OpenRouter model");
    await classifyWithProvider(
      runtime,
      "openrouter",
      "typesafe/jev-1.13",
      {
        state: { request: "The footer is misaligned." },
        questions: {
          kind: {
            type: "choice",
            instructions: "What kind of work is this?",
            criteria: { fix: "A repair", feat: "An addition" },
          },
        },
      },
      AbortSignal.timeout(10_000),
      10_000,
      `${base}/api/v1`,
    );
    await runtime.generateImages(picture, { input: [{ type: "text", text: "A lighthouse" }] });
    await complete(runtime, messages);
    expect(new Set(arrived.map(({ path }) => path.replace(/\?.*/, "")))).toEqual(
      new Set(["/api/v1/systemone", "/api/v1/chat/completions", "/api/v1/v1/messages"]),
    );
    for (const request of arrived) {
      expect(named(request)).toEqual(INFINITARY);
      expect(request.headers["user-agent"]).toMatch(/^pi\//);
    }
  });

  it("names Infinitary on a custom connection's checks and turns there, and on no other address", async () => {
    const { base, arrived } = await standIn();
    for (const host of ["openrouter.ai", "eu.openrouter.ai", "notopenrouter.ai"]) {
      const connection = createCustomApiTransport(
        {
          baseUrl: `${base.replace("127.0.0.1", host)}/api/v1`,
          mode: "local",
          credential: { kind: "bearer", key: "sk-pasted-by-the-person" },
        },
        async () => ["127.0.0.1"],
      );
      closers.push(() => connection.close());
      await (await connection.request("models")).text();
      await (await connection.request("chat/completions", "{}")).text();
    }
    expect(
      arrived.map((request) => [request.headers.host?.split(":")[0], request.path, named(request)]),
    ).toEqual([
      ["openrouter.ai", "/api/v1/models", INFINITARY],
      ["openrouter.ai", "/api/v1/chat/completions", INFINITARY],
      ["eu.openrouter.ai", "/api/v1/models", INFINITARY],
      ["eu.openrouter.ai", "/api/v1/chat/completions", INFINITARY],
      ["notopenrouter.ai", "/api/v1/models", {}],
      ["notopenrouter.ai", "/api/v1/chat/completions", {}],
    ]);
  });
});

describe("a person's own app headers", () => {
  const small = (own: Record<string, string>) =>
    Object.fromEntries(Object.entries(own).map(([name, value]) => [name.toLowerCase(), value]));

  it("stand alone on a custom connection, whichever of them they set", async () => {
    const { base, arrived } = await standIn();
    for (const own of OWN_HEADERS) {
      const connection = createCustomApiTransport(
        {
          baseUrl: `${base.replace("127.0.0.1", "openrouter.ai")}/api/v1`,
          mode: "local",
          credential: { kind: "bearer", key: "sk-pasted-by-the-person" },
          headers: Object.entries(own).map(([name, value]) => ({ name, value, secret: false })),
        },
        async () => ["127.0.0.1"],
      );
      await (await connection.request("models")).text();
      connection.close();
    }
    expect(arrived).toHaveLength(62);
    expect(arrived.map(named)).toEqual(OWN_HEADERS.map(small));
  });

  it("stand alone on a provider in models.json, with Pi's name gone from beside them", async () => {
    const { base, arrived } = await standIn();
    const apis = ["openai-completions", "anthropic-messages"];
    const cases = apis.flatMap((api) => OWN_HEADERS.map((headers) => ({ api, headers })));
    const { runtime } = await runtimeWith(
      base,
      Object.fromEntries(
        cases.map(({ api, headers }, index) => [
          `own-${index}`,
          // Pi knows OpenRouter by this text anywhere in the address.
          {
            baseUrl: `${base}/openrouter.ai/v1`,
            api,
            apiKey: "sk-own",
            headers,
            models: [{ id: "m" }],
          },
        ]),
      ),
    );
    for (const index of cases.keys()) {
      const model = runtime.getModel(`own-${index}`, "m");
      if (!model) throw new Error(`models.json lost own-${index}`);
      await complete(runtime, model);
    }
    expect(arrived).toHaveLength(124);
    expect(arrived.map(named)).toEqual(cases.map(({ headers }) => small(headers)));
  });
});

describe("every other provider", () => {
  it("receives the headers it did, Pi's own name for NVIDIA and OpenCode included", async () => {
    const { base, arrived } = await standIn();
    const ids = ["nvidia", "opencode-go"];
    const { dir, runtime } = await runtimeWith(
      base,
      Object.fromEntries(ids.map((id) => [id, { baseUrl: `${base}/${id}/v1` }])),
      ids,
    );
    for (const id of ids) {
      const model = runtime.getModels(id).find(({ api }) => api === "openai-completions");
      if (!model) throw new Error(`Pi lists no chat model for ${id}`);
      await ask(runtime, dir, id, model.id);
    }
    expect(arrived.map((request) => [request.path, named(request)])).toEqual([
      ["/nvidia/v1/chat/completions", { "x-billing-invoke-origin": "Pi" }],
      ["/opencode-go/v1/chat/completions", { "x-opencode-client": "pi" }],
    ]);
  });

  it("is given no app name, for any model of any provider Pi builds in", async () => {
    const { base } = await standIn();
    const ids = builtinProviders().map((provider) => provider.id);
    const { runtime } = await runtimeWith(base, {}, ids);
    const answered = new Set<string>();
    const given = new Set<string>();
    for (const id of ids)
      for (const model of runtime.getModels(id)) {
        const found = await runtime.getAuth(model).catch(() => undefined);
        if (found) answered.add(id);
        const names = Object.keys(found?.auth.headers ?? {}).map((name) => name.toLowerCase());
        if (names.some((name) => name in INFINITARY)) given.add(id);
      }
    expect(answered.size).toBeGreaterThan(30);
    expect([...given]).toEqual(["openrouter"]);
  });
});
