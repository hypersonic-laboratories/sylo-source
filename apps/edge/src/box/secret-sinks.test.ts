// The password of a login kept "On its own", planted and followed end to end in workerd: it reaches the box's field, and is then looked for in everything
// the person's object says or writes (test-secret-sinks.ts). signin-code.test.ts follows an emailed code the same way, and payments.test.ts a card.
import { FakeGmail } from "@sylo/cli/fake-gmail";
import { GMAIL } from "@sylo/connectors/providers";
import { FAKE_GMAIL_CLIENT, FakeProviderServer } from "@sylo/connectors/testing";
import type { FillKey } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_PASSWORD, podCopy } from "../test-pod.ts";
import { holding, searchedAll, sinksOf, watchSeals } from "./test-secret-sinks.ts";
import { type Answer, type FakeBroker, LOGIN, type Mocked, setUp, signin, WAIT_MS } from "./test-signin.ts";
import { cryptoCore, START, serving, spyOnModel } from "./test-signin-code.ts";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));
// a press is judged against what the person asked: here the judge reads every press as one that commits nothing
vi.mock("../model/press-judge.ts", async (original) => ({
  ...(await original<typeof import("../model/press-judge.ts")>()),
  pressJudgeFromEnv: () => async () => "none",
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const TEST_MS = WAIT_MS * 3;
/** A broker whose password field takes a saved login under a fill key of the task's, and notes each password that reached the field. */
function loginBroker(typed: (string | null)[]): (broker: FakeBroker) => void {
  return (broker) => {
    broker.marked = true;
    broker.minor = 6;
    let key: FillKey | undefined;
    const fill = new Uint8Array(16).fill(9);
    const place = { field: "password", origin: "https://login.example.com", top: "https://www.example.com" } as const;
    broker.offerAnswer = (args): Answer => {
      const made = cryptoCore().createFillKey({ run: String(args.run), start: START });
      if (!made.ok) {
        throw new Error(`no fill key: ${made.code}`);
      }
      key = made.fillKey;
      return { outcome: "done", text: JSON.stringify({ ...place, fill: encodeBase64url(fill), key: encodeBase64url(key.key), username: true }) };
    };
    broker.fillAnswer = (sealed): Answer => {
      const open = key?.openFill({ ...place, fill, sealed: decodeBase64url(String(sealed)) ?? new Uint8Array(), now: Date.now() });
      if (open?.ok !== true || open.kind !== "login") {
        return { outcome: "refused", code: "bad_seal" };
      }
      typed.push(open.password);
      return { outcome: "done", text: JSON.stringify({ filled: 2 }) };
    };
  };
}

describe("a secret of a browser task", () => {
  it("that is a kept login's password reaches the box's field and nothing else: no model, checkpoint, frame, log, storage or backend", {
    timeout: TEST_MS,
  }, async () => {
    const typed: (string | null)[] = [];
    const sealed = watchSeals();
    const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
    const world = await setUp(mocked, serving(server), LOGIN, {
      configure: loginBroker(typed),
      logins: true,
      // the task reads the page again once it is signed in
      task: [{ commands: ['sylo browser type --ref e2 --text "hunter2"'] }, { commands: ["sylo browser observe"] }, { text: ["You're signed in."] }],
      minor: CAPS_MINOR,
      // devices that say they can't answer for the Vault now, so the pod answers with no wait for one
      caps: ["signin_hold", "vault_pod"],
    });
    // the older app says nothing of what it can answer, and would be waited for
    world.older.close();
    const saw = spyOnModel(mocked);
    world.phone.send(podCopy(world.person).put);
    await world.phone.until((frame) => frame.type === "pod_logins" && frame.logins.length === 1, WAIT_MS);

    world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
    await signin(world.phone, "filled");
    await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
    expect(typed).toEqual([FIXTURE_PASSWORD]);

    const sinks = await sinksOf(world, saw, sealed);
    searchedAll(sinks);
    expect(holding(sinks, FIXTURE_PASSWORD)).toEqual([]);
  });
});
