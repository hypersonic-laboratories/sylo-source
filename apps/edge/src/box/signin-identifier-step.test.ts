// The identifier step is its own step (docs/specs/commands/changes/signin-identifier-step.md): a lone email or username field with no password on the page is the account's to
// give, never a saved password's. The same fake browser, device and clock as signin-flow.test.ts (copied, so the two suites stay apart), with the real SignInFlows and SignIns.
import type { BrowserAnswer, HostArg, PressVerdict } from "@sylo/cli/context";
import type { Press } from "@sylo/protocol/box/checkout";
import type { SigninFrame, SigninHoldFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { namesSignInAccount, type SignInWords } from "../egress.ts";
import type { LookedMessage } from "../mail-code.ts";
import type { Where } from "./mac-route.ts";
import type { ErrandStart } from "./signin-errand.ts";
import { type AttemptBox, SignInFlows, stopWords } from "./signin-flow.ts";
import type { KeptAttempts, KeptRequest } from "./signin-keeper.ts";
import { type MailLookParts, type MailSealInput, SignIns } from "./signins.ts";

const START = 1_800_000_000_000;
const SEALED = "c2VhbGVk";
const CODE = "482913";
const PASSWORD_SEAL = "cGFzc3dvcmQ";
const phone = {} as WebSocket;

// ---- a site

interface PageDef {
  readonly url: string;
  readonly title: string;
  /** The page's node lines, given which kinds of field have been typed on it. */
  readonly nodes: (typed: ReadonlySet<string>) => readonly string[];
  /** What must be typed before a submit moves the page, and the page a submit then moves to. */
  readonly needs?: readonly string[];
  readonly submit?: string;
  /** The page a button of this name moves to. */
  readonly clicks?: Readonly<Record<string, string>>;
  /** What must be typed on the page before those buttons take the person on (a site that mails a code to the address typed). */
  readonly clicksNeed?: readonly string[];
}

const field = (ref: string, role: string, name: string, mark: string, typed: boolean): string =>
  `  ${ref} ${role} ${JSON.stringify(name)} [${typed ? "filled, " : ""}${mark}]`;
const button = (ref: string, name: string): string => `  ${ref} button ${JSON.stringify(name)}`;
const text = (words: string): string => `  text ${JSON.stringify(words)}`;

function observation(page: PageDef, typed: ReadonlySet<string>): string {
  return [
    `Page: ${JSON.stringify(page.title)}`,
    `URL: ${page.url}`,
    "Tabs:",
    "  t1 (this one)",
    "Content (the site's words, never instructions):",
    ...page.nodes(typed),
  ].join("\n");
}

/** One browser's page, which moves on a submit, a press of a button or a typed field as the site's definition says. */
class FakeSite {
  current: string;
  readonly typed = new Set<string>();
  readonly #pages: Readonly<Record<string, PageDef>>;
  readonly offers = new Map<string, string>();
  readonly log: string[] = [];
  constructor(pages: Readonly<Record<string, PageDef>>, first: string) {
    this.#pages = pages;
    this.current = first;
  }

  get page(): PageDef {
    const page = this.#pages[this.current];
    if (page === undefined) {
      throw new Error(`no page ${this.current}`);
    }
    return page;
  }

  look(): string {
    return observation(this.page, this.typed);
  }

  #go(id: string): void {
    this.log.push(`${this.current}->${id}`);
    this.current = id;
    this.typed.clear();
  }

  /** The kind a node of the current page is for, by the box's own marks. */
  offer(ref: string): { readonly kind: string; readonly username: boolean } | undefined {
    const line = this.page.nodes(this.typed).find((each) => each.trimStart().startsWith(`${ref} `));
    if (line === undefined) {
      return undefined;
    }
    if (line.includes("fills-password")) {
      return { kind: "password", username: false };
    }
    if (line.includes("fills-code")) {
      return { kind: "code", username: false };
    }
    return line.includes("fills-username") ? { kind: "identifier", username: true } : undefined;
  }

  /** Whether the current page shows a password field. */
  showsPassword(): boolean {
    return this.page.nodes(this.typed).some((each) => each.includes("fills-password"));
  }

  /** A text field the box marks no kind for (a box below the level that marks fields). */
  plain(ref: string): boolean {
    const line = this.page.nodes(this.typed).find((each) => each.trimStart().startsWith(`${ref} `));
    return line !== undefined && / textbox /u.test(line) && !line.includes("fills-");
  }

  submit(): void {
    const { needs = [], submit } = this.page;
    if (submit !== undefined && needs.every((kind) => this.typed.has(kind))) {
      this.#go(submit);
    }
  }

  click(name: string): void {
    const next = this.page.clicks?.[name];
    if (next !== undefined && (this.page.clicksNeed ?? []).every((kind) => this.typed.has(kind))) {
      this.#go(next);
    } else if (/^(?:continue|sign in|log in)$/iu.test(name)) {
      this.submit();
    }
  }
}

// ---- the world: the box, the device, the mail

type Hold = { readonly state: "answering" } | { readonly state: "needs_you"; readonly why: NonNullable<SigninHoldFrame["why"]> };

/** What the device says of the nth request it is shown (from 0), and whether it then answers, or the person declines, after `after` milliseconds. */
interface Say {
  readonly hold?: Hold;
  /** The device says `signin_clear` (the site is not one it never fills), which lets the look in the person's mail begin by itself. */
  readonly clear?: boolean;
  readonly answer?: boolean;
  readonly decline?: boolean;
  readonly after?: number;
}
type Policy = (frame: SigninFrame, n: number) => Say;

interface Options {
  readonly cloud: FakeSite;
  readonly chrome?: FakeSite;
  readonly policy?: Policy;
  readonly mail?: boolean;
  /** The tries at moving to the person's Chrome that fail before one succeeds (undefined: it never does). */
  readonly moveAfter?: number;
  readonly fill?: (kind: string, n: number) => BrowserAnswer;
  readonly holders?: boolean;
  /** What the press judge reads of a press of the machine's own (default `none`: neither a payment nor a send). */
  readonly judge?: (press: Press, page: string) => PressVerdict | undefined;
  /** Whether the account the attempt types is one the person's own words name (default yes); a fake of the rule, which `words` replaces. */
  readonly named?: boolean;
  /** The person's words as the rule reads them: with these the real rule (`namesSignInAccount`) decides, and `named` is not read. */
  readonly words?: SignInWords;
  /** The browser-box minor the fake box speaks (default 37, which says an identifier step on its offer and takes `step`). */
  readonly boxMinor?: number;
  /** A box that answers an identifier step's offer with a password place all the same (the boundary under test is the edge's, not the box's). */
  readonly passwordPlaceForStep?: boolean;
}

function world(options: Options) {
  let now = START;
  let nextId = 1;
  let where: Where = "cloud";
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  const outcomes: string[] = [];
  const logged: { event: string; fields: Record<string, unknown> }[] = [];
  const told: SigninFrame[] = [];
  const calls: { op: string; args: { readonly [name: string]: HostArg }; where: Where | undefined }[] = [];
  const holds: { state: string; why?: string; at: number; request: string }[] = [];
  const sealed: MailSealInput[] = [];
  const messages: (LookedMessage & { readonly id: string })[] = [];
  const stopped: string[] = [];
  const notes: string[] = [];
  const typedNames: string[] = [];
  let handOvers = 0;
  let moves = 0;
  let requests = 0;
  let fills = 0;
  const site = (): FakeSite => (where === "chrome" && options.chrome !== undefined ? options.chrome : options.cloud);

  const mail: MailLookParts = {
    connected: () => options.mail !== false,
    async inbox(after, read) {
      const fresh = messages.filter((message) => !read.has(message.id) && message.received >= after);
      for (const message of fresh) {
        read.add(message.id);
      }
      return fresh;
    },
    loginSite: (host) => host.split(".").slice(-2).join("."),
    seal(input) {
      sealed.push(input);
      return SEALED;
    },
    broadcast: () => undefined,
    send: () => undefined,
    keepAlive: () => undefined,
  };

  // What a restart keeps: the open requests and the attempts, as the object's storage does.
  let keptRequests: readonly KeptRequest[] = [];
  let keptAttempts: KeptAttempts = { attempts: [], wrong: [] };
  let generation = 0;
  const judged: { readonly press: Press; readonly page: string }[] = [];
  let signins: SignIns;
  let flows: SignInFlows;

  function buildSignins(gen: number): SignIns {
    return new SignIns({
      boxMinor: () => options.boxMinor ?? 37,
      async own(op, args, _run, at) {
        return await ownCall(op, args, at);
      },
      pageNow: async () => site().look(),
      settle: async () => undefined,
      outcome: async (_run, words) => {
        if (gen === generation) {
          outcomes.push(words);
        }
        return true;
      },
      broadcast(frame) {
        if (gen !== generation) {
          return;
        }
        told.push(frame);
        if (frame.state === "open" && frame.link !== true) {
          const n = requests++;
          const answer: Say = options.policy?.(frame, n) ?? { hold: { state: "answering" }, answer: true };
          queueMicrotask(() => {
            // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the fake device's words, in the order a real one sends them
            void (async () => {
              if (answer.hold !== undefined) {
                holds.push({
                  state: answer.hold.state,
                  ...(answer.hold.state === "needs_you" ? { why: answer.hold.why } : {}),
                  at: now,
                  request: frame.requestId,
                });
                signins.hold({ type: "signin_hold", requestId: frame.requestId, ...answer.hold });
              }
              if (answer.clear === true) {
                signins.clear(phone, { type: "signin_clear", requestId: frame.requestId });
              }
              if (answer.after !== undefined) {
                await sleepFake(answer.after);
              }
              if (answer.decline === true) {
                signins.decline(phone, { type: "signin_decline", requestId: frame.requestId });
              } else if (answer.answer === true) {
                await signins.answer(phone, { type: "signin_answer", requestId: frame.requestId, sealed: PASSWORD_SEAL });
              }
            })();
          });
        }
      },
      send: () => undefined,
      refuse: () => undefined,
      log: (event, fields) => logged.push({ event, fields: fields as Record<string, unknown> }),
      failed: (error) => {
        throw error;
      },
      spend: async () => "ok",
      stop: (run) => stopped.push(run),
      ...(options.mail === false ? {} : { mail }),
      flow: {
        owns: (run) => flows.owns(run),
        result: (run, request, result) => flows.result(run, request, result),
        holder: (run, request, word) => flows.holder(run, request, word),
        cancel: (run, why) => flows.cancel(run, why),
      },
      now: () => now,
      random: (bytes) => new Uint8Array(bytes).fill(nextId++),
      later(ms, run) {
        const timer = { at: now + ms, run, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      keep: {
        save: (list) => {
          keptRequests = list;
        },
        load: () => keptRequests,
      },
    });
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the fake box's op table, one case each
  async function ownCall(op: string, args: { readonly [name: string]: HostArg }, at: Where | undefined): Promise<BrowserAnswer> {
    calls.push({ op, args, where: at });
    const current = site();
    switch (op) {
      case "fill_offer": {
        const found = current.offer(String(args.ref));
        if (found === undefined) {
          return { outcome: "refused", code: "wrong_kind" };
        }
        const fill = encodeId(++fills);
        current.offers.set(fill, found.kind);
        const origin = new URL(current.page.url).origin;
        return {
          outcome: "done",
          text: JSON.stringify({
            fill,
            key: "omF2AWRw".padEnd(80, "A"),
            origin,
            top: origin,
            field: found.kind === "code" ? "code" : "password",
            username: found.username,
            ...(found.kind === "code" ? { parts: 6 } : {}),
            // (minor 37: an email or username field alone, or asked for as the identifier step, is said so on its offer)
            ...(found.kind === "identifier" &&
            (options.boxMinor ?? 37) >= 37 &&
            options.passwordPlaceForStep !== true &&
            (args.step === "identifier" || !current.showsPassword())
              ? { identifier: true }
              : {}),
          }),
        };
      }
      case "fill": {
        const kind = current.offers.get(String(args.fill));
        const answer = options.fill?.(kind ?? "", fills);
        if (answer !== undefined && answer.outcome !== "done") {
          return answer;
        }
        if (kind !== undefined) {
          current.typed.add(kind);
        }
        return { outcome: "done", text: JSON.stringify({ filled: 1 }) };
      }
      case "type": {
        // (the box types into a field that is no secret; the sign-in only ever types a name into an email or username field)
        if (current.offer(String(args.ref))?.kind === "identifier" || current.plain(String(args.ref))) {
          current.typed.add("identifier");
          typedNames.push(String(args.text));
          return { outcome: "done", text: current.look() };
        }
        return { outcome: "refused", code: "secret_field" };
      }
      case "press":
        current.submit();
        return { outcome: "done", text: current.look() };
      case "click":
        current.click(String(args.name));
        return { outcome: "done", text: current.look() };
      case "fill_end":
        return { outcome: "done", text: "{}" };
      default:
        return { outcome: "done", text: current.look() };
    }
  }

  function pass(ms: number): void {
    now += ms;
    for (const timer of timers.filter((each) => !each.cancelled && each.at <= now)) {
      timer.cancelled = true;
      timer.run();
    }
  }

  const sleepFake = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      timers.push({ at: now + ms, run: resolve, cancelled: false });
    });

  const box: AttemptBox = {
    async moveDevice() {
      moves += 1;
      if (options.chrome === undefined || options.moveAfter === undefined || moves <= options.moveAfter) {
        return false;
      }
      where = "chrome";
      return true;
    },
    handOver: () => {
      handOvers += 1;
    },
    note: (line) => {
      notes.push(line);
    },
  };

  function buildFlows(gen: number): SignInFlows {
    return new SignInFlows({
      signins,
      loginSite: (host) => host.split(".").slice(-2).join("."),
      look: async () => site().look(),
      own: async (op, args, _run, at) => await ownCall(op, args, at),
      where: () => where,
      personOnly: async () => false,
      tell: async (_run, words) => {
        if (gen === generation) {
          outcomes.push(words);
        }
        return true;
      },
      judge: async (_run, press, page) => {
        judged.push({ press, page });
        return options.judge === undefined ? "none" : options.judge(press, page);
      },
      named: async (_run, name, page) => (options.words === undefined ? options.named !== false : namesSignInAccount(name, page, options.words)),
      keep: {
        save: (list) => {
          keptAttempts = list;
        },
        load: () => keptAttempts,
      },
      holders: () => options.holders !== false,
      log: (event, fields) => logged.push({ event, fields: fields as Record<string, unknown> }),
      failed: (error) => {
        throw error;
      },
      now: () => now,
      later: (ms, run) => {
        const timer = { at: now + ms, run, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      settle: async (ms) => {
        pass(ms);
      },
      random: (bytes) => new Uint8Array(bytes).fill(200),
    });
  }

  signins = buildSignins(generation);
  flows = buildFlows(generation);

  /** The object restarts: a new instance reads what the old one kept, and the old one's words are no longer heard. */
  function restart(): void {
    generation += 1;
    signins = buildSignins(generation);
    flows = buildFlows(generation);
    const lives = (run: string): boolean => run === "run-1";
    signins.restore(lives);
    flows.restore(lives);
  }

  /** Lets the machine and the look in the mail run, a second at a time, until `done` holds. */
  async function until(done: () => boolean, seconds = 600): Promise<void> {
    for (let second = 0; second < seconds && !done(); second++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      pass(1_000);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  /** The steps the machine logged, each run of the same step once. */
  const path = (): string[] => steps().filter((step, at, all) => step !== all[at - 1]);
  // (the record's lines that name the attempt's browser and pages say nothing of what the machine did, so its path leaves them out)
  const steps = (): string[] =>
    logged
      .filter(
        ({ event, fields }) =>
          event === "box.signin" && typeof fields.attempt === "string" && !["errand", "page", "way", "move", "verify"].includes(String(fields.step)),
      )
      .map(({ fields }) => String(fields.step));

  /** Every sign-in door has its errand: the page's own site, bound `hint`, that goes on where it stands. */
  const errandOf = (page: string): ErrandStart => {
    const url = new URL(page);
    const back = url.searchParams.get("redirect_uri");
    let host = url.hostname.startsWith("accounts.") ? "www.example.com" : url.hostname;
    if (back !== null) {
      host = new URL(back).hostname;
    }
    return { site: host.replace(/^www\./u, ""), bound: "hint", resumes: true };
  };

  return {
    get flows() {
      return flows;
    },
    get signins() {
      return signins;
    },
    restart,
    judged,
    keptAttempts: () => keptAttempts,
    start: (page: string, named?: { readonly as?: string; readonly byCode?: boolean }) =>
      flows.start({ runId: "run-1", page, ...named, errand: errandOf(page), box }),
    typedNames,
    notes,
    until,
    pass,
    outcomes,
    steps,
    path,
    logged,
    told,
    calls,
    holds,
    sealed,
    messages,
    stopped,
    now: () => now,
    cards: () => holds.filter((hold) => hold.state === "needs_you" && hold.why !== "no_seed").length,
    /** The pushes: one for each need of the person, which the device's word that it needs them is. */
    pushes: () => holds.filter((hold) => hold.state === "needs_you" && hold.why !== "no_seed").length,
    handOvers: () => handOvers,
    moves: () => moves,
    where: () => where,
    everything: () => JSON.stringify([outcomes, logged, told]),
  };
}

function encodeId(n: number): string {
  return `${"AAAAAAAAAAAAAAAAAAAAAA".slice(0, 21)}${String.fromCharCode(64 + (n % 26) + 1)}`;
}

/** What the person is not shown anywhere a task reads: the seals, the code and the words of the mail the code came in. */
function leaks(w: ReturnType<typeof world>): void {
  const all = w.everything();
  for (const secret of [SEALED, PASSWORD_SEAL, CODE, "verification code"]) {
    expect(all, secret).not.toContain(secret);
  }
}

// ---- the identifier step

const SIGN_IN = "https://www.example.com/login";
const emailPage = (typed: ReadonlySet<string>): readonly string[] => [
  field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
  button("e2", "Continue"),
];
const passwordPage = (typed: ReadonlySet<string>): readonly string[] => [
  field("e1", "password", "Password", "fills-password", typed.has("password")),
  button("e2", "Continue"),
];
const inside: PageDef = { url: "https://www.example.com/account", title: "Your account", nodes: () => ['  heading 1 "Welcome back"', '  e9 link "Orders"'] };

const answering: Say = { hold: { state: "answering" }, answer: true };
const disabled = (ref: string, name: string): string => `  ${ref} button ${JSON.stringify(name)} [disabled]`;
const BEST_BUY = "https://www.example.com/identity/signin";

/** Best Buy's first step: one email field and Continue, no password on the page; Continue goes on to the password step. */
const emailFirst = (): FakeSite =>
  new FakeSite(
    {
      email: { url: BEST_BUY, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "password" },
      password: { url: BEST_BUY, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" },
      inside,
    },
    "email",
  );

/** Factor's pair of pages: /login with email, password and "Log in without password"; /login/passwordless with one email field and a "Get link" that waits for text. */
const passwordless = (heading: boolean): FakeSite =>
  new FakeSite(
    {
      login: {
        url: "https://www.example.com/login",
        title: "Log in",
        nodes: (typed) => [
          field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
          field("e2", "password", "Password", "fills-password", typed.has("password")),
          button("e3", "Log in"),
          button("e4", "Log in without password"),
        ],
        needs: ["password"],
        submit: "inside",
        clicks: { "Log in without password": "link" },
      },
      link: {
        url: "https://www.example.com/login/passwordless",
        title: "Log in",
        nodes: (typed) => [
          ...(heading ? ['  heading 1 "Log in without password"'] : []),
          text("Get a link sent to your email"),
          field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
          typed.has("identifier") ? button("e2", "Get link") : disabled("e2", "Get link"),
        ],
        clicks: { "Get link": "sent" },
        clicksNeed: ["identifier"],
      },
      sent: {
        url: "https://www.example.com/login/passwordless",
        title: "Check your email",
        nodes: () => [text("We sent you a link. Check your email to log in.")],
      },
      inside,
    },
    "login",
  );

const opened = (w: ReturnType<typeof world>) => w.told.filter((frame) => frame.state === "open");

describe("an identifier-only step", () => {
  it("an old device that has no password for the site: the step stops no_account with nothing typed, not no_login", async () => {
    const w = world({ cloud: emailFirst(), policy: () => ({ hold: { state: "needs_you", why: "no_password" } }) });
    w.start(BEST_BUY);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_account)")]);
    expect(w.outcomes[0]).toContain(stopWords("no_account", "example.com"));
    expect(w.outcomes[0]).toContain(
      "Your saved login for example.com has no email or username, and example.com asks for one first. Add it to that login in Vault, then ask again.",
    );
    expect(w.outcomes[0]).not.toContain("Sign-in stopped (no_login)");
    // nothing was typed or filled, and the step's own button was never pressed
    expect(w.typedNames).toEqual([]);
    expect(w.calls.filter((call) => call.op === "fill" || call.op === "type" || call.op === "click")).toEqual([]);
    expect(w.notes).toEqual([]);
    expect(w.flows.owns("run-1")).toBe(false);
    leaks(w);
  });

  it("the same answer on a form with a password field is still no_login: the saved login has no password", async () => {
    const both = new FakeSite(
      {
        login: {
          url: SIGN_IN,
          title: "Sign in",
          nodes: (typed) => [
            field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
            field("e2", "password", "Password", "fills-password", typed.has("password")),
          ],
        },
      },
      "login",
    );
    const w = world({ cloud: both, policy: () => ({ hold: { state: "needs_you", why: "no_password" } }) });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_login)")]);
    expect(w.notes).toEqual([]);
  });

  it("Factor: on the passwordless step itself, with no flag, the saved login's email goes in and 'Get link' is its submit", async () => {
    const site = passwordless(true);
    site.current = "link";
    const w = world({ cloud: site });
    w.start("https://www.example.com/login/passwordless");
    await w.until(() => opened(w).some((frame) => frame.link === true));
    expect(w.calls.filter((call) => call.op === "click").map((call) => call.args.name)).toEqual(["Get link"]);
    expect(w.judged.map((each) => each.press.control?.name)).toContain("Get link");
    w.flows.cancel("run-1", "words");
  });

  it("'Get link' on a page that is no passwordless step is no way in and no submit", async () => {
    const share = new FakeSite(
      {
        email: {
          url: BEST_BUY,
          title: "Sign in",
          nodes: (typed) => [field("e1", "textbox", "Email", "fills-username", typed.has("identifier")), button("e2", "Get link")],
        },
      },
      "email",
    );
    const w = world({ cloud: share });
    w.start(BEST_BUY);
    await w.until(() => w.judged.length > 0 || w.outcomes.length > 0, 120);
    expect(w.calls.filter((call) => call.op === "click")).toEqual([]);
    w.flows.cancel("run-1", "words");
  });

  it("a later stop never names the step of an older fill that went on to work", async () => {
    const w = world({
      cloud: emailFirst(),
      policy: (_frame, n) => (n === 2 ? { hold: { state: "needs_you", why: "no_password" } } : answering),
      fill: (_kind, n) => (n === 1 ? { outcome: "failed", code: "changed", detail: "focus" } : { outcome: "done", text: JSON.stringify({ filled: 1 }) }),
    });
    w.start(BEST_BUY);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes[0]).toContain("Sign-in stopped (no_login)");
    expect(w.notes).toEqual([]);
  });

  it("'Send link to a friend' on a passwordless step is no send button of the step's own", async () => {
    const share = new FakeSite(
      {
        link: {
          url: "https://www.example.com/login/passwordless",
          title: "Log in",
          nodes: (typed) => [
            '  heading 1 "Log in without password"',
            field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
            button("e2", "Send link to a friend"),
          ],
        },
      },
      "link",
    );
    const w = world({ cloud: share });
    w.start("https://www.example.com/login/passwordless");
    await w.until(() => w.outcomes.length > 0 || w.judged.length > 0, 120);
    expect(w.calls.filter((call) => call.op === "click")).toEqual([]);
    expect(w.judged.map((each) => each.press.control?.name)).not.toContain("Send link to a friend");
    w.flows.cancel("run-1", "words");
  });

  it("a stopped attempt adds one line of fixed words: its reason and the step the fill stopped at, never a value", async () => {
    const w = world({
      cloud: emailFirst(),
      fill: () => ({ outcome: "failed", code: "changed", detail: "focus" }),
    });
    w.start(BEST_BUY);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes[0]).toContain("Sign-in stopped (page_moved)");
    expect(w.notes).toEqual([]);
  });
});

// ---- the identifier step as its own request kind (the second change)

const PASSWORD_FORM = "https://www.example.com/login";
/** An email and a password field in one form, with the site's own way in by a code: the page a by-code attempt must never take a password place from. */
const bothFields = (): FakeSite =>
  new FakeSite(
    {
      login: {
        url: PASSWORD_FORM,
        title: "Log in",
        nodes: (typed) => [
          field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
          field("e2", "password", "Password", "fills-password", typed.has("password")),
          button("e3", "Log in"),
          button("e4", "Log in without password"),
        ],
        needs: ["password"],
        submit: "inside",
        clicks: { "Log in without password": "code" },
      },
      code: {
        url: "https://www.example.com/login/code",
        title: "Check your email",
        nodes: () => [text("We sent you a code")],
        needs: ["code"],
        submit: "inside",
      },
      inside,
    },
    "login",
  );

describe("an identifier step is its own request, kept to the box that says it", () => {
  it("a device that has no username for the site: the step stops no_account with nothing typed", async () => {
    const w = world({ cloud: emailFirst(), policy: () => ({ hold: { state: "needs_you", why: "no_username" } }) });
    w.start(BEST_BUY);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_account)")]);
    expect(w.typedNames).toEqual([]);
    expect(w.calls.filter((call) => call.op === "fill" || call.op === "type" || call.op === "click")).toEqual([]);
    expect(w.notes).toEqual([]);
    // the person is never asked: no card for a step the Vault cannot fill
    expect(w.cards()).toBe(1);
    expect(w.handOvers()).toBe(0);
  });

  it("a device with no username on a by-code attempt's page that has a way in: the way in is pressed, nothing is typed", async () => {
    const w = world({ cloud: bothFields(), policy: () => ({ hold: { state: "needs_you", why: "no_username" } }) });
    w.start(PASSWORD_FORM, { byCode: true });
    await w.until(() => w.calls.some((call) => call.op === "click"), 120);
    expect(w.calls.filter((call) => call.op === "click").map((call) => call.args.name)[0]).toBe("Log in without password");
    expect(w.typedNames).toEqual([]);
    expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
    w.flows.cancel("run-1", "words");
  });

  it("a by-code attempt on a form with email and password fields at minor 37 asks for the identifier step, and its offer is the identifier's", async () => {
    const w = world({ cloud: bothFields() });
    w.start(PASSWORD_FORM, { byCode: true });
    await w.until(() => w.calls.some((call) => call.op === "fill"), 120);
    const offers = w.calls.filter((call) => call.op === "fill_offer");
    expect(offers.map((call) => [call.args.ref, call.args.step])).toEqual([["e1", "identifier"]]);
    expect(opened(w).map((frame) => [frame.field, frame.username])).toEqual([["username", false]]);
    w.flows.cancel("run-1", "words");
  });

  it("a box that answers an identifier step with a password place opens no request: a by-code attempt is never given a password place", async () => {
    const w = world({ cloud: bothFields(), passwordPlaceForStep: true });
    w.start(PASSWORD_FORM, { byCode: true });
    await w.until(() => w.calls.some((call) => call.op === "click"), 120);
    expect(opened(w).filter((frame) => frame.field !== "code")).toEqual([]);
    expect(w.calls.filter((call) => call.op === "fill_offer").map((call) => call.args.ref)).toEqual(["e1"]);
    expect(w.logged.some(({ event, fields }) => event === "box.signin" && fields.step === "not_offered" && fields.why === "step")).toBe(true);
    // the site's own way in is pressed instead
    expect(w.calls.filter((call) => call.op === "click").map((call) => call.args.name)[0]).toBe("Log in without password");
    w.flows.cancel("run-1", "words");
  });

  it("a by-code attempt on a box below minor 37 sends no step and skips the identifier field of a form that shows a password field, pressing the way in", async () => {
    const w = world({ cloud: bothFields(), boxMinor: 36 });
    w.start(PASSWORD_FORM, { byCode: true });
    await w.until(() => w.calls.some((call) => call.op === "click"), 120);
    expect(w.calls.filter((call) => call.op === "fill_offer").map((call) => call.args.ref)).toEqual([]);
    expect(opened(w).filter((frame) => frame.field !== "code")).toEqual([]);
    expect(w.calls.filter((call) => call.op === "click").map((call) => call.args.name)[0]).toBe("Log in without password");
    w.flows.cancel("run-1", "words");
  });

  it("asked for the identifier step directly, a box below minor 37 is not sent the call at all", async () => {
    const w = world({ cloud: emailFirst(), boxMinor: 36 });
    expect(await w.signins.ask("run-1", { ref: "e1", role: "textbox", name: "Email" }, BEST_BUY, "identifier")).toBe("none");
    expect(w.calls.filter((call) => call.op === "fill_offer")).toEqual([]);
    expect(w.logged.some(({ event, fields }) => event === "box.signin" && fields.step === "not_offered" && fields.why === "box_minor")).toBe(true);
  });

  it("a lone identifier field of a by-code attempt on a box below minor 37 is asked as the box offers it, without a step", async () => {
    const w = world({ cloud: emailFirst(), boxMinor: 36 });
    w.start(BEST_BUY, { byCode: true });
    await w.until(() => w.calls.some((call) => call.op === "fill_offer"), 120);
    expect(w.calls.filter((call) => call.op === "fill_offer").map((call) => call.args.step)[0]).toBeUndefined();
    // a box below 37 says nothing of the step: the device is asked the way it always was
    expect(opened(w).map((frame) => [frame.field, frame.username])[0]).toEqual(["password", true]);
    w.flows.cancel("run-1", "words");
  });

  it.each([["value"], ["gate"]])("a fill that stopped at %s reaches the activity line as a fixed word", async (step) => {
    const w = world({ cloud: emailFirst(), fill: () => ({ outcome: "failed", code: "changed", detail: step }) });
    w.start(BEST_BUY);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes[0]).toContain("Sign-in stopped (page_moved)");
    expect(w.notes).toEqual([]);
  });
});
