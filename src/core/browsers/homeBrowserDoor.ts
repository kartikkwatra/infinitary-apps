import {
  BROWSER_DOOR_PORT,
  type BrowserAnyDevice,
  type BrowserAnyDeviceRequest,
  type BrowserInvite,
  type BrowsersView,
  type BrowserTailscale,
  browserLink,
  loopbackOrigin,
  TAILNET_DOOR_PORT,
  tailnetOrigin,
  tailscaleOrigin,
} from "@shared/browsers";
import type { FrameMountAnswer, FrameMountRequest } from "@shared/plugins/frameDocument";
import { TAILSCALE_CONSOLE_ACCESS_URL, TAILSCALE_CONSOLE_DNS_URL } from "@shared/tailscale";
import { AnyDeviceSwitch } from "./anyDeviceSwitch";
import { listenThroughApp } from "./appAnyDevice";
import { BrowserPairing } from "./browserPairing";
import { BrowserPushRecords } from "./browserPushRecords";
import {
  type BuiltInTailscale,
  builtInCertificate,
  builtInReading,
  type TailnetDoor,
} from "./builtInTailscale";
import { DoorName, type NameReading } from "./doorName";
import {
  APP_CERTIFICATE,
  BUILT_IN_CERTIFICATE,
  type DoorCertificate,
  fetchCertificate,
  keepCertificate,
  readTailscaleApp,
  type TailscaleAppReading,
  tailscalePermissionPage,
  tailscaleRulesOff,
} from "./tailscaleApp";

/** How often the Tailscale app is asked again whether this computer has a certificate name. */
const TAILSCALE_READ_MS = 60_000;
/** And how often while a link is open with no name yet: someone may be allowing one on Tailscale's page now. */
const TAILSCALE_SETUP_READ_MS = 5_000;

/** Tailscale's own site, or nothing: an address another program answered never opens in the person's browser. */
function onTailscale(page: string | null): string | null {
  if (!page || !URL.canParse(page)) return null;
  const { protocol, hostname } = new URL(page);
  return protocol === "https:" && hostname === "login.tailscale.com" ? page : null;
}

/**
 * The desktop's frame hosts as the browser door serves them to paired
 * browsers (docs/browser-door.md, "Frames"), which the home's own program
 * holds: a key per browser for its frame paths, and the mounts it made.
 */
export type BrowserFrameServer = {
  keyOf(browserId: string): string;
  mount(browserId: string, request: FrameMountRequest): Promise<FrameMountAnswer>;
  unmount(browserId: string, mountId: string): void;
  /** A browser no longer paired: its key opens nothing and its mounts go. */
  forget(browserId: string): void;
};

/** What `invite` reads of the browser door: that it followed the open link, and where it holds the port. */
export type ServingDoor = {
  reconcile(): Promise<void>;
  serves(address: string): boolean;
  /** Whether the built-in Tailscale device passes `name`'s connections to the door now. */
  servesName(name: string): boolean;
  /** Whether any device on the internet reaches the door at `name` now. */
  servesAnyDevice(name: string): boolean;
  followAnyDevice(): Promise<void>;
};

export type HomeBrowserDoorOptions = {
  /** `userData/browsers`: the list, and the Tailscale certificate the door serves. */
  dir: string;
  /** This computer as the paired phones' record names it (`startHomeDevices`). */
  computer: string | null;
  /** The Tailscale app's command on this computer, or null where none is installed, looked for off the main thread. */
  tailscaleCommand: Promise<string | null>;
  /** Infinitary's own Tailscale helper, which ends what it has the app open (`appAnyDevice.ts`), or null where there is none. */
  tailscaleHelper?: string | null;
  /** Whether the organization's policy allows other computers' windows, which a browser is, here or over Tailscale. */
  allows: () => boolean;
  emit: (view: BrowsersView) => void;
  port?: number;
  now?: () => number;
  readMs?: number;
  setupReadMs?: number;
  /** A development run's own push service (`StandIns.browserPushService`). */
  pushService?: string;
  onProblem?: (text: string) => void;
};

/**
 * The first mate's browsers (docs/browser-door.md): the pairing, and what the
 * door serves at the computer's Tailscale name. The door and the connection
 * read it; Settings -> Devices hears it whole on `inf:browsers`.
 *
 * It serves at two Tailscale names while both have a certificate, so a
 * browser paired at one still opens there; links and Settings name one of
 * them, the built-in device's while it is on.
 *
 * A Tailscale certificate is fetched only after the captain's press in
 * Control from a web browser, which says first that the name will appear in
 * public certificate logs; once one is kept for the name, it is renewed without asking.
 */
export class HomeBrowserDoor {
  readonly pairing: BrowserPairing;
  /** Where each paired browser's cards are pushed (docs/browser-door.md, "Notifications"). */
  readonly pushes: BrowserPushRecords;
  private reading: TailscaleAppReading = { state: "none" };
  private readonly appName: DoorName;
  private builtIn: BuiltInTailscale | null = null;
  private builtInRead: NameReading = { state: "none" };
  private readonly builtInName: DoorName;
  private stopBuiltIn: (() => void) | undefined;
  private readonly anyDevice: AnyDeviceSwitch;
  private readonly connected = new Map<string, number>();
  private readonly callers = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly timers: ReturnType<typeof setInterval>[];
  /** The newest reading of the Tailscale app, which a new link waits for. */
  private latestRead: Promise<void> = Promise.resolve();
  private setupReading = false;
  private door: ServingDoor | null = null;
  private frameServer: BrowserFrameServer | null = null;
  private framed = new Set<string>();
  /** The port the door listens on and every link names. */
  readonly port: number;
  private readonly now: () => number;

  constructor(private readonly options: HomeBrowserDoorOptions) {
    this.port = options.port ?? BROWSER_DOOR_PORT;
    this.now = options.now ?? Date.now;
    const { dir, onProblem } = options;
    const each = {
      dir,
      now: this.now,
      changed: () => this.changed(),
      ...(onProblem ? { onProblem } : {}),
    };
    this.appName = new DoorName({
      ...each,
      files: APP_CERTIFICATE,
      ask: async (name) => {
        const command = await options.tailscaleCommand;
        if (!command) throw new Error("the Tailscale app is not installed");
        return fetchCertificate(command, name, dir);
      },
    });
    this.builtInName = new DoorName({
      ...each,
      files: BUILT_IN_CERTIFICATE,
      ask: async (name) => {
        if (!this.builtIn) throw new Error("built-in Tailscale is not here");
        const given = await builtInCertificate(this.builtIn, name);
        return keepCertificate(dir, name, given, BUILT_IN_CERTIFICATE, this.now());
      },
    });
    this.anyDevice = new AnyDeviceSwitch(
      dir,
      () => this.changed(),
      () => this.options.emit(this.view()),
    );
    this.pairing = new BrowserPairing({
      dir: options.dir,
      now: this.now,
      ...(options.onProblem ? { onProblem: options.onProblem } : {}),
    });
    this.pushes = new BrowserPushRecords({
      dir: options.dir,
      computer: options.computer,
      pairing: this.pairing,
      now: this.now,
      changed: () => this.changed(),
      onProblem: (text) => options.onProblem?.(text),
      ...(options.pushService !== undefined ? { standIn: options.pushService } : {}),
    });
    this.framed = new Set(this.pairing.list().map((browser) => browser.id));
    this.pairing.subscribe(() => {
      for (const id of this.framed) if (!this.pairing.holds(id)) this.frameServer?.forget(id);
      this.framed = new Set(this.pairing.list().map((browser) => browser.id));
      this.changed();
      this.latestRead = this.read();
    });
    this.latestRead = this.read();
    this.timers = [
      setInterval(() => void this.read(), options.readMs ?? TAILSCALE_READ_MS),
      setInterval(() => void this.readForSetup(), options.setupReadMs ?? TAILSCALE_SETUP_READ_MS),
    ];
    for (const timer of this.timers) timer.unref?.();
  }

  /** Whether the organization's policy allows a browser, here or over Tailscale. */
  allows(): boolean {
    return this.options.allows();
  }

  view(): BrowsersView {
    const anyDevice = this.anyDeviceState();
    const address = this.servedOrigin();
    return {
      browsers: this.pairing.list().map((browser) => {
        const tailscaleCaller = this.callers.get(browser.id);
        return {
          id: browser.id,
          name: browser.name,
          pairedAt: browser.pairedAt,
          connected: (this.connected.get(browser.id) ?? 0) > 0,
          notifications: this.pushes.notificationsOf(browser.id),
          ...(tailscaleCaller ? { tailscaleCaller } : {}),
        };
      }),
      tailscale: this.tailscale(),
      allowed: this.options.allows(),
      ...(anyDevice ? { anyDevice } : {}),
      ...(address ? { address } : {}),
    };
  }

  /** What Settings says of the computer's Tailscale name, the one links name. */
  tailscale(): BrowserTailscale {
    const { door, reading } = this.linked();
    const state = door.state(reading);
    // The built-in device takes the door's port a moment after its certificate, so ready is said
    // once it has. The app's name is left out: a port another program holds there may never come
    // free, and its certificate is kept, not being fetched.
    if (
      door === this.builtInName &&
      state.state === "ready" &&
      this.door &&
      this.mayListen() &&
      !this.servedOrigin()
    )
      return { state: "fetching", name: state.name };
    return state;
  }

  /** The Tailscale app's address and certificate the door serves, while both are ready. */
  doorTailscale(): { addresses: readonly string[]; certificate: DoorCertificate } | null {
    const certificate = this.appName.served(this.reading);
    return this.reading.state === "ready" && certificate
      ? { addresses: this.reading.addresses, certificate }
      : null;
  }

  /** The built-in Tailscale device's port 443 and the certificate the door serves there, while both are ready. */
  doorTailnet(): TailnetDoor | null {
    const device = this.builtIn;
    const certificate = this.builtInName.served(this.builtInRead);
    if (!device || !certificate) return null;
    return {
      certificate,
      listen: async (accept) => {
        // Its first status can come before the helper takes a listen.
        await device.ensureStarted();
        return device.listen(TAILNET_DOOR_PORT, accept);
      },
    };
  }

  /** The name links use, once its certificate is kept: the one any device may be let open. */
  private address(): DoorCertificate | null {
    const { door, reading } = this.linked();
    return door.served(reading);
  }

  /**
   * The way any device reaches the name links use, while the person's switch
   * is on for that very name. The door asks only while there is a browser it
   * could be for: with none paired and no link open, nothing is open to anyone.
   */
  doorAnyDevice(): TailnetDoor | null {
    const certificate = this.address();
    if (!certificate || !this.anyDevice.isOn(certificate.name)) return null;
    const { name } = certificate;
    const device = this.linked().door === this.builtInName ? this.builtIn : null;
    return {
      certificate,
      listen: (accept, signal) =>
        this.anyDevice.opening(async () => {
          if (device) {
            await device.ensureStarted();
            return device.listen(TAILNET_DOOR_PORT, accept, { anyDevice: true, signal });
          }
          const command = await this.options.tailscaleCommand;
          const holder = this.options.tailscaleHelper;
          if (!command || !holder) throw new Error("no Tailscale app to ask");
          return listenThroughApp({ command, holder, name, accept, signal });
        }, signal),
    };
  }

  /** Where the switch stands, or null while there is no address for it to open. */
  private anyDeviceState(): BrowserAnyDevice | null {
    const name = this.address()?.name;
    if (!name || this.tailscale().state !== "ready") return null;
    if (!this.anyDevice.isOn(name)) return { state: "off" };
    if (!this.mayListen()) return { state: "waiting" };
    if (this.door?.servesAnyDevice(name)) return { state: "open" };
    return { state: this.anyDevice.refused() ?? "opening" };
  }

  /**
   * The captain's switch, for the address they were shown: on only while that
   * is still this computer's, and off whatever it is now.
   */
  async setAnyDevice(asked: BrowserAnyDeviceRequest): Promise<BrowsersView> {
    if (asked.on && asked.name !== this.address()?.name) return this.view();
    const saved = this.anyDevice.set(asked.on ? asked.name : null);
    // Off answers once nothing is open; on says it is opening, which can take Tailscale seconds.
    const followed = this.door?.followAnyDevice();
    if (!asked.on) await followed;
    await saved;
    this.options.emit(this.view());
    return this.view();
  }

  /** The built-in Tailscale device, which the home starts after this (`startHomeTailscale`). */
  attachBuiltIn(device: BuiltInTailscale): void {
    this.builtIn = device;
    this.stopBuiltIn?.();
    this.stopBuiltIn = device.subscribe(() => void this.readBuiltIn());
    void this.readBuiltIn();
  }

  /** The name links and Settings use: the built-in device's while it is on with one, else the app's. */
  private linked(): { door: DoorName; reading: TailscaleAppReading | NameReading } {
    const app = { door: this.appName, reading: this.reading };
    const builtIn = { door: this.builtInName, reading: this.builtInRead };
    if (this.builtInRead.state === "ready") return builtIn;
    if (this.reading.state === "ready" || this.builtInRead.state === "none") return app;
    return builtIn;
  }

  /** The origin of the name links use, while the door holds it. */
  private servedOrigin(): string | null {
    const { reading } = this.linked();
    if (reading.state !== "ready") return null;
    if (this.door?.servesAnyDevice(reading.name)) return tailnetOrigin(reading.name);
    if ("addresses" in reading) {
      const held = reading.addresses.every((address) => this.door?.serves(address));
      return held && this.doorTailscale() ? tailscaleOrigin(reading.name, this.port) : null;
    }
    return this.door?.servesName(reading.name) ? tailnetOrigin(reading.name) : null;
  }

  private mayListen(): boolean {
    return this.options.allows() && this.pairing.any();
  }

  /**
   * The port browsers on other devices dial: the door's, while it serves the
   * Tailscale app's name, which a browser paired there keeps dialing once links
   * name the built-in device. That device's connections come to no port here.
   */
  portElsewhere(): number | null {
    return this.options.allows() && this.doorTailscale() ? this.port : null;
  }

  /** Whether the Tailscale app's own packet rules are known to be turned off on this computer. */
  async tailscaleRulesOff(): Promise<boolean> {
    return tailscaleRulesOff(await this.options.tailscaleCommand);
  }

  /** The frames the door serves, from the home's own program; a run with no window serves none. */
  attachFrames(frames: BrowserFrameServer): void {
    this.frameServer = frames;
  }

  /** The frames a paired browser draws, or null where the home serves none or it is not paired. */
  framesFor(browserId: string): BrowserFrameServer | null {
    return this.pairing.holds(browserId) ? this.frameServer : null;
  }

  /** The door that serves this pairing, which the home starts once the window's build is found. */
  attachDoor(door: ServingDoor): void {
    this.door = door;
  }

  /**
   * A one-use link at each origin the door holds once it has followed the
   * open link. A link is never handed out at a port another program holds,
   * such as another account on this computer, which would read its code.
   */
  async invite(): Promise<BrowserInvite> {
    const { handle, code, expiresAt } = this.pairing.invite();
    // With nothing open before it, this link is what has the Tailscale app read: waited for, so
    // Settings never says Tailscale is off here for the moment that takes.
    await this.latestRead;
    await this.door?.reconcile();
    const serves = (address: string) => this.door?.serves(address) ?? false;
    const here = serves("127.0.0.1") && serves("::1");
    const tailscale = this.servedOrigin();
    if (!here && !tailscale) this.pairing.stop(handle);
    return {
      handle,
      expiresAt,
      ...(here ? { here: browserLink(loopbackOrigin(this.port), code) } : {}),
      ...(tailscale ? { tailscale: browserLink(tailscale, code) } : {}),
    };
  }

  /** The captain's press after the public-logs notice: asks Tailscale for this computer's certificate. */
  async fetchTailscaleCertificate(): Promise<BrowsersView> {
    const { door, reading } = this.linked();
    await door.fetch(reading);
    await this.door?.reconcile();
    return this.view();
  }

  /**
   * Where a person allows HTTPS certificates on their Tailscale network, or
   * any device once the switch waits for that: the page Tailscale names for
   * it, which asks for that alone, or its console where it names none.
   */
  async tailscalePermissionPage(): Promise<string> {
    const { door } = this.linked();
    const anyDevice = this.anyDeviceState()?.state === "allow";
    const feature = anyDevice ? "funnel" : "serve";
    const named =
      door === this.builtInName
        ? await this.builtIn?.permissionPage(feature).catch(() => null)
        : await tailscalePermissionPage(await this.options.tailscaleCommand, feature);
    return (
      onTailscale(named ?? null) ??
      (anyDevice ? TAILSCALE_CONSOLE_ACCESS_URL : TAILSCALE_CONSOLE_DNS_URL)
    );
  }

  /**
   * A connection of a browser opened (+1) or closed (-1), for its row's Open
   * now; `caller` is the Tailscale device it came from, as built-in Tailscale
   * names it, which the row shows and nothing decides by.
   */
  noteConnection(id: string, change: 1 | -1, caller?: string): void {
    const count = Math.max(0, (this.connected.get(id) ?? 0) + change);
    if (count === 0) this.connected.delete(id);
    else this.connected.set(id, count);
    if (count === 0 || (change === 1 && !caller)) this.callers.delete(id);
    else if (change === 1 && caller) this.callers.set(id, caller);
    this.changed();
  }

  /** The door opened or closed a listener: Settings hears it, and the door, which said it, does not. */
  noteServed(): void {
    this.options.emit(this.view());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Once every change to the lists asked so far is on disk. */
  async saved(): Promise<void> {
    await Promise.all([this.pairing.saved(), this.pushes.written()]);
  }

  close(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.stopBuiltIn?.();
    this.pushes.close();
    this.pairing.close();
    this.listeners.clear();
  }

  /** Asks the Tailscale app again while the door may listen, and renews a kept certificate that is due. */
  async read(): Promise<void> {
    const was = this.names();
    // Only while the door may listen: a computer with no browser paired and no
    // link open never runs the Tailscale app's command line.
    this.reading = this.pairing.any()
      ? await readTailscaleApp(await this.options.tailscaleCommand)
      : { state: "none" };
    await this.appName.load(this.reading);
    this.appName.renew(this.reading);
    if (this.pairing.any()) this.builtInName.renew(this.builtInRead);
    if (this.names() !== was) this.changed();
  }

  /** Reads the app again while an open link has no name to carry, one reading at a time. */
  private async readForSetup(): Promise<void> {
    if (this.setupReading || !this.pairing.linkOpen()) return;
    if (this.linked().reading.state === "ready") return;
    this.setupReading = true;
    try {
      await this.read();
    } finally {
      this.setupReading = false;
    }
  }

  private async readBuiltIn(): Promise<void> {
    if (!this.builtIn) return;
    const was = this.names();
    this.builtInRead = builtInReading(this.builtIn.status());
    await this.builtInName.load(this.builtInRead);
    if (this.names() !== was) this.changed();
  }

  /** Where both names stand, which the door follows as well as Settings. */
  private names(): string {
    return JSON.stringify([
      this.appName.state(this.reading),
      this.builtInName.state(this.builtInRead),
    ]);
  }

  private changed(): void {
    this.options.emit(this.view());
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        // i18n-exempt: the home's log line, which only a developer reads
        this.options.onProblem?.(`a listener failed: ${(error as Error).message}`);
      }
    }
  }
}
