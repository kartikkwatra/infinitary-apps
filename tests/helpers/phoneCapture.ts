import { readFileSync } from "node:fs";
import type { Core } from "@core/index";
import { allowSimulatorMicrophone } from "./simulatorMicrophone";

/** Standard web code that runs unchanged as a website, as a desktop card and here (tests/e2e/card-capture.spec.ts). */
const PAGE = readFileSync(new URL("../e2e/scenarios/capture-page.html", import.meta.url), "utf8");

/** Says what a card's own code could send once it holds a capture: a choice, a draft and a made address. */
const SENDER = `<p>Hum a note, then send it.</p>
<p><button id="open" type="button">Start listening</button>
<button id="choose" type="button">Send what it heard</button></p>
<p><label>Name the tune <input id="tune" name="tune" type="text"></label></p>
<pre id="told" role="status">Nothing sent</pre>
<script>
  const told = document.getElementById("told");
  const send = (from) => inf.action("go", { heard: "a note" })
    .then(() => { told.textContent = from + " sent"; }, () => { told.textContent = from + " refused"; });
  document.getElementById("open").addEventListener("click", async () => {
    await navigator.mediaDevices.getUserMedia({ audio: true });
    send("alone");
  });
  document.getElementById("choose").addEventListener("click", () => send("press"));
</script>`;

/** A card that asks as its code loads, as some sites do. */
const EARLY = `<p>The game listens from its first screen.</p>
<pre id="early" role="status">early: waiting</pre>
<script>
  const early = document.getElementById("early");
  navigator.mediaDevices.getUserMedia({ audio: true })
    .then(() => { early.textContent = "early: opened"; }, (error) => { early.textContent = "early: " + error.name; });
</script>`;

/** Video and sound a card plays from its own button, the plan's "Prove that video and sound play after a press". */
const PLAYER = `<p>A picture and a tone, played by this card's own button.</p>
<video id="clip" muted playsinline width="160" height="120"></video>
<p><button id="play" type="button">Play the clip</button></p>
<pre id="played" role="status">Not played</pre>
<script>
  // The frame's policy runs only the card's own scripts, so its inner frame runs this same one.
  (() => {
    const early = new AudioContext();
    early.resume();
    const words = window.speechSynthesis && new SpeechSynthesisUtterance("a");
    if (words) { words.volume = 0; speechSynthesis.speak(words); }
    const heard = () => words && speechSynthesis.speaking ? "speaking" : early.state === "suspended" ? "held" : early.state;
    if (!window.inf) return void setTimeout(() => parent.postMessage(heard(), "*"), 1000);
    setTimeout(() => say("sound before a press", heard()), 1000);
    const inner = document.createElement("iframe");
    inner.hidden = true;
    inner.srcdoc = "<script>" + document.currentScript.textContent + "<\\/script>";
    addEventListener("message", (event) => { if (event.source === inner.contentWindow) say("sound in a frame it makes", event.data); });
    document.body.append(inner);
  })();
</script>
<script>
  const played = document.getElementById("played");
  const facts = {};
  const say = (name, value) => {
    facts[name] = value;
    played.textContent = Object.entries(facts).map(([key, one]) => key + ": " + one).join("\\n");
  };
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 120;
  const pen = canvas.getContext("2d");
  let hue = 0;
  setInterval(() => { pen.fillStyle = "hsl(" + (hue += 20) + " 80% 50%)"; pen.fillRect(0, 0, 160, 120); }, 50);
  const clip = document.getElementById("clip");
  let presses = 0;
  document.getElementById("play").addEventListener("click", async () => {
    const press = ++presses;
    const context = new AudioContext();
    const tone = context.createOscillator();
    const quiet = context.createGain();
    quiet.gain.value = 0; // A simulator plays through the speakers of the computer it runs on.
    tone.connect(quiet).connect(context.destination);
    tone.start();
    // A clip with a sound track, which has a phone's web engine ask for the phone's sound.
    const track = context.createMediaStreamDestination();
    quiet.connect(track);
    clip.srcObject = new MediaStream([...canvas.captureStream(20).getTracks(), ...track.stream.getTracks()]);
    await clip.play();
    setTimeout(() => {
      say("sound", context.state);
      say("video", clip.currentTime > 0 && !clip.paused ? "playing, press " + press : "still");
      tone.stop();
    }, 700);
  });
</script>`;

/** The cards whose bodies ask for the phone's camera and microphone (docs/live-prototype-security.md, "Camera and microphone"). */
export function phoneCapture(core: Core, cardRequests: { channel: string; args: unknown }[]) {
  return {
    async command(command: string): Promise<unknown> {
      switch (command) {
        case "POST capture-cards": {
          allowSimulatorMicrophone();
          for (const card of core.services.supervisor.cards.snapshot())
            await core.dispatch(
              card.noteDone && !card.noteDone.closesTask
                ? "inf:cards:note-done"
                : "inf:cards:close",
              [card.id],
            );
          const cards = {
            game: ["Play the face and hum game", PAGE],
            player: ["Watch the clip", PLAYER],
            sender: ["Send a hummed note", SENDER],
          } as const;
          for (const [id, [title, body]] of Object.entries(cards))
            core.services.supervisor.addFirstmateCard({
              id: `capture-${id}`,
              title,
              body,
              actions: [{ id: "go", label: "Send it", default: true }],
            });
          core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
          return Object.fromEntries(Object.entries(cards).map(([id, [title]]) => [id, title]));
        }
        case "POST capture-revise-card": {
          core.services.supervisor.addFirstmateCard({
            id: "capture-game",
            title: "Play the face and hum game",
            body: `${PAGE}<p>Second round.</p>`,
            actions: [{ id: "go", label: "Send it", default: true }],
          });
          core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
          return { ok: true };
        }
        // Sent again, it revises the card where it stands.
        case "POST capture-early-card": {
          const title = "Hum from the first screen";
          const again = core.services.supervisor.cards
            .snapshot()
            .some((card) => card.title === title);
          core.services.supervisor.addFirstmateCard({
            id: "capture-early",
            title,
            body: again ? `${EARLY}<p>Next screen.</p>` : EARLY,
            actions: [{ id: "go", label: "Send it", default: true }],
          });
          core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
          return { title };
        }
        case "GET capture-cards":
          return {
            open: core.services.supervisor.cards.snapshot().map((card) => card.title),
            // Opening a card tells the computer it was seen and a draft is `tune`'s; the rest is what left it.
            calls: cardRequests.filter(
              ({ channel }) =>
                channel !== "inf:cards:draft" && !channel.startsWith("inf:cards:seen"),
            ),
            // The words typed in the sender's field, as the computer keeps them for the captain's other devices.
            tune:
              core.services.cardDrafts
                .read()
                .flatMap(({ answers }) => answers)
                .find(({ name }) => name === "tune")?.values[0] ?? "",
          };
        default:
          return undefined;
      }
    },
  };
}
