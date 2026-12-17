// Sign-in on the designed look drives src/core's SignInClient as src/core's own screen does: the same calls with the same arguments, the
// same checks before them, the same lines; a refused code shakes and empties, a right one seals and only then hands the session on, once.

import type { SignInCodeKind } from "@sylo/protocol/api/auth";
import { describe, expect, it, vi } from "vitest";
import type { Credential } from "../../../core/auth/credentials";
import { PENDING_MS, type PendingSignIn } from "../../../core/auth/pending-sign-in";
import { type FetchFn, type SignedIn, SignInClient, type SignInProblem, type SignInResult } from "../../../core/auth/sign-in-client";
import { codeWells, FIRST_VIEW, KEEP_MS, LINES, problemLine, RESEND_S, SignInFlow } from "./flow";

const CHALLENGE = "challenge-1";
const SIGNED_IN: SignedIn = { session: "session-secret", user: "user-1", backendToken: "b", edgeToken: "e", expires: 1 };

/** A backend that answers as the test says, and records each call as src/core's client would make it. */
function backend(codes: SignInCodeKind = "digits") {
  const calls: unknown[][] = [];
  const starts: SignInResult<string>[] = [];
  const verifies: SignInResult<SignedIn>[] = [];
  const client = {
    codes,
    startEmail: vi.fn(async (email: string) => {
      calls.push(["startEmail", email]);
      return starts.shift() ?? { ok: true as const, value: CHALLENGE };
    }),
    verifyEmail: vi.fn(async (challenge: string, code: string, identity?: string) => {
      calls.push(["verifyEmail", challenge, code, identity]);
      return verifies.shift() ?? { ok: true as const, value: SIGNED_IN };
    }),
  };
  return { client, calls, starts, verifies };
}

const refuse = (problem: SignInProblem) => ({ ok: false as const, problem });

function setup(
  options: { readonly identity?: string | undefined; readonly keep?: (credential: Credential) => Promise<void>; readonly codes?: SignInCodeKind } = {},
) {
  const identity = "identity" in options ? options.identity : "identity-key";
  const b = backend(options.codes);
  const signedIn: Credential[] = [];
  // what the device keeps of a code on its way: the last save, none after a forget
  const kept: { pending: PendingSignIn | undefined } = { pending: undefined };
  const pending = {
    save: (p: PendingSignIn) => {
      kept.pending = p;
    },
    forget: () => {
      kept.pending = undefined;
    },
  };
  const keep = options.keep;
  const flow = new SignInFlow(() => ({
    client: b.client,
    identity: async () => identity,
    onSignedIn: (c) => signedIn.push(c),
    pending,
    ...(keep ? { keep } : {}),
  }));
  return { ...b, flow, signedIn, kept };
}

async function atCode(options: Parameters<typeof setup>[0] = {}) {
  const s = setup(options);
  s.flow.typeEmail("  Someone@Example.com ");
  expect(await s.flow.sendCode()).toBe("sent");
  return s;
}

describe("the email step", () => {
  it("starts on the email, with no dev-token plate where there's a backend", () => {
    expect(setup().flow.view).toEqual(FIRST_VIEW);
  });

  it("asks for a code for an address the backend takes, and goes to the code step with the countdown started", async () => {
    const { flow, calls } = await atCode();
    // the address as typed: the client trims it, as it does for src/core's screen
    expect(calls).toEqual([["startEmail", "  Someone@Example.com "]]);
    expect(flow.view).toMatchObject({ step: "code", sentTo: "Someone@Example.com", code: "", status: "idle", left: RESEND_S, line: null, sending: false });
  });

  it("refuses an address the backend wouldn't take without asking it, and says how one looks", async () => {
    const s = setup();
    for (const address of ["", "someone", "someone@", "@example.com", `${"a".repeat(65)}@example.com`]) {
      s.flow.typeEmail(address);
      expect(await s.flow.sendCode()).toBe("invalid");
      expect(s.flow.view.line).toEqual({ text: LINES.enterEmail, tone: "danger" });
      expect(s.flow.view.step).toBe("email");
    }
    expect(s.calls).toEqual([]);
  });

  it("says why when the email couldn't be sent, stays on the address, and clears the line as the person types", async () => {
    const s = setup();
    s.starts.push(refuse("email_failed"));
    s.flow.typeEmail("someone@example.com");
    expect(await s.flow.sendCode()).toBe("failed");
    expect(s.flow.view).toMatchObject({ step: "email", sending: false, line: { text: problemLine("email_failed"), tone: "danger" } });
    s.flow.typeEmail("someone@example.co");
    expect(s.flow.view.line).toBeNull();
  });

  it("asks once however many times Continue is pressed while it's asking", async () => {
    const s = setup();
    s.flow.typeEmail("someone@example.com");
    const first = s.flow.sendCode();
    expect(s.flow.view.sending).toBe(true);
    expect(await s.flow.sendCode()).toBe("ignored");
    await first;
    expect(s.calls).toHaveLength(1);
  });

  it("does nothing without a backend", async () => {
    const signedIn: Credential[] = [];
    const flow = new SignInFlow(() => ({ client: undefined, identity: async () => undefined, onSignedIn: (c) => signedIn.push(c) }));
    flow.typeEmail("someone@example.com");
    expect(await flow.sendCode()).toBe("ignored");
    // with no backend the dev-token plate is out from the start, as on src/core's screen
    expect(flow.view.showsDevToken).toBe(true);
  });
});

describe("the code step", () => {
  it("sends a whole code at once with the challenge and this device's identity, seals, and hands the session on only at finish", async () => {
    const s = await atCode();
    await s.flow.typeCode("12");
    await s.flow.typeCode("1234");
    expect(s.calls).toHaveLength(1);
    await s.flow.typeCode("123456");
    expect(s.calls[1]).toEqual(["verifyEmail", CHALLENGE, "123456", "identity-key"]);
    expect(s.flow.view).toMatchObject({ status: "right", line: { text: LINES.confirmed, tone: "success" } });
    expect(s.signedIn).toEqual([]);
    s.flow.finish();
    s.flow.finish();
    expect(s.signedIn).toEqual([{ kind: "session", session: "session-secret", user: "user-1" }]);
    // the session's secret never reaches what the screen draws
    expect(JSON.stringify(s.flow.view)).not.toContain("session-secret");
    expect(JSON.stringify(s.flow.view)).not.toContain(CHALLENGE);
  });

  it("never sends a code that isn't six digits, as src/core's screen doesn't", async () => {
    const s = await atCode();
    await s.flow.verify("12345");
    expect(s.flow.view.line).toEqual({ text: LINES.enterCode, tone: "danger" });
    expect(s.calls).toHaveLength(1);
  });

  it("spends no try on a keystroke that leaves the same six (a whole code already in the wells)", async () => {
    const b = backend();
    const flow = new SignInFlow(() => ({ client: b.client, identity: async () => undefined, onSignedIn: () => {} }), {
      view: { step: "code", sentTo: "someone@example.com", code: "123456" },
      challenge: CHALLENGE,
    });
    await flow.typeCode("1234567");
    expect(flow.view.code).toBe("123456");
    expect(b.calls).toEqual([]);
  });

  it("names no device where this one can't enroll, as src/core's screen does", async () => {
    const s = setup({ identity: undefined });
    s.flow.typeEmail("someone@example.com");
    await s.flow.sendCode();
    await s.flow.typeCode("123456");
    expect(s.calls[1]).toEqual(["verifyEmail", CHALLENGE, "123456", undefined]);
  });

  it("reads a pasted or autofilled code whole, whatever is around it, and never spends a try on the same six again", async () => {
    const s = await atCode();
    s.verifies.push(refuse("wrong_code"));
    await s.flow.typeCode(" 123-456 ");
    expect(s.calls[1]).toEqual(["verifyEmail", CHALLENGE, "123456", "identity-key"]);
    expect(s.flow.view.code).toBe("123456");
    s.flow.settleWrong();
    await s.flow.typeCode("1234567");
    expect(s.flow.view.code).toBe("123456");
    await s.flow.typeCode("1234567");
    expect(s.calls).toHaveLength(3);
  });

  it("shakes a wrong code, holds still until the digits have dropped out, then empties for the next try", async () => {
    const s = await atCode();
    s.verifies.push(refuse("wrong_code"));
    await s.flow.typeCode("111111");
    expect(s.flow.view).toMatchObject({ status: "wrong", code: "111111", line: { text: problemLine("wrong_code"), tone: "danger" } });
    await s.flow.typeCode("2");
    expect(s.flow.view.code).toBe("111111");
    s.flow.settleWrong();
    expect(s.flow.view).toMatchObject({ status: "idle", code: "" });
    expect(s.signedIn).toEqual([]);
    s.flow.finish();
    expect(s.signedIn).toEqual([]);
  });

  it("shakes an expired code too, and lets a new one be asked for at once", async () => {
    const s = await atCode();
    s.verifies.push(refuse("code_expired"));
    await s.flow.typeCode("111111");
    expect(s.flow.view).toMatchObject({ status: "wrong", left: 0, line: { text: problemLine("code_expired") } });
  });

  it("doesn't shake what isn't the code's fault: the digits go and the line says what happened", async () => {
    for (const problem of ["network", "rate_limited", "unexpected"] as const) {
      const s = await atCode();
      s.verifies.push(refuse(problem));
      await s.flow.typeCode("111111");
      expect(s.flow.view).toMatchObject({ status: "idle", code: "", left: RESEND_S, line: { text: problemLine(problem), tone: "danger" } });
    }
  });

  it("checks one code at a time, and none once it was right", async () => {
    const s = await atCode();
    let answer: (r: SignInResult<SignedIn>) => void = () => {};
    s.client.verifyEmail.mockImplementationOnce(
      (challenge, code, identity) =>
        new Promise((resolve) => {
          s.calls.push(["verifyEmail", challenge, code, identity]);
          answer = resolve;
        }),
    );
    const checking = s.flow.typeCode("123456");
    await vi.waitFor(() => expect(s.calls).toHaveLength(2));
    expect(s.flow.view.status).toBe("checking");
    // the wells hold still while it's checked: nothing typed lands
    await s.flow.typeCode("1");
    expect(s.flow.view.code).toBe("123456");
    await s.flow.verify("123456");
    expect(s.flow.backToEmail()).toBe(false);
    answer({ ok: true, value: SIGNED_IN });
    await checking;
    await s.flow.verify("654321");
    await s.flow.typeCode("654321");
    expect(s.calls).toHaveLength(2);
    expect(s.flow.backToEmail()).toBe(false);
  });

  it("sends a new code to the same address only once the countdown has run out, and says so", async () => {
    const s = await atCode();
    expect(await s.flow.resend()).toBe(false);
    for (let i = 0; i < RESEND_S; i++) s.flow.tick();
    expect(s.flow.view.left).toBe(0);
    s.flow.tick();
    expect(s.flow.view.left).toBe(0);
    s.starts.push({ ok: true, value: "challenge-2" });
    await s.flow.typeCode("12");
    expect(await s.flow.resend()).toBe(true);
    expect(s.calls[1]).toEqual(["startEmail", "Someone@Example.com"]);
    expect(s.flow.view).toMatchObject({ code: "", left: RESEND_S, line: { text: LINES.newCode, tone: "tertiary" } });
    // the new code goes with the new challenge
    await s.flow.typeCode("123456");
    expect(s.calls[2]).toEqual(["verifyEmail", "challenge-2", "123456", "identity-key"]);
  });

  it("says why a new code couldn't be sent, and keeps the old challenge", async () => {
    const s = await atCode();
    for (let i = 0; i < RESEND_S; i++) s.flow.tick();
    s.starts.push(refuse("rate_limited"));
    expect(await s.flow.resend()).toBe(false);
    expect(s.flow.view).toMatchObject({ resending: false, line: { text: problemLine("rate_limited"), tone: "danger" } });
    await s.flow.typeCode("123456");
    expect(s.calls[2]).toEqual(["verifyEmail", CHALLENGE, "123456", "identity-key"]);
  });

  it("checks no code while a new one is on its way, so a code never goes with a challenge that is being replaced", async () => {
    const s = await atCode();
    for (let i = 0; i < RESEND_S; i++) s.flow.tick();
    let sent: (r: SignInResult<string>) => void = () => {};
    s.client.startEmail.mockImplementationOnce(
      (email) =>
        new Promise((resolve) => {
          s.calls.push(["startEmail", email]);
          sent = resolve;
        }),
    );
    const resending = s.flow.resend();
    expect(s.flow.view.resending).toBe(true);
    // the old code, typed while the new one is on its way: it goes nowhere and the wells hold still
    await s.flow.typeCode("111111");
    await s.flow.verify("111111");
    expect(s.calls.filter(([name]) => name === "verifyEmail")).toEqual([]);
    expect(s.flow.view).toMatchObject({ code: "", status: "idle" });
    sent({ ok: true, value: "challenge-2" });
    await resending;
    await s.flow.typeCode("222222");
    // one code checked, with the new challenge only
    expect(s.calls.filter(([name]) => name === "verifyEmail")).toEqual([["verifyEmail", "challenge-2", "222222", "identity-key"]]);
  });

  it("still hands the session on when the page goes away while the code is being checked, once", async () => {
    const s = await atCode();
    let answer: (r: SignInResult<SignedIn>) => void = () => {};
    s.client.verifyEmail.mockImplementationOnce(
      (challenge, code, identity) =>
        new Promise((resolve) => {
          s.calls.push(["verifyEmail", challenge, code, identity]);
          answer = resolve;
        }),
    );
    const checking = s.flow.typeCode("123456");
    await vi.waitFor(() => expect(s.calls).toHaveLength(2));
    // the page goes (the web's own back button, say): nothing to hand on yet
    s.flow.leave();
    expect(s.signedIn).toEqual([]);
    answer({ ok: true, value: SIGNED_IN });
    await checking;
    // the backend signed the person in: that session is never lost (src/core's screen hands it on whatever happened to the screen)
    expect(s.signedIn).toEqual([{ kind: "session", session: "session-secret", user: "user-1" }]);
    s.flow.finish();
    s.flow.leave();
    expect(s.signedIn).toHaveLength(1);
  });

  it("hands a sealed session on at once when the page goes before the seal closes", async () => {
    const s = await atCode();
    await s.flow.typeCode("123456");
    expect(s.signedIn).toEqual([]);
    s.flow.leave();
    expect(s.signedIn).toHaveLength(1);
    s.flow.leave();
    s.flow.finish();
    expect(s.signedIn).toHaveLength(1);
  });

  it("goes back to the address as typed, and a code typed after that goes nowhere", async () => {
    const s = await atCode();
    expect(s.flow.backToEmail()).toBe(true);
    expect(s.flow.view).toMatchObject({ step: "email", email: "  Someone@Example.com ", code: "" });
    await s.flow.verify("123456");
    expect(s.calls).toHaveLength(1);
  });
});

/** What a person may type, paste or have filled in that holds a digit: our cloud's code as it comes, dressed as a letter code, in any script. */
const WITH_DIGITS = [
  "1",
  "BCDF1",
  "123456",
  " 123-456 ",
  "BC123456",
  "BCDFGHJ1",
  "BCDF-1234",
  "１２３４５６",
  "BCDFGHJ１",
  "١٢٣٤٥٦",
  "BCDF-GHJ٣",
  "۱۲۳۴۵۶",
  "BCDFGHJ²",
  "Sylo sign-in code for someone@example.com: BCDF-GHJK (it works once, for 10 minutes)",
];

describe("the code step on a server of the person's own", () => {
  const atLetters = () => atCode({ codes: "letters" });

  it("takes eight letters: a code typed in lower case, with spaces or a hyphen, goes as its capitals once whole", async () => {
    const s = await atLetters();
    expect([s.flow.codes, codeWells(s.flow.codes), codeWells("digits")]).toEqual(["letters", 8, 6]);
    await s.flow.typeCode("bcdf");
    await s.flow.typeCode("bcdf-ghj");
    expect([s.flow.view.code, s.calls.length]).toEqual(["BCDFGHJ", 1]);
    await s.flow.typeCode("bcdf-ghjk");
    expect(s.calls[1]).toEqual(["verifyEmail", CHALLENGE, "BCDFGHJK", "identity-key"]);
    expect(s.flow.view).toMatchObject({ code: "BCDFGHJK", status: "right" });
  });

  it("pasted whole, goes at once, and a ninth letter spends no try on the same eight", async () => {
    const s = await atLetters();
    s.verifies.push(refuse("wrong_code"));
    await s.flow.typeCode(" BCDF GHJK\n");
    expect(s.calls[1]).toEqual(["verifyEmail", CHALLENGE, "BCDFGHJK", "identity-key"]);
    s.flow.settleWrong();
    await s.flow.typeCode("BCDFGHJK");
    await s.flow.typeCode("BCDFGHJKM");
    expect(s.calls).toHaveLength(3);
  });

  it("sends nothing for a text holding a digit, typed, pasted or filled in, in any script: the wells empty and the line says why", async () => {
    for (const typed of WITH_DIGITS) {
      const s = await atLetters();
      await s.flow.typeCode("BCDFGHJ");
      await s.flow.typeCode(typed);
      expect(s.calls, typed).toEqual([["startEmail", "  Someone@Example.com "]]);
      expect(s.flow.view, typed).toMatchObject({ code: "", status: "idle", line: { text: LINES.digitCode, tone: "danger" } });
      // asked to check it straight, as a screen that skipped the field would: still nothing sent
      await s.flow.verify(typed);
      expect(s.calls, typed).toHaveLength(1);
      expect(s.flow.view.line).toEqual({ text: LINES.digitCode, tone: "danger" });
    }
  });

  it("sends no letters outside its alphabet: with all eight in it says which letters its codes never have, keeps them to fix, and clears at the next change", async () => {
    const s = await atLetters();
    await s.flow.typeCode("ABCDEFG");
    expect([s.flow.view.code, s.flow.view.line]).toEqual(["ABCDEFG", null]);
    await s.flow.typeCode("ABCDEFGH");
    expect([s.flow.view.code, s.flow.view.line, s.calls.length]).toEqual(["ABCDEFGH", { text: LINES.outsideLetters, tone: "danger" }, 1]);
    // a ninth letter on the full wells changes nothing, the line included
    await s.flow.typeCode("ABCDEFGHJ");
    expect([s.flow.view.code, s.flow.view.line, s.calls.length]).toEqual(["ABCDEFGH", { text: LINES.outsideLetters, tone: "danger" }, 1]);
    await s.flow.typeCode("BCDFGHJ");
    expect([s.flow.view.code, s.flow.view.line, s.calls.length]).toEqual(["BCDFGHJ", null, 1]);
    await s.flow.typeCode("BCDFGHJK");
    expect(s.calls[1]).toEqual(["verifyEmail", CHALLENGE, "BCDFGHJK", "identity-key"]);
    expect(problemLine("digit_code")).toBe(LINES.digitCode);
  });

  it("never sends a code cut out of a longer paste: the wells keep what they held and the line says how many letters a code has", async () => {
    for (const pasted of ["BCDFGHJKM", "SYNC BCDFGHJK", "BCDFGHJKBCDFGHJK", " bcdf-ghjk-m "]) {
      const s = await atLetters();
      await s.flow.typeCode("BC");
      await s.flow.typeCode(pasted);
      expect([s.flow.view.code, s.flow.view.line, s.calls.length], pasted).toEqual(["BC", { text: LINES.enterLetters, tone: "danger" }, 1]);
    }
  });

  it("sends a code copied with a mark after it, and one pasted after full wells that hold a wrong one", async () => {
    const marked = await atLetters();
    await marked.flow.typeCode("BCDF-GHJK.");
    expect(marked.calls[1]).toEqual(["verifyEmail", CHALLENGE, "BCDFGHJK", "identity-key"]);
    const wrong = await atLetters();
    await wrong.flow.typeCode("ABCDEFGH");
    expect([wrong.flow.view.line?.text, wrong.calls.length]).toEqual([LINES.outsideLetters, 1]);
    await wrong.flow.typeCode("ABCDEFGHBCDF-GHJK");
    expect(wrong.calls[1]).toEqual(["verifyEmail", CHALLENGE, "BCDFGHJK", "identity-key"]);
  });

  it("makes no request at all for a text holding a digit, through the real client: only the start reaches the server", async () => {
    const asked: string[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      asked.push(`${new URL(url).pathname} ${String(init.body)}`);
      return new Response(JSON.stringify({ challenge: "AAAAAAAAAAAAAAAAAAAAAA" }), { status: 200 });
    };
    for (const typed of WITH_DIGITS) {
      asked.length = 0;
      const flow = new SignInFlow(() => ({
        client: new SignInClient("https://sylo.example.com", fetchFn, "letters"),
        identity: async () => undefined,
        onSignedIn: () => {},
      }));
      flow.typeEmail("someone@example.com");
      expect(await flow.sendCode()).toBe("sent");
      await flow.typeCode(typed);
      await flow.verify(typed);
      expect(asked, typed).toEqual(['/auth/email/start {"email":"someone@example.com"}']);
    }
  });

  it("is the unpinned path's as it was where the backend is Sylo's own: digits alone, and letters never kept", async () => {
    const s = await atCode();
    expect(s.flow.codes).toBe("digits");
    await s.flow.typeCode("BCDFGHJK");
    expect([s.flow.view.code, s.calls.length]).toEqual(["", 1]);
    await s.flow.typeCode("１２３４５６");
    expect([s.flow.view.code, s.calls.length, s.flow.view.line]).toEqual(["", 1, null]);
    await s.flow.typeCode("123456");
    expect(s.calls[1]).toEqual(["verifyEmail", CHALLENGE, "123456", "identity-key"]);
  });
});

describe("sent back to sign in once more", () => {
  it("goes back to the address for a new code once the sealed one was handed on, and never before", async () => {
    const s = await atCode();
    s.flow.again();
    expect(s.flow.view.step).toBe("code");
    await s.flow.typeCode("123456");
    s.flow.again();
    expect(s.flow.view).toMatchObject({ step: "code", status: "right" });
    s.flow.finish();
    s.flow.again();
    expect(s.flow.view).toMatchObject({ step: "email", email: "  Someone@Example.com ", status: "idle", code: "", line: null });
    // a new code, a new challenge: the sign-in goes as the first did
    s.starts.push({ ok: true, value: "challenge-2" });
    expect(await s.flow.sendCode()).toBe("sent");
    await s.flow.typeCode("654321");
    expect(s.calls.at(-1)).toEqual(["verifyEmail", "challenge-2", "654321", "identity-key"]);
    s.flow.finish();
    expect(s.signedIn).toHaveLength(2);
  });
});

describe("a dev token", () => {
  it("goes on with the token trimmed where it has a dev token's shape, and says what's wrong otherwise", () => {
    const s = setup();
    s.flow.showDevToken();
    expect(s.flow.view.showsDevToken).toBe(true);
    expect(s.flow.useDevToken()).toBe(false);
    expect(s.flow.view.line).toEqual({ text: LINES.devEmpty, tone: "danger" });
    s.flow.typeDevToken("short");
    expect(s.flow.useDevToken()).toBe(false);
    expect(s.flow.view.line).toEqual({ text: LINES.devMalformed, tone: "danger" });
    const token = "a".repeat(40);
    s.flow.typeDevToken(` ${token} `);
    expect(s.flow.useDevToken()).toBe(true);
    expect(s.signedIn).toEqual([{ kind: "dev", token }]);
    expect(s.calls).toEqual([]);
  });
});

describe("a code on its way across an app restart", () => {
  it("is kept once a code is sent, and opens the code step again as it was, with the countdown where it has got to", async () => {
    const first = await atCode();
    const kept = first.kept.pending;
    expect(kept).toMatchObject({ email: "Someone@Example.com", challenge: CHALLENGE });
    if (kept === undefined) throw new Error("nothing was kept");
    // a restart: a new flow for the same page, nothing typed
    const again = setup();
    expect(again.flow.restore(kept, kept.expires - PENDING_MS + 12_000)).toBe(true);
    expect(again.flow.view).toMatchObject({
      step: "code",
      email: "Someone@Example.com",
      sentTo: "Someone@Example.com",
      code: "",
      status: "idle",
      left: RESEND_S - 12,
      line: null,
    });
    // the code from the mail goes back with the kept challenge, and the sign-in goes as it would have without the restart
    await again.flow.typeCode("123456");
    expect(again.calls).toEqual([["verifyEmail", CHALLENGE, "123456", "identity-key"]]);
    expect(again.kept.pending).toBeUndefined();
    again.flow.finish();
    expect(again.signedIn).toEqual([{ kind: "session", session: "session-secret", user: "user-1" }]);
  });

  it("lets a new code be asked for at once when the countdown ran out while the person was away", async () => {
    const s = setup();
    expect(s.flow.restore({ email: "someone@example.com", challenge: CHALLENGE, expires: 1_000 + PENDING_MS }, 1_000 + 5 * 60_000)).toBe(true);
    expect(s.flow.view.left).toBe(0);
    s.starts.push({ ok: true, value: "challenge-2" });
    expect(await s.flow.resend()).toBe(true);
    expect(s.kept.pending).toMatchObject({ email: "someone@example.com", challenge: "challenge-2" });
  });

  it("keeps a wrong code on the code step with the line, and still has the code on its way kept", async () => {
    const s = await atCode();
    s.verifies.push(refuse("wrong_code"));
    await s.flow.typeCode("000000");
    expect(s.flow.view).toMatchObject({ step: "code", status: "wrong", line: { text: problemLine("wrong_code"), tone: "danger" } });
    s.flow.settleWrong();
    expect(s.flow.view).toMatchObject({ step: "code", status: "idle", code: "" });
    expect(s.kept.pending).toMatchObject({ challenge: CHALLENGE });
  });

  it("is forgotten when the person goes back to the address, when the code has expired, and when it was right", async () => {
    const back = await atCode();
    expect(back.flow.backToEmail()).toBe(true);
    expect(back.kept.pending).toBeUndefined();

    const expired = await atCode();
    expired.verifies.push(refuse("code_expired"));
    await expired.flow.typeCode("000000");
    expect(expired.kept.pending).toBeUndefined();

    const right = await atCode();
    await right.flow.typeCode("123456");
    expect(right.kept.pending).toBeUndefined();
  });

  it("never replaces an address being typed, a code being typed for, or a flow with no backend", async () => {
    const pending = { email: "someone@example.com", challenge: "challenge-9", expires: 1_000 + PENDING_MS };
    const typing = setup();
    typing.flow.typeEmail("someone-else@example.com");
    expect(typing.flow.restore(pending, 2_000)).toBe(false);
    expect(typing.flow.view).toMatchObject({ step: "email", email: "someone-else@example.com" });

    const coding = await atCode();
    expect(coding.flow.restore(pending, 2_000)).toBe(false);
    expect(coding.flow.view).toMatchObject({ step: "code", sentTo: "Someone@Example.com" });

    const none = new SignInFlow(() => ({ client: undefined, identity: async () => undefined, onSignedIn: () => {} }));
    expect(none.restore(pending, 2_000)).toBe(false);
    expect(none.view.step).toBe("email");
  });
});

// Oct 19: a development build reloaded during sign-in, and the person was back on the code step. The session the backend makes is kept on the
// device the moment the code is right, before the seal plays, so an app that ends or reloads then opens signed in; the code on its way is
// forgotten only after, so a restart always finds one or the other.
describe("a session the backend made, across an app restart", () => {
  const SESSION: Credential = { kind: "session", session: SIGNED_IN.session, user: SIGNED_IN.user };

  it("is kept the moment the code is right, while the code on its way is still kept, and handed on only when the seal closes", async () => {
    const seen: { credential: Credential; pendingKept: boolean }[] = [];
    const s = await atCode({
      keep: async (credential) => {
        seen.push({ credential, pendingKept: s.kept.pending !== undefined });
      },
    });
    await s.flow.typeCode("123456");
    expect(seen).toEqual([{ credential: SESSION, pendingKept: true }]);
    expect(s.kept.pending).toBeUndefined();
    // the seal still plays before the session goes on
    expect(s.signedIn).toEqual([]);
    s.flow.finish();
    expect(s.signedIn).toEqual([SESSION]);
  });

  it("forgets the code on its way only once the session is kept", async () => {
    let done: () => void = () => {};
    const s = await atCode({ keep: () => new Promise<void>((resolve) => (done = resolve)) });
    const checking = s.flow.typeCode("123456");
    await vi.waitFor(() => expect(s.flow.view.status).toBe("right"));
    expect(s.kept.pending).toBeDefined();
    done();
    await checking;
    expect(s.kept.pending).toBeUndefined();
  });

  it("still hands the session on, and forgets the code, when it couldn't be kept", async () => {
    const s = await atCode({ keep: () => Promise.reject(new Error("the store refused")) });
    await s.flow.typeCode("123456");
    expect(s.kept.pending).toBeUndefined();
    s.flow.finish();
    expect(s.signedIn).toEqual([SESSION]);
  });

  it("hands the session on at once when the page went while the code was checked, whatever the store does", async () => {
    vi.useFakeTimers();
    try {
      const s = await atCode({ keep: () => new Promise<void>(() => {}) });
      const checking = s.flow.typeCode("123456");
      s.flow.leave();
      await vi.waitFor(() => expect(s.signedIn).toEqual([SESSION]));
      // the code on its way waits for the store only so long, then goes
      expect(s.kept.pending).toBeDefined();
      await vi.advanceTimersByTimeAsync(KEEP_MS);
      await checking;
      expect(s.kept.pending).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes on past a store that never answers: the seal still hands the session on, and the code on its way goes after KEEP_MS", async () => {
    vi.useFakeTimers();
    try {
      const s = await atCode({ keep: () => new Promise<void>(() => {}) });
      const checking = s.flow.typeCode("123456");
      await vi.advanceTimersByTimeAsync(KEEP_MS - 1);
      expect(s.kept.pending).toBeDefined();
      await vi.advanceTimersByTimeAsync(1);
      await checking;
      expect(s.kept.pending).toBeUndefined();
      s.flow.finish();
      expect(s.signedIn).toEqual([SESSION]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps nothing for a code that wasn't right", async () => {
    const keep = vi.fn(async () => {});
    const s = await atCode({ keep });
    s.verifies.push(refuse("wrong_code"));
    await s.flow.typeCode("000000");
    expect(keep).not.toHaveBeenCalled();
    expect(s.kept.pending).toBeDefined();
  });
});
