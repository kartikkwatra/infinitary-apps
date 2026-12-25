import type { IntegrationKeys } from "../integrations";
import type { SecretBroker } from "./brokers";
import type { SecretsSettings } from "./settings";

/**
 * Secrets is built after the crew it raises cards through; a sign-in's key
 * and the reporting connection's headers reach it through these keys, which
 * answer as if nothing were kept until `attach`. A broker registered before
 * then joins Secrets at `attach`.
 */
export function lateSecretKeys(shown: () => boolean): {
  keys: IntegrationKeys;
  attach: (secrets: SecretsSettings) => void;
} {
  let attached: SecretsSettings | undefined;
  const brokers: SecretBroker[] = [];
  return {
    keys: {
      shown,
      reference: async (label) => attached?.reference(label),
      keepHidden: async (input) => attached?.keepHidden(input),
      programKeys: async () => attached?.programKeys(),
      forgetHidden: async (ref) => (await attached?.forgetHidden(ref)) ?? false,
      registerBroker: (broker) => {
        if (attached) attached.registerBroker(broker);
        else brokers.push(broker);
      },
      use: async (input) => (await attached?.use(input)) ?? { state: "unavailable" as const },
    },
    attach: (secrets) => {
      attached = secrets;
      for (const broker of brokers.splice(0)) secrets.registerBroker(broker);
    },
  };
}
