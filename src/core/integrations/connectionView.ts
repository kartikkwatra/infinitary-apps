import type { IntegrationView } from "@shared/integrations";
import type { IntegrationConnection } from "./binding";

/** What a row says of its connection exactly as the binding gave it, each only when there is something to say. */
export function connectionFacts(connection: IntegrationConnection): Partial<IntegrationView> {
  const { door, signIn, firstSignIn, held, blocked, outOfCredits, discord, cloud } = connection;
  return {
    ...(door ? { door } : {}),
    ...(signIn ? { signIn: true } : {}),
    ...(firstSignIn ? { firstSignIn: true } : {}),
    ...(held ? { held } : {}),
    ...(blocked ? { blocked: true } : {}),
    ...(outOfCredits ? { outOfCredits: true } : {}),
    ...(discord ? { discord } : {}),
    ...(cloud ? { cloud } : {}),
  };
}
