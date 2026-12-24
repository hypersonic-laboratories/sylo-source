// The sign-in attempt on its own (docs/specs/commands/changes/browser-signin.md; the pipeline spec's eval set E1 to E5 and E9 to E11): a fake browser whose pages
// move as a real site's do, a fake device that answers the requests as the person's holder does, the person's mail, and a clock the test moves. Each scenario asserts the
// task's one outcome message, the steps the machine logged, how many times the person was needed, and that no value reached any text a task reads.
import type { BrowserAnswer, HostArg, PressVerdict } from "@sylo/cli/context";
import type { Press } from "@sylo/protocol/box/checkout";
import { atPersonOnlyPage } from "@sylo/protocol/box/identity-pages";
import { checkBoxArgs } from "@sylo/protocol/box/ops";
import type { SigninFrame, SigninHoldFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { namesSignInAccount, type SignInWords, signInAccountFor } from "../egress.ts";
import type { LookedMessage } from "../mail-code.ts";
import { WAITING_TAIL_MS } from "./life.ts";
import type { Where } from "./mac-route.ts";
import type { PodFill } from "./pod-fill.ts";
import { type ErrandStart, namesProvider, namesWayIn, type Provider, type SiteBound } from "./signin-errand.ts";
import {
  type AttemptBox,
  AUTO_CAP_MS,
  absenceGrounded,
  alreadyLine,
  askWayLine,
  browserClosedWords,
  cappedLine,
  chooserLine,
  countsAsStep,
  didLine,
  type FinishStep,
  type FlowParts,
  type MoveNo,
  movedSiteLine,
  NEEDS_STEP,
  notShownLine,
  notSignedInLine,
  pickRefusedWords,
  SignInFlows,
  type StopReason,
  saysTexted,
  stoppedLine,
  stopWords,
  unansweredWords,
  verifiedLine,
  WORDS,
  wayInSeenAtStart,
} from "./signin-flow.ts";
import type { KeptAttempts, KeptRequest } from "./signin-keeper.ts";
import { SignInPicks } from "./signin-picks.ts";
import { MAIL_HELD_MS, MAIL_LOOK_MS, type MailLookParts, type MailSealInput, SIGNIN_MAX_MS, SignIns } from "./signins.ts";

/** The record's lines that name the attempt's browser and pages: they say nothing of what the machine did, so the path of its steps leaves them out. */
const NAMING_STEPS = new Set(["errand", "page", "way", "move", "verify"]);

// @ts-expect-error vite replaces `import.meta.glob` when it bundles this test; the edge project loads no vite client types.
const SOURCES: Readonly<Record<string, string>> = import.meta.glob(["../**/*.ts", "!../**/*.test.ts"], { query: "?raw", import: "default", eager: true });

const START = 1_800_000_000_000;
const SEALED = "c2VhbGVk";
const CODE = "482913";
/** The core's login site for the tests' hosts, standing in for `SyloKeys.loginSite`: the last two labels, but a customer's own host under zendesk.com, which the core lists as shared by unrelated customers (crypto objects rule 181). */
const loginSiteOf = (host: string): string =>
  host.endsWith(".zendesk.com") && host !== "www.zendesk.com" ? host.replace(/^www\./u, "") : host.split(".").slice(-2).join(".");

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
  /** The page the site shows when this page's address is loaded again (`open`): a site that does not keep the state of a step. */
  readonly reload?: string;
  /** The page a load of this exact address shows (`open` with its url), whatever page the tab was on: the site as a real one answers an address. */
  readonly byAddress?: boolean;
  /** What the box tells of the page's standing, in the action line: its status, a check or a refusal it found on the page. */
  readonly said?: string;
}

const field = (ref: string, role: string, name: string, mark: string, typed: boolean): string =>
  `  ${ref} ${role} ${JSON.stringify(name)} [${typed ? "filled, " : ""}${mark}]`;
const button = (ref: string, name: string): string => `  ${ref} button ${JSON.stringify(name)}`;
const text = (words: string): string => `  text ${JSON.stringify(words)}`;

function observation(page: PageDef, typed: ReadonlySet<string>): string {
  return [
    ...(page.said === undefined ? [] : [page.said]),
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
  /** The fields the box gives no place for, as `<page>:<ref>`: its `fill_offer` answers `wrong_kind` (a hidden password field, an email field it will not fill as a password). */
  readonly refused = new Set<string>();
  /** The fields that sit in a frame of another origin, as `<page>:<ref>` to the frame's origin: the box's offer names that frame, and the page as its top. */
  readonly framed = new Map<string, string>();
  /** The fields whose frame or page the box refuses as rule 77 says (`unsafe_frame`), as `<page>:<ref>`. */
  readonly unsafe = new Set<string>();
  readonly log: string[] = [];
  /** The addresses the task's tab was sent to. */
  readonly opened: string[] = [];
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

  /** The address is loaded again, or another one is: a page that answers that address exactly shows it. */
  open(url = ""): void {
    this.opened.push(url);
    const at = Object.entries(this.#pages).find(([, each]) => each.byAddress === true && each.url === url);
    if (at !== undefined) {
      this.#go(at[0]);
      return;
    }
    const { reload } = this.page;
    if (reload !== undefined) {
      this.#go(reload);
    }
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
  /** What the counts say of a look by itself (default `ok`). */
  readonly spend?: () => "ok" | "task" | "hour" | "day";
  readonly mail?: boolean;
  /** The mail look cannot tell the site of the frame and the page to be one (`false`), so the look by itself is never begun. */
  readonly mailSite?: false;
  /** The tries at moving to the person's Chrome that fail before one succeeds (undefined: it never does). */
  readonly moveAfter?: number;
  /** The box's code for a click it refuses (every click is refused with it). */
  readonly refuseClick?: string;
  /** Why a move to their Chrome that does not go says it did not (the lab errand's `MoveNo`). */
  readonly moveNo?: MoveNo;
  readonly fill?: (kind: string, n: number) => BrowserAnswer;
  readonly holders?: boolean;
  /** Whether a full device is connected whether or not it can open the Vault; left out, the part is not wired. */
  readonly fullOnline?: boolean;
  /** Your Sylo's own copy of an "On its own" login (lab, client protocol rule 1093): the sealed fill it answers a password's request with, or undefined when it does not answer. */
  readonly pod?: (ask: { readonly runId: string }) => Promise<string | undefined>;
  /** Whether a connected device says what it does with a request (`signin_hold`); undefined: the part is not wired, as for a harness that never asks. */
  readonly speaks?: boolean;
  /** What the press judge reads of a press of the machine's own (default `none`: neither a payment nor a send). */
  readonly judge?: (press: Press, page: string) => PressVerdict | undefined;
  /** Whether the account the attempt types is one the person's own words name (default yes); a fake of the rule, which `words` replaces. */
  readonly named?: boolean;
  /** The person's words as the rule reads them: with these the real rule (`namesSignInAccount`) decides, and `named` is not read. */
  readonly words?: SignInWords;
  /** The person's own email as `Sylo.#ownSignInEmail` would give it for the page (undefined: none, or the part is not wired, as in the default mode). */
  readonly ownEmail?: (page: string) => string | undefined;
  /** The browser-box minor the fake box speaks (default 37, which says an identifier step on its offer and takes `step`). */
  readonly boxMinor?: number;
  /** The task already works in the person's Chrome (`options.chrome`), as one that was moved there before. */
  readonly startsInChrome?: boolean;
  /** `BrowserTasks.personOnlyAt` as the flow is wired to it: whether the task may not act on the page. Undefined: the part is not wired. */
  readonly personOnly?: (url: string, signInMark: boolean) => boolean;
  /** Lab: the person's own emails as an open provider's chooser reads them (`ownAccounts`). Undefined: the part is not wired. */
  readonly ownAccounts?: { readonly primary: string | undefined; readonly emails: readonly string[] };
  /** Lab: where a chooser's pick is remembered for the site it returns to (`pickMemory`). Undefined: the part is not wired. */
  readonly picks?: SignInPicks;
  /** The task has ended, so its outcome cannot be read (`tell` says false). */
  readonly runEnded?: boolean;
  /** Lab: the person's own words for the run, as `namesProvider` reads them for a `--with`. Undefined: the part is not wired. */
  readonly said?: readonly string[];
  /** Lab: the provider that signed in to a site last (`pickMemory.providerBefore`). */
  readonly providerBefore?: (site: string) => Provider | undefined;
  /** Lab: where the labels of a site's account control are kept (`pickMemory.accountLabels` and `rememberLabels`), and the person's own names the probe reads one by. */
  readonly labels?: SignInPicks;
  readonly personNames?: readonly string[];
  /** The core's login site as the attempt reads it (`FlowParts.loginSite`); default the tests' stand-in for the core, `loginSiteOf`. */
  readonly flowLoginSite?: (host: string) => string | undefined;
}

/** The errand's parts of the flow (lab): the person's words for `--with`, and the provider that signed in last. */
function errandParts(options: Options): Pick<FlowParts, "namesProvider" | "namesWayIn" | "pickMemory"> {
  return {
    ...(options.said === undefined
      ? {}
      : {
          namesProvider: (_run: string, provider: Provider) => namesProvider(options.said ?? [], provider),
          namesWayIn: (_run: string, provider: Provider) => namesWayIn(options.said ?? [], provider),
        }),
    ...(options.providerBefore === undefined && options.labels === undefined
      ? {}
      : {
          pickMemory: {
            before: () => undefined,
            remember: () => undefined,
            ...(options.providerBefore === undefined ? {} : { providerBefore: options.providerBefore }),
            ...(options.labels === undefined
              ? {}
              : {
                  accountLabels: (site: string) => ({
                    names: options.personNames ?? [],
                    learned: (label: string) => options.labels?.knowsLabel(site, label) === true,
                  }),
                  rememberLabels: (site: string, labels: readonly string[]) => options.labels?.rememberLabels(site, labels),
                }),
          },
        }),
  };
}

function world(options: Options) {
  let now = START;
  let nextId = 1;
  let where: Where = options.startsInChrome === true && options.chrome !== undefined ? "chrome" : "cloud";
  const personOnlyAsked: { readonly where: Where; readonly url: string; readonly signInMark: boolean }[] = [];
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  const outcomes: string[] = [];
  const unheard: string[] = [];
  const logged: { event: string; fields: Record<string, unknown> }[] = [];
  const told: SigninFrame[] = [];
  const calls: { op: string; args: { readonly [name: string]: HostArg }; where: Where | undefined }[] = [];
  const holds: { state: string; why?: string; at: number; request: string }[] = [];
  const sealed: MailSealInput[] = [];
  const messages: (LookedMessage & { readonly id: string })[] = [];
  const stopped: string[] = [];
  const notes: string[] = [];
  const dids: string[] = [];
  const tells: string[] = [];
  /** The runs whose attempt told the object it waits on the person for want of a device (`deviceAsked`), in order. */
  const deviceAsks: string[] = [];
  /** What the attempt told its task of needing the person (`AttemptBox.needsPerson`), in order. */
  const needs: { readonly wanted: boolean; readonly attemptId: string }[] = [];
  const typedNames: string[] = [];
  /** The live word the attempt showed as a name was typed (a name is no saved login: `WORDS.filling` is for a device's fill alone). */
  const wordsAtType: (string | undefined)[] = [];
  const ownAsked: string[] = [];
  let handOvers = 0;
  let signedIns = 0;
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
    loginSite: (host) => (options.mailSite === false ? undefined : loginSiteOf(host)),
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
      ...(options.pod === undefined
        ? {}
        : { pod: { answer: async (ask: { readonly runId: string }) => await options.pod?.(ask), forget: () => undefined } as unknown as PodFill }),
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
      spend: async () => options.spend?.() ?? "ok",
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
    // The box checks a call's arguments against its schema before it acts: a call it would refuse as `invalid_args` is refused here too, as it is there.
    if (["click", "press", "type"].includes(op) && !checkBoxArgs(op, args).ok) {
      return { outcome: "refused", code: "invalid_args" };
    }
    const current = site();
    switch (op) {
      case "fill_offer": {
        const spot = `${current.current}:${String(args.ref)}`;
        if (current.unsafe.has(spot)) {
          return { outcome: "refused", code: "unsafe_frame" };
        }
        const found = current.refused.has(spot) ? undefined : current.offer(String(args.ref));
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
            origin: current.framed.get(spot) ?? origin,
            top: origin,
            field: found.kind === "code" ? "code" : "password",
            username: found.username,
            ...(found.kind === "code" ? { parts: 6 } : {}),
            // (minor 37: an email or username field alone, or asked for as the identifier step, is said so on its offer)
            ...(found.kind === "identifier" && (options.boxMinor ?? 37) >= 37 && (args.step === "identifier" || !current.showsPassword())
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
        if (args.text === "") {
          // (the box's `type` op takes a text of at least one character: an empty one is `invalid_args`, so a clearing type carries one)
          return { outcome: "refused", code: "invalid_args" };
        }
        // (the box types into a field that is no secret; the sign-in only ever types a name into an email or username field)
        if (current.offer(String(args.ref))?.kind === "identifier" || current.plain(String(args.ref))) {
          current.typed.add("identifier");
          typedNames.push(String(args.text));
          wordsAtType.push(flows.wordOf("run-1"));
          return { outcome: "done", text: current.look() };
        }
        return { outcome: "refused", code: "secret_field" };
      }
      case "open":
        current.open(String(args.url ?? ""));
        return { outcome: "done", text: current.look() };
      case "press":
        current.submit();
        return { outcome: "done", text: current.look() };
      case "click":
        if (options.refuseClick !== undefined) {
          return { outcome: "refused", code: options.refuseClick };
        }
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
        return options.moveNo ?? false;
      }
      where = "chrome";
      return true;
    },
    handOver: () => {
      handOvers += 1;
    },
    needsPerson: (wanted, attemptId) => {
      needs.push({ wanted, attemptId });
    },
    note: (line) => {
      notes.push(line);
    },
    did: (line) => {
      dids.push(line);
    },
    signedIn: () => {
      signedIns += 1;
    },
  };

  function buildFlows(gen: number): SignInFlows {
    return new SignInFlows({
      signins,
      loginSite: options.flowLoginSite ?? loginSiteOf,
      look: async () => site().look(),
      own: async (op, args, _run, at) => await ownCall(op, args, at),
      where: () => where,
      personOnly: async (_run, at, url, signInMark) => {
        personOnlyAsked.push({ where: at, url, signInMark });
        return options.personOnly?.(url, signInMark) === true;
      },
      tell: async (_run, words) => {
        if (gen === generation) {
          outcomes.push(words);
        }
        return options.runEnded !== true;
      },
      ...(options.ownAccounts === undefined ? {} : { ownAccounts: async () => options.ownAccounts as NonNullable<Options["ownAccounts"]> }),
      ...(options.picks === undefined
        ? {}
        : {
            pickMemory: {
              before: (forSite: string) => options.picks?.before(forSite),
              remember: (forSite: string, handle: number) => options.picks?.remember(forSite, handle),
            },
          }),
      ...errandParts(options),
      unheard: (_run, line) => {
        unheard.push(line);
      },
      judge: async (_run, press, page) => {
        judged.push({ press, page });
        return options.judge === undefined ? "none" : options.judge(press, page);
      },
      named: async (_run, name, page) => (options.words === undefined ? options.named !== false : namesSignInAccount(name, page, options.words)),
      ...(options.ownEmail === undefined
        ? {}
        : {
            ownEmail: async (_run: string, page: string) => {
              ownAsked.push(page);
              return options.ownEmail?.(page);
            },
          }),
      keep: {
        save: (list) => {
          keptAttempts = list;
        },
        load: () => keptAttempts,
      },
      holders: () => options.holders !== false,
      fullOnline: () => options.fullOnline === true,
      ...(options.speaks === undefined ? {} : { speaks: () => options.speaks === true }),
      changed: (run) => {
        tells.push(run);
      },
      deviceAsked: (run) => {
        deviceAsks.push(run);
      },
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
  const steps = (): string[] =>
    logged
      .filter(({ event, fields }) => event === "box.signin" && typeof fields.attempt === "string" && !NAMING_STEPS.has(String(fields.step)))
      .map(({ fields }) => String(fields.step));

  /** Every sign-in door has its errand (`#errandFor`): a call the tests make without one is the page's own site, bound `hint`, that goes on where it stands (`resumes`), as a kept attempt does. */
  const labErrand = (page: string): { readonly errand?: ErrandStart } => {
    // (a provider's page is the errand's site's by where it returns to, as a run that bound the site would have it)
    const url = new URL(page);
    const back = url.searchParams.get("redirect_uri");
    let host = url.hostname.startsWith("accounts.") ? "www.example.com" : url.hostname;
    if (back !== null) {
      host = new URL(back).hostname;
    }
    return { errand: { site: host.replace(/^www\./u, ""), bound: "hint", resumes: true } };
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
    start: (page: string, named?: { readonly as?: string; readonly byCode?: boolean; readonly texted?: boolean }) =>
      flows.start({ runId: "run-1", page, ...named, ...labErrand(page), box }),
    /** `sylo browser signin --site` at `page`, the site already opened as the command does. */
    errandStart: (page: string, errand: ErrandStart) => flows.start({ runId: "run-1", page, errand, box }),
    /** `sylo browser signin` as the task's seam makes it: the account is the one given or the one their words name, checked by the real rule; undefined when it is refused. */
    signIn: (page: string, given: string | undefined, byCode: boolean) => {
      const account = options.words === undefined ? { as: given } : signInAccountFor(given, page, options.words);
      return account === undefined
        ? undefined
        : flows.start({
            runId: "run-1",
            page,
            ...(account.as === undefined ? {} : { as: account.as }),
            ...(byCode ? { byCode: true } : {}),
            ...labErrand(page),
            box,
          });
    },
    typedNames,
    wordsAtType,
    ownAsked,
    until,
    pass,
    outcomes,
    unheard,
    steps,
    path,
    logged,
    told,
    calls,
    holds,
    sealed,
    messages,
    stopped,
    notes,
    dids,
    tells,
    deviceAsks,
    needs,
    requests: () => requests,
    now: () => now,
    cards: () => holds.filter((hold) => hold.state === "needs_you" && hold.why !== "no_seed").length,
    /** The pushes: one for each need of the person, which the device's word that it needs them is. */
    pushes: () => holds.filter((hold) => hold.state === "needs_you" && hold.why !== "no_seed").length,
    handOvers: () => handOvers,
    personOnlyAsked,
    signedIns: () => signedIns,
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

const answering: Say = { hold: { state: "answering" }, answer: true };
const dribbbleMail: LookedMessage & { readonly id: string } = {
  id: "m1",
  from: "no-reply@example.com",
  subject: "Your Example code",
  text: `Your verification code is ${CODE}.`,
  received: START + 2_000,
};

// ---- the sites of the scenarios

const SIGN_IN = "https://www.example.com/login";
const emailPage = (typed: ReadonlySet<string>): readonly string[] => [
  field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
  button("e2", "Continue"),
];
const passwordPage = (typed: ReadonlySet<string>): readonly string[] => [
  field("e1", "password", "Password", "fills-password", typed.has("password")),
  button("e2", "Continue"),
];
const codePage = (typed: ReadonlySet<string>): readonly string[] => [
  field("e1", "textbox", "Verification code", "fills-code", typed.has("code")),
  button("e2", "Continue"),
];
const inside: PageDef = { url: "https://www.example.com/account", title: "Your account", nodes: () => ['  heading 1 "Welcome back"', '  e9 link "Orders"'] };

/** The site's page once signed in, as lab's own check of it reads one (`probe`): a fresh load that shows a sign-out control and no way in. */
const signedInHome: PageDef = { ...inside, nodes: () => [...inside.nodes(new Set()), '  e8 link "Sign out"'] };

const lone = (home: PageDef = inside): FakeSite =>
  new FakeSite(
    {
      email: { url: SIGN_IN, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "password" },
      password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" },
      inside: home,
    },
    "email",
  );

describe("one sign-in attempt", () => {
  // The box checks every call's arguments against its schema before it acts (`checkBoxArgs`), `keys` among them: a key is named in lower case. The flow once sent `Enter`, which the
  // box refused as `invalid_args` every time, so no sign-in was ever submitted by its Enter, and a site whose button the flow did not recognise ended as `wrong_password` with the
  // right password in both fields and nothing submitted. The fake box here took any key, so no test saw it.
  /** A passwordless site: an email, then a page that wants the code it mailed. */
  const _passwordless = (): FakeSite =>
    new FakeSite(
      {
        email: { url: "https://www.example.com/join", title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "code" },
        code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
        inside,
      },
      "email",
    );
  const dribbble = (): { message: LookedMessage & { readonly id: string } } => ({
    message: { id: "m1", from: "no-reply@example.com", subject: "Your Example code", text: `Your verification code is ${CODE}.`, received: START + 2_000 },
  });

  it("E3t: a code the site texted (--texted) reads no mail at all: the person is asked for it at once, at Transcendence too, and the attempt waits on them with no clock", async () => {
    const w = world({
      cloud: new FakeSite(
        {
          code: { url: "https://www.example.com/join/code", title: "Enter the code we texted you", nodes: codePage, needs: ["code"], submit: "inside" },
          inside,
        },
        "code",
      ),
      policy: () => ({ hold: { state: "needs_you", why: "no_seed" } }),
    });
    // a message holding a code stands in the inbox: a texted attempt never reads it
    w.messages.push(dribbble().message);
    w.start("https://www.example.com/join/code", { texted: true });
    await w.until(() => w.flows.codeAskOf("run-1") !== undefined, 30);
    expect(w.flows.codeAskOf("run-1")).toBe("texted");
    expect(w.flows.wordOf("run-1")).toBe(WORDS.waitingTexted);
    // the code's request offers the device no look in the mail
    expect(w.told.filter((frame) => frame.state === "open")).not.toHaveLength(0);
    expect(w.told.some((frame) => frame.mail === true)).toBe(false);
    // well past the six minutes of the automatic part: nothing stops it, nothing is filled from mail, and nothing reaches the task
    await w.until(() => w.outcomes.length > 0, 15 * 60);
    expect(w.outcomes).toEqual([]);
    expect(w.sealed).toEqual([]);
    expect(w.flows.owns("run-1")).toBe(true);
    expect(w.flows.codeAskOf("run-1")).toBe("texted");
    leaks(w);
  });

  const textedPage = (typed: ReadonlySet<string>): readonly string[] => ['  text "We texted a 6-digit code to (•••) •••-4417."', ...codePage(typed)];
  const textedSite = (): FakeSite =>
    new FakeSite(
      { code: { url: "https://www.example.com/join/code", title: "Verify it's you", nodes: textedPage, needs: ["code"], submit: "inside" }, inside },
      "code",
    );

  it("E3p: a code step whose page says it texted their phone is asked of them at once with no look in the mail, with no --texted", async () => {
    const w = world({ cloud: textedSite(), policy: () => ({ hold: { state: "needs_you", why: "no_seed" } }) });
    w.messages.push(dribbble().message);
    w.start("https://www.example.com/join/code");
    await w.until(() => w.flows.codeAskOf("run-1") !== undefined, 30);
    expect(w.flows.codeAskOf("run-1")).toBe("texted");
    expect(w.flows.wordOf("run-1")).toBe(WORDS.waitingTexted);
    expect(w.told.some((frame) => frame.mail === true)).toBe(false);
    expect(w.logged.some((each) => each.fields.why === "texted_page")).toBe(true);
    await w.until(() => w.outcomes.length > 0, 15 * 60);
    expect(w.outcomes).toEqual([]);
    expect(w.sealed).toEqual([]);
    leaks(w);
  });

  it("E3p: a code page read for a texted code: a code sent to a phone counts, an emailed one or an offer to text one does not", () => {
    const page = (...names: readonly string[]) => ({
      url: "https://www.example.com/code",
      title: "Code",
      nodes: names.map((name, index) => ({ ref: `e${index + 1}`, role: "text", name, states: [] as string[] })),
    });
    for (const yes of [
      "We texted a 6-digit code to (•••) •••-4417.",
      "Enter the code sent to ***-***-4417",
      "We sent a code to your phone",
      "We sent you an SMS with a verification code",
      "Enter the code sent to your phone",
      "A code was sent to your phone",
      "Verification code was sent via SMS",
      "We sent a text message to +1 ••• ••• 4417",
    ]) {
      expect(saysTexted(page(yes) as never), yes).toBe(true);
    }
    for (const no of [
      "We emailed a code to j***@example.com",
      "Enter the code we sent",
      "Didn't get it? Get a code by text instead",
      "Text me a code",
      "Or send a text message with a code instead",
      "Check your inbox for the code",
    ]) {
      expect(saysTexted(page(no) as never), no).toBe(false);
    }
    // a page that names the email a code went to is an email code, whatever else it offers
    expect(saysTexted(page("We sent a code to j***@example.com", "Or we can send a code to your phone") as never)).toBe(false);
  });

  it("E3p: no page text makes the texted read slow: long runs of mask characters, with and without digits, are read in linear time", () => {
    const runs = ["x", "•", "*", "·"].flatMap((mask) => [
      mask.repeat(200),
      `${mask.repeat(2)} `.repeat(66),
      `${mask.repeat(199)}!`,
      `sent ${mask.repeat(190)}`,
    ]);
    const started = performance.now();
    for (const words of runs) {
      saysTexted({ url: "https://www.example.com/code", title: "Code", nodes: [{ ref: "e1", role: "text", name: words, states: [] }] } as never);
    }
    // the backtracking pattern this replaced took about 20 s on one run of 40; a linear one reads all sixteen in well under a second, even on a loaded machine
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("E3t: a texted attempt kept across a restart is still texted and still asks for its code", async () => {
    const w = world({
      cloud: new FakeSite(
        {
          code: { url: "https://www.example.com/join/code", title: "Enter the code we texted you", nodes: codePage, needs: ["code"], submit: "inside" },
          inside,
        },
        "code",
      ),
      policy: () => ({ hold: { state: "needs_you", why: "no_seed" } }),
    });
    w.start("https://www.example.com/join/code", { texted: true });
    await w.until(() => w.flows.codeAskOf("run-1") !== undefined, 30);
    w.restart();
    await w.until(() => w.flows.codeAskOf("run-1") !== undefined, 30);
    expect(w.flows.codeAskOf("run-1")).toBe("texted");
    expect(w.flows.wordOf("run-1")).toBe(WORDS.waitingTexted);
    expect(w.told.some((frame) => frame.mail === true)).toBe(false);
  });

  /** A login page with an Email field, a Password field and the site's own button that mails a code to the address typed (the Factor page of 11-08). */
  const emailPasswordAndCode = (host = "www.example.com"): FakeSite =>
    new FakeSite(
      {
        login: {
          url: `https://${host}/login`,
          title: "Log in",
          nodes: (typed) => [
            field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
            field("e2", "password", "Password", "fills-password", typed.has("password")),
            button("e3", "Log in"),
            button("e4", "Log in without password"),
            button("e5", "Continue with Google"),
          ],
          needs: ["password"],
          submit: "inside",
          clicks: { "Log in without password": "code" },
          clicksNeed: ["identifier"],
        },
        code: { url: `https://${host}/login/code`, title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
        inside: { ...inside, url: `https://${host}/account` },
      },
      "login",
    );

  // Two real messages on the Factor page, with the real rule (`namesSignInAccount`, `signInAccountFor`) over a words source and no fake in its place.
  const FactorLogin = "https://www.factor75.com/login";
  const M1 = "Set my Factor plan to 10 meals a week and skip next week";
  const M2 = "That's the wrong account. Log in with ana@example.com and email code";
  const factorWords: SignInWords = { said: [M2], kept: [], thread: [M1, M2], start: FactorLogin };
  const _factorMail = {
    id: "m1",
    from: "no-reply@factor75.com",
    subject: "Your Factor code",
    text: `Your verification code is ${CODE}.`,
    received: START + 2_000,
  };

  const _wideMail = {
    id: "m1",
    from: "no-reply@factor75.com",
    subject: "Your Factor code",
    text: `Your verification code is ${CODE}.`,
    received: START + 4 * 60_000,
  };
  const _noSeed: Policy = () => ({ hold: { state: "needs_you", why: "no_seed" }, clear: true });

  it("G2: where their words do not name the page's site the call is refused outright: nothing is typed and the device is asked for nothing", () => {
    const w = world({ cloud: emailPasswordAndCode("www.factor75.com"), words: { ...factorWords, thread: [M2], start: undefined } });
    expect(w.signIn(FactorLogin, undefined, true)).toBeUndefined();
    expect(w.signIn(FactorLogin, "ana@example.com", true)).toBeUndefined();
    expect(w.calls).toEqual([]);
    expect(w.told).toEqual([]);
    expect(w.flows.owns("run-1")).toBe(false);
  });

  it("E15: a named account never has a saved login filled: with no way in by a code it stops, and the device is asked for nothing", async () => {
    const w = world({ cloud: lone() });
    w.start(SIGN_IN, { as: "ana@example.com" });
    await w.until(() => w.outcomes.length > 0);
    // the email step takes the name as written; the password step that follows has no code way in, so the attempt stops rather than fill whatever is saved
    expect(w.typedNames).toEqual(["ana@example.com"]);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_login)")]);
    expect(w.outcomes[0]).toContain(stopWords("no_login", "example.com"));
    expect(w.told.filter((frame) => frame.state === "open")).toEqual([]);
    expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
    expect(w.flows.owns("run-1")).toBe(false);
    leaks(w);
  });

  it("E9: with no Chrome connected a block stops the attempt, with the words for it", async () => {
    const blocked = new FakeSite(
      { block: { url: SIGN_IN, title: "Sorry, you have been blocked", nodes: () => [text("Cloudflare Ray ID")], said: "The site answered HTTP 403." } },
      "block",
    );
    const w = world({ cloud: blocked });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (blocked)")]);
    expect(w.outcomes[0]).toContain(stopWords("blocked", "example.com"));
    expect(w.flows.owns("run-1")).toBe(false);
  });

  const checkSite = (): FakeSite =>
    new FakeSite(
      {
        check: {
          url: SIGN_IN,
          title: "Just a moment...",
          nodes: () => [text("Verify you are human")],
          said: "The site answered HTTP 403. The page shows a check for people (cloudflare).",
        },
      },
      "check",
    );

  it("E10: a check that stands three tries goes to the person's Chrome; standing there too it stops the attempt, and nothing waits on the person", async () => {
    const w = world({ cloud: checkSite(), chrome: checkSite(), moveAfter: 2 });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0, 120);
    expect(w.moves()).toBe(3);
    expect(w.where()).toBe("chrome");
    expect(w.handOvers()).toBe(0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (check)")]);
    expect(w.flows.owns("run-1")).toBe(false);
  });

  it("E10: a check that stands with no Chrome to go to stops the attempt with the check's words", async () => {
    const w = world({ cloud: checkSite() });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0, 300);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (check)")]);
    expect(w.moves()).toBe(3);
  });

  // A sign-in page with a CAPTCHA widget on it (browser report, cause 5): the widget is a check, so nothing is filled and the attempt takes the check's way
  // (a wait, the tries, the person's Chrome) and stops `check` where that fails, never `wrong_password` or `no_way_in`.
  const captchaSite = (widget: string, check: string): FakeSite =>
    new FakeSite(
      {
        password: {
          url: SIGN_IN,
          title: "Sign in",
          nodes: (typed) => [...passwordPage(typed), `  e5 checkbox ${JSON.stringify(widget)} [unchecked]`],
          said: `The page shows a check for people (${check}).`,
          needs: ["password"],
          submit: "inside",
        },
        inside,
      },
      "password",
    );

  for (const [vendor, widget, check] of [
    ["reCAPTCHA", "I'm not a robot", "recaptcha"],
    ["hCaptcha", "hCaptcha checkbox. Select in order to trigger the challenge, or to bypass it if you have an accessibility cookie.", "hcaptcha"],
    ["Turnstile", "Verify you are human", "turnstile"],
  ] as const) {
    it(`a sign-in page with ${vendor}'s widget unticked is a check: nothing is filled, and with no Chrome to go to it stops check`, async () => {
      const w = world({ cloud: captchaSite(widget, check) });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0, 300);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (check)")]);
      expect(w.outcomes[0]).toContain(stopWords("check", "example.com"));
      expect(w.moves()).toBe(3);
      expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
    });
  }

  it("a CAPTCHA widget that stands in the person's Chrome too stops the attempt, as any check does", async () => {
    const w = world({ cloud: captchaSite("I'm not a robot", "recaptcha"), chrome: captchaSite("I'm not a robot", "recaptcha"), moveAfter: 2 });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0, 120);
    expect(w.where()).toBe("chrome");
    expect(w.handOvers()).toBe(0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (check)")]);
  });

  it("a picture challenge shown after the password went in is a check, not a wrong password", async () => {
    const site = new FakeSite(
      {
        password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "picture" },
        picture: {
          url: SIGN_IN,
          title: "Sign in",
          nodes: (typed) => [...passwordPage(typed), text("Select all images with crosswalks"), button("e6", "Verify")],
          needs: ["password"],
          submit: "picture",
          said: "The page shows a check for people (recaptcha).",
        },
      },
      "password",
    );
    const w = world({ cloud: site });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0, 300);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (check)")]);
    expect(w.calls.filter((call) => call.op === "fill")).toHaveLength(1);
  });

  it("E11: no saved login and no code way in stops with the words for it, and the card ends with the attempt", async () => {
    const w = world({
      cloud: new FakeSite({ password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside }, "password"),
      policy: () => ({ hold: { state: "needs_you", why: "no_password" } }),
    });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_login)")]);
    expect(w.outcomes[0]).toContain("No saved login was used for example.com, and example.com didn't offer a code by email.");
    expect(w.signins.syncFrames()).toEqual([]);
    expect(w.told.at(-1)?.state).toBe("ended");
  });

  it("a device's never_fill hold stops the attempt with the words for a never-fill list, never as Not now, and the card ends with it", async () => {
    for (const mail of [false, true]) {
      const w = world({
        cloud: new FakeSite(
          mail
            ? { code: { url: "https://www.example.com/login/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" }, inside }
            : { password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside },
          mail ? "code" : "password",
        ),
        policy: () => ({ hold: { state: "needs_you", why: "never_fill" } }),
      });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (your_never_fill)")]);
      expect(w.outcomes[0]).toContain(stopWords("your_never_fill", "example.com"));
      expect(w.outcomes[0]).not.toMatch(/Not now|declined/u);
      expect(w.outcomes[0]).toContain("is on your never-fill list in Vault");
      expect(w.signins.syncFrames()).toEqual([]);
      expect(w.flows.owns("run-1")).toBe(false);
    }
  });

  it("a device's vault_unreadable hold stops the attempt with the words for a Vault that could not be read, and not as Not now", async () => {
    const w = world({
      cloud: new FakeSite({ password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside }, "password"),
      policy: () => ({ hold: { state: "needs_you", why: "vault_unreadable" } }),
    });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (vault_unreadable)")]);
    expect(w.outcomes[0]).toContain(
      "Your Vault couldn't be read on your device just now, so Sylo didn't sign in to example.com. Open Sylo there and ask again.",
    );
    expect(w.outcomes[0]).not.toMatch(/Not now|declined/u);
    expect(w.signins.syncFrames()).toEqual([]);
    expect(w.told.at(-1)?.state).toBe("ended");
    expect(w.handOvers()).toBe(0);
  });

  it("a page with nothing to sign in with is told to the task, and the third time stops the attempt", async () => {
    const plain = new FakeSite(
      { landing: { url: "https://www.example.com/", title: "Example", nodes: () => [text("Welcome"), button("e1", "Pricing")] } },
      "landing",
    );
    const w = world({ cloud: plain });
    for (const round of [1, 2, 3]) {
      w.start("https://www.example.com/");
      await w.until(() => w.outcomes.length >= round);
    }
    expect(w.outcomes.slice(0, 2)).toEqual([NEEDS_STEP, NEEDS_STEP]);
    expect(w.outcomes[2]).toContain("Sign-in stopped (no_way_in)");
    expect(w.flows.owns("run-1")).toBe(false);
    // a `needs_step` answer and a stop are no good sign-in: the box is never told of one
    expect(w.signedIns()).toBe(0);
  });

  it("a saved password refused at another path or with a query is not filled again: one fill, then wrong_password", async () => {
    // (GitHub posts /login to /session and shows the form again there with an alert; other sites add ?error=1 or a fresh nonce to the same path)
    const refusedAt = (url: string, alert: boolean): FakeSite =>
      new FakeSite(
        {
          password: {
            url: SIGN_IN,
            title: "Sign in",
            nodes: (typed) => [
              field("e1", "textbox", "Username or email address", "fills-username", typed.has("password")),
              field("e2", "password", "Password", "fills-password", typed.has("password")),
              button("e3", "Sign in"),
            ],
            needs: ["password"],
            submit: "again",
          },
          again: {
            url,
            title: "Sign in",
            nodes: (typed) => [
              ...(alert ? ['  alert "Incorrect username or password."'] : []),
              field("e1", "textbox", "Username or email address", "fills-username", typed.has("password")),
              field("e2", "password", "Password", "fills-password", typed.has("password")),
              button("e3", "Sign in"),
            ],
            needs: ["password"],
            submit: "again",
          },
        },
        "password",
      );
    for (const [url, alert] of [
      ["https://www.example.com/session", true],
      ["https://www.example.com/login?error=1", false],
      ["https://www.example.com/login?nonce=7f3a", false],
    ] as const) {
      const w = world({ cloud: refusedAt(url, alert) });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0);
      expect(w.outcomes, url).toEqual([expect.stringContaining("Sign-in stopped (wrong_password)")]);
      expect(
        w.calls.filter((call) => call.op === "fill"),
        url,
      ).toHaveLength(1);
    }
    // (a two-step site that shows its account step again with its alert after the password went in has refused the password, not the account)
    const twoStep = new FakeSite(
      {
        account: { url: SIGN_IN, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "secret" },
        secret: { url: "https://www.example.com/login/password", title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "back" },
        back: {
          url: `${SIGN_IN}?error=1`,
          title: "Sign in",
          nodes: (typed) => ['  alert "Wrong password. Try again."', ...emailPage(typed)],
          needs: ["identifier"],
          submit: "secret",
        },
      },
      "account",
    );
    const first = world({ cloud: twoStep });
    first.start(SIGN_IN);
    await first.until(() => first.outcomes.length > 0);
    expect(first.outcomes).toEqual([expect.stringContaining("Sign-in stopped (wrong_password)")]);
    expect(first.calls.filter((call) => call.op === "fill")).toHaveLength(2);
  });

  it("an email the site shows again is not asked of the device again: one fill, then name_refused in words of the email, never no way in (sso-r5b run5)", async () => {
    const again = (alert: boolean): FakeSite =>
      new FakeSite(
        {
          email: { url: SIGN_IN, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "back" },
          back: {
            url: `${SIGN_IN}?step=identifier`,
            title: "Sign in",
            nodes: (typed) => [...(alert ? ['  alert "We couldn\'t find an account with that email."'] : []), ...emailPage(typed)],
            needs: ["identifier"],
            submit: "back",
          },
        },
        "email",
      );
    for (const alert of [false, true]) {
      const w = world({ cloud: again(alert) });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0);
      expect(w.outcomes, String(alert)).toHaveLength(1);
      expect(w.outcomes[0]).toContain("Sign-in stopped (name_refused)");
      expect(w.outcomes[0]).toContain(stopWords("name_refused", "example.com", undefined, alert));
      expect(w.outcomes[0]).not.toContain(stopWords("no_way_in", "example.com"));
      expect(w.logged.filter((line) => line.fields.step === "stopped").map((line) => line.fields.why)).toEqual([`name_refused:${alert ? "error" : "again"}`]);
      expect(w.calls.filter((call) => call.op === "fill")).toHaveLength(1);
    }
    expect(stopWords("name_refused", "example.com", undefined, true)).toMatch(/error/u);
    expect(stopWords("code_refused", "example.com")).toMatch(/didn't accept the code/u);
  });

  it("a hidden password field the box gives no place for does not re-ask the email step until the cap: the email shown twice is asked once, then name_refused", async () => {
    // (the real look: the box leaves the fill mark off a password field it will not fill, and marks the username beside it)
    const hidden = (typed: ReadonlySet<string>): readonly string[] => [
      field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
      '  e2 password "Password"',
      button("e3", "Continue"),
    ];
    const site = new FakeSite(
      {
        email: { url: SIGN_IN, title: "Sign in", nodes: hidden, needs: ["identifier"], submit: "shown" },
        shown: { url: SIGN_IN, title: "Sign in", nodes: hidden, needs: ["identifier"], submit: "email" },
      },
      "email",
    );
    const w = world({ cloud: site });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (name_refused)")]);
    expect(w.told.filter((frame) => frame.state === "open")).toHaveLength(1);
    expect(w.outcomes[0]).not.toMatch(/timed_out|didn't answer in time/u);
  });

  it("the round cap has its own reason: a page that goes on and on is never told as no answer in time", () => {
    expect(stopWords("too_many_pages", "example.com")).not.toMatch(/in time/u);
    expect(stopWords("too_many_pages", "example.com")).toContain("example.com");
  });

  it("a site that takes the Enter in place (a 'check your email' beside the same field, at the same address) is submitted once: no click after it sends a second mail", async () => {
    const site = new FakeSite(
      {
        email: { url: "https://www.example.com/join", title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "sent" },
        sent: {
          url: "https://www.example.com/join",
          title: "Sign in",
          nodes: (typed) => [text("Check your email for a sign-in link."), ...emailPage(typed)],
          needs: ["identifier"],
          submit: "sent",
        },
      },
      "email",
    );
    const w = world({ cloud: site });
    w.start("https://www.example.com/join");
    await w.until(() => w.steps().includes("link_sent") || w.outcomes.length > 0, 120);
    const submits = w.calls.filter((call) => call.op === "press" || (call.op === "click" && call.args.name === "Continue"));
    expect(submits.map((call) => call.op)).toEqual(["press"]);
    w.flows.cancel("run-1");
  });

  it("a code the site shows again after the saved password went in is the code refused, with or without its alert: never the password, and no way in is pressed", async () => {
    const codeAgain = (alert: boolean): FakeSite =>
      new FakeSite(
        {
          password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "code" },
          code: {
            url: "https://www.example.com/login/verify",
            title: "Check your email",
            nodes: (typed) => [...codePage(typed), button("e3", "Resend code")],
            needs: ["code"],
            submit: "again",
          },
          again: {
            url: "https://www.example.com/login/verify?error=1",
            title: "Check your email",
            nodes: (typed) => [...(alert ? ['  alert "Invalid code. Try again."'] : []), ...codePage(typed), button("e3", "Resend code")],
            needs: ["code"],
            submit: "again",
          },
        },
        "password",
      );
    for (const alert of [false, true]) {
      const w = world({
        cloud: codeAgain(alert),
        policy: (_frame, n) => (n === 0 ? answering : { hold: { state: "needs_you", why: "no_seed" } }),
      });
      w.messages.push(dribbble().message);
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0);
      expect(w.outcomes, String(alert)).toEqual([expect.stringContaining("Sign-in stopped (code_refused)")]);
      expect(w.outcomes[0]).toContain(stopWords("code_refused", "example.com", undefined, alert));
      expect(w.outcomes[0]).not.toContain("wrong_password");
      expect(w.logged.filter((line) => line.fields.step === "stopped").map((line) => line.fields.why)).toEqual([`code_refused:${alert ? "error" : "again"}`]);
      expect(w.calls.filter((call) => call.op === "click" && call.args.name === "Resend code")).toEqual([]);
    }
  });

  it("an attempt that a connected, silent device does not answer stops no_device at its own clock (6 minutes, and the look in the mail's extra once a request is open), with no hand-over and no card", async () => {
    const silent: Policy = () => ({});
    const acting = world({ cloud: lone(), policy: silent });
    acting.start(SIGN_IN);
    await acting.until(() => acting.outcomes.length > 0, 20 * 60);
    expect(acting.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_device)")]);
    expect(acting.handOvers()).toBe(0);
    // (the cap grows by the look in the mail's extra once a request is open: `SignIns.capExtraMs`)
    expect(acting.now() - START).toBeGreaterThanOrEqual(AUTO_CAP_MS);
    expect(acting.now() - START).toBeLessThan(AUTO_CAP_MS + (MAIL_LOOK_MS - MAIL_HELD_MS) + 60_000);
  });

  describe("your Sylo's own copy of an On its own login signs in with every device away (client protocol rule 1093)", () => {
    const silent: Policy = () => ({});

    it.each([
      ["with a device that speaks", {}],
      ["with none that speaks", { speaks: false }],
    ] as const)("%s, with no device connected, the attempt waits for the pod's fill and signs in, with no no_device stop", async (_, level) => {
      const asked: string[] = [];
      const w = world({
        cloud: lone(signedInHome),
        policy: silent,
        holders: false,
        ...level,
        pod: async ({ runId }) => {
          asked.push(runId);
          return SEALED;
        },
      });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0, 60);
      expect(new Set(asked)).toEqual(new Set(["run-1"]));
      expect(w.outcomes).toEqual([expect.stringMatching(/^Signed in to example\.com/u)]);
      expect(w.handOvers()).toBe(0);
      expect(w.cards()).toBe(0);
    });
  });

  describe("a request is never handed over for want of a device that speaks (the policy: nothing waits on the person for a sign-in)", () => {
    const silent: Policy = () => ({});

    // The pod copy's absence and no device that can answer: lab waits on the person (card and push) and goes on when a device answers; the default mode stops at once.
    it.each([
      ["none connected", { holders: false, fullOnline: false }],
      ["a device that is on but cannot open the Vault", { holders: false, fullOnline: true }],
    ] as const)(
      "lab, %s, no pod copy: a password request does not stop, it waits on the person with a push, and a later device answer signs in",
      async (_, parts) => {
        // (the page asks twice, the account and then the password: the device answers the second request itself, as one that came back would)
        const w = world({
          cloud: lone(signedInHome),
          policy: (_frame, n) => (n === 0 ? {} : { answer: true }),
          ...parts,
        });
        w.start(SIGN_IN);
        await w.until(() => w.flows.deviceAskOf("run-1"), 60);
        expect(w.outcomes).toEqual([]);
        expect(w.handOvers()).toBe(1);
        // (the object is told, so the request is weighed for the push again if its first weighing came before the wait)
        expect(w.deviceAsks[0]).toBe("run-1");
        expect(w.signins.syncFrames().filter((frame) => frame.state === "open")).toHaveLength(1);
        // well past the attempt's own work cap, and the attempt still stands: its card is the wait, not the clock
        await w.until(() => false, (2 * AUTO_CAP_MS) / 1000);
        expect(w.outcomes).toEqual([]);
        expect(w.flows.deviceAskOf("run-1")).toBe(true);
        const [open] = w.signins.syncFrames();
        await w.signins.answer(phone, { type: "signin_answer", requestId: (open as SigninFrame).requestId, sealed: PASSWORD_SEAL });
        await w.until(() => w.outcomes.length > 0, 60);
        expect(w.outcomes).toEqual([expect.stringMatching(/^Signed in to example\.com, checked on the site just now/u)]);
        expect(w.flows.deviceAskOf("run-1")).toBe(false);
        expect(w.now() - START).toBeLessThan(SIGNIN_MAX_MS);
      },
    );

    it("lab: a request no device answers for a whole day still ends with the request's own clock, and not with words that tell the person to reconnect", async () => {
      const w = world({ cloud: lone(), policy: silent, holders: false });
      w.start(SIGN_IN);
      await w.until(() => w.flows.deviceAskOf("run-1"), 60);
      expect(w.flows.deviceAskOf("run-1")).toBe(true);
      expect(w.outcomes).toEqual([]);
      for (let hour = 0; hour < 26 && w.outcomes.length === 0; hour++) {
        w.pass(3_600_000);
        await w.until(() => false, 2);
      }
      expect(w.outcomes).toHaveLength(1);
      expect(w.outcomes[0]).toContain("Sign-in stopped (timed_out)");
      expect(w.outcomes[0]).not.toContain("connected");
    });

    it("the words of no_device never tell the person to reconnect", () => {
      expect(stopWords("no_device", "example.com")).toBe("None of your devices answered for your Vault in time.");
      expect(stopWords("no_device", "example.com")).not.toContain("connected");
    });

    it("a connected device that says nothing and never answers is not handed the run either, and the attempt's own clock stops it no_device", async () => {
      const w = world({ cloud: lone(), speaks: false, policy: () => ({}) });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0, 20 * 60);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_device)")]);
      expect(w.handOvers()).toBe(0);
      expect(w.cards()).toBe(0);
      expect(w.now() - START).toBeGreaterThanOrEqual(AUTO_CAP_MS);
    });
  });

  describe("a device that needs the person ends the attempt in a plain stop", () => {
    const stops: readonly (readonly [string, string, string])[] = [
      ["no_lease", "device_update", "Sylo on your computer needs an update to sign in for you. Update it, then ask again."],
      ["caps", "caps", "Sylo has signed in by itself as often as it may for now, so it didn't sign in to example.com."],
      ["not_exact_site", "no_login_here", "Your Vault has no saved login for exactly example.com, so nothing was filled."],
      ["other_site_frame", "other_site_frame", "The sign-in form on example.com belongs to another site, so Sylo didn't fill it."],
    ];
    const passwordSite = (): FakeSite =>
      new FakeSite({ password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside }, "password");

    it.each(stops)("%s stops %s with its words, no hand-over, no card, and the request ends", async (why, reason, words) => {
      const w = world({ cloud: passwordSite(), policy: () => ({ hold: { state: "needs_you", why: why as never } }) });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0);
      expect(w.outcomes).toEqual([expect.stringContaining(`Sign-in stopped (${reason})`)]);
      expect(w.outcomes[0]).toContain(words);
      expect(w.outcomes[0]).not.toMatch(/Not now|declined|card|phone/u);
      expect(w.handOvers()).toBe(0);
      expect(w.flows.wordOf("run-1")).toBeUndefined();
      expect(w.signins.syncFrames()).toEqual([]);
      expect(w.told.at(-1)?.state).toBe("ended");
    });
  });

  describe("the person's own email on an email-only page the Vault holds no login for", () => {
    const Own = "me@example.com";
    const Join = "https://www.example.com/join";
    const emailOnly = (): FakeSite =>
      new FakeSite(
        {
          email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "code" },
          code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
          inside: signedInHome,
        },
        "email",
      );
    // the Vault holds no login for exactly this site; the code, once asked, has no seed either
    const noLogin: Policy = (frame) =>
      frame.field === "username" ? { hold: { state: "needs_you", why: "not_exact_site" } } : { hold: { state: "needs_you", why: "no_seed" }, clear: true };
    const own = (page: string): string | undefined => (page.startsWith("https://www.example.com/") ? Own : undefined);
    const joined = (extra: Partial<Options> = {}) => world({ cloud: emailOnly(), ownEmail: own, policy: noLogin, ...extra });

    it("types the person's own email once, goes on to the emailed code, and signs in: no hand-over, and the address in nothing a task reads", async () => {
      const w = joined();
      w.messages.push(dribbbleMail);
      w.start(Join);
      await w.until(() => w.outcomes.length > 0, 600);
      expect(w.outcomes).toHaveLength(1);
      expect(w.outcomes[0]).toMatch(/^Signed in to example\.com, checked on the site just now\./u);
      expect(w.typedNames).toEqual([Own]);
      // C1: typing their own email is "Signing in", never "Filling your saved login" (no saved login is involved)
      expect(w.wordsAtType).toEqual([WORDS.working]);
      expect(w.calls.filter((call) => call.op === "type").map((call) => call.args.text)).toEqual([Own]);
      expect(w.steps()).toEqual(expect.arrayContaining(["fill_identifier", "code", "signed_in"]));
      expect(w.sealed[0]?.code).toBe(CODE);
      expect(w.handOvers()).toBe(0);
      // no saved login was asked for: the only request the person's devices saw for this email page is the Vault's "none here", and the code's follows
      expect(w.told.filter((frame) => frame.state === "open").map((frame) => frame.field)).toEqual(["username", "code"]);
      expect(w.everything()).not.toContain(Own);
      expect(JSON.stringify(w.keptAttempts())).not.toContain(Own);
      leaks(w);
    });

    it("keeps only that it was typed, across a restart, and never the address", async () => {
      // (with no code in the mail yet the attempt looks for it, and that is what a restart resumes)
      const w = world({ cloud: emailOnly(), ownEmail: own, policy: noLogin });
      w.start(Join);
      await w.until(() => w.steps().includes("code"), 600);
      expect(w.keptAttempts().attempts[0]?.own).toBe("typed");
      expect(JSON.stringify(w.keptAttempts())).not.toContain(Own);
      w.restart();
      expect(w.flows.owns("run-1")).toBe(true);
      w.flows.cancel("run-1");
    });

    it("with no device that holds the Vault, an email-only page takes the own email; a password page still stops and types nothing", async () => {
      const w = joined({ holders: false });
      w.messages.push(dribbbleMail);
      w.start(Join);
      await w.until(() => w.outcomes.length > 0, 600);
      expect(w.outcomes[0]).toMatch(/^Signed in to example\.com, checked on the site just now\./u);
      expect(w.typedNames).toEqual([Own]);
      expect(w.outcomes[0]).not.toContain("no_device");
      const pwOnly = new FakeSite(
        { password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside },
        "password",
      );
      const pw = world({ cloud: pwOnly, ownEmail: own, policy: () => ({}), holders: false });
      pw.start(SIGN_IN);
      await pw.until(() => pw.outcomes.length > 0, 20 * 60);
      expect(pw.typedNames).toEqual([]);
    });

    it("with no device connected and none speaking, the own email typed begins the look in the mail by itself, and the code signs in (the Substack path)", async () => {
      const w = joined({ holders: false, policy: () => ({}) });
      w.messages.push(dribbbleMail);
      w.start(Join);
      await w.until(() => w.outcomes.length > 0, 600);
      expect(w.outcomes[0]).toMatch(/^Signed in to example\.com, checked on the site just now\./u);
      expect(w.logged.some(({ fields }) => fields.step === "look_start" && fields.by === "own_email")).toBe(true);
      expect(w.logged.some(({ fields }) => fields.step === "look_start" && fields.by === "device_clear")).toBe(false);
      expect(w.logged.some(({ fields }) => fields.step === "look_none")).toBe(false);
    });

    it("types nothing when no own email is given for the page, and the stop is the plain no_login_here", async () => {
      const w = world({ cloud: emailOnly(), ownEmail: () => undefined, policy: noLogin });
      w.start(Join);
      await w.until(() => w.outcomes.length > 0);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_login_here)")]);
      expect(w.ownAsked.length).toBeGreaterThan(0);
      expect(w.typedNames).toEqual([]);
    });

    it("is never asked where the part is not wired", async () => {
      const unwired = world({ cloud: emailOnly(), policy: noLogin });
      unwired.start(Join);
      await unwired.until(() => unwired.outcomes.length > 0);
      expect(unwired.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_login_here)")]);
      expect(unwired.typedNames).toEqual([]);
    });

    it("an account the person named is typed as named, and their own email is never asked for", async () => {
      const w = joined();
      w.messages.push(dribbbleMail);
      w.start(Join, { as: "ana@example.com" });
      await w.until(() => w.outcomes.length > 0, 600);
      expect(w.typedNames).toEqual(["ana@example.com"]);
      expect(w.ownAsked).toEqual([]);
    });

    it("a password page after the email is not filled from the Vault: the attempt stops, and the email was typed once", async () => {
      const w = world({
        cloud: lone(),
        ownEmail: own,
        policy: (frame) =>
          frame.field === "username" ? { hold: { state: "needs_you", why: "not_exact_site" } } : { hold: { state: "answering" }, answer: true },
      });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0);
      expect(w.typedNames).toEqual([Own]);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_login)")]);
      expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
      expect(w.told.filter((frame) => frame.state === "open" && frame.field === "password")).toEqual([]);
    });

    it("a second email-like step is not theirs to type: it stops, and the email is typed once (own_again)", async () => {
      const w = world({
        cloud: new FakeSite(
          {
            email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "again" },
            again: { url: "https://www.example.com/join/name", title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "inside" },
            inside,
          },
          "email",
        ),
        ownEmail: own,
        policy: noLogin,
      });
      w.start(Join);
      await w.until(() => w.outcomes.length > 0);
      expect(w.typedNames).toEqual([Own]);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_way_in)")]);
    });

    it("the address is asked for again where it is typed, for the page as it is then: a page that no longer qualifies is not typed on", async () => {
      let asks = 0;
      const w = world({
        cloud: emailOnly(),
        ownEmail: (page) => {
          asks += 1;
          return asks === 1 ? own(page) : undefined;
        },
        policy: noLogin,
      });
      w.start(Join);
      await w.until(() => w.outcomes.length > 0);
      expect(w.typedNames).toEqual([]);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_way_in)")]);
    });

    it("only into the field the device checked: another field of the page, or another page of the site, is not typed on (own_moved)", async () => {
      const other = (url: string, name: string): PageDef => ({
        url,
        title: "Sign in",
        nodes: (typed) => [field("e1", "textbox", name, "fills-username", typed.has("identifier")), button("e2", "Continue")],
        needs: ["identifier"],
        submit: "inside",
      });
      for (const [moved, name, url] of [
        ["field", "Username", Join],
        ["page", "Email", "https://www.example.com/join/name"],
      ] as const) {
        const site = new FakeSite(
          { email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "inside" }, other: other(url, name), inside },
          "email",
        );
        const w = world({
          cloud: site,
          // (the page moves under the attempt between the stop that asks for the address and the typing of it)
          ownEmail: (page) => {
            const given = own(page);
            site.current = given === undefined ? site.current : "other";
            return given;
          },
          policy: noLogin,
        });
        w.start(Join);
        await w.until(() => w.outcomes.length > 0);
        expect(w.typedNames, moved).toEqual([]);
        expect(w.outcomes, moved).toEqual([expect.stringContaining("Sign-in stopped (no_way_in)")]);
        expect(w.steps(), moved).not.toContain("fill_identifier:own_email:typed");
      }
    });

    it("an address typed and then left in the field by a stop is wiped from it, so a later look at the page shows none", async () => {
      const w = world({
        cloud: new FakeSite(
          {
            email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "again" },
            again: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "inside" },
            inside,
          },
          "email",
        ),
        ownEmail: own,
        policy: noLogin,
      });
      w.start(Join);
      await w.until(() => w.outcomes.length > 0);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_way_in)")]);
      const typing = w.calls.filter((call) => call.op === "type");
      // the address once, then a clearing type of one space (the box refuses an empty text) into the same field
      expect(typing.map((call) => call.args.text)).toEqual([Own, " "]);
      expect(typing[1]?.args).toMatchObject({ clear: true, role: "textbox", name: "Email" });
    });

    it("a stop with none typed wipes nothing, and a stop on a page that moved on touches no field", async () => {
      const none = world({ cloud: emailOnly(), ownEmail: () => undefined, policy: noLogin });
      none.start(Join);
      await none.until(() => none.outcomes.length > 0);
      expect(none.calls.filter((call) => call.op === "type")).toEqual([]);
      const moved = world({
        cloud: new FakeSite(
          {
            email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "other" },
            other: { url: "https://www.example.com/join/name", title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "inside" },
            inside,
          },
          "email",
        ),
        ownEmail: own,
        policy: noLogin,
      });
      moved.start(Join);
      await moved.until(() => moved.outcomes.length > 0);
      expect(moved.calls.filter((call) => call.op === "type").map((call) => call.args.text)).toEqual([Own]);
    });

    it("says in fixed words why the address was not asked for, and never the address", async () => {
      const both = (): FakeSite =>
        new FakeSite(
          {
            both: {
              url: Join,
              title: "Sign in",
              nodes: (typed) => [
                field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
                field("e2", "password", "Password", "fills-password", typed.has("password")),
                button("e3", "Continue"),
              ],
              needs: ["identifier", "password"],
              submit: "inside",
            },
            inside,
          },
          "both",
        );
      const allHold: Policy = () => ({ hold: { state: "needs_you", why: "not_exact_site" } });
      const lab = (w: ReturnType<typeof world>): string[] =>
        w.logged.filter(({ fields }) => fields.step === "own_email_skip").map(({ fields }) => String(fields.why));
      const level = world({ cloud: both(), ownEmail: own, policy: allHold });
      level.start(Join);
      await level.until(() => level.outcomes.length > 0);
      expect(lab(level)).toEqual(["kind_password"]);
      expect(level.typedNames).toEqual([]);
      expect(JSON.stringify(level.logged)).not.toContain(Own);
    });
  });

  describe("a login the device asks the person for first (`level`: set Ask me first, or kept for another page of the site) waits for their answer", () => {
    const asks: Say = { hold: { state: "needs_you", why: "level" } };
    const openRequest = (w: ReturnType<typeof world>): SigninFrame => {
      const [open] = w.signins.syncFrames().filter((frame) => frame.state === "open");
      if (open === undefined) {
        throw new Error("no request is open");
      }
      return open;
    };
    const waits = (w: ReturnType<typeof world>): boolean => w.flows.wordOf("run-1") === WORDS.waiting || w.flows.wordOf("run-1") === WORDS.waitingCode;
    /** The person's yes on the card: the device seals the login for the open request. */
    const taps = (w: ReturnType<typeof world>): Promise<void> =>
      w.signins.answer(phone, { type: "signin_answer", requestId: openRequest(w).requestId, sealed: PASSWORD_SEAL });
    const waitsPastTheClock = async (w: ReturnType<typeof world>): Promise<void> => {
      await w.until(() => w.outcomes.length > 0, (2 * AUTO_CAP_MS) / 1000);
      expect(w.outcomes).toEqual([]);
      expect(w.flows.owns("run-1")).toBe(true);
      expect(openRequest(w).state).toBe("open");
      expect(w.flows.selfWorking("run-1")).toBeUndefined();
    };

    it("stays open past the attempt's own clock, fills nothing unasked, and signs in on their yes to each step", async () => {
      const w = world({ cloud: lone(signedInHome), policy: () => asks });
      w.start(SIGN_IN);
      await w.until(() => waits(w), 60);
      expect(w.handOvers()).toBe(1);
      expect(w.needs.at(-1)?.wanted).toBe(true);
      await waitsPastTheClock(w);
      expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
      await taps(w);
      // (the password page is a request of its own, which the device asks for too)
      await w.until(() => w.requests() === 2 && waits(w), 60);
      expect(w.calls.filter((call) => call.op === "fill")).toHaveLength(1);
      await waitsPastTheClock(w);
      await taps(w);
      await w.until(() => w.outcomes.length > 0, 60);
      expect(w.outcomes).toEqual([expect.stringMatching(/^Signed in to example\.com, checked on the site just now/u)]);
      expect(w.needs.at(-1)?.wanted).toBe(false);
      leaks(w);
    });

    it("goes on waiting when a device that was away connects on the push and asks them", async () => {
      const w = world({ cloud: lone(signedInHome), holders: false, policy: (_frame, n) => (n === 0 ? {} : answering) });
      w.start(SIGN_IN);
      await w.until(() => w.flows.deviceAskOf("run-1"), 60);
      w.signins.hold({ type: "signin_hold", requestId: openRequest(w).requestId, state: "needs_you", why: "level" });
      await waitsPastTheClock(w);
      await taps(w);
      await w.until(() => w.outcomes.length > 0, 60);
      expect(w.outcomes).toEqual([expect.stringMatching(/^Signed in to example\.com/u)]);
    });

    it("ends declined on their no, and with nothing filled", async () => {
      const w = world({ cloud: lone(), policy: () => asks });
      w.start(SIGN_IN);
      await w.until(() => waits(w), 60);
      w.signins.decline(phone, { type: "signin_decline", requestId: openRequest(w).requestId });
      await w.until(() => w.outcomes.length > 0, 60);
      expect(w.outcomes).toEqual([stoppedLine("declined", "example.com")]);
      expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
    });

    it("ends with the request's own day when they never come, in words that say so and don't blame the site", async () => {
      const w = world({ cloud: lone(), policy: () => asks });
      w.start(SIGN_IN);
      await w.until(() => waits(w), 60);
      for (let hour = 0; hour < 26 && w.outcomes.length === 0; hour++) {
        w.pass(3_600_000);
        await w.until(() => false, 2);
      }
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (timed_out)")]);
      expect(w.outcomes[0]).toContain(unansweredWords("example.com"));
      expect(w.outcomes[0]).not.toContain(stopWords("timed_out", "example.com"));
      // (a step before may have been filled, so nothing is claimed of that)
      expect(w.outcomes[0]).not.toContain("nothing was filled");
    });

    it.each([
      ["the device asked them", { policy: () => asks }],
      ["no device was connected", { policy: () => ({}), holders: false }],
    ] as const)("still waits with no clock after a restart, where %s", async (_, parts) => {
      const w = world({ cloud: lone(signedInHome), ...parts });
      w.start(SIGN_IN);
      await w.until(() => waits(w), 60);
      w.restart();
      await waitsPastTheClock(w);
      await taps(w);
      await w.until(() => w.requests() === 2, 60);
      expect(w.calls.filter((call) => call.op === "fill")).toHaveLength(1);
    });

    it("ends when Sylo's own browser closes before they answer, in words that say so, with no second card, and a late yes fills nothing", async () => {
      const w = world({ cloud: lone(signedInHome), policy: () => asks });
      w.start(SIGN_IN);
      await w.until(() => waits(w), 60);
      const { requestId } = openRequest(w);
      // (the box parks: its requests end first, while the page can still be read, `BrowserTasks.hooks`)
      w.pass(WAITING_TAIL_MS);
      w.signins.boxGone(() => true);
      await w.until(() => false, 30);
      expect(w.outcomes).toEqual([expect.stringContaining(`Sign-in stopped (timed_out). ${browserClosedWords("example.com")}`)]);
      expect(w.told.map((frame) => frame.state)).toEqual(["open", "ended"]);
      await w.signins.answer(phone, { type: "signin_answer", requestId, sealed: PASSWORD_SEAL });
      await w.until(() => false, 30);
      expect(w.outcomes).toHaveLength(1);
      expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
    });

    it.each(["changed", "not_found", "box gone"])(
      "works by itself again, on its own clock, from the first look after a yes that could not be typed (%s)",
      async (why) => {
        const atLook: (boolean | undefined)[] = [];
        const moved: PageDef = {
          url: SIGN_IN,
          title: "One moment",
          nodes: () => {
            atLook.push(w.needs.at(-1)?.wanted);
            return ['e1 text "One moment"'];
          },
        };
        const site = new FakeSite({ email: { url: SIGN_IN, title: "Sign in", nodes: emailPage }, moved }, "email");
        const w = world({
          cloud: site,
          policy: () => asks,
          fill: () => {
            site.current = "moved";
            if (why === "box gone") {
              w.signins.boxGone(() => true);
            }
            return { outcome: "refused", code: why === "box gone" ? "changed" : why };
          },
        });
        w.start(SIGN_IN);
        await w.until(() => waits(w), 60);
        await taps(w);
        await w.until(() => atLook.length > 0, 60);
        expect(atLook[0]).toBe(false);
        await w.until(() => w.outcomes.length > 0, (2 * AUTO_CAP_MS) / 1000);
        expect(w.outcomes).toHaveLength(1);
      },
    );

    it("and asks them again when the device asks for the request after it too", async () => {
      const w = world({
        cloud: lone(signedInHome),
        policy: () => asks,
        fill: (_kind, n) => (n === 1 ? { outcome: "refused", code: "changed" } : { outcome: "done", text: "" }),
      });
      w.start(SIGN_IN);
      await w.until(() => waits(w), 60);
      await taps(w);
      await w.until(() => w.requests() === 2 && waits(w), 60);
      expect(w.needs.map((each) => each.wanted)).toEqual([true, false, true]);
      await waitsPastTheClock(w);
    });

    it("is not ended by another device that has no login for it", async () => {
      const w = world({ cloud: lone(signedInHome), policy: () => asks });
      w.start(SIGN_IN);
      await w.until(() => waits(w), 60);
      for (const why of ["no_password", "no_username", "not_exact_site", "no_lease"] as const) {
        w.signins.hold({ type: "signin_hold", requestId: openRequest(w).requestId, state: "needs_you", why });
      }
      await waitsPastTheClock(w);
      // (a device's own never-fill list still ends it at once)
      w.signins.hold({ type: "signin_hold", requestId: openRequest(w).requestId, state: "needs_you", why: "never_fill" });
      await w.until(() => w.outcomes.length > 0, 10);
      expect(w.outcomes).toEqual([stoppedLine("your_never_fill", "example.com")]);
    });

    const codeStep = (): FakeSite =>
      new FakeSite(
        {
          email: { url: "https://www.example.com/join", title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "code" },
          code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
          inside: signedInHome,
        },
        "email",
      );
    const seedAsks: Policy = (_frame, n) => (n === 0 ? answering : { ...asks, clear: true });

    it("a seed they are asked for still waits on them when the look in their mail finds no code", async () => {
      const w = world({ cloud: codeStep(), policy: seedAsks });
      w.start("https://www.example.com/join");
      await w.until(() => w.logged.some(({ fields }) => fields.step === "mail_none"), 20 * 60);
      expect(w.logged.some(({ fields }) => fields.step === "mail_none")).toBe(true);
      await waitsPastTheClock(w);
      expect(w.flows.wordOf("run-1")).toBe(WORDS.waitingCode);
      await taps(w);
      await w.until(() => w.outcomes.length > 0, 60);
      expect(w.outcomes).toEqual([expect.stringMatching(/^Signed in to example\.com/u)]);
    });

    it.each([1, 2])("and still does after %d restarts cut that look short, before a device speaks again", async (restarts) => {
      const w = world({ cloud: codeStep(), policy: seedAsks });
      w.start("https://www.example.com/join");
      await w.until(() => w.logged.some(({ fields }) => fields.step === "look_start") && waits(w), 60);
      for (let at = 0; at < restarts; at++) {
        w.restart();
        await w.until(() => false, 5);
      }
      expect(w.signins.holdOf("run-1")).toEqual({ state: "needs_you", why: "level" });
      await w.until(() => w.outcomes.length > 0, (2 * MAIL_LOOK_MS) / 1000);
      await waitsPastTheClock(w);
      await taps(w);
      await w.until(() => w.outcomes.length > 0, 60);
      expect(w.outcomes).toEqual([expect.stringMatching(/^Signed in to example\.com/u)]);
    });

    it("and is no longer waited for once their mail gave the code", async () => {
      // (what the run shows at each submit: the last one is the code's, made while the attempt still works)
      const shown: (boolean | undefined)[] = [];
      const w: ReturnType<typeof world> = world({
        cloud: codeStep(),
        policy: seedAsks,
        judge: () => {
          shown.push(w.needs.at(-1)?.wanted);
          return "none";
        },
      });
      w.messages.push(dribbbleMail);
      w.start("https://www.example.com/join");
      await w.until(() => w.outcomes.length > 0, 600);
      expect(w.needs.map((each) => each.wanted)).toEqual([true, false]);
      expect(shown.at(-1)).toBe(false);
      expect(w.outcomes).toEqual([expect.stringMatching(/^Signed in to example\.com/u)]);
      leaks(w);
    });
  });

  describe("a word that no answer of the person's can settle is a plain stop, never a wait", () => {
    const passwordSite = (): FakeSite =>
      new FakeSite({ password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside }, "password");
    const codeSite = (): FakeSite =>
      new FakeSite(
        { code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" }, inside },
        "code",
      );
    const passwordlessSite = (): FakeSite =>
      new FakeSite(
        {
          email: { url: "https://www.example.com/join", title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "code" },
          code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
          inside,
        },
        "email",
      );
    const noSeedAfterTheLogin: Policy = (_frame, n) => (n === 0 ? answering : { hold: { state: "needs_you", why: "no_seed" } });
    /** The attempt waited on the person: a hand-over or the `waiting` step. */
    const waited = (w: ReturnType<typeof world>): boolean => w.handOvers() > 0 || w.steps().includes("waiting");
    /** The sign-in requests' own steps (`box.signin` lines with no attempt), such as the look in the mail. */
    const looked = (w: ReturnType<typeof world>): string[] =>
      w.logged.filter(({ event, fields }) => event === "box.signin" && typeof fields.attempt !== "string").map(({ fields }) => String(fields.step));

    it.each([
      ["a hold on a password with no seed (run 9's no_seed)", { hold: { state: "needs_you", why: "no_seed" } }],
      ["a hold word this build has never heard", { hold: { state: "needs_you", why: "from_the_future" as never } }],
    ] as const)("%s ends in the stop held, with no hand-over, no card and no waiting step", async (_, say) => {
      const w = world({ cloud: passwordSite(), policy: () => say });
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length > 0);
      expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (held)")]);
      expect(w.outcomes[0]).toContain(stopWords("held", "example.com"));
      expect(w.outcomes[0]).not.toMatch(/Not now|declined|card|phone|tap|needs your OK|Waiting on you/u);
      expect(waited(w)).toBe(false);
      // the boundary stopped it, and what called it returned a stop too: the task is told once, and the log has one stop
      expect(w.steps().filter((step) => step === "stopped")).toHaveLength(1);
      expect(w.flows.wordOf("run-1")).toBeUndefined();
      expect(w.told.at(-1)?.state).toBe("ended");
    });

    it("a code the device holds no seed for and the mail does not give ends in no_code after the look (run 9: zapier)", async () => {
      const lab = world({ cloud: passwordlessSite(), policy: noSeedAfterTheLogin });
      lab.start("https://www.example.com/join");
      await lab.until(() => lab.outcomes.length > 0, 600);
      expect(looked(lab)).toContain("mail_none");
      expect(lab.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_code)")]);
      expect(lab.outcomes[0]).toContain(stopWords("no_code", "example.com", { minutes: 6, link: false, came: false }));
      expect(waited(lab)).toBe(false);
      expect(lab.flows.owns("run-1")).toBe(false);
    });

    it("a code the device holds no seed for, on a step that offers no emailed code, ends in held at once", async () => {
      const lab = world({
        cloud: codeSite(),
        mail: false,
        policy: () => ({ hold: { state: "needs_you", why: "no_seed" } }),
      });
      lab.start("https://www.example.com/join/code");
      await lab.until(() => lab.outcomes.length > 0, 60);
      expect(lab.outcomes).toEqual([expect.stringContaining("Sign-in stopped (held)")]);
      expect(lab.now() - START).toBeLessThan(AUTO_CAP_MS);
      expect(waited(lab)).toBe(false);
    });

    it("a code the device holds no seed for, whose look in the mail is never begun (the site cannot be told), ends in held at once", async () => {
      const lab = world({ cloud: passwordlessSite(), mailSite: false, policy: noSeedAfterTheLogin });
      lab.start("https://www.example.com/join");
      await lab.until(() => lab.outcomes.length > 0, 60);
      expect(lab.outcomes).toEqual([expect.stringContaining("Sign-in stopped (held)")]);
      expect(lab.now() - START).toBeLessThan(AUTO_CAP_MS);
      expect(looked(lab)).not.toContain("auto_look");
      expect(waited(lab)).toBe(false);
    });

    it("a code texted to the phone is the one ask that is waited for in lab at Transcendence: no stop, no clock, not even on a device's no_seed; and the first mail-less no_seed rule does not take it", async () => {
      const w = world({
        cloud: new FakeSite(
          {
            code: { url: "https://www.example.com/join/code", title: "Enter the code we texted you", nodes: codePage, needs: ["code"], submit: "inside" },
            inside,
          },
          "code",
        ),
        policy: () => ({ hold: { state: "needs_you", why: "no_seed" } }),
      });
      w.messages.push(dribbble().message);
      w.start("https://www.example.com/join/code", { texted: true });
      await w.until(() => w.flows.codeAskOf("run-1") !== undefined, 30);
      expect(w.flows.codeAskOf("run-1")).toBe("texted");
      expect(w.flows.wordOf("run-1")).toBe(WORDS.waitingTexted);
      await w.until(() => w.outcomes.length > 0, 15 * 60);
      expect(w.outcomes).toEqual([]);
      expect(w.flows.owns("run-1")).toBe(true);
      expect(w.flows.codeAskOf("run-1")).toBe("texted");
      expect(w.sealed).toEqual([]);
      leaks(w);
    });

    it("a check that stands in the person's Chrome too ends in the stop check, with no hand-over", async () => {
      const lab = world({ cloud: checkSite(), chrome: checkSite(), moveAfter: 2 });
      lab.start(SIGN_IN);
      await lab.until(() => lab.outcomes.length > 0, 300);
      expect(lab.outcomes).toEqual([expect.stringContaining("Sign-in stopped (check)")]);
      expect(lab.outcomes[0]).toContain(stopWords("check", "example.com"));
      expect(waited(lab)).toBe(false);
    });

    it("a count used up before the look by itself begins ends in caps and does not leave the code to the person", async () => {
      const lab = world({ cloud: passwordlessSite(), spend: () => "task", policy: noSeedAfterTheLogin });
      lab.start("https://www.example.com/join");
      await lab.until(() => lab.outcomes.length > 0, 60);
      expect(lab.logged.some((each) => each.event === "box.signin" && each.fields.step === "auto_skipped" && each.fields.why === "task")).toBe(true);
      expect(lab.outcomes).toEqual([expect.stringContaining("Sign-in stopped (caps)")]);
      expect(waited(lab)).toBe(false);
    });
  });

  it("the stop words are plain: no card, no phone, no agent, assistant, bot or worker, no em dash", () => {
    // the stops a sign-in ends in where nothing waits on the person name no card, tap, phone or device either
    for (const reason of ["device_update", "caps", "no_login_here", "other_site_frame", "held", "no_code", "check"] as const) {
      const words = stopWords(reason, "example.com");
      expect(words, reason).not.toMatch(/\u2014|\u2013|\b(?:card|tap|phone|device|agent|assistant|bot|worker)\b/iu);
    }
  });

  it("the words the web shows as an attempt's own are all ones the web lists (apps/app features/background/task.ts SIGNIN_WORDS)", () => {
    expect(Object.values(WORDS).sort()).toEqual(
      [
        "Signing in",
        "Filling your saved login",
        "Looking for the code in your mail",
        "Getting past a check",
        "Waiting for you",
        "Waiting for your code",
        "Waiting for the code the site texted you",
      ].sort(),
    );
  });

  // ---- the review's four rules

  const other = (): FakeSite =>
    new FakeSite(
      {
        email: { url: SIGN_IN, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "elsewhere" },
        elsewhere: { url: "https://login.other.net/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
        inside,
      },
      "email",
    );
  const otherMail = { id: "m9", from: "no-reply@other.net", subject: "Your code", text: `Your verification code is ${CODE}.`, received: START + 2_000 };
  // (the level alone decides the first page, so its fill is answered with no card; the code of the second site has no seed. A `level` hold would wait on the person, before the move)
  const answeredFirst: Policy = (_frame, n) => (n === 0 ? answering : { hold: { state: "needs_you", why: "no_seed" } });

  it("rule 1: a submit that lands on another site ends the attempt: the tap, the mail look and the held code do not follow it there", async () => {
    const w = world({ cloud: other(), policy: answeredFirst });
    w.messages.push(otherMail);
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([movedSiteLine("example.com", "other.net")]);
    // the first site was the only one asked, and nothing was sealed or offered for the second
    expect(w.calls.filter((call) => call.op === "fill_offer")).toHaveLength(1);
    expect(w.sealed).toEqual([]);
    expect(w.steps()).not.toContain("fill_code");
    expect(w.flows.owns("run-1")).toBe(false);
    leaks(w);
  });

  it("rule 1: the named account is typed on the attempt's own site only, and not into the site the page went on to", async () => {
    const w = world({ cloud: other() });
    w.start(SIGN_IN, { as: "ana@example.com" });
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([movedSiteLine("example.com", "other.net")]);
    expect(w.typedNames).toEqual(["ana@example.com"]);
  });

  it("N7: a sign-in that goes on to another site is told to run signin again there; the new attempt is unapproved, holds no code, and has its account checked against the new site", async () => {
    const words: SignInWords = { said: ["Log in to example.com with ana@example.com and email code"], kept: [] };
    const w = world({ cloud: other(), policy: answeredFirst, words });
    w.messages.push(otherMail);
    expect(w.signIn(SIGN_IN, undefined, true)).toBeDefined();
    await w.until(() => w.outcomes.length > 0);
    // the answer is the move, not a stop: it names the new site and says nothing of the first carries over
    expect(w.outcomes).toEqual([movedSiteLine("example.com", "other.net")]);
    expect(w.outcomes[0]).not.toContain("Sign-in stopped");
    expect(w.outcomes[0]).not.toMatch(/—/u);
    expect(w.flows.owns("run-1")).toBe(false);
    expect(w.keptAttempts().attempts).toEqual([]);
    // their words name example.com and not other.net: the account is refused there, with or without --as, before anything is started or typed
    expect(w.signIn("https://login.other.net/code", "ana@example.com", true)).toBeUndefined();
    expect(w.signIn("https://login.other.net/code", undefined, true)).toBeUndefined();
    expect(w.flows.owns("run-1")).toBe(false);
  });

  it("N7: a sign-in that keeps moving to other sites stops the third time, counted with needs_step", async () => {
    const hop = (to: string, url: string) => ({ url, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: to });
    const cloud = new FakeSite(
      {
        a: hop("b", "https://www.a-one.com/login"),
        b: hop("c", "https://www.b-two.net/login"),
        c: hop("d", "https://www.c-three.org/login"),
        d: hop("a", "https://www.d-four.io/login"),
      },
      "a",
    );
    const w = world({ cloud });
    w.start("https://www.a-one.com/login");
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes[0]).toBe(movedSiteLine("a-one.com", "b-two.net"));
    w.start("https://www.b-two.net/login");
    await w.until(() => w.outcomes.length > 1);
    expect(w.outcomes[1]).toBe(movedSiteLine("b-two.net", "c-three.org"));
    w.start("https://www.c-three.org/login");
    await w.until(() => w.outcomes.length > 2);
    expect(w.outcomes[2]).toContain("Sign-in stopped (no_way_in)");
  });

  it("a sign-in form in a frame of another site, on a page that never moved, stops as the frame's: never 'run signin again there', which would only loop", async () => {
    const framed = (): FakeSite => {
      const site = new FakeSite(
        { password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside },
        "password",
      );
      site.framed.set("password:e1", "https://auth.other-idp.net");
      return site;
    };
    // (the device has not answered yet: the attempt reads the offer first)
    const w = world({ cloud: framed(), policy: () => ({}) });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (other_site_frame)")]);
    expect(w.outcomes[0]).not.toBe(movedSiteLine("example.com", "another site"));
    expect(w.logged.filter((line) => line.fields.step === "stopped").map((line) => line.fields.why)).toEqual(["other_site_frame:frame"]);
    expect(w.sealed).toEqual([]);
    expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
  });

  it("a field on the site's own page whose frame or page the box refuses (unsafe_frame) is never called another site's form, and nothing is asked or filled", async () => {
    // (rule 77 refuses a same-site sandboxed or blank frame and a page with a certificate error too: the refusal alone never says the form is another site's)
    const site = new FakeSite({ password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside }, "password");
    site.unsafe.add("password:e1");
    const w = world({ cloud: site });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining(NEEDS_STEP)]);
    expect(w.outcomes[0]).not.toContain("other_site_frame");
    expect(w.outcomes[0]).not.toContain("another site");
    expect(w.logged.filter((line) => String(line.fields.why ?? "").startsWith("other_site_frame"))).toEqual([]);
    expect(w.sealed).toEqual([]);
    expect(w.calls.filter((call) => call.op === "fill")).toEqual([]);
    // the task's own `sylo browser fill` reads it as no offer too
    expect(await w.signins.ask("run-1", { ref: "e1", role: "password", name: "Password" }, SIGN_IN)).toBe("none");
  });

  /** The request of the attempt that is open now: a device that speaks and says nothing leaves it so (no hold, no card: nothing waits on the person for a sign-in). */
  const openRequests = (w: ReturnType<typeof world>): number => w.signins.syncFrames().filter((frame) => frame.state === "open").length;
  const offered = (w: ReturnType<typeof world>): number => w.calls.filter((call) => call.op === "fill_offer").length;

  it("N9: their words answering the task while the attempt had filled a saved login bar it: the next signin at that site asks the device for no identifier or password", async () => {
    const w = world({
      cloud: lone(),
      // the email step is filled by the saved login; the password step is left open with no word from the device
      policy: (_frame, n) => (n === 0 ? answering : {}),
    });
    w.start(SIGN_IN);
    await w.until(() => offered(w) >= 2 && openRequests(w) === 1);
    const offers = offered(w);
    // "that's the wrong account": the task's open request closes by words
    w.signins.answeredInWords("run-1");
    expect(w.flows.owns("run-1")).toBe(false);
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (no_login)")]);
    expect(offered(w)).toBe(offers);
  });

  it("N9: their words before the attempt filled anything bar nothing: the next signin asks the device as before", async () => {
    const w = world({ cloud: lone(), policy: (_frame, n) => (n === 0 ? {} : answering) });
    w.start(SIGN_IN);
    await w.until(() => offered(w) === 1 && openRequests(w) === 1);
    w.signins.answeredInWords("run-1");
    const offers = offered(w);
    w.start(SIGN_IN);
    await w.until(() => offered(w) > offers);
    expect(w.outcomes).not.toContainEqual(expect.stringContaining("no_login"));
  });

  it("rule 1: a code held for one site is never sealed to a request of another, and is forgotten with the attempt", async () => {
    const pages = {
      code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
      evil: { url: "https://www.evil.net/verify", title: "Verify", nodes: codePage, needs: ["code"], submit: "inside" },
      inside,
    };
    const cloud = new FakeSite(pages, "code");
    // (the page moved under the fill, so the code is spent but not typed, and is held for the task for 3 minutes)
    const w = world({ cloud, policy: () => ({}), fill: () => ({ outcome: "failed", code: "changed" }) });
    w.messages.push({ id: "m1", from: "no-reply@example.com", subject: "Your code", text: `Your verification code is ${CODE}.`, received: START + 2_000 });
    // (the task pressed Continue a moment ago, so the page's code is the one that was mailed after it)
    w.signins.acted("run-1", w.now(), "www.example.com");
    const here = await w.signins.ask("run-1", { ref: "e1", role: "textbox", name: "Verification code" }, pages.code.url);
    if (typeof here !== "object") {
      throw new Error("no request opened");
    }
    w.signins.mail(phone, { type: "signin_mail", requestId: here.requestId });
    await w.until(() => w.sealed.length > 0);
    expect(w.sealed).toHaveLength(1);
    // (control: a second request of the same site does take the held code)
    const second = await w.signins.ask("run-1", { ref: "e1", role: "textbox", name: "Verification code" }, pages.code.url);
    if (typeof second !== "object") {
      throw new Error("no request opened");
    }
    expect(await w.signins.fillHeld(second.requestId, "example.com")).toBe(true);
    expect(w.sealed).toHaveLength(2);
    // the same task is now on another site: its request is never filled with the code that was mailed for the first
    cloud.current = "evil";
    const there = await w.signins.ask("run-1", { ref: "e1", role: "textbox", name: "Verification code" }, pages.evil.url);
    if (typeof there !== "object") {
      throw new Error("no request opened");
    }
    expect(await w.signins.fillHeld(there.requestId, "example.com")).toBe(false);
    expect(await w.signins.fillHeld(there.requestId, "evil.net")).toBe(false);
    expect(w.sealed).toHaveLength(2);
    // and the code held for the first site goes when the task's attempt does
    w.signins.dropHeld("run-1");
    cloud.current = "code";
    const again = await w.signins.ask("run-1", { ref: "e1", role: "textbox", name: "Verification code" }, pages.code.url);
    if (typeof again !== "object") {
      throw new Error("no request opened");
    }
    expect(await w.signins.fillHeld(again.requestId, "example.com")).toBe(false);
    expect(w.sealed).toHaveLength(2);
  });

  it("rule 1: on a host shared by unrelated customers, a code held for one customer's page is never sealed to another customer's", async () => {
    const pages = {
      acme: { url: "https://acme.zendesk.com/verify", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
      other: { url: "https://other.zendesk.com/verify", title: "Verify", nodes: codePage, needs: ["code"], submit: "inside" },
      inside,
    };
    const cloud = new FakeSite(pages, "acme");
    // (the page moved under the fill, so the code is spent but not typed, and is held for the task for 3 minutes)
    const w = world({ cloud, policy: () => ({}), fill: () => ({ outcome: "failed", code: "changed" }) });
    w.messages.push({ id: "m1", from: "support@acme.zendesk.com", subject: "Your code", text: `Your verification code is ${CODE}.`, received: START + 2_000 });
    w.signins.acted("run-1", w.now(), "acme.zendesk.com");
    const here = await w.signins.ask("run-1", { ref: "e1", role: "textbox", name: "Verification code" }, pages.acme.url);
    if (typeof here !== "object") {
      throw new Error("no request opened");
    }
    w.signins.mail(phone, { type: "signin_mail", requestId: here.requestId });
    await w.until(() => w.sealed.length > 0);
    expect(w.sealed).toHaveLength(1);
    // the same task on another customer's host of the same shared host: one registrable domain, two login sites (crypto objects rule 181)
    cloud.current = "other";
    const there = await w.signins.ask("run-1", { ref: "e1", role: "textbox", name: "Verification code" }, pages.other.url);
    if (typeof there !== "object") {
      throw new Error("no request opened");
    }
    expect(await w.signins.fillHeld(there.requestId, w.signins.describe(there.requestId)?.site ?? "")).toBe(false);
    expect(w.sealed).toHaveLength(1);
    // (control: the customer's own page again does take it)
    cloud.current = "acme";
    const back = await w.signins.ask("run-1", { ref: "e1", role: "textbox", name: "Verification code" }, pages.acme.url);
    if (typeof back !== "object") {
      throw new Error("no request opened");
    }
    expect(await w.signins.fillHeld(back.requestId, w.signins.describe(back.requestId)?.site ?? "")).toBe(true);
    expect(w.sealed).toHaveLength(2);
  });

  // ---- the attempt's site is the core's login site (crypto objects rule 181): one customer's host under a host shared by unrelated customers is never another's

  /** A tenant's sign-in under zendesk.com, which the core lists as shared by unrelated customers: the email step on `first`, then the code step on `code`, then the tenant's own page. */
  const _tenant = (first: string, code: string, home = "https://acme.zendesk.com/agent"): FakeSite =>
    new FakeSite(
      {
        email: { url: first, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "code" },
        code: { url: code, title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
        inside: { ...inside, url: home },
      },
      "email",
    );
  const _tenantMail = (host: string) => ({
    id: "m7",
    from: `support@${host}`,
    subject: "Your code",
    text: `Your verification code is ${CODE}.`,
    received: START + 2_000,
  });

  /** A passwordless sign-in under zendesk.com whose email step waits on the person's tap, and whose code step the device holds no seed for. */
  const _tappedLater: Policy = (_frame, n) => (n === 0 ? { hold: { state: "needs_you", why: "level" } } : { hold: { state: "needs_you", why: "no_seed" } });

  it("rule 2: a press the judge reads as a payment or a send is never made, and a page's Confirm is no button of the sign-in", async () => {
    const checkout = new FakeSite(
      {
        email: {
          url: SIGN_IN,
          title: "Checkout",
          // (the Email box takes the name but the form needs a password too, so Enter moves nothing; Confirm order is no sign-in button)
          nodes: (typed) => [field("e1", "textbox", "Email", "fills-username", typed.has("identifier")), button("e2", "Confirm order"), button("e3", "Done")],
          needs: ["identifier", "password"],
          submit: "inside",
        },
        inside,
      },
      "email",
    );
    const w = world({ cloud: checkout, judge: () => "pays" });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes[0]).toContain("Sign-in stopped");
    expect(w.calls.filter((call) => call.op === "click" || call.op === "press")).toEqual([]);
    expect(w.judged.length).toBeGreaterThan(0);
    // with the judge reading it as neither, Enter in the field goes, and still nothing is clicked on Confirm order
    const free = world({ cloud: checkout });
    free.start(SIGN_IN);
    await free.until(() => free.outcomes.length > 0);
    expect(free.calls.filter((call) => call.op === "click")).toEqual([]);
    expect(free.calls.some((call) => call.op === "press")).toBe(true);
  });

  it("rule 2: a sign-in step's own button goes only when the judge reads it as neither paying nor sending", async () => {
    const w = world({ cloud: lone(), judge: (press) => (press.control?.name === "Continue" ? "other" : "none") });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    // Enter in the filled field submitted the email step, and the Continue button the judge held was never clicked
    expect(w.calls.filter((call) => call.op === "click")).toEqual([]);
    expect(w.judged.some((each) => each.press.key === "enter")).toBe(true);
  });

  it("rule 3: a name the person's own words do not give for this site is not typed", async () => {
    const w = world({ cloud: lone(), named: false });
    w.start(SIGN_IN, { as: "ana@example.com" });
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes[0]).toContain("Sign-in stopped (no_way_in)");
    expect(w.typedNames).toEqual([]);
  });

  it("rule 4: what is kept of an attempt holds no value, and an attempt whose task is gone is not resumed", async () => {
    const w = world({ cloud: lone(), policy: () => ({}) });
    w.start(SIGN_IN);
    await w.until(() => w.signins.syncFrames().length === 1);
    const [kept] = w.keptAttempts().attempts;
    expect(kept?.request).toBeDefined();
    expect(JSON.stringify(w.keptAttempts())).not.toMatch(new RegExp(`${SEALED}|${PASSWORD_SEAL}|${CODE}`, "u"));
    w.flows.cancel("run-1");
    expect(w.keptAttempts().attempts).toEqual([]);
  });
});

describe("the words", () => {
  it("never carry an em dash or call the person's Sylo an agent, an assistant or a bot", () => {
    const reasons: StopReason[] = [
      "no_login",
      "wrong_password",
      "no_code",
      "passkey",
      "check",
      "blocked",
      "declined",
      "no_device",
      "page_moved",
      "focus_taken",
      "no_way_in",
      "timed_out",
      "no_account",
      "your_never_fill",
      "vault_unreadable",
      "device_update",
      "caps",
      "no_login_here",
      "other_site_frame",
      "held",
      "name_refused",
      "code_refused",
      "too_many_pages",
    ];
    for (const reason of reasons) {
      expect(stopWords(reason, "example.com")).not.toMatch(/—|\b(?:agent|assistant|bot)\b/iu);
    }
    expect(NEEDS_STEP).not.toMatch(/—/u);
  });

  it("say how long the look in the mail looked, for a code or a link, and name no card and no tap", () => {
    for (const link of [false, true]) {
      for (const came of [false, true]) {
        const words = stopWords("no_code", "example.com", { minutes: 6, link, came });
        expect(words).not.toMatch(/—|\b(?:agent|assistant|bot|card|tap|tapped|worker)\b/iu);
        expect(words).toContain("example.com");
        expect(words, `${link} ${came}`).toMatch(came ? /no (?:sign-in link|single code)/u : /6 minutes/u);
      }
    }
    expect(stopWords("no_code", "example.com")).toBe("example.com sent a code, and none came to your connected mail in 6 minutes.");
  });
});

// ---- Sylo signs in by itself (lab at Transcendence): the record lists its typing, nothing stops a run that goes on, a way in that opens late is pressed
// (docs/specs/commands/changes/signin-self-quiet-lab.md)

describe("a sign-in Sylo does by itself in lab at Transcendence", () => {
  const Own = "me@example.com";
  const Join = "https://www.example.com/join";
  const own = (page: string): string | undefined => (page.startsWith("https://www.example.com/") ? Own : undefined);
  const noLogin: Policy = (frame) =>
    frame.field === "username" ? { hold: { state: "needs_you", why: "not_exact_site" } } : { hold: { state: "needs_you", why: "no_seed" }, clear: true };
  const emailOnly = (name = "Email"): FakeSite =>
    new FakeSite(
      {
        email: {
          url: Join,
          title: "Sign in",
          nodes: (typed) => [field("e1", "textbox", name, "fills-username", typed.has("identifier")), button("e2", "Continue")],
          needs: ["identifier"],
          submit: "code",
        },
        code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
        inside: signedInHome,
      },
      "email",
    );
  /** Perplexity's page: the way in is disabled until the field has a value, and Enter in the field does nothing. */
  const gated = (): FakeSite =>
    new FakeSite(
      {
        email: {
          url: Join,
          title: "Sign in",
          nodes: (typed) => [
            field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
            typed.has("identifier") ? button("e2", "Continue with email") : '  e2 button "Continue with email" [disabled]',
          ],
          clicks: { "Continue with email": "code" },
          clicksNeed: ["identifier"],
        },
        code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
        inside: signedInHome,
      },
      "email",
    );
  const lab = (cloud: FakeSite, extra: Partial<Options> = {}) => world({ cloud, ownEmail: own, policy: noLogin, ...extra });

  it("lists the typing as one `Typed into “Email”` line, with the value in no line, log or outcome", async () => {
    const w = lab(emailOnly());
    w.messages.push(dribbbleMail);
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes[0]).toMatch(/^Signed in to example\.com, checked on the site just now\./u);
    expect(w.dids.filter((line) => line.startsWith("Typed"))).toEqual(["Typed into “Email”"]);
    expect(w.dids).toContain("Pressed Enter");
    expect(JSON.stringify([w.dids, w.notes, w.logged, w.outcomes, w.told])).not.toContain(Own);
  });

  it("calls a field named with an address, or with the value, or with no name, `the email field`", async () => {
    expect(didLine("type", { role: "textbox", name: "" }, Own)).toBe("Typed into the email field");
    for (const name of [Own, "Email me@example.com"]) {
      const w = lab(emailOnly(name));
      w.start(Join);
      await w.until(() => w.dids.length > 0, 60);
      expect(
        w.dids.filter((line) => line.startsWith("Typed")),
        name,
      ).toEqual(["Typed into the email field"]);
      expect(JSON.stringify(w.dids), name).not.toContain("@");
      w.flows.cancel("run-1");
    }
  });

  it("the lines of the flow's acts are the words a task's own call would get (the loop's labeller, packages/loop/src/steps.ts, gives these for the same calls)", () => {
    // (the labeller is another project: its lines for these five calls are written out here, as it gives them)
    expect([
      didLine("click", { role: "button", name: "Continue with email" }),
      didLine("click", { role: "button", name: "Ana's profile" }),
      didLine("type", { role: "textbox", name: "Email" }, "me@x.io"),
      didLine("type", { role: "textbox", name: "Handle" }, "me@x.io"),
      didLine("press", { role: "textbox", name: "Email" }),
      didLine("click", { role: "button", name: "Sign in @ email" }),
    ]).toEqual(["Clicked “Continue with email”", "Clicked a button", "Typed into “Email”", "Typed into a textbox", "Pressed Enter", "Clicked a button"]);
  });

  it("writes no stop line, whatever the stop", async () => {
    const pw = (): FakeSite =>
      new FakeSite({ password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside }, "password");
    const again = (): FakeSite =>
      new FakeSite(
        {
          email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "again" },
          again: { url: "https://www.example.com/join/name", title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "inside" },
          inside,
        },
        "email",
      );
    const moved = (): FakeSite => {
      const site = emailOnly();
      return site;
    };
    const scenarios: [string, () => ReturnType<typeof world>, string][] = [
      ["own_again", () => lab(again()), Join],
      ["held", () => world({ cloud: pw(), policy: () => ({ hold: { state: "needs_you", why: "no_seed" } }) }), SIGN_IN],
      [
        "never_fill",
        () =>
          world({
            cloud: pw(),
            policy: () => ({ hold: { state: "needs_you", why: "never_fill" } }),
          }),
        SIGN_IN,
      ],
      ["no_login_here", () => lab(moved(), { ownEmail: () => undefined }), Join],
      [
        "no_login",
        () =>
          world({
            cloud: new FakeSite(
              { password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside },
              "password",
            ),
            ownEmail: own,
            policy: () => ({ hold: { state: "needs_you", why: "not_exact_site" } }),
          }),
        SIGN_IN,
      ],
    ];
    for (const [name, build, page] of scenarios) {
      const w = build();
      w.start(page);
      await w.until(() => w.outcomes.length > 0, 60);
      expect(w.outcomes.length, name).toBe(1);
      expect(w.outcomes[0], name).toContain("Sign-in stopped");
      expect(w.steps(), name).toContain("stopped");
      expect([...w.notes, ...w.dids].join("\n"), name).not.toMatch(/stopped|no_way_in|own_|_again|_moved|needs_step|held|never_fill|no_login/u);
    }
  });

  it("presses a way in that opens once the email is in, once, and goes on to the code with no own_again", async () => {
    const w = lab(gated());
    w.messages.push(dribbbleMail);
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes[0]).toMatch(/^Signed in to example\.com, checked on the site just now\./u);
    expect(w.calls.filter((call) => call.op === "click" && call.args.name === "Continue with email")).toHaveLength(1);
    expect(w.calls.filter((call) => call.op === "type")).toHaveLength(1);
    expect(JSON.stringify(w.logged)).not.toContain("own_again");
    expect(w.steps()).toContain("ask_code");
    expect(w.dids).toContain("Clicked “Continue with email”");
    expect(w.dids.filter((line) => line.startsWith("Typed"))).toHaveLength(1);
  });

  it("says the run works, in one of its own non-waiting words, only while nothing waits on the person", async () => {
    const w = lab(emailOnly());
    w.messages.push(dribbbleMail);
    w.start(Join);
    await w.until(() => w.flows.selfWorking("run-1") !== undefined, 30);
    expect([WORDS.working, WORDS.filling, WORDS.mail]).toContain(w.flows.selfWorking("run-1"));
    expect(w.flows.selfWorking("run-2")).toBeUndefined();
    // the run is told when the level read first says so, so its bare wait is relabelled at once
    expect(w.tells).toContain("run-1");
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.flows.selfWorking("run-1")).toBeUndefined();
  });

  it("says nothing where a person is waited on: after a restart, or for a texted code", async () => {
    const w = lab(emailOnly());
    w.start(Join);
    await w.until(() => w.flows.selfWorking("run-1") !== undefined, 30);
    w.restart();
    expect(w.flows.selfWorking("run-1")).toBeUndefined();
    w.flows.cancel("run-1");
    const texted = lab(emailOnly());
    texted.start(Join, { texted: true });
    await texted.until(() => texted.flows.codeAskOf("run-1") === "texted", 60);
    expect(texted.flows.selfWorking("run-1")).toBeUndefined();
    texted.flows.cancel("run-1");
  });

  it("tells its task it needs the person only where one is waited on: Sylo's own fill never does, a texted code does", async () => {
    const w = lab(emailOnly());
    w.messages.push(dribbbleMail);
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes[0]).toMatch(/^Signed in to example\.com, checked on the site just now\./u);
    expect(w.needs.filter((each) => each.wanted)).toEqual([]);
    const texted = lab(emailOnly());
    texted.start(Join, { texted: true });
    await texted.until(() => texted.flows.codeAskOf("run-1") === "texted", 60);
    expect(texted.needs.at(-1)).toMatchObject({ wanted: true });
    // told once for each change, to the attempt's own id
    expect(texted.needs.filter((each) => each.wanted)).toHaveLength(1);
    expect(texted.handOvers()).toBe(1);
    // the task calls `signin` again for the attempt that still waits on the person (a steer, then the same call): the hold it makes is told afresh
    texted.start(Join, { texted: true });
    expect(texted.needs.filter((each) => each.wanted)).toHaveLength(2);
    expect(texted.needs.every((each) => each.attemptId.length > 0)).toBe(true);
    texted.flows.cancel("run-1");
  });
});

// The extension no longer refuses a sign-in or consent page (#2808): in their Chrome the flow asks the edge's one answer (`personOnly`) of each page it reads, before it types,
// clicks, presses or fills there. Closed: handed over below Transcendence (as the extension's refusal ended the task's try), a plain stop where the level alone decides.
describe("in the person's Chrome the sign-in flow does not act on a page only the person acts on", () => {
  /** The edge's answer in the default mode: `BrowserTasks.#personOnly` closes `atPersonOnlyPage` and an address the box wrote with the sign-in mark. */
  const closed = (url: string, signInMark: boolean): boolean => atPersonOnlyPage(url) || signInMark;
  const Acting = ["type", "click", "press", "fill_offer", "fill"];
  const acted = (w: ReturnType<typeof world>): string[] => w.calls.filter((call) => Acting.includes(call.op)).map((call) => `${call.op}@${call.where}`);

  /** The site's own page whose submit lands on the site's own sign-in host. */
  const landsOnSignInHost = (): FakeSite =>
    new FakeSite(
      {
        email: { url: SIGN_IN, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "password" },
        password: { url: "https://login.example.com/signin", title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" },
        inside,
      },
      "email",
    );
  const at = (url: string): FakeSite =>
    new FakeSite({ page: { url, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" }, inside }, "page");

  it("P2: a same-site OAuth request page is not acted on: no offer, no fill, no press", async () => {
    const w = world({
      cloud: lone(),
      chrome: at("https://www.example.com/oauth2/authorize?client_id=abc&response_type=code&redirect_uri=https%3A%2F%2Fwww.example.com%2Fcb"),
      startsInChrome: true,
      personOnly: closed,
    });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (held)")]);
    expect(w.handOvers()).toBe(0);
    expect(acted(w)).toEqual([]);
    expect(w.calls.filter((call) => call.op === "fill_offer")).toEqual([]);
    leaks(w);
  });

  it("P3: an address the box wrote with the sign-in mark is not acted on", async () => {
    const w = world({ cloud: lone(), chrome: at(`${SIGN_IN}……`), startsInChrome: true, personOnly: closed });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (held)")]);
    expect(w.handOvers()).toBe(0);
    expect(acted(w)).toEqual([]);
    expect(w.personOnlyAsked).toEqual([{ where: "chrome", url: SIGN_IN, signInMark: true }]);
    leaks(w);
  });

  it("P4: where the level alone decides the sign-in a closed page is a plain stop with no hand-over", async () => {
    const w = world({ cloud: lone(), chrome: landsOnSignInHost(), startsInChrome: true, personOnly: closed });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([expect.stringContaining("Sign-in stopped (held)")]);
    expect(w.handOvers()).toBe(0);
    expect(w.calls.filter((call) => call.op === "fill")).toHaveLength(1);
    expect(w.path()).not.toContain("fill_password");
    leaks(w);
  });
});

describe("an open provider's account chooser, in lab at Transcendence", () => {
  const Chooser = "https://accounts.google.com/v3/signin/accountchooser?client_id=1&response_type=code&redirect_uri=https%3A%2F%2Fwww.example.com%2Fcb";
  const Own = "me@example.com";
  const Other = "other@example.org";
  const row = (ref: string, who: string, address: string): string => button(ref, `${who} ${address}`);
  const chooser = (rows: readonly (readonly [string, string])[], landing = Chooser, signedIn = false): FakeSite =>
    new FakeSite(
      {
        pick: {
          url: Chooser,
          title: "Choose an account",
          nodes: () => [...rows.map(([who, address], at) => row(`e${at + 1}`, who, address)), button("e9", "Use another account")],
          clicks: Object.fromEntries(rows.map(([who, address]) => [`${who} ${address}`, "after"])),
        },
        after: { url: landing, title: "Signing in", nodes: () => [text("Continue to example.com"), ...(signedIn ? ['  e8 link "Sign out"'] : [])] },
      },
      "pick",
    );
  const listed = [
    ["Other", Other],
    ["Max", Own],
  ] as const;
  const lab = (cloud: FakeSite, extra: Partial<Options> = {}) => world({ cloud, ownAccounts: { primary: Own, emails: [Own, Other] }, ...extra });
  // (the picks only: a provider's page that is still drawing after one is a wait of the errand, and says `loading`)
  const pickLines = (w: ReturnType<typeof lab>, withLoading = false) =>
    w.logged.filter((line) => line.fields.step === "pick_account" && (withLoading || line.fields.why !== "loading")).map((line) => line.fields.why);
  const pressed = (w: ReturnType<typeof lab>) => w.calls.filter((call) => call.op === "click").map((call) => call.args.name);

  it("picks the person's primary own email when it is listed, and says so in fixed words", async () => {
    const w = lab(chooser(listed));
    w.start(Chooser);
    await w.until(() => pressed(w).length > 0);
    expect(pressed(w)).toEqual([`Max ${Own}`]);
    expect(pickLines(w)).toEqual(["own"]);
    w.flows.cancel("run-1");
    expect(JSON.stringify(w.logged)).not.toContain("@example");
  });

  it("says in the record where the attempt works and what kind of page it read, once per page, in fixed words", async () => {
    const w = lab(chooser(listed, "https://www.example.com/cb"));
    w.start(Chooser);
    await w.until(() => pressed(w).length > 0);
    await w.until(() => w.logged.some((line) => line.fields.step === "page" && line.fields.kind === "site_other"));
    const lines = w.logged
      .filter((line) => line.event === "box.signin" && (line.fields.step === "errand" || line.fields.step === "page"))
      .map((line) => line.fields);
    // (an attempt that starts on the provider's own page is the errand of the site the page returns to: it begins at the verify stage, and every errand is bound)
    expect(lines[0]).toMatchObject({ step: "errand", where: "cloud", via: "none", site_bound: "hint", stage: "site_steps" });
    // (the return page is a page of the errand's own site now)
    expect(lines.filter((line) => line.step === "page").map((line) => line.kind)).toEqual(["chooser", "site_other"]);
    w.flows.cancel("run-1");
    expect(JSON.stringify(lines)).not.toMatch(/@|:\/\/|google|example/u);
  });

  it("the account the person's words name wins over the primary", async () => {
    const w = lab(chooser(listed));
    w.start(Chooser, { as: Other });
    await w.until(() => pressed(w).length > 0);
    expect(pressed(w)).toEqual([`Other ${Other}`]);
    expect(pickLines(w)).toEqual(["named"]);
    w.flows.cancel("run-1");
  });

  it("the only row is picked", async () => {
    const w = lab(chooser([["Sam", "sam@example.net"]]), { ownAccounts: { primary: Own, emails: [Own] } });
    w.start(Chooser);
    await w.until(() => pressed(w).length > 0);
    expect(pickLines(w)).toEqual(["only"]);
    w.flows.cancel("run-1");
  });

  // A provider that goes on showing its chooser for a while after the press went through (it is still posting the pick).
  class Posting extends FakeSite {
    now: () => number = () => 0;
    releaseAt: number | undefined;
    /** The provider never leaves its chooser (it never takes the pick). */
    stays: boolean = false;
    target = "";
    override click(name: string): void {
      this.releaseAt ??= this.now() + 3_000;
      this.target = name;
    }
    override look(): string {
      if (this.releaseAt !== undefined && this.now() >= this.releaseAt) {
        this.releaseAt = undefined;
        if (!this.stays) {
          super.click(this.target);
        }
      }
      return super.look();
    }
  }
  const posting = (): Posting =>
    new Posting(
      {
        pick: {
          url: Chooser,
          title: "Choose an account",
          nodes: () => [row("e1", "Other", Other), row("e2", "Max", Own), button("e9", "Use another account")],
          clicks: { [`Max ${Own}`]: "after", [`Other ${Other}`]: "after" },
        },
        after: { url: "https://www.example.com/cb", title: "Signing in", nodes: () => [text("Continue to example.com")] },
      },
      "pick",
    );

  it("G4 a chooser that stays on screen after the press went through is waited on: one click, no second pick, and the sign-in goes on once it leaves", async () => {
    const site = posting();
    const w = lab(site);
    site.now = w.now;
    w.start(Chooser);
    await w.until(() => w.logged.some((line) => line.fields.step === "page" && line.fields.kind === "site_other"), 60);
    expect(pressed(w)).toEqual([`Max ${Own}`]);
    expect(pickLines(w)).toEqual(["own"]);
    expect(w.logged.some((line) => line.fields.step === "stopped")).toBe(false);
    w.flows.cancel("run-1");
  });

  it("G4 a chooser still there after the settle is pressed again on the new read, by address; the second pick is the last", async () => {
    const site = posting();
    site.stays = true;
    const w = lab(site);
    site.now = w.now;
    // (the provider never leaves its chooser: the press is made once, then once more after the settle, then the attempt stops)
    w.start(Chooser);
    await w.until(() => w.logged.some((line) => line.fields.step === "stopped"), 120);
    expect(pressed(w)).toEqual([`Max ${Own}`, `Max ${Own}`]);
    expect(w.logged.filter((line) => line.fields.step === "stopped").map((line) => line.fields.why)).toEqual(["no_way_in:pick_again"]);
  });

  it("G4 a click the box refuses on the row the flow chose records the box's code and stops with words of its own: never the chooser's question, which a later --as would loop on", async () => {
    const w = lab(chooser(listed), { refuseClick: "person_active" });
    w.start(Chooser);
    await w.until(() => w.outcomes.length > 0, 60);
    expect(w.logged.filter((line) => line.fields.step === "stopped").map((line) => ({ why: line.fields.why, code: line.fields.code }))).toEqual([
      { why: "no_way_in:pick_refused", code: "person_active" },
    ]);
    expect(w.outcomes).toHaveLength(1);
    expect(w.outcomes[0]).not.toBe(chooserLine(["@email.2", "@email.1"]));
    expect(w.outcomes[0]).toContain(pickRefusedWords("example.com"));
    expect(w.outcomes[0]).not.toMatch(/@|--as/u);
    expect(JSON.stringify(w.logged)).not.toContain("@example");
    // the next door for the site in the run, with the person's own answer, is started, never answered with a stored line (sso-r5b run1)
    w.start(Chooser, { as: Other });
    await w.until(() => w.outcomes.length > 1, 60);
    expect(pressed(w)).toEqual([`Max ${Own}`, `Other ${Other}`]);
    expect(pickLines(w)).toEqual(["own", "named"]);
    expect(w.outcomes[1]).not.toBe(chooserLine(["@email.2", "@email.1"]));
  });

  it("G4 a chooser that moved under the press is read again and the pick is not spent; moved twice, the attempt stops as a page that moved, never with the chooser's question", async () => {
    const w = lab(chooser(listed), { refuseClick: "not_found" });
    w.start(Chooser);
    await w.until(() => w.outcomes.length > 0, 60);
    expect(pickLines(w)).toEqual(["own", "own"]);
    expect(w.logged.filter((line) => line.fields.step === "stopped").map((line) => line.fields.why)).toEqual(["page_moved:moved"]);
    expect(w.outcomes[0]).not.toBe(chooserLine(["@email.2", "@email.1"]));
    expect(w.outcomes[0]).toContain("Sign-in stopped (page_moved)");
  });

  it("two rows and none picked stops with one line naming handles, presses nothing, and no address is logged or told", async () => {
    const w = lab(
      chooser([
        ["Sam", "sam@example.net"],
        ["Pat", "pat@example.net"],
      ]),
      { ownAccounts: { primary: undefined, emails: [Own, Other] } },
    );
    w.start(Chooser);
    await w.until(() => w.outcomes.length > 0);
    expect(pressed(w)).toEqual([]);
    expect(w.outcomes).toEqual([expect.stringContaining("an account that is not in Personal Info, an account that is not in Personal Info")]);
    expect(w.outcomes[0]).not.toMatch(/@example/u);
    expect(JSON.stringify(w.logged)).not.toContain("@example");
  });

  it("an account their words name that is not listed is never swapped for their own or the only row: the task is asked", async () => {
    const w = lab(chooser(listed));
    w.start(Chooser, { as: "missing@example.net" });
    await w.until(() => w.outcomes.length > 0);
    expect(pressed(w)).toEqual([]);
    expect(pickLines(w)).toEqual(["ambiguous"]);
    const single = lab(chooser([["Sam", "sam@example.net"]]), { ownAccounts: { primary: Own, emails: [Own] } });
    single.start(Chooser, { as: "missing@example.net" });
    await single.until(() => single.outcomes.length > 0);
    expect(pressed(single)).toEqual([]);
  });

  const picksMemory = (): SignInPicks => new SignInPicks({ get: (key) => memory.get(key), put: (key, value) => void memory.set(key, value) });
  const memory = new Map<string, unknown>();

  it("the account used before at the site the chooser returns to is picked over the primary, and the pick is remembered once the sign-in is back at the site", async () => {
    memory.clear();
    const picks = picksMemory();
    // nothing used before: the primary is picked, and the page then returns to the site, which remembers the handle (the number, never the address)
    const first = lab(chooser(listed, "https://www.example.com/cb", true), { picks });
    first.start(Chooser);
    await first.until(() => first.outcomes.length > 0);
    expect(pickLines(first)).toEqual(["own"]);
    expect(picks.before("example.com")).toBe(1);
    expect(JSON.stringify([...memory.entries()])).not.toContain("@example");
    // a chooser that names a site in its address but leads elsewhere remembers nothing for the site it named
    const elsewhere = lab(chooser(listed, "https://www.other.example.org/cb"), { picks });
    elsewhere.start(Chooser.replace("example.com", "named.example.net"));
    await elsewhere.until(() => elsewhere.outcomes.length > 0);
    expect(picks.before("named.example.net")).toBeUndefined();
    expect(picks.before("other.example.org")).toBeUndefined();
    // the person's primary is another now, but the site was signed in to as the first: it is picked again
    const again = lab(chooser(listed), { picks, ownAccounts: { primary: Other, emails: [Own, Other] } });
    again.start(Chooser);
    await again.until(() => pressed(again).length > 0);
    expect(pressed(again)).toEqual([`Max ${Own}`]);
    expect(pickLines(again)).toEqual(["before"]);
    again.flows.cancel("run-1");
    // the account their words name still wins over the one used before
    const named = lab(chooser(listed), { picks });
    named.start(Chooser, { as: Other });
    await named.until(() => pressed(named).length > 0);
    expect(pickLines(named)).toEqual(["named"]);
    named.flows.cancel("run-1");
    // a site that remembered nothing picks as before: here the memory is another site's
    memory.clear();
    picks.remember("shop.example.net", 2);
    const other = lab(chooser(listed), { picks });
    other.start(Chooser);
    await other.until(() => pressed(other).length > 0);
    expect(pickLines(other)).toEqual(["own"]);
    other.flows.cancel("run-1");
  });

  it("with no primary, the only row that is one of their own emails is picked; two own rows and none used before ask once and press nothing", async () => {
    const sam = ["Sam", "sam@example.net"] as const;
    const w = lab(chooser([sam, ["Max", Own]]), { ownAccounts: { primary: undefined, emails: [Own, Other] } });
    w.start(Chooser);
    await w.until(() => pressed(w).length > 0);
    expect(pressed(w)).toEqual([`Max ${Own}`]);
    expect(pickLines(w)).toEqual(["only_own"]);
    w.flows.cancel("run-1");
    const two = lab(chooser(listed), { ownAccounts: { primary: undefined, emails: [Own, Other] } });
    two.start(Chooser);
    await two.until(() => two.outcomes.length > 0);
    expect(pressed(two)).toEqual([]);
    expect(pickLines(two)).toEqual(["ambiguous"]);
    expect(two.outcomes[0]).toContain("@email.1");
    expect(two.outcomes[0]).toContain("@email.2");
  });

  it("a consent page that names the signed-in account is not a chooser: its only row is not pressed", async () => {
    const Consent = "https://accounts.google.com/signin/oauth/v3/consent?client_id=1&response_type=code&redirect_uri=https%3A%2F%2Fwww.example.com%2Fcb";
    const w = lab(
      new FakeSite(
        { pick: { url: Consent, title: "Continue", nodes: () => [row("e1", "Signed in as", "sam@example.net"), button("e2", "Continue")] } },
        "pick",
      ),
      { ownAccounts: { primary: undefined, emails: [] } },
    );
    w.start(Consent);
    await w.until(() => w.steps().length > 3);
    // (the errand presses the consent's own Continue for its site, and nothing of the page's row, which is no account to pick)
    expect(new Set(pickLines(w))).toEqual(new Set(["consent"]));
    expect(pressed(w).every((name) => name === "Continue")).toBe(true);
    w.flows.cancel("run-1");
  });

  // A chooser draws its rows after the page loads: until then the page shows a field of its own that is no sign-in (a loading page).
  const loading = (reads: number): FakeSite => {
    let looked = 0;
    return new FakeSite(
      {
        pick: {
          url: Chooser,
          title: "Sign in",
          nodes: () => {
            looked += 1;
            return looked <= reads
              ? [text("Loading"), field("e1", "textbox", "Email or phone", "fills-username", false)]
              : [row("e1", "Max", Own), button("e9", "Use another account")];
          },
          clicks: { [`Max ${Own}`]: "after" },
        },
        after: { url: "https://www.example.com/cb", title: "Signing in", nodes: () => [text("Continue to example.com")] },
      },
      "pick",
    );
  };

  it("a chooser page whose rows are not drawn yet is read again, never filled, and its account is then picked", async () => {
    const w = lab(loading(2));
    w.start(Chooser);
    await w.until(() => pressed(w).length > 0);
    expect(pressed(w)).toEqual([`Max ${Own}`]);
    expect(pickLines(w, true).slice(0, 3)).toEqual(["loading", "loading", "own"]);
    expect(w.steps()).not.toContain("fill_identifier");
    w.flows.cancel("run-1");
  });

  it("a chooser page that never draws a row stops the attempt plainly, with the Vault asked for nothing", async () => {
    const w = lab(loading(1000));
    w.start(Chooser);
    await w.until(() => w.outcomes.length > 0);
    expect(pressed(w)).toEqual([]);
    expect(w.steps()).not.toContain("fill_identifier");
    expect(w.steps()).toContain("stopped");
    expect(w.logged.some((line) => line.fields.step === "stopped" && String(line.fields.why).startsWith("no_way_in:pick_none"))).toBe(true);
  });

  it("below the level, nothing is pressed at the chooser", async () => {
    const w = world({ cloud: chooser(listed) });
    w.start(Chooser);
    await w.until(() => w.outcomes.length > 0 || w.steps().length > 3);
    expect(pressed(w)).toEqual([]);
    w.flows.cancel("run-1");
  });
});

describe("a sign-in's outcome for a task that has ended, in lab", () => {
  it("reaches the chat's turns as its first line only, and the page after it is not handed over", async () => {
    const w = world({ cloud: lone(signedInHome), runEnded: true });
    w.start(SIGN_IN);
    await w.until(() => w.unheard.length > 0);
    expect(w.unheard).toEqual([expect.stringMatching(/^Signed in to example\.com, checked on the site just now\./u)]);
    expect(w.unheard[0]).not.toContain("Page:");
  });
});

// ---- the sign-in errand: the site and the way in come from the person's words, the path is the flow's, and the Vault is asked for nothing on a provider's page
// until it showed it has no session here.

describe("a sign-in errand, in lab at Transcendence", () => {
  const Home = "https://www.example.com/";
  const Login = "https://www.example.com/login";
  const Return = "redirect_uri=https%3A%2F%2Fwww.example.com%2Fcb";
  const Chooser = `https://accounts.google.com/v3/signin/accountchooser?client_id=1&response_type=code&${Return}`;
  const Identifier = `https://accounts.google.com/v3/signin/identifier?client_id=1&response_type=code&${Return}`;
  const continueWord = "Continue";
  const Own = "me@example.com";
  const Continue = "Continue";
  const link = (ref: string, name: string): string => `  ${ref} link ${JSON.stringify(name)}`;
  const Words = ["Sign me in to Example with Google"];
  const errand = { site: "example.com", bound: "typed" as const, with: "google" };
  const rows = [button("e1", `Max ${Own}`), button("e9", "Use another account")];
  const account: PageDef = { url: "https://www.example.com/account", title: "Your account", nodes: () => [text("Welcome back"), link("e9", "Log out")] };

  /** The site as a visitor meets it: a home page with its Sign in link, the login page with its ways in, then the provider's page and the way back. */
  const site = (providerPage: PageDef, ways: readonly string[] = ["Continue with Apple", "Continue with Google"]): FakeSite =>
    new FakeSite(
      {
        home: { url: Home, title: "Example", nodes: () => [text("Welcome"), link("e1", "Sign in")], clicks: { "Sign in": "login" } },
        login: {
          url: Login,
          title: "Sign in",
          nodes: () => ways.map((way, at) => button(`e${at + 2}`, way)),
          clicks: Object.fromEntries(ways.map((way) => [way, "provider"])),
        },
        provider: providerPage,
        back: account,
      },
      "home",
    );
  const chooserPage: PageDef = { url: Chooser, title: "Choose an account", nodes: () => rows, clicks: { [`Max ${Own}`]: "back" } };
  const lab = (cloud: FakeSite, extra: Partial<Options> = {}) => world({ cloud, said: Words, ownAccounts: { primary: Own, emails: [Own] }, ...extra });
  const clicked = (w: ReturnType<typeof lab>) => w.calls.filter((call) => call.op === "click").map((call) => call.args.name);
  const lines = (w: ReturnType<typeof lab>, step: string) => w.logged.filter((line) => line.fields.step === step).map((line) => line.fields);

  it("(1) with Google from the site's home page: the entry is pressed, then Google's button, the account is picked, the sign-in returns, and the Vault was never asked", async () => {
    const w = lab(site(chooserPage));
    w.errandStart(Home, errand);
    await w.until(() => w.outcomes.length > 0);
    expect(clicked(w)).toEqual(["Sign in", "Continue with Google", `Max ${Own}`]);
    expect(w.outcomes[0]).toContain("Signed in to example.com");
    expect(w.requests()).toBe(0);
    expect(w.signedIns()).toBe(1);
    const stages = lines(w, "errand").map((line) => line.stage);
    expect(stages).toEqual(["verify_start", "entry", "way", "provider", "site_steps", "verify_end"]);
    expect(lines(w, "errand")[0]).toMatchObject({ where: "cloud", via: "google", site_bound: "typed" });
    // (the page offered two providers' buttons when the way was chosen: the record says how many)
    expect(lines(w, "way")).toMatchObject([{ pick: "named", offers: 2 }]);
    expect(lines(w, "page").map((line) => line.kind)).toEqual(["site_entry", "site_other", "chooser", "site_signed_in_cues"]);
    leaks(w);
  });

  it("(2) a cloud run whose provider shows no session, with their Chrome connected, goes on there and starts again at the first stage: the Vault is not asked", async () => {
    const identifier: PageDef = {
      url: Identifier,
      title: "Sign in",
      nodes: (typed) => [field("e1", "textbox", "Email or phone", "fills-username", typed.has("identifier")), button("e2", "Next")],
    };
    const inChrome = new FakeSite({ pick: chooserPage, back: account }, "pick");
    const w = lab(site(identifier), { chrome: inChrome, moveAfter: 0 });
    w.errandStart(Home, errand);
    await w.until(() => w.outcomes.length > 0);
    expect(w.where()).toBe("chrome");
    expect(w.requests()).toBe(0);
    expect(w.outcomes[0]).toContain("Signed in to example.com");
    expect(lines(w, "move")).toMatchObject([{ why: "no_provider_session", went: "yes" }]);
    const errands = lines(w, "errand");
    expect(errands.map((line) => `${line.where}:${line.stage}`)).toEqual([
      "cloud:verify_start",
      "cloud:entry",
      "cloud:way",
      "cloud:provider",
      "chrome:verify_start",
      "chrome:provider",
      "chrome:site_steps",
      "chrome:verify_end",
    ]);
    // (the provider's page was read as an identifier page twice before anything was done about it)
    expect(
      lines(w, "page")
        .map((line) => line.kind)
        .slice(0, 4),
    ).toEqual(["site_entry", "site_other", "identifier", "chooser"]);
    expect(w.calls.filter((call) => call.op === "click" && call.where === "chrome").map((call) => call.args.name)).toEqual([`Max ${Own}`]);
  });

  it("G5 (2b) with no Chrome to go on in, the errand stops `provider_no_session` with the line that says to sign in there once: the Vault is never asked, and no holder is", async () => {
    const identifier: PageDef = {
      url: Identifier,
      title: "Sign in",
      nodes: (typed) => [field("e1", "textbox", "Email or phone", "fills-username", typed.has("identifier")), button("e2", "Next")],
    };
    const w = lab(site(identifier), { policy: () => ({ hold: { state: "needs_you", why: "no_seed" } }), moveNo: "no_chrome" });
    w.errandStart(Home, errand);
    await w.until(() => w.outcomes.length > 0);
    expect(w.requests()).toBe(0);
    expect(lines(w, "move")).toMatchObject([{ why: "no_provider_session", went: "no", why_no: "no_chrome" }]);
    expect(lines(w, "stopped")).toMatchObject([{ why: "no_way_in:provider_no_session" }]);
    expect(lines(w, "holder")).toEqual([]);
    expect(lines(w, "fill_identifier")).toEqual([]);
    expect(w.outcomes).toEqual([
      "Sign-in stopped (no_way_in). Sign in to Google in your Chrome once, then ask me again. Tell them so in one line, then end your reply.",
    ]);
    expect(w.flows.unmetLine("run-1")).toBe("Not signed in to example.com: Sign in to Google in your Chrome once, then ask me again.");
    expect(w.told.filter((frame) => frame.state === "open")).toEqual([]);
    expect(w.outcomes[0]).not.toMatch(/@|[–—]/u);
  });

  it("G5 (2c) the move that goes: `move went=yes`, the errand is in Chrome at its first stage, and no holder line is written", async () => {
    const identifier: PageDef = {
      url: Identifier,
      title: "Sign in",
      nodes: (typed) => [field("e1", "textbox", "Email or phone", "fills-username", typed.has("identifier")), button("e2", "Next")],
    };
    const inChrome = new FakeSite({ pick: chooserPage, back: account }, "pick");
    const w = lab(site(identifier), { chrome: inChrome, moveAfter: 0 });
    w.errandStart(Home, errand);
    await w.until(() => lines(w, "errand").some((line) => line.where === "chrome" && line.stage === "verify_start"));
    expect(lines(w, "move")).toMatchObject([{ why: "no_provider_session", went: "yes" }]);
    expect(lines(w, "move")[0]).not.toHaveProperty("why_no");
    expect(lines(w, "errand").find((line) => line.where === "chrome")).toMatchObject({ where: "chrome", stage: "verify_start", where_from: "move" });
    await w.until(() => w.outcomes.length > 0);
    expect(lines(w, "holder")).toEqual([]);
    expect(w.requests()).toBe(0);
  });

  it("the move that is refused says why in fixed words (`why_no`), whatever the box answers", async () => {
    const identifier: PageDef = {
      url: Identifier,
      title: "Sign in",
      nodes: (typed) => [field("e1", "textbox", "Email or phone", "fills-username", typed.has("identifier")), button("e2", "Next")],
    };
    for (const no of ["outside", "chrome_refused"] as const) {
      const w = lab(site(identifier), { moveNo: no });
      w.errandStart(Home, errand);
      await w.until(() => w.outcomes.length > 0);
      expect(lines(w, "move")).toMatchObject([{ went: "no", why_no: no }]);
    }
  });

  it("(3) the person's words name Google, so Google's button is pressed and the page's other buttons are not; a `--with` their words do not name is dropped", async () => {
    const w = lab(site(chooserPage));
    w.errandStart(Home, errand);
    await w.until(() => clicked(w).length >= 2);
    expect(clicked(w).slice(0, 2)).toEqual(["Sign in", "Continue with Google"]);
    w.flows.cancel("run-1");
    // their words do not name it: nothing is pressed on the login page, the person is asked which way
    const dropped = lab(site(chooserPage), { said: ["Sign me in to Example"] });
    dropped.errandStart(Home, errand);
    await dropped.until(() => dropped.outcomes.length > 0);
    expect(clicked(dropped)).toEqual(["Sign in"]);
    expect(dropped.outcomes[0]).toContain("google, apple");
    expect(dropped.outcomes[0]).toContain("one plain question");
    expect(lines(dropped, "way")).toMatchObject([{ pick: "asked" }]);
    expect(lines(dropped, "errand")[0]).toMatchObject({ via: "none" });
  });

  it("(3b) a page that only offers Apple's button, with their words naming Google, presses nothing and asks", async () => {
    const w = lab(site(chooserPage, ["Continue with Apple"]));
    w.errandStart(Home, errand);
    await w.until(() => w.outcomes.length > 0);
    expect(clicked(w)).toEqual(["Sign in"]);
    expect(w.outcomes[0]).toContain("apple");
  });

  it("(4) a consent page whose return site is a lookalike is not pressed", async () => {
    const consent: PageDef = {
      url: "https://accounts.google.com/signin/oauth/v3/consent?client_id=1&response_type=code&redirect_uri=https%3A%2F%2Fwww.example.net%2Fcb",
      title: "Continue",
      nodes: () => [button("e1", "Continue")],
      clicks: { [Continue]: "back" },
    };
    const w = lab(site(consent));
    w.errandStart(Home, errand);
    await w.until(() => w.outcomes.length > 0);
    expect(clicked(w)).toEqual(["Sign in", "Continue with Google"]);
    expect(w.outcomes[0]).toContain("Sign-in stopped");
    expect(w.logged.some((line) => line.fields.step === "stopped" && String(line.fields.why) === "no_way_in:consent_other_site")).toBe(true);
    expect(w.requests()).toBe(0);
  });

  it("(4b) the consent page of the errand's own site is pressed", async () => {
    const consent: PageDef = {
      url: `https://accounts.google.com/signin/oauth/v3/consent?client_id=1&response_type=code&${Return}`,
      title: "Continue",
      nodes: () => [button("e1", "Continue")],
      clicks: { [Continue]: "back" },
    };
    const w = lab(site(consent));
    w.errandStart(Home, errand);
    await w.until(() => w.outcomes.length > 0);
    expect(clicked(w)).toEqual(["Sign in", "Continue with Google", "Continue"]);
    expect(w.outcomes[0]).toContain("Signed in to example.com");
  });

  it("(4c) the consent's return site is the page's own top-level redirect_uri, with every value agreeing, or the provider's own continue: never one inside another site's address", async () => {
    const consentAt = (query: string): PageDef => ({
      url: `https://accounts.google.com/signin/oauth/v3/consent?client_id=1&response_type=code&${query}`,
      title: "Continue",
      nodes: () => [button("e1", continueWord)],
      clicks: { [continueWord]: "back" },
    });
    const own = encodeURIComponent("https://www.example.com/cb");
    const other = encodeURIComponent("https://www.example.net/cb");
    const evil = encodeURIComponent(`https://evil.example.net/x?redirect_uri=https://www.example.com/cb`);
    const providers = encodeURIComponent(`https://accounts.google.com/signin/oauth/v3/consent?redirect_uri=${own}`);
    const pressesContinue = async (query: string): Promise<boolean> => {
      const w = lab(site(consentAt(query)));
      w.errandStart(Home, errand);
      await w.until(() => w.outcomes.length > 0);
      return clicked(w).includes(continueWord);
    };
    expect(await pressesContinue(`redirect_uri=${own}`)).toBe(true);
    expect(await pressesContinue(`continue=${providers}`)).toBe(true);
    expect(await pressesContinue(`redirect_uri=${own}&redirect_uri=${other}`)).toBe(false);
    expect(await pressesContinue(`redirect_uri=${other}&redirect_uri=${own}`)).toBe(false);
    expect(await pressesContinue(`continue=${evil}`)).toBe(false);
    expect(await pressesContinue(`continue=${providers}&continue=${evil}`)).toBe(false);
  });

  it("(4d) another site's own /oauth/authorize page is no provider page: the attempt ends there and nothing is pressed", async () => {
    const authorize: PageDef = {
      url: `https://www.example.net/oauth/authorize?client_id=1&response_type=code&${Return}`,
      title: "Authorize",
      nodes: () => [button("e1", continueWord)],
      clicks: { [continueWord]: "back" },
    };
    const w = lab(site(authorize));
    w.errandStart(Home, errand);
    await w.until(() => w.outcomes.length > 0);
    expect(clicked(w)).not.toContain(continueWord);
    expect(w.outcomes[0]).toContain("The sign-in went on to example.net");
    expect(w.requests()).toBe(0);
  });

  it("(4e) the provider's login is never asked of the Vault, whatever the device answered for the site's own request", async () => {
    const identifier: PageDef = {
      url: Identifier,
      title: "Sign in",
      nodes: (typed) => [field("e1", "textbox", "Email or phone", "fills-username", typed.has("identifier")), button("e2", "Next")],
    };
    const w = lab(
      new FakeSite(
        {
          password: { url: Login, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "provider" },
          provider: identifier,
        },
        "password",
      ),
      // (the device answers the site's request and says nothing of the provider's)
      { policy: (_frame, n) => (n === 0 ? { hold: { state: "answering" }, answer: true } : {}) },
    );
    const approved = vi.spyOn(w.signins, "approve");
    w.start(Login);
    await w.until(() => w.outcomes.length > 0, 120);
    expect(w.requests()).toBe(1);
    expect(approved.mock.calls.map((call) => call[1])).not.toContain("google.com");
    expect(lines(w, "holder").length).toBeLessThanOrEqual(1);
    expect(w.outcomes.join("\n")).not.toContain("Signed in");
    w.flows.cancel("run-1");
  });

  it("(5b) a fourth signin for one site in a run without --site is answered with the last line too", async () => {
    // (every call starts on the site's page and the browser is on another site's: each attempt ends there)
    const elsewhere = new FakeSite({ home: { url: "https://www.example.net/", title: "Elsewhere", nodes: () => [text("Hello")] } }, "home");
    const w = lab(elsewhere);
    for (let call = 1; call <= 3; call++) {
      w.start(Home);
      await w.until(() => w.outcomes.length >= call);
    }
    const reads = w.steps().filter((step) => step === "read_page").length;
    w.start(Home);
    await w.until(() => w.outcomes.length >= 4);
    expect(w.outcomes[3]).toBe(w.outcomes[2]);
    expect(w.steps().filter((step) => step === "read_page").length).toBe(reads);
  });

  it("(5) a fourth signin for one site in a run is answered with the last line and does nothing", async () => {
    const dead = new FakeSite({ home: { url: Home, title: "Example", nodes: () => [text("Welcome")] } }, "home");
    const w = lab(dead);
    for (let call = 1; call <= 3; call++) {
      w.errandStart(Home, errand);
      await w.until(() => w.outcomes.length >= call);
    }
    const opsBefore = w.calls.length;
    const readsBefore = w.steps().filter((step) => step === "read_page").length;
    w.errandStart(Home, errand);
    await w.until(() => w.outcomes.length >= 4);
    expect(w.outcomes[3]).toBe(w.outcomes[2]);
    expect(w.calls.length).toBe(opsBefore);
    expect(w.steps().filter((step) => step === "read_page").length).toBe(readsBefore);
  });

  it("G3 the type that says how the site was bound has no member for a refusal or a question: `refused`, `asked` and `no` no longer typecheck", () => {
    // @ts-expect-error a refusal is not a binding
    const refused: SiteBound = "refused";
    // @ts-expect-error a question is not a binding
    const asked: SiteBound = "asked";
    // @ts-expect-error no binding is no member either: a call that names no site starts no errand
    const none: SiteBound = "no";
    expect([refused, asked, none]).toHaveLength(3);
  });

  it("the site their words bound is the attempt's, whatever site the call named", async () => {
    const lived = lab(site(chooserPage));
    lived.errandStart(Home, { site: "example.com", bound: "typed" });
    await lived.until(() => lived.outcomes.length > 0);
    // (the attempt is for example.com: it walked the site's own page, and no outcome names the call's site)
    expect(clicked(lived)).toContain("Sign in");
    expect(lived.outcomes.join("\n")).not.toContain("other.example.net");
    lived.flows.cancel("run-1");
  });

  it("G1 an errand bound from his words reaches the verify stage and then the entry, and says nothing stopped: no refusal, no card, a probe and a read of the page", async () => {
    const w = lab(site(chooserPage));
    w.errandStart(Home, { site: "example.com", bound: "brand", ownBrief: false, whereFrom: "default" });
    await w.until(() => w.outcomes.length > 0);
    expect(
      lines(w, "errand")
        .map((line) => line.stage)
        .slice(0, 2),
    ).toEqual(["verify_start", "entry"]);
    expect(lines(w, "errand")[0]).toMatchObject({ site_bound: "brand", own_brief: "no", where_from: "default", stage: "verify_start" });
    expect(w.calls.length).toBeGreaterThan(0);
    expect(w.outcomes.every((line) => !/name of the site|their words don't name/u.test(line))).toBe(true);
    expect(lines(w, "errand").some((line) => ["refused", "asked", "no"].includes(String(line.site_bound)))).toBe(false);
  });

  it("an errand whose site their words did not name still starts: the call's own site stands (hint), and the record says so", async () => {
    const w = lab(site(chooserPage));
    w.errandStart(Home, { site: "example.com", bound: "hint" });
    await w.until(() => w.outcomes.length > 0 || lines(w, "errand").length > 0);
    expect(lines(w, "errand")[0]).toMatchObject({ site_bound: "hint", stage: "verify_start" });
    expect(w.calls.length).toBeGreaterThan(0);
    w.flows.cancel("run-1");
  });

  it("G-A2 reads the way in from their words when the call carried no `--with`: Google's button is pressed and the Vault is never asked before a provider page", async () => {
    const w = lab(site(chooserPage));
    w.errandStart(Home, { site: "example.com", bound: "brand" });
    await w.until(() => w.outcomes.length > 0);
    expect(lines(w, "errand")[0]).toMatchObject({ via: "google", site_bound: "brand" });
    expect(clicked(w)).toEqual(["Sign in", "Continue with Google", `Max ${Own}`]);
    expect(lines(w, "way")).toMatchObject([{ pick: "named" }]);
    expect(w.requests()).toBe(0);
    leaks(w);
  });

  it("G-A2 a call whose words name no provider has via none, and a site that is the provider itself never takes itself as the way", async () => {
    const none = lab(site(chooserPage), { said: ["Sign me in to Example"] });
    none.errandStart(Home, { site: "example.com", bound: "brand" });
    await none.until(() => none.outcomes.length > 0 || none.requests() > 0);
    expect(lines(none, "errand")[0]).toMatchObject({ via: "none" });
    none.flows.cancel("run-1");
    const own = lab(site(chooserPage), { said: ["Sign me in to google.com with Google"] });
    own.errandStart(Home, { site: "google.com", bound: "typed", with: "google" });
    await own.until(() => own.outcomes.length > 0 || lines(own, "errand").length > 0);
    expect(lines(own, "errand")[0]).toMatchObject({ via: "none", site_bound: "typed" });
    own.flows.cancel("run-1");
    // a provider named in passing, with no word that gives it as the way in, is no way in
    const passing = lab(site(chooserPage), { said: ["Sign me in to Example and check my Google calendar"] });
    passing.errandStart(Home, { site: "example.com", bound: "brand" });
    await passing.until(() => passing.outcomes.length > 0 || passing.requests() > 0);
    expect(lines(passing, "errand")[0]).toMatchObject({ via: "none" });
    passing.flows.cancel("run-1");
    own.flows.cancel("run-1");
  });

  it("the record's errand line says how the site was bound, whether the old rule would have refused it and where the browser came from, each in a fixed word", async () => {
    for (const [bound, ownBrief, whereFrom] of [
      ["typed", true, "words"],
      ["brand", false, "default"],
      ["hint", false, "no_box"],
      ["brand", true, "move"],
    ] as const) {
      const w = lab(site(chooserPage));
      w.errandStart(Home, { site: "example.com", bound, ownBrief, whereFrom });
      await w.until(() => w.outcomes.length > 0 || lines(w, "errand").length > 0);
      expect(lines(w, "errand")[0]).toMatchObject({ site_bound: bound, own_brief: ownBrief ? "yes" : "no", where_from: whereFrom });
      expect(lines(w, "errand")[0]).not.toHaveProperty("named");
      w.flows.cancel("run-1");
    }
  });

  describe("a Vault way that cannot fill falls through to his own email", () => {
    const Join = "https://www.example.com/join";
    /** An email-first page whose password field is hidden: the box gives no place for either field (`wrong_kind`). */
    const emailFirst = (typed: ReadonlySet<string>): readonly string[] => [
      field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
      field("e3", "textbox", "Password", "fills-password", false),
      button("e2", "Continue"),
    ];
    const hidden = (): FakeSite => {
      const fake = new FakeSite(
        {
          home: { url: Home, title: "Example", nodes: () => [text("Welcome"), link("e1", "Sign in")], clicks: { "Sign in": "email" } },
          email: { url: Join, title: "Sign in", nodes: emailFirst, needs: ["identifier"], submit: "code" },
          code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
          inside: signedInHome,
        },
        "home",
      );
      fake.refused.add("email:e1");
      fake.refused.add("email:e3");
      return fake;
    };
    const own = (page: string): string | undefined => (page.startsWith("https://www.example.com/") ? Own : undefined);
    const noSeed: Policy = () => ({ hold: { state: "needs_you", why: "no_seed" }, clear: true });
    const joined = (cloud: FakeSite, extra: Partial<Options> = {}) =>
      world({ cloud, said: ["Sign me in to Example"], ownEmail: own, policy: noSeed, ...extra });

    it("G7 types his own email into the email field when the Vault way's fill answers wrong_kind: `way pick=own_email after=vault_not_offered`, then `fill_identifier why=own_email`, and no needs_step", async () => {
      const w = joined(hidden());
      w.messages.push(dribbbleMail);
      w.errandStart(Home, { site: "example.com", bound: "brand" });
      await w.until(() => w.outcomes.length > 0, 600);
      expect(lines(w, "way")).toMatchObject([{ pick: "vault" }, { pick: "own_email", after: "vault_not_offered" }]);
      expect(lines(w, "fill_identifier").map((line) => line.why)).toContain("own_email");
      expect(w.steps()).not.toContain("needs_step");
      expect(w.typedNames).toEqual([Own]);
      expect(w.outcomes[0]).toMatch(/^Signed in to example\.com/u);
      // the Vault was asked for nothing: the box gave no place, so no request opened for the email page
      expect(w.told.filter((frame) => frame.state === "open").map((frame) => frame.field)).toEqual(["code"]);
      expect(w.everything()).not.toContain(Own);
      leaks(w);
    });

    const textedJoin = (): FakeSite => {
      const textedCode = (typed: ReadonlySet<string>): readonly string[] => ['  text "We texted a 6-digit code to (•••) •••-4417."', ...codePage(typed)];
      const fake = new FakeSite(
        {
          home: { url: Home, title: "Example", nodes: () => [text("Welcome"), link("e1", "Sign in")], clicks: { "Sign in": "email" } },
          email: { url: Join, title: "Sign in", nodes: emailFirst, needs: ["identifier"], submit: "code" },
          code: { url: "https://www.example.com/join/code", title: "Verify it's you", nodes: textedCode, needs: ["code"], submit: "inside" },
          inside: signedInHome,
        },
        "home",
      );
      fake.refused.add("email:e1");
      fake.refused.add("email:e3");
      return fake;
    };

    it("2.4 a stop ends the run's wait on the person: an errand waiting on a texted code, then ended by his Not now, tells its run it needs him no more", async () => {
      const w = joined(textedJoin());
      w.errandStart(Home, { site: "example.com", bound: "brand" });
      await w.until(() => w.flows.codeAskOf("run-1") === "texted", 60);
      expect(w.needs.at(-1)).toMatchObject({ wanted: true });
      w.flows.declined("run-1");
      await w.until(() => w.outcomes.length > 0, 60);
      // the run is told it needs nobody before the outcome, for the attempt it was told of
      expect(w.needs.at(-1)).toMatchObject({ wanted: false, attemptId: w.needs[0]?.attemptId });
    });

    it("2.5 a lone unmarked textbox takes his own email only where the page's state says it is the identifier step: not on a content page with a Continue button, yes on the site's sign-in path", async () => {
      const lonelyBox = (url: string): FakeSite => {
        const fake = new FakeSite(
          {
            page: { url, title: "Example", nodes: () => [text("Welcome"), field("e1", "textbox", "Your email", "required", false), button("e2", "Continue")] },
          },
          "page",
        );
        fake.refused.add("page:e1");
        return fake;
      };
      const content = joined(lonelyBox("https://www.example.com/blog/post"));
      content.errandStart("https://www.example.com/blog/post", { site: "example.com", bound: "brand" });
      await content.until(() => content.outcomes.length > 0, 600);
      expect(content.typedNames).toEqual([]);
      // the same box on the sign-in path is the identifier step
      const step = joined(lonelyBox("https://www.example.com/login"));
      step.errandStart("https://www.example.com/login", { site: "example.com", bound: "brand" });
      await step.until(() => step.typedNames.length > 0 || step.outcomes.length > 0, 600);
      expect(step.typedNames).toEqual([Own]);
    });

    // The site's home keeps its sign-in form in the page, hidden: a password field the box will not fill, and the site's own sign-in entry beside it.
    const hiddenForm = (): FakeSite => {
      const fake = new FakeSite(
        {
          home: {
            url: Home,
            title: "Example",
            nodes: () => [text("Welcome"), field("e3", "textbox", "Password", "fills-password", false), link("e1", "Sign in")],
            clicks: { "Sign in": "email" },
          },
          email: { url: Join, title: "Sign in", nodes: emailFirst, needs: ["identifier"], submit: "code" },
          code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
          inside: signedInHome,
        },
        "home",
      );
      fake.refused.add("home:e3");
      fake.refused.add("email:e1");
      fake.refused.add("email:e3");
      return fake;
    };

    it("G3 a page whose only field the box will not fill is no form: the refused offer marks it, the errand presses the site's entry, and the visible identifier page takes his own email (`after=vault_not_offered`), with no needs_step", async () => {
      const w = joined(hiddenForm());
      w.messages.push(dribbbleMail);
      w.errandStart(Home, { site: "example.com", bound: "brand" });
      await w.until(() => w.outcomes.length > 0, 600);
      expect(lines(w, "page")).toContainEqual(expect.objectContaining({ kind: "site_fields", usable: "no" }));
      // (the refused page, the same page marked unusable, then read as the site's entry; the form the entry opens)
      expect(
        lines(w, "page")
          .map((line) => line.kind)
          .slice(0, 4),
      ).toEqual(["site_fields", "site_fields", "site_entry", "site_fields"]);
      expect(lines(w, "way")).toMatchObject([{ pick: "vault" }, { pick: "own_email", after: "vault_not_offered" }]);
      expect(w.calls.filter((call) => call.op === "click").map((call) => call.args.name)).toContain("Sign in");
      expect(w.steps()).not.toContain("needs_step");
      expect(w.typedNames).toEqual([Own]);
      expect(w.outcomes[0]).toMatch(/^Signed in to example\.com/u);
      expect(w.everything()).not.toContain(Own);
      leaks(w);
    });

    it("G3 the page is marked unusable by what it shows, not for ever: the same address showing a form after the entry press is a form (a single-page site's modal)", async () => {
      const fake = new FakeSite(
        {
          home: {
            url: Home,
            title: "Example",
            nodes: () => [text("Welcome"), field("e3", "textbox", "Password", "fills-password", false), link("e1", "Sign in")],
            clicks: { "Sign in": "modal" },
          },
          modal: { url: Home, title: "Example", nodes: emailFirst, needs: ["identifier"], submit: "code" },
          code: { url: "https://www.example.com/join/code", title: "Check your email", nodes: codePage, needs: ["code"], submit: "inside" },
          inside: signedInHome,
        },
        "home",
      );
      fake.refused.add("home:e3");
      fake.refused.add("modal:e1");
      fake.refused.add("modal:e3");
      const w = joined(fake);
      w.messages.push(dribbbleMail);
      w.errandStart(Home, { site: "example.com", bound: "brand" });
      await w.until(() => w.outcomes.length > 0, 600);
      expect(lines(w, "way")).toMatchObject([{ pick: "vault" }, { pick: "own_email", after: "vault_not_offered" }]);
      expect(w.typedNames).toEqual([Own]);
    });

    it("G3 with no sign-in entry on the page the stop is as it was: a refused field alone still hands the page back (needs_step), and the entry is pressed at most twice", async () => {
      const lonely = new FakeSite(
        {
          home: {
            url: Home,
            title: "Example",
            nodes: () => [text("Welcome"), field("e3", "textbox", "Password", "fills-password", false), button("e2", "Continue")],
          },
        },
        "home",
      );
      lonely.refused.add("home:e3");
      const w = joined(lonely);
      w.errandStart(Home, { site: "example.com", bound: "brand" });
      await w.until(() => w.steps().includes("needs_step"), 600);
      expect(lines(w, "page").filter((line) => line.usable === "no")).toEqual([]);
      expect(w.calls.filter((call) => call.op === "click")).toEqual([]);
    });

    it("types it once: a site that shows the email step again after it is not typed into twice, and the stop is the one it was", async () => {
      const again = new FakeSite(
        {
          home: { url: Home, title: "Example", nodes: () => [text("Welcome"), link("e1", "Sign in")], clicks: { "Sign in": "email" } },
          email: { url: Join, title: "Sign in", nodes: emailFirst, needs: ["identifier"], submit: "email2" },
          email2: { url: Join, title: "Sign in", nodes: emailFirst, needs: ["identifier"], submit: "inside" },
          inside,
        },
        "home",
      );
      again.refused.add("email:e1");
      again.refused.add("email:e3");
      again.refused.add("email2:e1");
      again.refused.add("email2:e3");
      const w = joined(again);
      w.errandStart(Home, { site: "example.com", bound: "brand" });
      await w.until(() => w.outcomes.length > 0, 600);
      expect(w.typedNames.filter((typed) => typed === Own)).toHaveLength(1);
      expect(lines(w, "way").filter((line) => line.pick === "own_email")).toHaveLength(1);
    });

    it("moves on only when the person has an own email to type; with none the stop is as it was (needs_step) and nothing is typed", async () => {
      const w = joined(hidden(), { ownEmail: () => undefined });
      w.errandStart(Home, { site: "example.com", bound: "brand" });
      await w.until(() => w.outcomes.length > 0 || w.steps().includes("needs_step"), 600);
      expect(w.typedNames).toEqual([]);
      expect(lines(w, "way").filter((line) => line.pick === "own_email")).toEqual([]);
    });
  });

  it("the provider that signed in last is taken when their words name none", async () => {
    const w = lab(site(chooserPage), { said: [], providerBefore: () => "google" });
    w.errandStart(Home, { site: "example.com", bound: "typed" });
    await w.until(() => w.outcomes.length > 0);
    expect(clicked(w).slice(0, 2)).toEqual(["Sign in", "Continue with Google"]);
    expect(lines(w, "way")).toMatchObject([{ pick: "before" }]);
  });

  it("the sign-in's words are plain: no company named as the way, no dash, no address", () => {
    for (const line of [cappedLine("example.com"), askWayLine("example.com", ["google", "apple"])]) {
      expect(line).not.toMatch(/\b(?:agent|assistant|bot|worker)s?\b/iu);
      expect(line).not.toMatch(/[–—]/u);
      expect(line).not.toMatch(/@|:\/\/|\d{4}/u);
    }
  });
});

// ---- the signed-in verdict: a page that shows no field after a submit is no proof; a fresh load of the site is

describe("the signed-in verdict, in lab at Transcendence", () => {
  const Own = "me@example.com";
  const Join = "https://www.example.com/join";
  const own = (page: string): string | undefined => (page.startsWith("https://www.example.com/") ? Own : undefined);
  const noLogin: Policy = (frame) =>
    frame.field === "username" ? { hold: { state: "needs_you", why: "not_exact_site" } } : { hold: { state: "needs_you", why: "no_seed" }, clear: true };
  /** The email step, then a page with no field and no alert that is still drawing: its words come with its `from`th look, and a load of its address brings `reload`. */
  const drawing = (from: number, reload?: string): FakeSite => {
    let looks = 0;
    return new FakeSite(
      {
        email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "wait" },
        wait: {
          url: "https://www.example.com/join/wait",
          title: "One moment",
          nodes: () => (++looks < from ? [text("One moment")] : [text("Check your inbox for your sign-in link")]),
          ...(reload === undefined ? {} : { reload }),
        },
        // (the site's root, which keeps no state of the step)
        root: { url: "https://www.example.com/join/wait", title: "Welcome", nodes: () => [text("Welcome")] },
        // (a load that went on to another site, which says the same words)
        elsewhere: { url: "https://www.other-example.test/", title: "Welcome", nodes: () => [text("Check your inbox for your sign-in link")] },
      },
      "email",
    );
  };
  /** The email step, then a page with no field, no alert and no sign of either state. */
  const bare = (): FakeSite =>
    new FakeSite(
      {
        email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "bare" },
        bare: { url: "https://www.example.com/join/bare", title: "Welcome", nodes: () => [text("Welcome")] },
      },
      "email",
    );
  const lab = (cloud: FakeSite, extra: Partial<Options> = {}) => world({ cloud, ownEmail: own, policy: noLogin, ...extra });
  const lines = (w: ReturnType<typeof world>, step: string) => w.logged.filter((line) => line.fields.step === step).map((line) => line.fields);

  it("G2b: a submit followed by a page with no field and no alert, still drawing its check-your-inbox words, is not signed in: it goes to the link look", async () => {
    // (the words are not there when the flow first has the page; the look it takes once more finds them, before the site is loaded anew)
    const w = lab(drawing(4, "root"));
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.steps()).toContain("link_sent");
    expect(w.steps()).not.toContain("signed_in");
    expect(w.outcomes[0]).not.toMatch(/Signed in|already signed in/u);
    expect(w.signedIns()).toBe(0);
  });

  it("G2b: the words that come only with the fresh load are read from it, and go to the link look as well", async () => {
    const w = lab(drawing(5));
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.steps()).toContain("link_sent");
    expect(w.steps()).not.toContain("signed_in");
    expect(w.outcomes[0]).not.toMatch(/Signed in|already signed in/u);
    // the verdict was a fresh load of the site
    expect(w.calls.some((call) => call.op === "open")).toBe(true);
    expect(lines(w, "verify")).toMatchObject([{ at: "end", result: "signed_out", reads: 1 }]);
  });

  it("G2b: a load that brings back no sign of the step is still not signed in: the task is told the site shows no sign of it", async () => {
    const w = lab(drawing(5, "root"));
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes).toEqual([notShownLine("example.com")]);
    expect(w.signedIns()).toBe(0);
  });

  it("a load that went on to another site is never handed to the look in the mail, whatever it says", async () => {
    const w = lab(drawing(5, "elsewhere"));
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes).toEqual([NEEDS_STEP]);
    expect(w.steps()).not.toContain("link_sent");
    expect(w.told.filter((frame) => frame.state === "open")).toHaveLength(1);
  });

  it("a page that shows no sign of either state after the sign-in is told as it is: nothing is signed in, and the task says so", async () => {
    const w = lab(bare());
    w.start(Join);
    await w.until(() => w.outcomes.length > 0 || w.steps().includes("code"), 600);
    expect(w.outcomes).toEqual(["The sign-in went through, but example.com doesn't show them signed in yet. Tell them so in one line."]);
    expect(w.signedIns()).toBe(0);
    expect(w.steps()).not.toContain("signed_in");
    expect(lines(w, "verify")).toMatchObject([{ at: "end", result: "unknown", reads: 2 }]);
  });

  it("G-B2: a login submitted whose end the probe cannot confirm is told needs_step, never stopped, and the verify line holds its basis and way in", async () => {
    const w = lab(bare());
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes).toEqual([notShownLine("example.com")]);
    expect(lines(w, "told")).toMatchObject([{ outcome: "needs_step", live: "yes" }]);
    expect(lines(w, "told").some((line) => line.outcome === "stopped")).toBe(false);
    expect(w.steps()).toContain("needs_step");
    expect(w.steps()).not.toContain("stopped");
    expect(w.signedIns()).toBe(0);
    expect(lines(w, "verify")).toMatchObject([{ at: "end", result: "unknown", basis: "none", out_cue: "none" }]);
  });

  it("G-B2: a stop is still told stopped", async () => {
    // (the site refuses the login: an alert after the submit)
    const stopped = lab(
      new FakeSite(
        {
          email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "bad" },
          bad: { url: Join, title: "Sign in", nodes: () => ['  alert "Wrong email or password"'] },
        },
        "email",
      ),
    );
    stopped.start(Join);
    await stopped.until(() => stopped.outcomes.length > 0, 600);
    expect(lines(stopped, "told")).toMatchObject([{ outcome: "stopped" }]);
  });

  it("G-B2: where the errand itself saw the sign-in page, the same login's end on a drawn page with no way in is signed in by absence, and the record says so", async () => {
    const drawn = Array.from({ length: 14 }, (_, at) => `  e${at + 20} link "Film ${at + 1}"`);
    const w = lab(
      new FakeSite(
        {
          email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "drawn" },
          drawn: { url: "https://www.example.com/join/home", title: "Home", nodes: () => drawn },
        },
        "email",
      ),
    );
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes).toEqual([verifiedLine("example.com")]);
    expect(w.signedIns()).toBe(1);
    expect(lines(w, "verify")).toMatchObject([{ at: "end", result: "signed_in", basis: "absence", out_cue: "none" }]);
    expect(lines(w, "told")).toMatchObject([{ outcome: "signed_in" }]);
    expect(w.flows.unmetLine("run-1")).toBeUndefined();
  });

  it("a never-signed-in errand whose start page is a drawn page with no way in and no cue is unknown at the start, never already", async () => {
    const drawn = Array.from({ length: 14 }, (_, at) => `  e${at + 20} link "Film ${at + 1}"`);
    const w = lab(
      new FakeSite(
        {
          entry: { url: "https://www.example.com/", title: "Example", nodes: () => [text("Welcome"), '  e1 link "Sign in"'], reload: "drawn" },
          drawn: { url: "https://www.example.com/", title: "Example", nodes: () => drawn },
        },
        "entry",
      ),
    );
    w.errandStart("https://www.example.com/", { site: "example.com", bound: "typed" });
    await w.until(() => w.outcomes.length > 0, 60);
    expect(lines(w, "verify")[0]).toMatchObject({ at: "start", result: "unknown", basis: "none" });
    expect(w.outcomes.join(" ")).not.toMatch(/already signed in/u);
    expect(w.signedIns()).toBe(0);
  });

  it("decision 1: a signed-out page of 14 controls whose only way in is an icon is never read as signed in, at the start or at the end, and no verify line has the basis absence", async () => {
    const drawn = Array.from({ length: 14 }, (_, at) => `  e${at + 20} link "Film ${at + 1}"`);
    const w = lab(
      new FakeSite(
        {
          entry: { url: "https://www.example.com/", title: "Example", nodes: () => [text("Welcome"), ...drawn, '  e2 link ""'], reload: "entry" },
        },
        "entry",
      ),
    );
    w.errandStart("https://www.example.com/", { site: "example.com", bound: "typed" });
    await w.until(() => w.outcomes.length > 0, 60);
    expect(w.signedIns()).toBe(0);
    expect(w.steps()).not.toContain("signed_in");
    expect(w.outcomes.join(" ")).not.toMatch(/already signed in|Signed in to/u);
    expect(lines(w, "verify").every((line) => line.basis !== "absence" && line.result !== "signed_in")).toBe(true);
  });

  it("decision 1: a way in seen on a page that is not the errand's own site, and no login step run since, is no ground for absence", async () => {
    const drawn = Array.from({ length: 14 }, (_, at) => `  e${at + 20} link "Film ${at + 1}"`);
    const w = lab(
      new FakeSite(
        {
          // the load is sent to another site that shows a way in; no step of the errand's own ran
          entry: { url: "https://www.other.example/", title: "Other", nodes: () => [text("Welcome"), '  e1 link "Sign in"'], reload: "drawn" },
          drawn: { url: "https://www.example.com/", title: "Example", nodes: () => drawn },
        },
        "entry",
      ),
    );
    w.errandStart("https://www.example.com/", { site: "example.com", bound: "typed" });
    await w.until(() => w.outcomes.length > 0, 60);
    expect(w.signedIns()).toBe(0);
    expect(lines(w, "verify").every((line) => line.basis !== "absence")).toBe(true);
  });

  it("decision 1: absence is grounded only at the end, after the way in was seen and a login step ran, a step never being the probe's own menu, and a start verdict only from the site's own page", () => {
    const seen = (sawWayIn: boolean, acted: boolean) => ({ sawWayIn, acted });
    expect(absenceGrounded("end", seen(true, true))).toBe(true);
    expect(absenceGrounded("end", seen(true, false))).toBe(false);
    expect(absenceGrounded("end", seen(false, true))).toBe(false);
    expect(absenceGrounded("start", seen(true, true))).toBe(false);
    expect(countsAsStep({ sawWayIn: true, probing: false })).toBe(true);
    expect(countsAsStep({ sawWayIn: true, probing: true })).toBe(false);
    expect(countsAsStep({ sawWayIn: false, probing: false })).toBe(false);
    expect(wayInSeenAtStart("signed_out", "https://www.example.com/", "example.com")).toBe(true);
    expect(wayInSeenAtStart("signed_out", "https://www.other.example/", "example.com")).toBe(false);
    expect(wayInSeenAtStart("signed_out", undefined, "example.com")).toBe(false);
    expect(wayInSeenAtStart("unknown", "https://www.example.com/", "example.com")).toBe(false);
  });

  it("a submit that leads to a check-email page with 14 header links and words the sent-link test misses is not signed in", async () => {
    const links = Array.from({ length: 14 }, (_, at) => `  e${at + 20} link "Film ${at + 1}"`);
    const w = lab(
      new FakeSite(
        {
          email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "check" },
          check: {
            url: "https://www.example.com/join/check-email",
            title: "Almost there",
            nodes: () => [...links, text("We sent an email to your address. Open it to continue.")],
            reload: "check",
          },
        },
        "email",
      ),
    );
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.signedIns()).toBe(0);
    expect(w.outcomes[0]).not.toMatch(/Signed in to/u);
    expect(lines(w, "verify").every((line) => line.basis !== "absence")).toBe(true);
  });

  it("a verified sign-in is never overwritten by the line of a later call past the cap, and a run with none of its own marks nothing", async () => {
    const w = world({ cloud: lone(signedInHome) });
    for (let call = 1; call <= 4; call++) {
      w.start(SIGN_IN);
      await w.until(() => w.outcomes.length >= call, 600);
    }
    expect(w.outcomes).toHaveLength(4);
    expect(w.flows.unmetLine("run-1")).toBeUndefined();
  });

  it("the lab host hands the run's final message the sign-in line, and lets one nobody took go with the task (wiring guard on sylo.ts)", () => {
    const host = SOURCES["../sylo.ts"];
    expect(host).toContain("signInUnmet: (runId) => this.#flows.unmetLine(runId)");
    expect(host).toMatch(/this\.#computers\.end\(frame\.runId\);\s*\/\/[^\n]*\n\s*this\.#flows\.unmetLine\(frame\.runId\);/u);
  });

  it("S4 defect 1: the start probe loads the site's root and the flow goes back to the page the person named, so its fill is offered the login form and never the root's search box", async () => {
    const root = "https://www.example.com/";
    const login = "https://www.example.com/login";
    const site = new FakeSite(
      {
        login: { url: login, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside", byAddress: true },
        root: {
          url: root,
          title: "Example",
          nodes: () => [text("Examples"), '  e3 searchbox "Filter examples"', '  e4 link "Form Authentication"'],
          byAddress: true,
        },
        inside: signedInHome,
      },
      "login",
    );
    const w = lab(site);
    w.errandStart(login, { site: "example.com", bound: "typed" });
    await w.until(() => w.outcomes.length > 0, 600);
    // the probe went to the root (the page's path is a sign-in step), and the tab was sent back to the login page before the flow filled anything
    expect(site.opened).toEqual([root, login]);
    const offers = w.calls.filter((call) => call.op === "fill_offer");
    expect(offers.map((call) => call.args.name)).toEqual(["Password"]);
    expect(lines(w, "not_offered")).toEqual([]);
  });

  it("S4 defect 1: a refused offer's needs_step loads the site anew and still leaves the tab on the sign-in page it began on", async () => {
    const root = "https://www.example.com/";
    const login = "https://www.example.com/login";
    const pages = (): ConstructorParameters<typeof FakeSite>[0] => ({
      login: {
        url: login,
        title: "Sign in",
        nodes: () => [field("e1", "password", "Password", "required", false), button("e2", "Login")],
        byAddress: true,
      },
      root: { url: root, title: "Example", nodes: () => [text("Examples")], byAddress: true },
    });
    const site = new FakeSite(pages(), "login");
    const w = lab(site);
    w.errandStart(login, { site: "example.com", bound: "typed" });
    await w.until(() => w.outcomes.length > 0, 600);
    // start probe (root, back), then the needs_step's own fresh load (root, back): the task is handed the sign-in page, not the root
    expect(site.opened).toEqual([root, login, root, login]);
    expect(site.page.url).toBe(login);
  });

  it("a page whose field the box refuses to offer (wrong_kind) hands the task the page and still leaves the run its one not-signed-in line, so the chat never stalls on the filling words (S4)", async () => {
    // (the box's page look shows a password field but marks it no fill: the offer is refused `wrong_kind`, the attempt hands over `needs_step`, and the task may end there)
    const unmarked = new FakeSite(
      { stuck: { url: Join, title: "Sign in", nodes: () => [field("e1", "password", "Password", "required", false), button("e2", "Login")] } },
      "stuck",
    );
    const w = lab(unmarked);
    w.start(Join);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.flows.unmetLine("run-1")).toBe("Not signed in to example.com: example.com doesn't show you signed in yet.");
    expect(w.flows.unmetLine("run-1")).toBeUndefined();
  });

  it("2.2 a refused password field beside a Login button is the form's own submit: an errand on it presses nothing and hands the page back (needs_step), as before", async () => {
    const stuck = (): FakeSite =>
      new FakeSite(
        { stuck: { url: Join, title: "Sign in", nodes: () => [field("e1", "password", "Password", "required", false), button("e2", "Login")] } },
        "stuck",
      );
    const w = lab(stuck());
    w.errandStart(Join, { site: "example.com", bound: "typed" });
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.steps()).toContain("needs_step");
    expect(w.steps()).not.toContain("no_way_in");
    expect(w.calls.filter((call) => call.op === "click")).toEqual([]);
  });

  it("signed in is told with its words, from a fresh load that showed a sign-out control, and the record says so", async () => {
    const w = world({ cloud: lone(signedInHome) });
    w.start(SIGN_IN);
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes).toEqual(["Signed in to example.com, checked on the site just now."]);
    expect(w.signedIns()).toBe(1);
    expect(lines(w, "verify")).toMatchObject([{ at: "end", result: "signed_in", reads: 2 }]);
    expect(w.calls.find((call) => call.op === "open")?.args).toEqual({ url: "https://www.example.com/account" });
  });

  it("a page with no field and no way in, before any submit, that a fresh load shows signed in, is told they were already signed in, with no word from the task's own read", async () => {
    const w = lab(new FakeSite({ home: signedInHome }, "home"));
    w.start("https://www.example.com/account");
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual(["They were already signed in to example.com, checked on the site just now."]);
    expect(lines(w, "verify")).toMatchObject([{ at: "start", result: "signed_in" }]);
    expect(w.signedIns()).toBe(1);
  });

  it("the same bare page, signed in by nothing a fresh load shows, asks the task for the site's own step as it did", async () => {
    const w = lab(new FakeSite({ home: { url: "https://www.example.com/", title: "Home", nodes: () => [text("Welcome")] } }, "home"));
    w.start("https://www.example.com/");
    await w.until(() => w.outcomes.length > 0);
    expect(w.outcomes).toEqual([NEEDS_STEP]);
    expect(lines(w, "verify")).toMatchObject([{ at: "start", result: "unknown" }]);
  });

  it("S3: a provider's own page with no field (a 2-step prompt) ends the attempt in a plain stop, with the site never loaded over it", async () => {
    const prompt = new FakeSite(
      {
        step: { url: "https://accounts.google.com/v3/signin/challenge/totp", title: "2-Step Verification", nodes: () => [text("Open your authenticator app")] },
      },
      "step",
    );
    // (the errand reads a provider's page with nothing to act on a few times and then ends the attempt, told so, as a plain stop)
    const w = world({ cloud: prompt });
    w.start("https://accounts.google.com/v3/signin/challenge/totp");
    await w.until(() => w.outcomes.length > 0, 60);
    expect(w.outcomes).toHaveLength(1);
    expect(w.outcomes[0]).toContain("Sign-in stopped (no_way_in)");
    expect(w.calls.some((call) => call.op === "open")).toBe(false);
    expect(lines(w, "verify")).toEqual([]);
  });

  it("S4: a landing that signs out or spends a one-time link is never loaded again: the site's root is", async () => {
    for (const landing of ["https://www.example.com/user/logout", "https://www.example.com/magic/abc123"]) {
      const w = lab(new FakeSite({ home: { url: landing, title: "Welcome", nodes: () => [text("Welcome")] } }, "home"));
      w.start(landing);
      await w.until(() => w.outcomes.length > 0);
      expect(w.calls.filter((call) => call.op === "open").map((call) => call.args)).toEqual([{ url: "https://www.example.com/" }]);
    }
  });

  it("the menu the probe opens goes through the press judge, and a refusal ends in unknown with the attempt not stopped (row 43)", async () => {
    const menu = (): FakeSite =>
      new FakeSite({ home: { url: "https://www.example.com/", title: "Home", nodes: () => ['  e5 button "Account" [collapsed]'] } }, "home");
    const asked = lab(menu(), { judge: () => "none" });
    asked.start("https://www.example.com/");
    await asked.until(() => asked.outcomes.length > 0);
    expect(asked.judged.map((each) => each.press)).toEqual([{ control: { role: "button", name: "Account" } }]);
    expect(asked.calls.filter((call) => call.op === "click").map((call) => call.args.name)).toEqual(["Account"]);
    const refused = lab(menu(), { judge: () => "pays" });
    refused.start("https://www.example.com/");
    await refused.until(() => refused.outcomes.length > 0);
    expect(refused.judged).toHaveLength(1);
    expect(refused.calls.some((call) => call.op === "click")).toBe(false);
    expect(lines(refused, "verify")).toMatchObject([{ at: "start", result: "unknown", reads: 2 }]);
    expect(refused.outcomes).toEqual([NEEDS_STEP]);
  });

  it("the new outcome lines are plain: no agent, assistant, bot or worker, no dash, no address", () => {
    for (const line of [verifiedLine("example.com"), alreadyLine("example.com"), notShownLine("example.com")]) {
      expect(line).not.toMatch(/\b(?:agent|assistant|bot|worker)s?\b/iu);
      expect(line).not.toMatch(/[–—]/u);
      expect(line).not.toMatch(/@|:\/\/|\d{4}/u);
    }
  });

  it("G-B4 copy: the line that starts a final message is one plain sentence for every stop, with no agent, assistant, bot or worker, no dash, no address", () => {
    const reasons: StopReason[] = [
      "no_login",
      "wrong_password",
      "no_code",
      "passkey",
      "check",
      "blocked",
      "declined",
      "no_device",
      "page_moved",
      "focus_taken",
      "no_way_in",
      "timed_out",
      "no_account",
      "your_never_fill",
      "vault_unreadable",
      "device_update",
      "caps",
      "no_login_here",
      "other_site_frame",
      "held",
      "name_refused",
      "code_refused",
      "too_many_pages",
    ];
    const said = [
      notSignedInLine("example.com", "the sign-in did not finish."),
      notSignedInLine("example.com", "example.com doesn't show you signed in yet."),
      ...reasons.map((reason) => notSignedInLine("example.com", stopWords(reason, "example.com"))),
    ];
    for (const line of said) {
      expect(line).toMatch(/^Not signed in to example\.com: [^\n]+\.$/u);
      expect(line).not.toMatch(/\b(?:agent|assistant|bot|worker)s?\b/iu);
      expect(line).not.toMatch(/[–—]/u);
      expect(line).not.toMatch(/@|:\/\/|\d{4}/u);
      // one sentence: nothing after the first full stop but the last
      expect(line.slice(0, -1)).not.toMatch(/[.!?]\s/u);
    }
  });

  it("G2c: `#finish` is declared with the guarded step type, and no call of it passes a bare signed_in", () => {
    const flow = SOURCES["./signin-flow.ts"];
    expect(flow).toMatch(/async #finish\(attempt: Attempt, text: string, step: FinishStep\): Promise<void>/u);
    expect(flow).not.toMatch(/#finish\([^;]*"signed_in"/u);
  });

  it("only the probe makes a `Verified`: no other source file casts to it", () => {
    const casters = Object.entries(SOURCES)
      .filter(([path, source]) => /\bas Verified\b|<Verified>/u.test(source) && !path.endsWith("signed-in-probe.ts") && /signed-in-probe/u.test(source))
      .map(([path]) => path);
    expect(casters).toEqual([]);
    expect(SOURCES["./signed-in-probe.ts"]).toMatch(/\bas Verified\b/u);
  });

  it("G2c: `#finish` ends at a good sign-in only with the probe's proof", () => {
    // @ts-expect-error a bare "signed_in" is no proof: only the probe makes a `Verified`
    const unproven: FinishStep = "signed_in";
    expect(unproven).toBe("signed_in");
    const others: FinishStep[] = ["needs_step", "stopped", undefined];
    expect(others).toHaveLength(3);
  });
});

// ---- a stop is remembered and a mail is sent once

describe("a stop a retry cannot change is remembered for the site, and the site's mail is sent once, in lab at Transcendence", () => {
  const Own = "me@example.com";
  const Join = "https://www.example.com/join";
  const own = (page: string): string | undefined => (page.startsWith("https://www.example.com/") ? Own : undefined);
  const noLogin: Policy = (frame) =>
    frame.field === "username" ? { hold: { state: "needs_you", why: "not_exact_site" } } : { hold: { state: "needs_you", why: "no_seed" }, clear: true };
  /** The email step, then the page that says a sign-in link was emailed. */
  const linkSent = (): FakeSite =>
    new FakeSite(
      {
        email: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "sent" },
        sent: {
          url: "https://www.example.com/join/sent",
          title: "Check your email",
          nodes: () => [text("Check your inbox for your sign-in link")],
          reload: "root",
        },
        // (the site's root, which keeps no state of the step, and the sign-in page again: what the next attempt starts from)
        root: { url: Join, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "sent" },
      },
      "email",
    );
  const lab = (cloud: FakeSite, extra: Partial<Options> = {}) => world({ cloud, ownEmail: own, policy: noLogin, ...extra });
  const errandOf = (site = "example.com"): ErrandStart => ({ site, bound: "brand", door: "signin_site" });
  const lines = (w: ReturnType<typeof world>, step: string) => w.logged.filter((line) => line.fields.step === step).map((line) => line.fields);
  /** The link request the attempt opened (a frame with the `link` field of its offer is the one a device answers). */
  const linkRequest = (w: ReturnType<typeof world>): string | undefined => w.told.find((frame) => frame.state === "open" && frame.field === "code")?.requestId;

  it("G7 the box refused the link: a second attempt for the site in the run answers the stop's line, types nothing, submits nothing, and sends no second mail", async () => {
    const w = lab(linkSent());
    w.errandStart(Join, errandOf());
    await w.until(() => linkRequest(w) !== undefined, 600);
    const asked = linkRequest(w) as string;
    w.flows.result("run-1", asked, { kind: "link_failed" });
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes[0]).toMatch(/Sign-in stopped \(no_way_in\)/u);
    expect(lines(w, "link_sent")).toHaveLength(1);
    const typed = w.calls.filter((call) => call.op === "type").length;
    const submits = lines(w, "submit").length;
    const fills = lines(w, "fill_identifier").length;
    // the model signs in again for the same site: the line of the stop is answered, nothing else is done
    w.errandStart(Join, errandOf());
    await w.until(() => w.outcomes.length > 1, 600);
    expect(w.outcomes[1]).toBe(w.outcomes[0]);
    expect(w.calls.filter((call) => call.op === "type")).toHaveLength(typed);
    expect(lines(w, "submit")).toHaveLength(submits);
    expect(lines(w, "fill_identifier")).toHaveLength(fills);
    expect(lines(w, "link_sent")).toHaveLength(1);
  });

  it("the errand line says the door the attempt came in by, and no lab errand is written with site_bound none", async () => {
    for (const door of ["signin_site", "signin_bare", "fill", "fill_link", "typed"] as const) {
      const w = lab(linkSent());
      w.errandStart(Join, { site: "example.com", bound: "typed", door });
      await w.until(() => lines(w, "errand").length > 0, 600);
      expect(lines(w, "errand")[0], door).toMatchObject({ site_bound: "typed", door });
      w.flows.cancel("run-1");
    }
    // the record has the word for nothing else: a word outside its set is written `other`, which the replay bar flags
    const other = lab(linkSent());
    other.errandStart(Join, { site: "example.com", bound: "typed", door: "elsewhere" as never });
    await other.until(() => lines(other, "errand").length > 0, 600);
    expect(lines(other, "errand")[0]).toMatchObject({ door: "other" });
    other.flows.cancel("run-1");
  });

  /** A passwordless step: a page with no field and one button that makes the site email a sign-in link. */
  const passwordless = (label: string): FakeSite =>
    new FakeSite(
      {
        entry: {
          url: Join,
          title: "Sign in",
          nodes: () => [text("Sign in without a password"), button("e3", label)],
          clicks: { [label]: "sent" },
        },
        sent: {
          url: "https://www.example.com/join/sent",
          title: "Check your email",
          nodes: () => [text("Check your inbox for your sign-in link")],
          reload: "entry",
        },
      },
      "entry",
    );
  const clicksOf = (w: ReturnType<typeof world>, name: string): number => w.calls.filter((call) => call.op === "click" && call.args.name === name).length;

  it("a press of the site's way in that mails a link is not made a second time within ten minutes: the retry waits on the look (#press)", async () => {
    const site = passwordless("Email me a link");
    const w = lab(site);
    w.errandStart(Join, { ...errandOf(), resumes: true });
    await w.until(() => lines(w, "link_sent").length > 0, 600);
    w.flows.cancel("run-1");
    // (the retry starts on the sign-in page again, as the errand's own load of the site brings it)
    site.open();
    w.errandStart(Join, { ...errandOf(), resumes: true });
    await w.until(() => lines(w, "link_sent").some((line) => line.again === "no"), 600);
    expect(lines(w, "link_sent").some((line) => line.again === "no")).toBe(true);
    expect(clicksOf(w, "Email me a link")).toBe(1);
    w.flows.cancel("run-1");
  });

  it("a button that only shows the email form is no mail sent: pressing it again in a retry is not held", async () => {
    const site = passwordless("Continue with email");
    const w = lab(site);
    w.errandStart(Join, { ...errandOf(), resumes: true });
    await w.until(() => clicksOf(w, "Continue with email") > 0, 600);
    w.flows.cancel("run-1");
    site.open();
    w.errandStart(Join, { ...errandOf(), resumes: true });
    await w.until(() => clicksOf(w, "Continue with email") > 1, 600);
    expect(clicksOf(w, "Continue with email")).toBeGreaterThan(1);
    expect(lines(w, "link_sent").some((line) => line.again === "no")).toBe(false);
    w.flows.cancel("run-1");
  });

  it("a mail seen on the page after a Vault-typed or named account's submit is counted: the retry's submit is not made (#afterFill)", async () => {
    // (the Vault fills the username, the form's own submit is pressed, and the site says a link was emailed)
    const site = linkSent();
    // (no policy: the device answers every request, so the Vault fills the username)
    const w = lab(site, { policy: undefined as never });
    w.errandStart(Join, errandOf());
    await w.until(() => lines(w, "link_sent").length > 0, 600);
    w.flows.cancel("run-1");
    site.open();
    const submits = lines(w, "submit").length;
    w.errandStart(Join, errandOf());
    await w.until(() => lines(w, "link_sent").some((line) => line.again === "no"), 600);
    expect(lines(w, "link_sent").some((line) => line.again === "no")).toBe(true);
    expect(lines(w, "submit")).toHaveLength(submits);
    w.flows.cancel("run-1");
  });

  it("G7 twin: a stop another try may change (a needs_step) is not remembered: the next attempt for the site runs as it did", async () => {
    const bare = new FakeSite({ home: { url: "https://www.example.com/", title: "Home", nodes: () => [text("Welcome")] } }, "home");
    const w = lab(bare);
    w.errandStart("https://www.example.com/", errandOf());
    await w.until(() => w.outcomes.length > 0, 600);
    w.errandStart("https://www.example.com/", errandOf());
    await w.until(() => w.outcomes.length > 1, 600);
    expect(lines(w, "start")).toHaveLength(2);
  });

  it("a second submit that would send the site's mail again, while the first is not used, is not made: the attempt waits on the look instead, and says so", async () => {
    const w = lab(linkSent());
    w.errandStart(Join, errandOf());
    await w.until(() => linkRequest(w) !== undefined, 600);
    // the attempt ends without the mail used (the person ended the look), and the model asks again within ten minutes
    w.flows.cancel("run-1");
    const typed = w.calls.filter((call) => call.op === "type").length;
    w.errandStart(Join, errandOf());
    await w.until(() => lines(w, "link_sent").some((line) => line.again === "no"), 600);
    expect(lines(w, "link_sent").some((line) => line.again === "no")).toBe(true);
    // (the email was typed again into the page, and the submit that would send the second mail was not made)
    expect(w.calls.filter((call) => call.op === "type").length).toBeLessThanOrEqual(typed + 1);
    expect(lines(w, "submit")).toHaveLength(1);
    w.flows.cancel("run-1");
  });
});

// ---- the start verdict and the account control, and the mail a "Continue with email" press sends

describe("the signed-in verdict at the start reads the person's own account control, and ends unknown rather than asking which way", () => {
  const Root = "https://www.example.com/";
  const Own = "me@example.com";
  const lines = (w: ReturnType<typeof world>, step: string) => w.logged.filter((line) => line.fields.step === step).map((line) => line.fields);
  const lab = (cloud: FakeSite, extra: Partial<Options> = {}) => world({ cloud, ownEmail: () => Own, ...extra });
  const errandOf = (): ErrandStart => ({ site: "example.com", bound: "brand", door: "signin_site" });
  const nav = Array.from({ length: 12 }, (_, at) => `  e${at + 20} link "Section ${at + 1}"`);
  const store = () => {
    const memory = new Map<string, unknown>();
    return new SignInPicks({ get: (key) => memory.get(key), put: (key, value) => void memory.set(key, value) });
  };
  /** A signed-in page whose only sign of the person is a link named for their handle, with the footer's bare provider links and no sign-out control or sign-in entry. */
  const signedInByHandle = (handle = "jackkim"): FakeSite =>
    new FakeSite(
      {
        home: {
          url: Root,
          title: "Example",
          nodes: () => [text("Welcome"), `  e1 link ${JSON.stringify(handle)}`, ...nav, '  e2 link "Apple"', '  e3 link "Facebook"', '  e4 link "Google"'],
        },
      },
      "home",
    );

  it("G8 a signed-in page with a link named for the person's handle and no learned label: the verdict is unknown, no way is asked, and no sign-in is attempted", async () => {
    const w = lab(signedInByHandle());
    w.errandStart(Root, errandOf());
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes).toEqual(["I could not tell whether you are signed in to example.com. Tell them so in one line, then end your reply."]);
    expect(lines(w, "verify")).toMatchObject([{ at: "start", result: "unknown", basis: "none" }]);
    expect(lines(w, "way")).toEqual([]);
    expect(lines(w, "told")).toMatchObject([{ outcome: "unknown" }]);
    expect(lines(w, "page").map((line) => line.kind)).toEqual(["site_other"]);
    expect(w.calls.filter((call) => ["click", "type", "fill_offer"].includes(call.op))).toEqual([]);
    expect(w.told.filter((frame) => frame.state === "open")).toEqual([]);
  });

  it("G8 the same page with the learned label of that link: signed in at the start, `already`, nothing pressed", async () => {
    const labels = store();
    labels.rememberLabels("example.com", ["jackkim"]);
    const w = lab(signedInByHandle(), { labels });
    w.errandStart(Root, errandOf());
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes).toEqual(["They were already signed in to example.com, checked on the site just now."]);
    expect(lines(w, "verify")).toMatchObject([{ at: "start", result: "signed_in", basis: "cue" }]);
    expect(lines(w, "way")).toEqual([]);
  });

  it("G8 a label learned for another handle, or for another site, is no sign of this person", async () => {
    const labels = store();
    labels.rememberLabels("example.com", ["someone"]);
    labels.rememberLabels("example.org", ["jackkim"]);
    const w = lab(signedInByHandle(), { labels });
    w.errandStart(Root, errandOf());
    await w.until(() => w.outcomes.length > 0, 600);
    expect(lines(w, "verify")).toMatchObject([{ at: "start", result: "unknown" }]);
  });

  it("G8 the person's own name in Personal Info names the account control too", async () => {
    const w = lab(signedInByHandle("Jack Kim"), { labels: store(), personNames: ["Jack Kim"] });
    w.errandStart(Root, errandOf());
    await w.until(() => w.outcomes.length > 0, 600);
    expect(lines(w, "verify")).toMatchObject([{ at: "start", result: "signed_in", basis: "cue" }]);
    // (a link that merely says a name the person does not have)
    const other = lab(signedInByHandle("Pat Lee"), { labels: store(), personNames: ["Jack Kim"] });
    other.errandStart(Root, errandOf());
    await other.until(() => other.outcomes.length > 0, 600);
    expect(lines(other, "verify")).toMatchObject([{ at: "start", result: "unknown" }]);
  });

  it("G8 a first name alone is no name of the person's: a byline or a profile link that says it is no account control", async () => {
    const w = lab(signedInByHandle("Jack"), { labels: store(), personNames: ["Jack"] });
    w.errandStart(Root, errandOf());
    await w.until(() => w.outcomes.length > 0, 600);
    expect(lines(w, "verify")).toMatchObject([{ at: "start", result: "unknown" }]);
    // (nor a full name that is too short to be one)
    const short = lab(signedInByHandle("Al B"), { labels: store(), personNames: ["Al B"] });
    short.errandStart(Root, errandOf());
    await short.until(() => short.outcomes.length > 0, 600);
    expect(lines(short, "verify")).toMatchObject([{ at: "start", result: "unknown" }]);
  });

  // A signed-in page whose account menu, once opened, shows the handle among its items; the page's own content (a feed's author, the site's navigation) is on it before and after.
  const withMenu = (): FakeSite => {
    const content = ['  e2 link "newauthor"', '  e3 link "Dashboard"', ...nav];
    return new FakeSite(
      {
        root: { url: Root, title: "Example", nodes: () => ['  e1 link "Sign in"', ...content], byAddress: true },
        email: { url: SIGN_IN, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "password", byAddress: true },
        password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" },
        inside: {
          url: "https://www.example.com/account",
          title: "Your account",
          nodes: () => ['  e1 button "Open account menu" [collapsed]', ...content],
          clicks: { "Open account menu": "opened" },
        },
        opened: {
          url: "https://www.example.com/account",
          title: "Your account",
          nodes: () => ['  e1 button "Open account menu" [expanded]', '  e60 link "jackkim"', '  e61 link "Settings"', '  e62 link "Log out"', ...content],
        },
      },
      "email",
    );
  };

  it("a verified sign-in learns the label from the account menu it opened, as a hash, and nothing from the page's content: no feed author, no navigation word, no text kept", async () => {
    const labels = store();
    const w = lab(withMenu(), { labels, policy: () => ({ hold: { state: "answering" }, answer: true }) });
    w.errandStart(SIGN_IN, errandOf());
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes[0]).toMatch(/^Signed in to example\.com/u);
    expect(labels.labelsOf("example.com")).toHaveLength(1);
    expect(labels.knowsLabel("example.com", "jackkim")).toBe(true);
    for (const content of ["newauthor", "Dashboard", "Settings", "Section 1"]) {
      expect(labels.knowsLabel("example.com", content), content).toBe(false);
    }
    expect(JSON.stringify([...labels.labelsOf("example.com")])).not.toMatch(/jackkim|newauthor|Dashboard/u);
    expect(labels.labelsOf("example.com")[0]).toMatch(/^[0-9a-f]{16}$/u);
  });

  it("a verified sign-in read from a sign-out control alone learns nothing: a page's content is no account control", async () => {
    const labels = store();
    const site = new FakeSite(
      {
        root: { url: Root, title: "Example", nodes: () => ['  e1 link "Sign in"', '  e2 link "Films"'], byAddress: true },
        email: { url: SIGN_IN, title: "Sign in", nodes: emailPage, needs: ["identifier"], submit: "password", byAddress: true },
        password: { url: SIGN_IN, title: "Sign in", nodes: passwordPage, needs: ["password"], submit: "inside" },
        inside: {
          url: "https://www.example.com/account",
          title: "Your account",
          nodes: () => ['  e1 link "newauthor"', '  e2 link "Dashboard"', '  e3 link "Films"', '  e4 link "Sign out"'],
        },
      },
      "email",
    );
    const w = lab(site, { labels, policy: () => ({ hold: { state: "answering" }, answer: true }) });
    w.errandStart(SIGN_IN, errandOf());
    await w.until(() => w.outcomes.length > 0, 600);
    expect(w.outcomes[0]).toMatch(/^Signed in to example\.com/u);
    expect(labels.labelsOf("example.com")).toEqual([]);
  });
});

describe('a typed email\'s submit through "Continue with email" is a mail sent; the same button that only reveals the form is not', () => {
  const Own = "me@example.com";
  const lines = (w: ReturnType<typeof world>, step: string) => w.logged.filter((line) => line.fields.step === step).map((line) => line.fields);
  const lab = (cloud: FakeSite, extra: Partial<Options> = {}) =>
    world({
      cloud,
      ownEmail: () => Own,
      policy: (frame) =>
        frame.field === "username" ? { hold: { state: "needs_you", why: "not_exact_site" } } : { hold: { state: "needs_you", why: "no_seed" }, clear: true },
      ...extra,
    });
  // Perplexity's shape: the email field first, its "Continue with email" disabled until the field has a value; the press sends the mail.
  const perplexity = (): FakeSite =>
    new FakeSite(
      {
        email: {
          url: "https://www.example.com/login",
          title: "Sign in",
          nodes: (typed) => [
            field("e1", "textbox", "Email", "fills-username", typed.has("identifier")),
            typed.has("identifier") ? button("e2", "Continue with email") : '  e2 button "Continue with email" [disabled]',
          ],
          needs: ["identifier"],
          clicks: { "Continue with email": "sent" },
          clicksNeed: ["identifier"],
        },
        // (the page after the press asks for a code and says nothing of a link sent: only the press itself tells the run a mail went out)
        sent: { url: "https://www.example.com/login/code", title: "Enter your code", nodes: codePage, needs: ["code"], submit: "sent" },
      },
      "email",
    );

  it("the press of `Continue with email` that submits a typed address counts as the mail sent: the run's second press for the site within ten minutes is not made, and the record says it waited", async () => {
    const site = perplexity();
    const w = lab(site);
    const errand: ErrandStart = { site: "example.com", bound: "brand", door: "signin_site" };
    w.errandStart("https://www.example.com/login", errand);
    await w.until(() => w.calls.some((call) => call.op === "click" && call.args.name === "Continue with email"), 120);
    const pressedOnce = () => w.calls.filter((call) => call.op === "click" && call.args.name === "Continue with email").length;
    expect(pressedOnce()).toBe(1);
    // the attempt ends with the mail unused and the model signs in again for the site, from its email page
    w.flows.cancel("run-1");
    site.current = "email";
    site.typed.clear();
    w.errandStart("https://www.example.com/login", errand);
    await w.until(() => lines(w, "link_sent").some((line) => line.again === "no"), 120);
    expect(lines(w, "link_sent").some((line) => line.again === "no")).toBe(true);
    expect(pressedOnce()).toBe(1);
    w.flows.cancel("run-1");
  });

  it("the same button on a page whose form is not filled yet only reveals it: no mail is counted, and the press is made again", async () => {
    // (a site that keeps its email form behind a "Continue with email" button: nothing is typed on the page when it is pressed)
    const revealing = new FakeSite(
      {
        start: {
          url: "https://www.example.com/login",
          title: "Sign in",
          nodes: () => [button("e1", "Continue with email")],
          clicks: { "Continue with email": "form" },
        },
        form: {
          url: "https://www.example.com/login",
          title: "Sign in",
          nodes: (typed) => [field("e2", "textbox", "Email", "fills-username", typed.has("identifier")), button("e3", "Send me a code")],
          needs: ["identifier"],
          submit: "code",
        },
        code: { url: "https://www.example.com/login/code", title: "Check your email", nodes: () => [text("Check your inbox for your sign-in link")] },
      },
      "start",
    );
    const w = lab(revealing);
    w.errandStart("https://www.example.com/login", { site: "example.com", bound: "brand", door: "signin_site" });
    await w.until(() => w.calls.some((call) => call.op === "click" && call.args.name === "Continue with email"), 120);
    await w.until(() => w.calls.some((call) => call.op === "type"), 120);
    expect(lines(w, "link_sent").some((line) => line.again === "no")).toBe(false);
    w.flows.cancel("run-1");
  });
});
