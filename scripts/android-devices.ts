/**
 * The emulator shapes the Android check runs on (docs/android.md, "Quality without a phone of our own", item 4; docs/testing.md,
 * "The Android check on request"). The crew owns no Android phone, so five emulator setups stand in for a low, mid and high
 * phone, a book-style foldable and a tablet by memory, screen size and refresh rate. Every other part runs on `compact`,
 * the check's original default emulator, which no tier replaces.
 *
 * An emulator draws with a software graphics driver and no heat (docs/android.md, "What a pass proves"), so a shape's
 * `scene` is the lowest crew scene level its run must hold, a regression budget and not a claim about any phone.
 */

export const ANDROID_SHAPES = ["compact", "phone-low", "phone-mid", "phone-high", "foldable", "tablet"] as const;
export type AndroidShape = (typeof ANDROID_SHAPES)[number];
export type AndroidTier = Exclude<AndroidShape, "compact">;

/** The shape every part runs on unless its row says otherwise: the default emulator the check always used. */
export const BASE_SHAPE: AndroidShape = "compact";

/** The tiers, in the order a request runs them. */
export const ANDROID_TIERS = ANDROID_SHAPES.filter((shape): shape is AndroidTier => shape !== BASE_SHAPE);

export type SceneFloor = "lean" | "light" | "full";

export type AndroidShapeSpec = {
  /** What the shape stands for, in the words docs/android.md uses. */
  stands: string;
  /** RAM the emulator is given, in MiB; the guest sees a little less. */
  memoryMb: number;
  /** The display's refresh rate in Hz, which the emulator's `hw.lcd.vsync` sets. */
  refreshHz: number;
  /** Whether the screen is 600 dp wide or more in its open pose, which is where Android's wide layouts start. */
  wide: boolean;
  /**
   * An avdmanager device definition that carries the screen, density and, for the foldable, the hinge and display
   * regions. Without one, `screen` sets the pixel size and density by hand.
   */
  profile?: string;
  screen?: { width: number; height: number; densityDpi: number };
  /** The level the crew scene is meant to hold on a real phone of this shape (docs/android.md, "Crew scene levels"). */
  scene: SceneFloor;
  /**
   * The lowest level the emulator run must keep. The emulator draws in software and takes 40 to 550 ms a frame, so every
   * shape steps down to Lean there; a run proves the scene steps down and settles, not the level a phone holds.
   */
  emulatorScene: SceneFloor;
  /**
   * The slowest 95th-percentile frame work, in microseconds, a window after warm-up may show: about three times the slowest
   * measured with no accessibility service listening (docs/android.md, "What a pass proves").
   */
  workP95BudgetUs: number;
};

export const ANDROID_SHAPE_SPECS: Record<Exclude<AndroidShape, "compact">, AndroidShapeSpec> = {
  "phone-low": {
    stands: "a low phone: 4 GB, a 720 by 1600 screen, 60 Hz",
    memoryMb: 4096,
    refreshHz: 60,
    wide: false,
    screen: { width: 720, height: 1600, densityDpi: 280 },
    scene: "lean",
    emulatorScene: "lean",
    workP95BudgetUs: 1500000,
  },
  "phone-mid": {
    stands: "a mid phone: 6 GB, a 1080 by 2400 screen, 90 Hz",
    memoryMb: 6144,
    refreshHz: 90,
    wide: false,
    screen: { width: 1080, height: 2400, densityDpi: 420 },
    scene: "light",
    emulatorScene: "lean",
    workP95BudgetUs: 1500000,
  },
  "phone-high": {
    stands: "a high phone: 8 GB, a 1440 by 3120 screen, 120 Hz",
    memoryMb: 8192,
    refreshHz: 120,
    wide: false,
    screen: { width: 1440, height: 3120, densityDpi: 560 },
    scene: "full",
    emulatorScene: "lean",
    workP95BudgetUs: 1500000,
  },
  foldable: {
    stands: "a book-style foldable: 8 GB, a 2208 by 1840 inner screen, 120 Hz",
    memoryMb: 8192,
    refreshHz: 120,
    wide: true,
    profile: "7.6in Foldable",
    scene: "full",
    emulatorScene: "lean",
    workP95BudgetUs: 1500000,
  },
  tablet: {
    stands: "a tablet: 8 GB, a 2560 by 1600 screen, 60 Hz",
    memoryMb: 8192,
    refreshHz: 60,
    wide: true,
    profile: "pixel_tablet",
    scene: "full",
    emulatorScene: "lean",
    workP95BudgetUs: 1500000,
  },
};

/** The crew scene's levels from finest to plainest, as `SceneLevel` orders them. */
export const SCENE_LEVELS = ["full", "light", "lean"] as const;

/** Whether a level is the floor or better. */
export function holdsFloor(level: string, floor: SceneFloor): boolean {
  const at = SCENE_LEVELS.indexOf(level as (typeof SCENE_LEVELS)[number]);
  return at >= 0 && at <= SCENE_LEVELS.indexOf(floor);
}

export const systemImage = (api: number) => `system-images;android-${api};google_apis;x86_64`;

/** The Android version every shape runs, the app's target. */
export const SYSTEM_IMAGE = systemImage(36);

export function avdName(shape: AndroidShape): string {
  return `infinitary-${shape}`;
}

/** The AVD settings a shape changes in the `config.ini` avdmanager writes. A profile shape keeps its screen and hinge. */
export function avdSettings(shape: AndroidTier): Record<string, string | number> {
  const spec = ANDROID_SHAPE_SPECS[shape];
  const settings: Record<string, string | number> = { "hw.ramSize": spec.memoryMb, "hw.lcd.vsync": spec.refreshHz };
  if (spec.screen) {
    Object.assign(settings, {
      "hw.lcd.width": spec.screen.width,
      "hw.lcd.height": spec.screen.height,
      "hw.lcd.density": spec.screen.densityDpi,
      "skin.name": `${spec.screen.width}x${spec.screen.height}`,
    });
  }
  return settings;
}

/**
 * `config.ini` with each setting set once: an existing key takes the new value where it stands, a missing one is added.
 * A `skin.path` the device definition wrote is dropped when `skin.name` is set by hand, since the path would name a skin
 * of another size.
 */
export function patchConfig(text: string, settings: Record<string, string | number>): string {
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/).filter((line) => !(("skin.name" in settings) && /^skin\.path\s*=/.test(line)));
  const patched = lines.map((line) => {
    const key = /^([^=\s]+)\s*=/.exec(line)?.[1];
    if (!key || !(key in settings)) return line;
    seen.add(key);
    return `${key}=${settings[key]}`;
  });
  while (patched.at(-1) === "") patched.pop();
  for (const [key, value] of Object.entries(settings)) if (!seen.has(key)) patched.push(`${key}=${value}`);
  return `${patched.join("\n")}\n`;
}

export type FoldPose = "closed" | "half" | "open";

/** Where the emulator foldable's device states live; the device state service reads this copy at start. */
export const FOLD_STATES_FILE = "/data/system/devicestate/device_state_configuration.xml";

/**
 * The emulator numbers a foldable's device states from 1 (CLOSED, HALF_OPENED, OPENED), while the Google APIs system
 * image's `config_device_state_postures` counts from 0 as Pixel foldables do (0 closed, 1 half open, 2 open). Off by one,
 * the open emulator reads as closed and Jetpack WindowManager reports no fold to an app. Renumbering the states from 0
 * gives each pose its own posture; states already counted from 0 stay as they are.
 */
export function foldStatesFromZero(xml: string): string {
  const ids = [...xml.matchAll(/<identifier>(\d+)<\/identifier>/g)].map((match) => Number(match[1]));
  if (ids.length === 0 || Math.min(...ids) === 0) return xml;
  const shift = Math.min(...ids);
  return xml.replace(/<identifier>(\d+)<\/identifier>/g, (_, id: string) => `<identifier>${Number(id) - shift}</identifier>`);
}

/** The emulator console words that put a foldable in each pose: `adb emu fold`, `adb emu posture 2` and `adb emu unfold`. */
export function foldCommand(pose: FoldPose): string[] {
  switch (pose) {
    case "closed":
      return ["emu", "fold"];
    case "half":
      return ["emu", "posture", "2"];
    case "open":
      return ["emu", "unfold"];
  }
}

/** The pose a journey asks the device control for, by its path. */
export function poseOfPath(path: string): FoldPose | undefined {
  return ({ "/fold": "closed", "/half-fold": "half", "/unfold": "open" } as const)[path as "/fold" | "/half-fold" | "/unfold"];
}
