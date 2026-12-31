import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { CLOUD_NAMES, type CloudProvider } from "@shared/cloudSandboxes";
import * as m from "@shared/i18n/messages.generated";
import type { SecretConsumer } from "@shared/secrets";
import type { WithKey } from "../../../worker-environments/drivers/cloud/provider.ts";
import { ORIGINS, PROVIDERS } from "../../../worker-environments/drivers/cloud/providers.ts";
import { providerFailed } from "../../../worker-environments/lib/protocol.ts";
import { hostEnv } from "../hostEnv";
import type { IntegrationKeys } from "../integrations/secrets";
import type { SecretBroker } from "../secrets/brokers";
import { canonical, sha256 } from "../secrets/custody";
import type { CloudConnectionStore } from "../storage/cloudConnectionStore";

/** The broker every use of a cloud provider's key goes through (docs/secrets.md, "App sign-ins"). */
export const CLOUD_BROKER = "cloud-sandboxes";
export const CLOUD_CONSUMER = "cloud-sandboxes" satisfies SecretConsumer;

export type CloudKeysDeps = {
  secrets: Pick<
    IntegrationKeys,
    "shown" | "keepHidden" | "forgetHidden" | "registerBroker" | "use"
  >;
  store: Pick<CloudConnectionStore, "get" | "refs" | "mark">;
  /** Hears that a provider turned a key down, or takes it again. */
  marked: () => void;
  /** Answers in every provider's place in a development run or a test. */
  address?: string | undefined;
};

export type CloudKeys = {
  /** Asks the provider whether it takes the key, which costs nothing and changes nothing. */
  tried(provider: CloudProvider, key: string): Promise<"taken" | "refused" | "unanswered">;
  /** Where a key of this provider is sent. */
  origin(provider: CloudProvider): string;
  /** The one way a connection's driver uses its key, which stays in this process. */
  withKey(connection: string): WithKey;
};

/** One use of the key as it waits for Secrets to apply it. */
type Waiting = { provider: CloudProvider; ref: string; apply: (key: string) => Promise<void> };

/**
 * The key of each account a person connected at a cloud provider
 * (docs/worker-environments.md, "Cloud sandboxes"): a hidden entry of the
 * `cloud-sandboxes` consumer, spent only through this broker for the
 * driver's own requests to that provider. No environment, program or agent
 * is ever given one.
 */
export function cloudKeys(deps: CloudKeysDeps): CloudKeys {
  const { secrets, store, address, marked } = deps;
  const waiting = new Map<string, Waiting>();
  const origin = (provider: CloudProvider) => new URL(address ?? ORIGINS[provider]).origin;
  secrets.registerBroker(broker(store, origin, waiting));
  return {
    origin,
    tried: (provider, key) => tried(provider, key, address),
    withKey:
      (connection) =>
      async <T>(keyed: (key: string) => Promise<T>, refused?: (answer: T) => boolean) => {
        const one = store.get(connection);
        // i18n-exempt: a command's own failure, which its crewmate reads in English
        if (!one) throw providerFailed("the person has disconnected this provider", false);
        const { provider, ref } = one;
        let came: { answer: T } | { error: unknown } | undefined;
        const call = randomUUID();
        waiting.set(call, {
          provider,
          ref,
          apply: async (key) => {
            came = await keyed(key).then(
              (answer) => ({ answer }),
              (error: unknown) => ({ error }),
            );
          },
        });
        const name = CLOUD_NAMES[provider];
        try {
          await secrets.use({
            id: call,
            reason: m.integrationsCloudUseReason({ provider: name }),
            broker: CLOUD_BROKER,
            input: { call },
          });
        } finally {
          waiting.delete(call);
        }
        // i18n-exempt: a command's own failure, which its crewmate reads in English
        if (!came) throw providerFailed(`${name}'s key could not be read from Secrets`, true);
        if ("error" in came) throw came.error;
        // An answer that says nothing of the key leaves its mark as it is.
        if (refused && store.mark(ref, refused(came.answer))) marked();
        return came.answer;
      },
  };
}

async function tried(
  provider: CloudProvider,
  key: string,
  address: string | undefined,
): Promise<"taken" | "refused" | "unanswered"> {
  let refusal = false;
  const asked = PROVIDERS[provider]({
    withKey: async (keyed, refused) => {
      const answer = await keyed(key);
      refusal = refused?.(answer) ?? false;
      return answer;
    },
    // A list opens no connection to a machine, so nothing is written there.
    folder: tmpdir(),
    env: () => hostEnv(),
    ...(address ? { address } : {}),
  });
  try {
    await asked.list("environment", "none");
    return "taken";
  } catch {
    return refusal ? "refused" : "unanswered";
  }
}

/** One request of the driver's, its key applied inside Secrets; the journal keeps only which provider it was for. */
function broker(
  store: CloudKeysDeps["store"],
  origin: CloudKeys["origin"],
  waiting: ReadonlyMap<string, Waiting>,
): SecretBroker {
  return {
    id: CLOUD_BROKER,
    signIn: true,
    keeps: { consumer: CLOUD_CONSUMER, named: () => store.refs() },
    async prepare(input) {
      const asked = input && typeof input === "object" && !Array.isArray(input) ? input : undefined;
      const call = asked?.call;
      const use = typeof call === "string" ? waiting.get(call) : undefined;
      if (!use) return undefined;
      const { provider, ref } = use;
      return {
        facts: {
          broker: CLOUD_BROKER,
          label: m.integrationsCloudHeading(),
          destination: origin(provider),
          operation: m.integrationsCloudUseOperation({ provider: CLOUD_NAMES[provider] }),
          inputDigest: sha256(canonical({ provider })),
          read: false,
          result: m.integrationsCloudUseResult(),
          secrets: { key: ref },
        },
        async run({ key }) {
          // i18n-exempt: never shown; the driver says the key could not be read
          if (!key) throw new Error("Credential unavailable.");
          await use.apply(key.toString("utf8"));
          return null;
        },
      };
    },
  };
}
