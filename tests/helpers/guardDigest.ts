import { createHash } from "node:crypto";

/**
 * A browser's Digest answer (RFC 7616) to a task browser's connection guard,
 * worked out from the RFC's own sum apart from the guard's, for the guard's
 * tests. Chrome itself answers in chromeEngine.profiles.integration.test.ts.
 */
export type DigestAnswer = {
  username: string;
  password: string;
  nonce: string;
  method: string;
  uri: string;
  count: number;
  cnonce?: string;
};

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

export function digestHeader(answer: DigestAnswer): string {
  const { username, password, nonce, method, uri, count, cnonce = "0a4f113b" } = answer;
  const nc = count.toString(16).padStart(8, "0");
  const response = sha(
    [
      sha(`${username}:task browser:${password}`),
      nonce,
      nc,
      cnonce,
      "auth",
      sha(`${method}:${uri}`),
    ].join(":"),
  );
  const quoted = uri.replace(/["\\]/g, "\\$&");
  return `Digest username="${username}", realm="task browser", nonce="${nonce}", uri="${quoted}", algorithm=SHA-256, response="${response}", qop=auth, nc=${nc}, cnonce="${cnonce}"`;
}

/** The nonce a guard's challenge gives. */
export function nonceIn(challenge: string): string {
  const nonce = /Digest [^\r\n]*nonce="([^"]+)"/.exec(challenge)?.[1];
  if (!nonce) throw new Error(`no Digest nonce in ${challenge}`);
  return nonce;
}
