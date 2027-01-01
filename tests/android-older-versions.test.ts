import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { olderEmulatorFault } from "../scripts/android-journeys.ts";
import { emulatorPackages } from "../scripts/android-sdk-install.ts";
import { runJobNames } from "./helpers/ciJobNames";
import { loadYamlFile } from "./helpers/releaseWorkflows";

// The approved Android soak plan (INF-23272): "Upload, after every Android check passes and emulators join a computer on
// Android 10 to 15". Two faults that closed the app on Android 10 through 12L reached a build, since every emulator job ran
// API 36 (INF-21216).

const level = (name: string) =>
  Number(
    new RegExp(`\\b${name} = (\\d+)`).exec(
      readFileSync("android/app/build.gradle.kts", "utf8"),
    )?.[1],
  );
/** Every API level the app installs on below the one the other emulator jobs run. */
const older = Array.from(
  { length: level("targetSdk") - level("minSdk") },
  (_, at) => level("minSdk") + at,
);
const joins = (names: readonly string[]) =>
  names.flatMap((name) => {
    const api = /Join a computer on an older Android \(emulator; API (\d+)\)$/.exec(name)?.[1];
    return api ? [Number(api)] : [];
  });

const request = (inputs: Record<string, unknown>) =>
  runJobNames("android.yml", {
    github: { event_name: "workflow_dispatch", ref: "refs/heads/inf/older", workflow: "android" },
    inputs: { affected: false, parts: "", journeys: true, older_android: false, ...inputs },
    needs: { request: { result: "success", outputs: { count: "0", jobs: "[]" } } },
  });

describe("the join on each older Android version", () => {
  it("runs before a Play upload on every version from the oldest supported to the one before the target", () => {
    expect(older[0]).toBe(29);
    const upload = runJobNames("android-release.yml", {
      github: { event_name: "workflow_dispatch", ref: "refs/heads/main" },
      inputs: { version: "0.3.0", move: "none", hand_upload: false },
      needs: {
        resolve: { result: "success", outputs: { mode: "upload" } },
        request: { result: "success", outputs: { count: "0", jobs: "[]" } },
      },
    });
    expect(joins(upload)).toEqual(older);
  });

  it("runs on a request that asks for it, without the journeys too, and on no other", () => {
    expect(joins(request({ older_android: true, journeys: false }))).toEqual(older);
    expect(joins(request({}))).toEqual([]);
  });

  it("installs the emulator packages of the version its emulator starts", () => {
    const { jobs } = loadYamlFile(".github/workflows/android.yml") as {
      jobs: Record<string, { steps: { id?: string; with?: Record<string, string> }[] }>;
    };
    const emulator = jobs["older-android"]!.steps.find(({ id }) => id === "emulator")!.with!;
    expect(emulatorPackages(29)).toEqual([
      "build-tools;37.0.0",
      "platform-tools",
      "platforms;android-29",
      "emulator",
      `system-images;android-29;${emulator.target};${emulator.arch}`,
    ]);
  });
});

describe("an emulator dealt to an older version's job", () => {
  it("is refused when it runs another version", () => {
    expect(olderEmulatorFault("29", { sdk: "36", heapSize: "256m", growthLimit: "" })).toContain(
      "runs API 36, not the API 29",
    );
  });

  // INF-21216: the API 29 emulator gave an app 16 MB, which a journey ran out of where no phone would.
  it("is refused when it gives an app 16 MB, by its growth limit where it sets one", () => {
    expect(olderEmulatorFault("29", { sdk: "29", heapSize: "16m", growthLimit: "" })).toContain(
      "gives an app 16m",
    );
    expect(olderEmulatorFault("29", { sdk: "29", heapSize: "512m", growthLimit: "16m" })).toContain(
      "gives an app 16m",
    );
    expect(olderEmulatorFault("29", { sdk: "29", heapSize: "256m", growthLimit: "" })).toBe(
      undefined,
    );
  });
});
