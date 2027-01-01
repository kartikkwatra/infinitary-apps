import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";
import { SIGN_IN_RETURN_WORDS, type SignInReturns } from "../signInReturns";

type IntegrationHandlers = {
  [C in Extract<CoreInvokeChannel, `inf:integrations:${string}`>]: (
    ...args: InvokeRequest<C>
  ) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/** The core dispatcher validates requests and authority before these calls. */
export function integrationHandlers(
  services: Pick<
    CoreServices,
    "integrations" | "integrationInbox" | "integrationDiscord" | "cloudSandboxes" | "repos"
  >,
  signInReturns: SignInReturns | undefined,
  say: (text: string) => void,
): IntegrationHandlers {
  return {
    // Integrations (docs/integrations.md): Settings and app_change alike.
    "inf:integrations:list": () => services.integrations.view(),
    "inf:integrations:add": (server, how) =>
      services.integrations.add("mcp", server, how?.signIn === true, how?.attempt, how?.app),
    "inf:integrations:discord": async (request) => {
      if (request.ask === "add")
        return services.integrations.add("discord", { token: request.token });
      if (request.ask === "token")
        await services.integrationDiscord.replaceToken(request.id, request.token);
      else await services.integrationDiscord.chooseYou(request.id, request.member);
      return { view: services.integrations.changed() };
    },
    "inf:integrations:cloud": async (request) => {
      const { cloudSandboxes: cloud, repos } = services;
      if (request.ask === "add") {
        const { ask: _ask, ...account } = request;
        return services.integrations.add("cloud-sandboxes", account);
      }
      if (request.ask === "key") await cloud.setKey(request.id, request.key);
      else if (request.ask === "limits") cloud.setLimits(request.id, request.limits);
      else if (request.ask === "first") cloud.first(request.id);
      else {
        if (request.repoIds.some((id) => repos.get(id)?.kind !== "project"))
          // i18n-exempt: only a hand-made call names no project of the list
          throw new Error("No such project.");
        cloud.allow(request.ids, request.repoIds);
      }
      return { view: services.integrations.changed() };
    },
    "inf:integrations:sign-in-again": (id) => services.integrations.signInAgain(id),
    "inf:integrations:sign-in-page": (only) => services.integrations.openSignInPage(only?.attempt),
    "inf:integrations:sign-in": async (kind, consent, target) => {
      const signedIn = await services.integrations.signIn(kind, consent, target);
      // Adding the inbox turns its rule on with it (docs/integrations.md, "The inbox").
      if (kind === "inbox") services.integrationInbox.added(say);
      return signedIn;
    },
    // What a browser on the computer the person is at brought back to a
    // sign-in waiting here (docs/view.md, "A sign-in that returns to the
    // first mate's computer").
    "inf:integrations:sign-in-return": ({ id, address }) => {
      if (!signInReturns) throw new Error(SIGN_IN_RETURN_WORDS.gone);
      return signInReturns.deliver(id, address);
    },
    "inf:integrations:sign-in-cancel": (only) => {
      services.integrations.cancelSignIn(only?.attempt);
      return services.integrations.view();
    },
    "inf:integrations:inbox-link": () => {
      services.integrationInbox.link();
      return services.integrations.changed();
    },
    "inf:integrations:configure": (id, patch) =>
      "runs" in patch
        ? services.integrations.editRuns(id, patch.runs, patch.expected)
        : services.integrations.configure(id, patch),
    "inf:integrations:rule": (id, action, allowed, expected) =>
      services.integrations.setRule(id, action, allowed, expected),
    "inf:integrations:group-rule": (id, effect, allowed, expected) =>
      services.integrations.setGroupRule(id, effect, allowed, expected),
    "inf:integrations:places": () => services.integrations.places(),
    "inf:integrations:forget-place": (id, action, scope) =>
      services.integrations.forgetPlace(id, action, scope),
    "inf:integrations:remove": (id) => services.integrations.remove(id),
    "inf:integrations:check": (id) => services.integrations.check(id),
    "inf:integrations:secret": (id, slot, value) =>
      services.integrations.setSecret(id, slot, value),
    "inf:integrations:client": (kind, file, target) =>
      services.integrations.keepClient(kind, file, target),
    "inf:integrations:forget-client": (kind) => services.integrations.forgetClient(kind),
    "inf:integrations:other-account": (kind, { add }) =>
      services.integrations.answerOtherAccount(kind, add),
  };
}
