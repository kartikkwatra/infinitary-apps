import { createServer, type Server } from "node:http";
import type { CustomApiConnectInput, CustomApiView } from "@shared/customApi";
import { type CustomHomeConnection, customHomeDefinition } from "@shared/customApiFile";
import { afterEach, expect, it } from "vitest";
import {
  customChatCall,
  customChatText,
  customResponsesCall,
  customResponsesText,
} from "../../../tests/helpers/customApiDialect";
import { vault } from "./customApiAccountsFixture";

// INF-8364's plan, part 4, as the captain answered its question 2 ("Yes,
// after one model checks there and its key lists the others"): on Use or
// Approve again, a computer that runs work checks the first model the first
// mate's computer checked with its own key, and once that passes, each other
// model whose home check counts, whose line there is the home's and that its
// own model list names takes the home's check. Every other model is checked
// there, as before.

type Model = CustomApiConnectInput["models"][number];
const HOME_KEY = "home-synthetic-secret";
const THERE_KEY = "there-synthetic-secret";
const TOKEN = "FIRSTMATE_CUSTOM_API_OK";
const line = (id: string, context = 65536): Model => ({ id, context, output: 1024 });

/**
 * One OpenAI-compatible server both computers reach: it lists `listed` (or
 * has no list at all), refuses each model in `refused`, reads the check's
 * picture for each model in `pictures`, holds each check request for the
 * model in `held` until `release`, and logs each check request's model and key.
 */
async function gateway(options: {
  listed?: readonly string[];
  refused?: ReadonlySet<string>;
  pictures?: ReadonlySet<string>;
  held?: string;
}) {
  const checks: { model: string; key: string; cache?: unknown }[] = [];
  let released = false;
  const holding: (() => void)[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", async () => {
      if (req.method === "GET") {
        if (!options.listed) {
          res.writeHead(404);
          res.end("no list");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: options.listed.map((id) => ({ id })) }));
        return;
      }
      const body = JSON.parse(raw || "{}") as { model?: string; prompt_cache_options?: unknown };
      const model = body.model ?? "";
      checks.push({
        model,
        key: req.headers.authorization?.split(" ")[1] ?? "",
        cache: body.prompt_cache_options,
      });
      if (model === options.held && !released)
        await new Promise<void>((resolve) => holding.push(resolve));
      if (options.refused?.has(model)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "This model is not offered." } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const responses = req.url?.endsWith("/responses");
      const text = responses ? customResponsesText : customChatText;
      if (raw.includes("data:image/png;base64,"))
        res.end(text(options.pictures?.has(model) ? "47" : "unknown"));
      else
        res.end(
          raw.includes('"role":"tool"') || raw.includes('"type":"function_call_output"')
            ? text(TOKEN)
            : (responses ? customResponsesCall : customChatCall)(
                "firstmate_echo",
                JSON.stringify({ text: TOKEN }),
              ),
        );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server address");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  return {
    baseUrl,
    /** The models a computer's key sent check requests for, once each, in order, from the `from`th request on. */
    checkedWith: (key: string, from = 0) => [
      ...new Set(
        checks
          .slice(from)
          .filter((entry) => entry.key === key)
          .map((entry) => entry.model),
      ),
    ],
    sent: () => checks.length,
    /** The cache options each check request for `model` sent with `key`. */
    cacheSent: (model: string, key: string) =>
      checks.filter((entry) => entry.model === model && entry.key === key).map((e) => e.cache),
    /** Answers the held model's requests, and every later one at once. */
    release: () => {
      released = true;
      for (const resolve of holding.splice(0)) resolve();
    },
  };
}
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function connection(
  baseUrl: string,
  key: string,
  models: Model[],
  protocol: CustomApiConnectInput["protocol"] = "openai-completions",
) {
  return {
    label: "Team gateway",
    baseUrl,
    approvedDestination: baseUrl,
    protocol,
    key,
    noKey: false,
    headers: [],
    unencryptedLocalApproved: true,
    allowStorageDefault: false,
    storageApproved: false,
    models,
  };
}

/** The first mate's computer saves `models`, checking each that its server does not refuse, and sends its definition. */
async function homeSaves(
  baseUrl: string,
  models: Model[],
  protocol?: CustomApiConnectInput["protocol"],
): Promise<CustomHomeConnection> {
  const home = vault();
  const draft = home.vault.customPrepare({
    ...connection(baseUrl, HOME_KEY, models, protocol),
    mode: "local",
  });
  for (const model of models) await home.vault.customCheck(draft.draftId ?? "", model.id);
  // Saved paused, so a model whose check failed there stays in its definition, not counting.
  const account = await home.vault.customSave(draft.draftId ?? "", true);
  const view = home.vault.customViews().find((entry) => entry.accountId === account.id);
  const definition = view && customHomeDefinition(view, undefined);
  if (!definition) throw new Error("The home sent no definition.");
  return definition;
}

/** What Use sends from the home's definition: the lines whose home check counts, with what it found. */
function homeChecksOf(definition: CustomHomeConnection): CustomApiConnectInput["homeChecks"] {
  return definition.models.flatMap(({ homeCheck, ...entry }) =>
    homeCheck?.counts
      ? [
          {
            ...entry,
            readsPictures: homeCheck.readsPictures,
            reasonsOnItsOwn: homeCheck.reasonsOnItsOwn,
          },
        ]
      : [],
  );
}

/**
 * Use there, as its form saves: connect with that computer's own key, then
 * check each line in turn that does not count yet, the first line the home
 * checked first, then save if every one counts.
 */
async function connectThere(
  baseUrl: string,
  lines: Model[],
  homeChecks: CustomApiConnectInput["homeChecks"],
  /** A later Save there: the computer, and what its form adds (its key, the connection it replaces, the draft it retries). */
  later?: { there: ReturnType<typeof vault>; input: Partial<CustomApiConnectInput> },
) {
  const there = later?.there ?? vault();
  const connected = await there.vault.customConnect({
    ...connection(baseUrl, THERE_KEY, lines),
    home: "acct-home-gateway",
    ...(homeChecks ? { homeChecks } : {}),
    ...later?.input,
  });
  let view = connected.view as CustomApiView;
  const draftId = view.draftId ?? "";
  const anchor = lines.find((model) => homeChecks?.some((entry) => entry.id === model.id));
  for (const model of anchor ? [anchor, ...lines.filter((entry) => entry !== anchor)] : lines) {
    if (view.models.find((entry) => entry.id === model.id)?.checked) continue;
    view = await there.vault.customCheck(draftId, model.id);
  }
  const saved = view.models.every((model) => model.checked)
    ? await there.vault.customSave(draftId, false)
    : undefined;
  const after = saved && there.vault.customViews().find((entry) => entry.accountId === saved.id);
  return { there, view, draftId, saved, after };
}

const marks = (view: CustomApiView | undefined) =>
  Object.fromEntries(
    (view?.models ?? []).map((model) => [
      model.id,
      model.checked ? (model.checkedOnHome ? "home" : "here") : "no",
    ]),
  );

it("checks only the first model the home checked there, and the others its list names take the home's check and what it found", async () => {
  const api = await gateway({ listed: ["alpha", "beta", "gamma"], pictures: new Set(["beta"]) });
  const models = [line("alpha"), line("beta"), line("gamma")];
  const definition = await homeSaves(api.baseUrl, models);
  expect(definition.models.map((model) => model.homeCheck)).toEqual([
    { counts: true, readsPictures: false, reasonsOnItsOwn: false },
    { counts: true, readsPictures: true, reasonsOnItsOwn: false },
    { counts: true, readsPictures: false, reasonsOnItsOwn: false },
  ]);

  const { after, there } = await connectThere(api.baseUrl, models, homeChecksOf(definition));
  expect(api.checkedWith(THERE_KEY)).toEqual(["alpha"]);
  expect(marks(after)).toEqual({ alpha: "here", beta: "home", gamma: "home" });
  expect(after?.models.find((model) => model.id === "beta")?.readsPictures).toBe(true);
  // Each one serves there.
  expect(
    there.vault
      .availableModels()
      .filter((model) => model.provider.startsWith("fm-custom-"))
      .map((model) => model.id)
      .sort(),
  ).toEqual(["alpha", "beta", "gamma"]);
});

it("checks there a model its list does not name, a line that differs there, and one the home's check does not count for", async () => {
  // The home's server refuses "unchecked", so its check there does not count.
  const home = await gateway({
    listed: ["alpha", "beta", "unlisted", "resized", "unchecked"],
    refused: new Set(["unchecked"]),
  });
  const definition = await homeSaves(home.baseUrl, [
    line("alpha"),
    line("beta"),
    line("unlisted"),
    line("resized"),
    line("unchecked"),
  ]);
  expect(definition.models.find((model) => model.id === "unchecked")?.homeCheck?.counts).toBe(
    false,
  );

  const api = await gateway({ listed: ["alpha", "beta", "resized", "unchecked"] });
  const { after } = await connectThere(
    api.baseUrl,
    [line("alpha"), line("beta"), line("unlisted"), line("resized", 32768), line("unchecked")],
    homeChecksOf(definition),
  );
  expect(api.checkedWith(THERE_KEY)).toEqual(["alpha", "unlisted", "resized", "unchecked"]);
  expect(marks(after)).toEqual({
    alpha: "here",
    beta: "home",
    unlisted: "here",
    resized: "here",
    unchecked: "here",
  });
});

it("leaves a model whose own check is still running there to that check when the first model passes, so one refused there never counts", async () => {
  // INF-8364's plan, parts 2 and 4 together: Save there checks several models
  // at once, so the home's first model can pass while another model's own
  // check is still waiting for its answer.
  const home = await gateway({ listed: ["alpha", "beta", "gamma"] });
  const models = [line("alpha"), line("beta"), line("gamma")];
  const homeChecks = homeChecksOf(await homeSaves(home.baseUrl, models));

  const api = await gateway({
    listed: ["alpha", "beta", "gamma"],
    refused: new Set(["beta"]),
    held: "beta",
  });
  const there = vault();
  const connected = await there.vault.customConnect({
    ...connection(api.baseUrl, THERE_KEY, models),
    home: "acct-home-gateway",
    homeChecks,
  });
  const draftId = connected.view?.draftId ?? "";
  const beta = there.vault.customCheck(draftId, "beta");
  await expect.poll(() => api.checkedWith(THERE_KEY)).toEqual(["beta"]);
  await there.vault.customCheck(draftId, "alpha");
  api.release();
  const view = await beta;

  expect(marks(view)).toEqual({ alpha: "here", beta: "no", gamma: "home" });
  await expect(there.vault.customSave(draftId, false)).rejects.toThrow(
    "Check every saved model before using this connection.",
  );
});

it("checks every model there when the first model the home checked fails there, or the server has no model list", async () => {
  const listed = await gateway({ listed: ["alpha", "beta", "gamma"] });
  const models = [line("alpha"), line("beta"), line("gamma")];
  const homeChecks = homeChecksOf(await homeSaves(listed.baseUrl, models));

  const refusing = await gateway({
    listed: ["alpha", "beta", "gamma"],
    refused: new Set(["alpha"]),
  });
  const failed = await connectThere(refusing.baseUrl, models, homeChecks);
  expect(refusing.checkedWith(THERE_KEY)).toEqual(["alpha", "beta", "gamma"]);
  expect(marks(failed.view)).toEqual({ alpha: "no", beta: "here", gamma: "here" });

  const unlisted = await gateway({});
  const noList = await connectThere(unlisted.baseUrl, models, homeChecks);
  expect(unlisted.checkedWith(THERE_KEY)).toEqual(["alpha", "beta", "gamma"]);
  expect(marks(noList.after)).toEqual({ alpha: "here", beta: "here", gamma: "here" });
});

it("checks a model there with its own key once a later change from the home changes it, and keeps the home's check for the others", async () => {
  const api = await gateway({ listed: ["alpha", "beta", "gamma"] });
  const models = [line("alpha"), line("beta"), line("gamma")];
  const definition = await homeSaves(api.baseUrl, models);
  const { there, after } = await connectThere(api.baseUrl, models, homeChecksOf(definition));

  // The home sends gamma's new size; its definition carries the home's check of the new line.
  const changed: CustomHomeConnection = {
    ...definition,
    models: definition.models.map((model) =>
      model.id === "gamma" ? { ...model, context: 32768 } : model,
    ),
  };
  await Promise.all(
    there.vault.applyCustomHome([{ name: "acct-home-gateway", definition: changed }]),
  );
  const now = there.vault.customViews().find((entry) => entry.accountId === after?.accountId);
  expect(api.checkedWith(THERE_KEY)).toEqual(["alpha", "gamma"]);
  expect(marks(now)).toEqual({ alpha: "here", beta: "home", gamma: "here" });
});

it("an Edit there, with a new key or with nothing changed, checks every model there even when its form sends the home's checks", async () => {
  const api = await gateway({ listed: ["alpha", "beta", "gamma"] });
  const models = [line("alpha"), line("beta"), line("gamma")];
  const homeChecks = homeChecksOf(await homeSaves(api.baseUrl, models));
  const { there, after } = await connectThere(api.baseUrl, models, homeChecks);
  expect(marks(after)).toEqual({ alpha: "here", beta: "home", gamma: "home" });
  const replaceAccountId = after?.accountId ?? "";

  const NEW_KEY = "there-synthetic-secret-2";
  const fromNewKey = api.sent();
  const rekeyed = await connectThere(api.baseUrl, models, homeChecks, {
    there,
    input: { key: NEW_KEY, replaceAccountId },
  });
  expect(api.checkedWith(NEW_KEY, fromNewKey)).toEqual(["alpha", "beta", "gamma"]);
  expect(marks(rekeyed.after)).toEqual({ alpha: "here", beta: "here", gamma: "here" });

  // Save with nothing changed is the retry: it checks every model again.
  const fromRetry = api.sent();
  const retried = await connectThere(api.baseUrl, models, homeChecks, {
    there,
    input: { key: "", replaceAccountId: rekeyed.after?.accountId ?? "" },
  });
  expect(api.checkedWith(NEW_KEY, fromRetry)).toEqual(["alpha", "beta", "gamma"]);
  expect(marks(retried.after)).toEqual({ alpha: "here", beta: "here", gamma: "here" });
});

it("Approve again there, after the home changed what it approves, takes the home's checks as Use does", async () => {
  const api = await gateway({ listed: ["alpha", "beta", "gamma"] });
  const models = [line("alpha"), line("beta"), line("gamma")];
  const definition = await homeSaves(api.baseUrl, models);
  const { there, after } = await connectThere(api.baseUrl, models, homeChecksOf(definition));
  const headers = [{ name: "X-Org-Id", value: "synthetic-org", secret: false }];
  await Promise.all(
    there.vault.applyCustomHome([
      { name: "acct-home-gateway", definition: { ...definition, headers } },
    ]),
  );
  expect(
    there.vault.customViews().find((entry) => entry.accountId === after?.accountId)?.home?.state,
  ).toBe("changed");

  const from = api.sent();
  const approved = await connectThere(api.baseUrl, models, homeChecksOf(definition), {
    there,
    input: { key: "", headers, replaceAccountId: after?.accountId ?? "" },
  });
  expect(api.checkedWith(THERE_KEY, from)).toEqual(["alpha"]);
  expect(marks(approved.after)).toEqual({ alpha: "here", beta: "home", gamma: "home" });
});

it("a retried Use never gives the home's check to a model this computer's key was refused for", async () => {
  const api = await gateway({ listed: ["alpha", "beta", "gamma"] });
  const models = [line("alpha"), line("beta"), line("gamma")];
  const homeChecks = homeChecksOf(await homeSaves(api.baseUrl, models));
  // There, the first model is refused once, and beta is refused for that computer's key.
  const refused = new Set(["alpha", "beta"]);
  const there = await gateway({ listed: ["alpha", "beta", "gamma"], refused });
  const first = await connectThere(there.baseUrl, models, homeChecks);
  expect(marks(first.view)).toEqual({ alpha: "no", beta: "no", gamma: "here" });

  refused.delete("alpha");
  const retried = await connectThere(there.baseUrl, models, homeChecks, {
    there: first.there,
    input: { key: "", sourceDraftId: first.draftId },
  });
  expect(marks(retried.view)).toEqual({ alpha: "here", beta: "no", gamma: "here" });
});

/** A small seeded generator (mulberry32), so every run tries the same cases. */
function seeded(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p };
}

it("marks a model checked on the home exactly when it is not the first model the home checked, that model passed there, the home's check counts, its line is the home's and the list names it (120 Uses, seed 8364)", async () => {
  const random = seeded(8364);
  for (let round = 0; round < 120; round++) {
    const ids = ["m0", "m1", "m2", "m3", "m4"].slice(0, 2 + (round % 4));
    const facts = ids.map((id) => ({
      id,
      counts: random.chance(0.75),
      picturesHome: random.chance(0.4),
      resized: random.chance(0.2),
      listed: random.chance(0.75),
      refused: random.chance(0.15),
    }));
    const hasList = random.chance(0.85);
    const homeChecks = facts
      .filter((fact) => fact.counts)
      .map((fact) => ({
        ...line(fact.id),
        readsPictures: fact.picturesHome,
        reasonsOnItsOwn: false,
      }));
    const api = await gateway({
      ...(hasList ? { listed: facts.filter((fact) => fact.listed).map((fact) => fact.id) } : {}),
      refused: new Set(facts.filter((fact) => fact.refused).map((fact) => fact.id)),
    });
    const lines = facts.map((fact) => line(fact.id, fact.resized ? 32768 : 65536));
    const { view, after } = await connectThere(api.baseUrl, lines, homeChecks);

    const anchor = facts.find((fact) => fact.counts);
    const anchorPassed = anchor !== undefined && !anchor.refused;
    const expected = Object.fromEntries(
      facts.map((fact) => {
        // The rule never asks the server about a model that takes the home's check.
        const borrows =
          anchorPassed && fact !== anchor && fact.counts && !fact.resized && hasList && fact.listed;
        return [fact.id, borrows ? "home" : fact.refused ? "no" : "here"];
      }),
    );
    const context = JSON.stringify({ round, hasList, facts });
    expect(marks(after ?? view), context).toEqual(expected);
    for (const fact of facts.filter((entry) => expected[entry.id] === "home")) {
      expect(api.checkedWith(THERE_KEY), context).not.toContain(fact.id);
      expect(
        view.models.find((model) => model.id === fact.id)?.readsPictures === true,
        context,
      ).toBe(fact.picturesHome);
    }
  }
});

// Review of the 12-hour cache lifetime at Long: the home's check may have
// been made before that request existed, so a line at Long whose snapshot
// asks for 12 hours is checked on the computer that uses it.
it("checks there a line at Long that asks for 12 hours, and the home's check still serves the others", async () => {
  const api = await gateway({ listed: ["alpha", "beta", "gamma"] });
  const sol = (id: string, cacheRetention: "short" | "long"): Model => ({
    ...line(id),
    reasoningProfile: "openai/gpt-6.2-sol",
    cacheRetention,
  });
  const models = [sol("alpha", "short"), sol("beta", "long"), sol("gamma", "short")];
  const definition = await homeSaves(api.baseUrl, models, "openai-responses");
  const from = api.sent();

  const { after } = await connectThere(api.baseUrl, models, homeChecksOf(definition), {
    there: vault(),
    input: { protocol: "openai-responses" },
  });
  expect(api.checkedWith(THERE_KEY, from)).toEqual(["alpha", "beta"]);
  expect(marks(after)).toEqual({ alpha: "here", beta: "here", gamma: "home" });
  expect(api.cacheSent("beta", THERE_KEY)).toContainEqual({ ttl: "12h" });
});
