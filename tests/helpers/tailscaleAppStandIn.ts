import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostEnv } from "../../src/core/hostEnv";
import { scratchDir } from "./scratchDirs";

/**
 * The Tailscale app the browser door reads (`src/core/browsers/tailscaleApp.ts`),
 * stood in for by a shell script an unpackaged run is pointed at with
 * `INFINITARY_TAILSCALE_APP_BIN`. Its status is the real app's; its
 * certificate is a real one for the name, made here. `tailscaleStandIn.ts`
 * is the app's own Tailscale helper instead.
 */

/** The computer's own name on its Tailscale network. */
export const TAILSCALE_NAME = "studio-mac.tail4f2a9c.ts.net";

/** `tailscale status --json` as the Tailscale app 1.98 writes it, cut to the fields the door reads and a few beside them. */
export function tailscaleStatus(
  overrides: {
    backend?: string;
    certDomains?: string[] | null;
    addresses?: string[];
    /** Whether the network allows Funnel for this computer. */
    funnel?: boolean;
  } = {},
): string {
  const addresses = overrides.addresses ?? ["100.101.102.103", "fd7a:115c:a1e0::1"];
  return JSON.stringify({
    Version: "1.98.10-t1a2b3c4d",
    BackendState: overrides.backend ?? "Running",
    TailscaleIPs: addresses,
    Self: {
      ID: "nAbCdEf1CNTRL",
      HostName: "studio-mac",
      DNSName: `${TAILSCALE_NAME}.`,
      OS: "macOS",
      TailscaleIPs: addresses,
      Online: true,
      CapMap: {
        https: null,
        ...(overrides.funnel
          ? { funnel: null, "https://tailscale.com/cap/funnel-ports?ports=443,8443,10000": null }
          : {}),
      },
    },
    MagicDNSSuffix: "tail4f2a9c.ts.net",
    CertDomains: overrides.certDomains === undefined ? [TAILSCALE_NAME] : overrides.certDomains,
  });
}

/**
 * The lines of a stand-in script that answer `tailscale funnel` in the
 * foreground as the Tailscale app 1.106 does: it opens the port until the
 * command ends, however it ends, and `funnel status --json` names it while it
 * runs. `at` keeps what it opened: `pid` and `forward`. While one
 * runs a second is refused in Tailscale's words (`validateServeConfigUpdate`,
 * tailscale.com v1.106.4). `funnels` lists each run: its process, then what it
 * was asked.
 */
export function tailscaleFunnel(at: string): string {
  const open = `[ -f '${at}/pid' ] && kill -0 "$(cat '${at}/pid')" 2>/dev/null`;
  return [
    `[ "$1" = funnel ] && echo "$$ $*" >> '${at}/funnels'`,
    `if [ "$*" = "funnel status --json" ]; then`,
    `  if ${open}; then`,
    `    printf '{"Foreground":{"c7f0a1":{"TCP":{"443":{"TCPForward":"%s"}},"AllowFunnel":{"${TAILSCALE_NAME}:443":true}}}}' "$(cat '${at}/forward')"`,
    `  else echo '{}'; fi`,
    "  exit 0",
    "fi",
    `if [ "$1 $2" = "funnel --tcp=443" ]; then`,
    `  if ${open}; then echo 'error: listener already exists for port 443' >&2; exit 1; fi`,
    `  printf '%s' "\${3#tcp://}" > '${at}/forward'`,
    `  echo $$ > '${at}/pid'`,
    "  exec sleep 600",
    "fi",
  ].join("\n");
}

/** `tailscale debug prefs` as the Tailscale app 1.106 writes it on Linux, cut to the setting the door reads and a few beside it. */
export function tailscalePrefs(setting: { NetfilterMode?: number }): string {
  return JSON.stringify({
    ControlURL: "https://controlplane.tailscale.com",
    RouteAll: false,
    WantRunning: true,
    LoggedOut: false,
    ShieldsUp: false,
    NoSNAT: false,
    ...setting,
  });
}

/**
 * What a stand-in script opens with to answer as the Mac app 1.98.10 answered
 * a program macOS opened: not told it is the command line, it takes itself for
 * the app's window, prints that window's failure and still exits 0. The app
 * also reads the terminal's own variables, which a script cannot see missing:
 * a shell sets SHLVL itself.
 */
export const MAC_APP_OPENED_BY_MACOS =
  "[ \"$TAILSCALE_BE_CLI\" = 1 ] || { echo 'The Tailscale GUI failed to start'; exit 0; }";

/** An executable shell script of that name in a folder of its own, by its path. */
export function shellStandIn(name: string, script: string): string {
  const path = join(scratchDir("shell-stand-in-"), name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** A folder with a real certificate and key for `TAILSCALE_NAME`, as Let's Encrypt issues one through Tailscale: P-256, 90 days. */
export function disposableCertificate(): string {
  const made = scratchDir("tailscale-cert-");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      "key.pem",
      "-out",
      "cert.pem",
      "-days",
      "90",
      "-subj",
      `/CN=${TAILSCALE_NAME}`,
      "-addext",
      `subjectAltName=DNS:${TAILSCALE_NAME}`,
    ],
    { cwd: made, env: { ...hostEnv(), HOME: made }, stdio: "pipe" },
  );
  return made;
}
