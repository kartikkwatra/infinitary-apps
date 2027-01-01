import {
  CLOUD_NAMES,
  CLOUD_PROVIDERS,
  type CloudProvider,
  cloudProviderSchema,
} from "@shared/cloudSandboxes";
import { formatUsd } from "@shared/costLimit";
import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import { CLOUD_CONSUMER } from "../../../environments/cloudKeys";
import type { CloudMachineLine, CloudSandboxes } from "../../../environments/cloudSandboxes";
import type {
  IntegrationActionSpec,
  IntegrationBinding,
  IntegrationConnection,
  IntegrationKeyField,
} from "../../binding";
import { IntegrationRefusal } from "../../serviceTypes";

/**
 * The person's accounts at cloud sandbox providers (docs/integrations.md,
 * "Cloud sandboxes"): one row per account, whose machines run the tasks of
 * every project set to a cloud sandbox. Its actions only read. Machines are
 * made and deleted by the tasks they are for, never by a call.
 */

const added = z.strictObject({
  provider: cloudProviderSchema,
  key: z.string(),
  name: z.string().optional(),
});

// i18n-exempt: words served to the crew, which stay English
const LIST = {
  name: "list_sandboxes",
  effect: "reads",
  description:
    "List the cloud sandboxes this account has now: for each task's own its key, project, state, when it stops unless work goes on, and what it cost this month, and for any other sandbox in the account only its id and state. It changes nothing.",
  input: z.strictObject({}),
} as const;

// i18n-exempt: words served to the crew, which stay English
const COST = {
  name: "read_month_cost",
  effect: "reads",
  description:
    "Read what this account's sandboxes cost this calendar month by the provider's list prices, by project, with what the running ones may still cost, and the captain's monthly limit. It changes nothing.",
  input: z.strictObject({}),
} as const;

const actions = (): IntegrationActionSpec[] => [
  { ...LIST, label: m.integrationsCloudActionList() },
  { ...COST, label: m.integrationsCloudActionCost() },
];

export function cloudIntegration(options: {
  sandboxes: CloudSandboxes;
  /** A project's name; none for one that is gone. */
  projectName: (projectId: string) => string | undefined;
  changed: () => void;
}): IntegrationBinding {
  const { sandboxes, projectName, changed } = options;
  /** Rows whose provider did not answer their last check, in memory. */
  const unreachable = new Set<string>();

  const connections = (): IntegrationConnection[] =>
    sandboxes.connections().map(({ id, provider, name, refused }) => {
      const cloud = sandboxes.view(id);
      return {
        id,
        account: null,
        service: { key: provider, name: CLOUD_NAMES[provider] },
        name: name ?? CLOUD_NAMES[provider],
        health: refused ? "needs_reauth" : unreachable.has(id) ? "unavailable" : "ok",
        actions: actions(),
        ...(cloud ? { cloud } : {}),
      };
    });

  // i18n-exempt: words served to the crew, which stay English
  const project = (id: string | null) => (id && projectName(id)) || "no project";
  const line = (one: CloudMachineLine) => {
    if (!one.ours)
      // i18n-exempt: words served to the crew, which stay English
      return `- ${one.id}: ${one.running ? "running" : "stopped"}. Not made by Infinitary, which never touches it.`;
    // i18n-exempt: words served to the crew, which stay English
    const state = one.running
      ? `running${one.until ? `, stops at ${one.until} unless its task goes on` : ""}`
      : "stopped";
    // i18n-exempt: words served to the crew, which stay English
    return `- ${one.task} (${project(one.projectId)}): ${state}; ${formatUsd(one.usd)} this month.`;
  };

  const keyField: IntegrationKeyField = {
    id: "cloud-sandboxes",
    // i18n-exempt: served to the asking agent, which reads English
    takes: `a cloud sandbox provider's API key; with: provider (${CLOUD_PROVIDERS.join(", ")}) to add an account there; name: a connected account to change its key, and then no provider`,
    settings: ["provider"],
    target: async (id, settings) => {
      const saved = () => sandboxes.connections().find((one) => one.id === id);
      const provider: CloudProvider | undefined =
        id === undefined
          ? cloudProviderSchema.safeParse(settings.provider).data
          : settings.provider === undefined
            ? saved()?.provider
            : undefined;
      if (!provider)
        // i18n-exempt: served to the asking agent, which reads English
        return { refused: `it needs with.provider, one of ${CLOUD_PROVIDERS.join(", ")}` };
      return {
        name: CLOUD_NAMES[provider],
        field: m.accountsCustomApiKeyLabel(),
        sentTo: [sandboxes.origin(provider)],
        adds: id === undefined,
        replaces: id !== undefined,
        at: () => ({ provider, sentTo: sandboxes.origin(provider), key: saved()?.ref ?? null }),
        give: async (given, claim) => {
          const key = given.value.toString("utf8");
          const keep = (label: string) => given.keep(label, CLOUD_CONSUMER);
          if (id === undefined) await sandboxes.add({ provider, key }, claim, keep);
          else await sandboxes.setKey(id, key, keep);
        },
      };
    },
    holding: (refs) =>
      sandboxes
        .connections()
        .filter(({ ref }) => refs.includes(ref))
        .map(({ id }) => id),
    replaced: (refs) => {
      for (const ref of refs) sandboxes.keyReplaced(ref);
    },
  };

  return {
    kind: "cloud-sandboxes",
    connections,
    keyField,
    add: (input, claim) => sandboxes.add(added.parse(input), claim),
    check: async (id) => {
      if (await sandboxes.reaches(id)) unreachable.delete(id);
      else unreachable.add(id);
      changed();
    },
    remove: async (id) => {
      try {
        await sandboxes.remove(id);
      } catch (error) {
        throw new IntegrationRefusal(error instanceof Error ? error.message : String(error));
      }
      unreachable.delete(id);
    },
    call: async (id, action) => {
      if (action === LIST.name) {
        const machines = await sandboxes.machines(id);
        // i18n-exempt: words served to the crew, which stay English
        return { text: machines.length ? machines.map(line).join("\n") : "No sandboxes." };
      }
      const { usedUsd, limitUsd, projects } = sandboxes.cost(id);
      const each = [...projects].map(([one, usd]) => `- ${project(one)}: ${formatUsd(usd)}`);
      return {
        // i18n-exempt: words served to the crew, which stay English
        text: [
          `${formatUsd(usedUsd)} used of the ${formatUsd(limitUsd)} monthly limit, by list prices, with what running sandboxes may still cost.`,
          ...each,
        ].join("\n"),
      };
    },
  };
}
