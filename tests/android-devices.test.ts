import { describe, expect, it } from "vitest";
import {
  ANDROID_SHAPE_SPECS,
  ANDROID_SHAPES,
  ANDROID_TIERS,
  avdSettings,
  foldCommand,
  foldStatesFromZero,
  holdsFloor,
  patchConfig,
  poseOfPath,
} from "../scripts/android-devices.ts";
import { shapeArguments } from "../scripts/android-journeys.ts";
import { ANDROID_PART_ROWS, partShapes, TABLET_WAITING } from "../scripts/android-test-plan.ts";
import { PHONE_PARTS } from "../scripts/phone-test-plan.ts";

// The approved Android plan's part android-device-tiers (INF-10381, the captain: "i don't have an android device myself.
// how do we ensure quality of the experience"): five emulator shapes stand in for a low, mid and high phone, a foldable and
// a tablet by memory, screen size and refresh rate, and each part names the shapes it runs on and why.

describe("the emulator shapes", () => {
  it("name five tiers by memory, screen and refresh rate beside the base emulator", () => {
    expect(ANDROID_TIERS).toEqual(["phone-low", "phone-mid", "phone-high", "foldable", "tablet"]);
    expect(ANDROID_SHAPES[0]).toBe("compact");
    // docs/android.md, item 4: a low phone has 4 GB, and the refresh rate and memory rise by tier.
    expect(ANDROID_SHAPE_SPECS["phone-low"].memoryMb).toBe(4096);
    expect(ANDROID_TIERS.map((shape) => ANDROID_SHAPE_SPECS[shape].refreshHz)).toEqual([
      60, 90, 120, 120, 60,
    ]);
  });

  it("hold the scene levels the captain's plan names: low Lean, mid Light, the rest Full", () => {
    expect(ANDROID_TIERS.map((shape) => ANDROID_SHAPE_SPECS[shape].scene)).toEqual([
      "lean",
      "light",
      "full",
      "full",
      "full",
    ]);
    // Measured on the runner's software renderer (docs/android.md): no shape holds more than Lean there.
    expect(ANDROID_TIERS.map((shape) => ANDROID_SHAPE_SPECS[shape].emulatorScene)).toEqual(
      new Array(5).fill("lean"),
    );
  });

  it("count a level as holding its floor when it is the floor or finer", () => {
    expect(
      holdsFloor("lean", "lean") && holdsFloor("light", "lean") && holdsFloor("full", "lean"),
    ).toBe(true);
    expect(holdsFloor("lean", "light")).toBe(false);
    expect(holdsFloor("light", "full")).toBe(false);
    expect(holdsFloor("still", "lean")).toBe(false);
  });

  it("make a phone's AVD from its own screen and a profile shape's from its device definition", () => {
    expect(avdSettings("phone-mid")).toEqual({
      "hw.ramSize": 6144,
      "hw.lcd.vsync": 90,
      "hw.lcd.width": 1080,
      "hw.lcd.height": 2400,
      "hw.lcd.density": 420,
      "skin.name": "1080x2400",
    });
    expect(avdSettings("foldable")).toEqual({ "hw.ramSize": 8192, "hw.lcd.vsync": 120 });
    expect(ANDROID_SHAPE_SPECS.foldable.profile).toBe("7.6in Foldable");
  });

  it("tell a journey the shape, and the emulator scene floor and work budget only for a tier", () => {
    expect(shapeArguments("compact", "http://127.0.0.1:1")).toEqual({
      shape: "compact",
      deviceControl: "http://127.0.0.1:1",
    });
    expect(shapeArguments("phone-low", "http://127.0.0.1:1")).toEqual({
      shape: "phone-low",
      deviceControl: "http://127.0.0.1:1",
      memoryMb: 4096,
      refreshHz: 60,
      wide: false,
      sceneFloor: "lean",
      workP95BudgetUs: 1500000,
    });
  });
});

describe("an AVD's config.ini", () => {
  const written =
    "AvdId=infinitary-phone-low\nhw.ramSize=2048\nskin.name=pixel_6\nskin.path=/sdk/skins/pixel_6\nhw.lcd.width=1080\n";

  it("takes each setting where the key stands and adds the missing ones once", () => {
    expect(patchConfig(written, avdSettings("phone-low"))).toBe(
      [
        "AvdId=infinitary-phone-low",
        "hw.ramSize=4096",
        "skin.name=720x1600",
        "hw.lcd.width=720",
        "hw.lcd.vsync=60",
        "hw.lcd.height=1600",
        "hw.lcd.density=280",
        "",
      ].join("\n"),
    );
  });

  it("keeps a profile shape's skin and hinge lines", () => {
    expect(
      patchConfig("skin.path=/sdk/skins/pixel_fold\nhw.sensor.hinge=yes\n", avdSettings("tablet")),
    ).toBe(
      "skin.path=/sdk/skins/pixel_fold\nhw.sensor.hinge=yes\nhw.ramSize=8192\nhw.lcd.vsync=60\n",
    );
  });
});

describe("folding the emulator", () => {
  it("sends the console's fold, posture 2 and unfold for each pose", () => {
    expect(foldCommand("closed")).toEqual(["emu", "fold"]);
    expect(foldCommand("half")).toEqual(["emu", "posture", "2"]);
    expect(foldCommand("open")).toEqual(["emu", "unfold"]);
  });

  it("reads a journey's path as a pose and refuses any other", () => {
    expect(["/fold", "/half-fold", "/unfold"].map(poseOfPath)).toEqual(["closed", "half", "open"]);
    expect(poseOfPath("/rotate")).toBeUndefined();
  });

  // The 7.6in Foldable's own states, as the emulator passed them to Android 16's Google APIs image, whose
  // config_device_state_postures reads 0:1, 1:2, 2:3 (closed, half open, open) like a Pixel foldable's.
  const sensor = (min: number, max: number) =>
    `<conditions><sensor><type>android.sensor.hinge_angle</type><name>Goldfish hinge sensor0 (in degrees)</name><value><min-inclusive>${min}</min-inclusive><max-inclusive>${max}</max-inclusive></value></sensor></conditions>`;
  const emulatorStates =
    "<device-state-config>" +
    `<device-state><identifier>1</identifier><name>CLOSED</name>${sensor(0, 30)}</device-state>` +
    `<device-state><identifier>2</identifier><name>HALF_OPENED</name>${sensor(30, 150)}</device-state>` +
    `<device-state><identifier>3</identifier><name>OPENED</name>${sensor(150, 180)}</device-state>` +
    "</device-state-config>";
  const states = (xml: string) =>
    [...xml.matchAll(/<identifier>(\d+)<\/identifier><name>(\w+)<\/name>/g)].map(
      (match) => `${match[1]} ${match[2]}`,
    );

  it("numbers the foldable's states from 0, so open reads as the image's open posture and not closed", () => {
    expect(states(foldStatesFromZero(emulatorStates))).toEqual([
      "0 CLOSED",
      "1 HALF_OPENED",
      "2 OPENED",
    ]);
    expect(foldStatesFromZero(emulatorStates)).toContain(sensor(150, 180));
  });

  it("leaves states already counted from 0 as they are, so a second run changes nothing", () => {
    const once = foldStatesFromZero(emulatorStates);
    expect(foldStatesFromZero(once)).toBe(once);
  });
});

describe("which parts run on which shapes", () => {
  it("run on the tablet exactly the parts whose iPhone parts also run on an iPad", () => {
    const iPad = new Set(
      (PHONE_PARTS as readonly { name: string; devices?: readonly string[] }[])
        .filter((part) => part.devices?.includes("ipad"))
        .map((part) => part.name as string),
    );
    const onTablet = ANDROID_PART_ROWS.filter(
      (part) => part.iphone && (partShapes(part) as string[]).includes("tablet"),
    ).map((part) => part.iphone);
    const owed = ANDROID_PART_ROWS.filter((part) => part.iphone && iPad.has(part.iphone));
    const wanted = owed.filter((part) => !(part.name in TABLET_WAITING)).map((part) => part.iphone);
    expect(onTablet.toSorted()).toEqual(wanted.toSorted());
    expect(wanted.length).toBeGreaterThan(5);
    // A part waiting for the tablet is an iPad part, so the list names no part the tablet was never owed.
    expect(
      Object.keys(TABLET_WAITING).filter((name) => !owed.some((part) => part.name === name)),
    ).toEqual([]);
  });

  it("give every shape beyond the base a reason, and the scene part every tier", () => {
    for (const part of ANDROID_PART_ROWS)
      if (part.devices) expect(part.why.length, part.name).toBeGreaterThan(20);
    const scene = ANDROID_PART_ROWS.find((part) => part.name === "scene-tier")!;
    expect(partShapes(scene)).toEqual([...ANDROID_TIERS]);
    expect(ANDROID_PART_ROWS.find((part) => part.name === "fold-control")?.devices).toEqual([
      "foldable",
    ]);
  });
});
