// The steps of `pnpm chat people` that need the person's Sylo: its lists, and the requests and questions between people (./people-requests.ts), with the whole path
// between two dev users (./people-path.ts). They run between bench and dev test accounts alone, on staging or a dev environment, and on nothing else: a name of
// another kind, another environment, production's address and a lab device of somebody's own account are each refused before anything is signed in or sent.
import { PRODUCTION_BACKEND, PRODUCTION_EDGE_HOST } from "@sylo/protocol/deployments";
import { LAB_DEVICE_SETTING } from "./credentials.ts";
import { type Environment, UsageError } from "./options.ts";
import { day, PeopleError, short } from "./people.ts";
import type { PersonReason } from "./people-backend.ts";
import type { RequestsPerson, Said } from "./people-requests.ts";

/** Each step with the arguments it takes. */
export const REQUEST_ARITY = {
  requests: 0,
  request: 1,
  take: 1,
  decline: 1,
  answer: 2,
  withdraw: 1,
  tell: 2,
  ask: 2,
  mute: 1,
  unmute: 1,
  unblock: 1,
  report: 1,
  "requests-run": 0,
} as const;
export type RequestStep = keyof typeof REQUEST_ARITY;

export const isRequestStep = (step: string): step is RequestStep => Object.hasOwn(REQUEST_ARITY, step);

/** Why somebody is reported, as the app's sheet offers it (the people spec, rule 5). */
export const REASONS = ["spam", "harassment", "hate", "sexual", "violence", "self_harm", "impersonation", "other"] as const satisfies readonly PersonReason[];

/** A bench or dev test account's name, as `DEV_SIGN_IN_KEYS` lists them. */
const TEST_USER = /^(?:bench|dev)-[A-Za-z0-9_-]+$/u;

/** Refuses, before anything is signed in, a run that isn't between test accounts; the steps through a Sylo run on staging or a dev environment alone. */
export function mustBeTestRun(input: {
  readonly env: Environment;
  readonly step: string;
  readonly users: readonly (string | undefined)[];
  readonly environ: Readonly<Record<string, string | undefined>>;
}): void {
  if (input.env === "local") {
    if (isRequestStep(input.step)) {
      throw new UsageError(`${input.step} runs on staging or a dev environment: --env staging or --env dev`);
    }
    return;
  }
  const other = input.users.find((user) => user !== undefined && !TEST_USER.test(user));
  if (other !== undefined) {
    throw new UsageError(`${other} isn't a bench or dev test account's name (bench-… or dev-…), and the People steps run as no other`);
  }
  if (input.environ[LAB_DEVICE_SETTING] === "1") {
    throw new UsageError(`${LAB_DEVICE_SETTING} signs in as a person's own account, which the People steps never act for: unset it`);
  }
}

const PRODUCTION: readonly string[] = [PRODUCTION_EDGE_HOST, new URL(PRODUCTION_BACKEND).hostname];

/** Refuses production's backend and edge, where dev sign-in is off as well: no step here goes near a real person's account. */
export function refuseProduction(address: string): void {
  if (PRODUCTION.includes(new URL(address).hostname.replace(/\.$/u, ""))) {
    throw new UsageError("that is production's address: the People steps run on staging, a dev environment or a local stack");
  }
}

/** What came of words said in chat, as a step tells it. */
async function told(me: RequestsPerson, said: Said): Promise<string[]> {
  if (said.kind === "replied") {
    throw new PeopleError(`${me.user}'s Sylo answered in the chat with ${said.length} characters and sent nothing`);
  }
  if (said.kind === "asks") {
    const words = me.person.shown(me.words(said.approval)?.text ?? "");
    return [`a card asks first: ${words}`, `answer it as ${me.user} with pnpm chat --approve --card ${said.approval.cardId}, or --decline`];
  }
  await me.gone();
  return [me.shown(me.find(said.card.id))];
}

/** Runs one step on a connection that is ready, and gives the lines it says. */
export async function requestStep(me: RequestsPerson, step: RequestStep, args: readonly string[], reason: PersonReason = "other"): Promise<string[]> {
  const [first = "", second = ""] = args;
  switch (step) {
    case "requests":
      return await me.listed();
    case "request": {
      await me.open();
      const held = me.find(first);
      const todo = me.todoOf(held.card.id);
      const ends = held.card.exp === undefined ? [] : [`runs out ${day(held.card.exp)}`];
      return [me.shown(held), ...ends, ...(todo === undefined ? [] : [`on the to-do list as ${short(todo.id)}`])];
    }
    case "take":
      return [me.shown(await me.answers(first, "todo"))];
    case "decline":
      return [me.shown(await me.answers(first, "not_now"))];
    case "answer":
      me.person.writes(second);
      return [me.shown(await me.answers(first, "reply", second))];
    case "withdraw":
      return [me.shown(await me.answers(first, "withdraw"))];
    case "tell":
    case "ask":
      return await told(me, await me.sends(step === "ask" ? "ask" : "request", me.person.testContact(first), second));
    case "mute":
    case "unmute": {
      const { account, name } = me.person.testContact(first);
      await me.mute(account, step === "mute");
      return [step === "mute" ? `muted ${name}: what they send comes and alerts nobody` : `unmuted ${name}`];
    }
    case "unblock": {
      const { account, lines } = await me.person.unblock(first);
      return [...lines, ...(await me.handOver(account))];
    }
    case "report":
      return await me.report(first, reason);
    case "requests-run":
      throw new PeopleError("the whole path takes two users: --user <a> --with <b>");
  }
}
