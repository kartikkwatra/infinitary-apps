import { Agent37 } from "./agent37.ts";
import { Boat } from "./boat.ts";
import { E2b } from "./e2b.ts";
import type { Provider, ProviderName, WithKey } from "./provider.ts";
import { type ChildEnv, Ssh } from "./ssh.ts";

export type Setting = {
  withKey: WithKey;
  /** Where this provider's SSH key and known machines are kept. */
  folder: string;
  env: ChildEnv;
  /** One address that answers as each provider does, for a run without one. */
  address?: string;
};

/** Where each provider is asked with the person's key. */
export const ORIGINS: Readonly<Record<ProviderName, string>> = {
  e2b: "https://api.e2b.app",
  boat: "https://boat.dev",
  agent37: "https://api.agent37.com",
};

const ssh = ({ folder, env }: Setting) => new Ssh(folder, env);

export const PROVIDERS: Record<ProviderName, (setting: Setting) => Provider> = {
  e2b: ({ withKey, address }) =>
    new E2b(withKey, address ? { api: address, machines: address } : {}),
  boat: (setting) =>
    new Boat(setting.withKey, ssh(setting), setting.address && `${setting.address}/api/v1`),
  agent37: (setting) =>
    new Agent37(
      setting.withKey,
      ssh(setting),
      setting.address
        ? { api: setting.address, machine: (handle) => `${setting.address}/ssh/${handle}` }
        : {},
    ),
};
