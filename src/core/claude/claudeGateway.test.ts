import { expect, it } from "vitest";
import { failureSaid } from "./claudeGateway";
import { withoutPrivateValues } from "./claudePersonEnv";

/**
 * Outside issue #2408's review: a stand-in key can be any word, and taking it
 * out of the whole message changed the fields a failure's class is read from,
 * or left JSON nobody could read. The messages have the client's own shape
 * for a gateway's 401.
 */
it.each(["true", "1234", "result", "error", "authentication_failed"])(
  "takes the key %s out of a failed turn's words and leaves every other field",
  (key) => {
    const shown = withoutPrivateValues({ ANTHROPIC_AUTH_TOKEN: key });
    const result = {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      duration_ms: 1234,
      api_error_status: 401,
    };
    expect(
      failureSaid({ ...result, result: `Unknown <${key}>`, errors: [`Refused <${key}>`] }, shown),
    ).toEqual({ ...result, result: "Unknown <[key]>", errors: ["Refused <[key]>"] });

    const assistant = { type: "assistant", error: "authentication_failed", request_id: "req_1234" };
    const said = (words: string) => ({
      ...assistant,
      message: { role: "assistant", content: [{ type: "text", text: words }] },
    });
    expect(failureSaid(said(`Unknown <${key}>`), shown)).toEqual(said("Unknown <[key]>"));
  },
);
