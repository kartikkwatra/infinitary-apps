import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATION_KIND_NAMES,
  type IntegrationKind,
  type IntegrationSignInTarget,
  type IntegrationsView,
} from "@shared/integrations";
import type { IntegrationBinding } from "./binding";
import { IntegrationRefusal } from "./serviceTypes";

/**
 * What a kind that keeps each account's own client and sign-in (Google)
 * answers beside the rows: the client file kept for one account, and a
 * sign-in held because it came back as another account than its row's
 * (docs/integrations.md, "Google"). The service owns the rows; these read
 * and write only through the binding.
 */

/** The binding's refusal, as the person reads it. */
async function refusedAs<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new IntegrationRefusal(error instanceof Error ? error.message : String(error));
  }
}

/** A sign-in held as another account than its row's, for the person's answer (`IntegrationsView.otherAccount`). */
export function otherAccountOf(
  bindings: readonly IntegrationBinding[],
): Pick<IntegrationsView, "otherAccount"> {
  for (const binding of bindings) {
    const held = binding.otherAccount?.();
    if (held) return { otherAccount: { kind: binding.kind, ...held } };
  }
  return {};
}

/**
 * Keep the person's own client for a kind that signs in as one, from the
 * file its place gave them (Google's client file), for the account the
 * target names. The file's secret goes into Secrets inside the binding and
 * is never answered back; that account's next sign-in uses the client.
 */
export async function keepClientFile(
  bindings: readonly IntegrationBinding[],
  kind: IntegrationKind,
  file: string,
  target?: IntegrationSignInTarget,
): Promise<void> {
  const binding = bindings.find((entry) => entry.kind === kind);
  if (!binding?.keepClientFile)
    throw new IntegrationRefusal(
      m.integrationsClientFileNotTaken({ name: INTEGRATION_KIND_NAMES[kind] }),
    );
  const keep = binding.keepClientFile;
  await refusedAs(() => keep(file, target));
}

/** Forget the client kept for the kind's next account, which has not signed in yet. */
export async function forgetClient(
  bindings: readonly IntegrationBinding[],
  kind: IntegrationKind,
): Promise<void> {
  const forget = bindings.find((entry) => entry.kind === kind)?.forgetClient;
  if (!forget)
    throw new IntegrationRefusal(
      m.integrationsClientFileNotTaken({ name: INTEGRATION_KIND_NAMES[kind] }),
    );
  await refusedAs(forget);
}

/**
 * The person's answer to a sign-in that came back as another account than
 * its row (`IntegrationsView.otherAccount`): Add keeps it as a row of its
 * own, with nothing of the row it came from, and answers its id; Not now
 * lets it go. The row it came from stays as it was either way.
 */
export async function answerOtherAccount(
  bindings: readonly IntegrationBinding[],
  kind: IntegrationKind,
  add: boolean,
): Promise<string | undefined> {
  const binding = bindings.find((entry) => entry.kind === kind);
  if (!binding?.answerOtherAccount)
    throw new IntegrationRefusal(m.integrationsGoogleOtherAccountGone());
  const answer = binding.answerOtherAccount;
  return refusedAs(() => answer(add));
}

/**
 * The row a sign-in is for: the target's row, none for an account to add,
 * and with no target the kind's first row, as before kinds took several
 * accounts. A target whose row is gone is refused before the browser opens.
 */
export function signInRow<
  Row extends { binding: { kind: IntegrationKind }; connection: { id: string } },
>(
  rows: readonly Row[],
  kind: IntegrationKind,
  target: IntegrationSignInTarget | undefined,
): Row | undefined {
  if (!target) return rows.find((row) => row.binding.kind === kind);
  if ("add" in target) return undefined;
  const row = rows.find((each) => each.connection.id === target.connection);
  if (!row) throw new IntegrationRefusal(m.integrationsGoogleAccountGone());
  return row;
}

/** The browser wait of one account's sign-in: a row's, or the kind's next account's with none. */
export function signInAttempt(kind: IntegrationKind, row?: string): string {
  return `${kind}:${row ?? "next"}`;
}
