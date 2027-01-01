// Starts the packaged app on a throwaway profile and photographs its window through its debugging port.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [executable, output] = process.argv.slice(2);
const profile = mkdtempSync(join(tmpdir(), "mac-trial-"));
writeFileSync(join(profile, "active-mark.json"), JSON.stringify({ schemaVersion: 1, day: new Date().toISOString().slice(0, 10), month: new Date().toISOString().slice(0, 7) }));
const app = spawn(executable, [`--user-data-dir=${profile}`, "--remote-debugging-port=0"], { stdio: "inherit" });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
await pause(25_000);
const port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
const pages = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === "page");
console.log(pages.map((page) => `${page.title} ${page.url}`).join("\n"));
let n = 0;
for (const page of pages) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener("open", done));
  const ask = (id, method, params = {}) => new Promise((done) => {
    const heard = (event) => { const m = JSON.parse(event.data); if (m.id === id) { socket.removeEventListener("message", heard); done(m); } };
    socket.addEventListener("message", heard);
    socket.send(JSON.stringify({ id, method, params }));
  });
  const words = await Promise.race([ask(1, "Runtime.evaluate", { expression: "document.body.innerText", returnByValue: true }), pause(10_000)]);
  console.log(`--- page ${n}\n${words?.result?.result?.value ?? "no answer"}`);
  const shot = await Promise.race([ask(2, "Page.captureScreenshot", { format: "png" }), pause(15_000)]);
  if (shot?.result?.data) writeFileSync(join(output, `window-${n}.png`), Buffer.from(shot.result.data, "base64"));
  n += 1;
  socket.close();
}
console.log(`exit code while running: ${app.exitCode}`);
app.kill();
await Promise.race([new Promise((done) => app.once("exit", done)), pause(15_000)]);
app.kill("SIGKILL");
process.exit(n > 0 ? 0 : 1);
