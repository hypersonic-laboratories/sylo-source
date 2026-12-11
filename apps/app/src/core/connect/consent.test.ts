// Runs the connectors spec's `check_consent` and `check_connect_link` vectors against the app's checks of a consent URL and a Composio
// Connect Link, and checks that a connector this build doesn't list is never opened, nor a link for one without a Composio binding.
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import vectors from "../../../../../docs/specs/connectors/v1.vectors.json" with { type: "json" };
import { connectLinkCheck, consentCheck, consentProblem } from "./consent.ts";

const file = parseVectorFile(JSON.stringify(vectors), "connectors", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "connect core (apps/app)";
const ours = file.cases.filter((vector) => vector.operation === "check_consent" || vector.operation === "check_connect_link");

describe(`connectors ${file.version.major}.${file.version.minor}, as the app checks a consent URL`, () => {
  test.for(ours)("$id", (vector) => {
    const url = vector.inputs.text("url");
    const problem =
      vector.operation === "check_connect_link"
        ? connectLinkCheck({ origin: vector.inputs.text("origin"), url })
        : consentCheck({ authorize: vector.inputs.text("authorize"), callback: vector.inputs.text("callback"), url });
    if ("error" in vector) {
      expect(problem).toBe(vector.error);
    } else {
      expect(vector.expected.get("accepted")).toBe(true);
      expect(problem).toBeUndefined();
    }
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map((vector) => vector.id));
  });

  test("checks a provider's URL against the endpoint this build lists for it, and opens none for a provider it doesn't list", () => {
    const [accepted] = ours.filter((vector) => vector.operation === "check_consent" && !("error" in vector));
    const url = accepted?.inputs.text("url") ?? "";
    const callback = accepted?.inputs.text("callback") ?? "";
    expect(consentProblem("gmail", url, callback)).toBeUndefined();
    expect(consentProblem("gmail", url, "https://edge.example.org/oauth/callback")).toBe("wrong_redirect");
    expect(consentProblem("example-mail", url, callback)).toBe("unknown_provider");
  });

  test("opens a Connect Link only for a connector whose entry has a Composio binding, on the origin this build lists", () => {
    const link = "https://connect.composio.dev/link/ln_example123";
    const callback = "https://edge.example.com/oauth/callback";
    expect(consentProblem("gmail", link, callback)).toBeUndefined();
    expect(consentProblem("outlook", link, callback)).toBeUndefined();
    expect(consentProblem("gmail", "https://connect.composio.dev.example.com/link/ln_example123", callback)).toBe("wrong_endpoint");
    // Outlook has its own client too (rule 103): its own consent URL is checked as Gmail's is, and another provider's is nothing it opens.
    expect(consentProblem("outlook", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=s", callback)).toBe("wrong_redirect");
    expect(consentProblem("outlook", "https://accounts.google.com/o/oauth2/v2/auth?state=s", callback)).toBe("wrong_endpoint");
    expect(consentProblem("example-mail", link, callback)).toBe("unknown_provider");
  });
});
