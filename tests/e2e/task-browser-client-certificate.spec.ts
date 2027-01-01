import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { BrowserAnswer } from "../../src/core/browser/crewmateCommands";
import type { CrewmateBrowser, TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { importMetaOf } from "../helpers/cjsBundle";
import { clientCertificateSite, holdStandInCertificate } from "../helpers/clientCertificateSite";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";

type Probe = typeof globalThis & { __certificateProbe: TaskBrowsers };

/**
 * Outside request #2029: a site that asks for a client certificate answers
 * the crewmate once, and its browser goes on. The app's home holds a
 * stand-in certificate the site takes, so the built-in engine offers the app
 * a real choice. Only on Linux, where the engine reads certificates from
 * that home: elsewhere it would list the computer's own.
 */
test("a site that asks for a client certificate is refused in words and the browser goes on", async ({
  browserName,
}) => {
  void browserName;
  test.skip(process.platform !== "linux", "Only Linux reads certificates from the app's own home");
  const dir = scratchDir("infinitary-client-certificate-");
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve("vite"))("esbuild") as {
    build: (options: unknown) => Promise<unknown>;
  };
  const bundle = join(dir, "probe.cjs");
  await build({
    stdin: {
      contents: `export { TaskBrowsers } from './src/core/browser/taskBrowsers'; export { createTaskBrowserHost } from './src/main/host/taskBrowser';`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    define: importMetaOf(bundle),
    external: ["electron"],
    tsconfig: "tsconfig.node.json",
    outfile: bundle,
  });
  const members = await clientCertificateSite();
  const launched = await launchApp({ prepareHome: holdStandInCertificate(members.tls) });
  try {
    await launched.app.evaluate(
      ({ app }, input) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const { TaskBrowsers, createTaskBrowserHost } = createRequire(
          `${app.getAppPath()}/package.json`,
        )(input.bundle);
        (globalThis as Probe).__certificateProbe = new TaskBrowsers({
          host: createTaskBrowserHost(),
          evidenceDir: () => input.dir,
        });
      },
      { bundle, dir },
    );
    const call = (method: keyof CrewmateBrowser, input: unknown): Promise<BrowserAnswer> =>
      launched.app.evaluate(
        (_electron, args) => {
          const browser = (globalThis as Probe).__certificateProbe.forTask("t1");
          return (browser[args.method] as (input: unknown) => Promise<BrowserAnswer>)(args.input);
        },
        { method, input },
      );
    const asked = await call("navigate", { url: members.url });
    expect(asked.text).toContain(
      `localhost:${members.port}, or where it led, asked for a client certificate, which this browser never offers.`,
    );
    expect(asked.text.match(/client certificate/g)).toHaveLength(1);
    expect(members.presented()).toBe(0);
    expect((await call("inspect", {})).refused).toBeUndefined();
    expect((await call("close", undefined)).text).toContain("Stopped this task's browser");
  } finally {
    await launched.close();
    await members.close();
  }
});
