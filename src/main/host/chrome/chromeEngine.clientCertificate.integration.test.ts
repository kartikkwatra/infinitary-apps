import { TaskBrowsers } from "@core/browser/taskBrowsers";
import { describe, expect, it, vi } from "vitest";
import { chromiumTempEnv } from "../../../../tests/helpers/browserChromiumTemp";
import { chrome, engine, serveChromeEngineSite } from "../../../../tests/helpers/chromeEngineSite";
import {
  clientCertificateSite,
  holdStandInCertificate,
} from "../../../../tests/helpers/clientCertificateSite";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";

// It starts its own Chrome and makes its certificates (docs/test-cohorts/client-certificate.md).
vi.setConfig({ testTimeout: 15_000 });

serveChromeEngineSite();

/**
 * Outside request #2029: a site that asks for a client certificate answers
 * the crewmate once, and its browser goes on. The installed Chrome holds a
 * stand-in certificate the site takes, so it raises its real question. Only
 * on Linux, where it reads certificates from its home: elsewhere it would
 * list the computer's own.
 */
describe.skipIf(!chrome || process.platform !== "linux")(
  "a site that asks Google Chrome for a client certificate",
  () => {
    it("is refused in words, sent no certificate, and leaves a browser that opens and stops", async () => {
      const members = await clientCertificateSite();
      const home = scratchDir("chrome-certificate-home-");
      holdStandInCertificate(members.tls)(home);
      const chromeEngine = engine(undefined, undefined, undefined, undefined, () => ({
        ...chromiumTempEnv(),
        HOME: home,
        XDG_DATA_HOME: undefined,
      }));
      const browsers = new TaskBrowsers({
        host: { open: (input) => chromeEngine.open(input) },
        evidenceDir: () => scratchDir("chrome-certificate-evidence-"),
      });
      try {
        const browser = browsers.forTask("t1");
        const asked = await browser.navigate({ url: members.url });
        expect(asked.text).toContain(
          `localhost:${members.port}, or where it led, asked for a client certificate, which this browser never offers.`,
        );
        expect(asked.text.match(/client certificate/g)).toHaveLength(1);
        expect(members.presented()).toBe(0);
        expect((await browser.inspect({})).refused).toBeUndefined();
        expect((await browser.close()).text).toContain("Stopped this task's browser");
      } finally {
        browsers.closeAll();
        await members.close();
      }
    });
  },
);
