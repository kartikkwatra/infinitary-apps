import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { type CollectorTls, collectorTlsFixture } from "./collectorTlsFixture";
import { makeNssDatabase } from "./nssDatabase";
import { scratchDir } from "./scratchDirs";

/**
 * A site on this computer that opens only for a client certificate
 * (outside request #2029), as each engine's own test opens it. `presented`
 * counts the connections that brought one, and `tls` holds one the site takes.
 */
export async function clientCertificateSite(): Promise<{
  url: string;
  port: number;
  presented: () => number;
  tls: CollectorTls;
  close: () => Promise<void>;
}> {
  const tls = collectorTlsFixture(scratchDir("client-certificate-"), "localhost");
  let presented = 0;
  const server = createServer(
    {
      cert: tls.serverCert,
      key: tls.serverKey,
      ca: tls.ca,
      requestCert: true,
      rejectUnauthorized: true,
    },
    (_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><title>Members</title><p>members only</p>");
    },
  );
  server.on("secureConnection", (socket: TLSSocket) => {
    if (socket.getPeerCertificate().subject) presented += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `https://localhost:${port}/`,
    port,
    presented: () => presented,
    tls,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/**
 * Gives a Chromium on Linux the client certificate the site takes, and trust
 * in the site's own: it reads both from a database in its home, never from
 * the computer.
 * @journey-area src/main/host/taskBrowser.ts
 */
export function holdStandInCertificate(tls: CollectorTls): (home: string) => void {
  return (home) => {
    const folder = join(home, ".pki", "nssdb");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    makeNssDatabase(folder, {
      authority: new X509Certificate(tls.ca),
      client: new X509Certificate(readFileSync(tls.clientCertPath)),
      clientKey: createPrivateKey(readFileSync(tls.clientKeyPath)),
    });
  };
}
