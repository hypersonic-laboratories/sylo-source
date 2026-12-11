// The lab device joining an existing account as a full device, through the normal pairing (crypto objects spec, rules 105 to 113; backend API
// spec, rules 127 to 133), as a new phone does: this terminal is the joiner and shows the code, the person types or scans it on a phone that is
// already signed in, sees "Debug terminal" and where it was seen, and approves with their presence key. Nothing here signs in: a joiner has no
// session, and the pairing gives it one. The device is a dev device (its keys are a file in ~/.sylo), which staging's and a local verifier accept and
// production's refuse (rule 63), so the join cannot work on production whatever this tool is told.
import { rmSync } from "node:fs";
import { DevDevice, SyloCrypto } from "@sylo/crypto";
import { PAIRING_APPROVAL_MS, PAIRING_CODE_MS } from "@sylo/protocol/api/pairing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { writeCode, writeLink } from "@sylo/protocol/pairing-code";
import { loadCore } from "./core-module.ts";
import { LabBackend, LabError, type Polled } from "./lab-backend.ts";
import { LAB_ENVIRONMENTS, type LabRecord, labFile, readLab, writeLab } from "./lab-store.ts";
import { deploymentOf, type Environment } from "./options.ts";
import { diskFiles, type Files, SignInError } from "./sign-in.ts";

const POLL_MS = 2000;
const TICKET_BYTES = 32;
/** How long the person has, from the first code, to type it and approve. */
const JOIN_MS = 10 * 60_000;
const OFFLINE_MS = 60_000;
const LIMITED_MS = 10_000;
/** A backend that keeps limiting a join this many times in a row ends it: a limit only delays, but not for ever. */
const MAX_LIMIT_WAITS = 30;
/** The head the transfer carries lands in the chain the backend serves within this long. */
const HEAD_WAIT_MS = 15_000;

/** The link host a staging code's QR names (pairing code spec, rule 8); a local run shows its code alone. */
function linkHostFor(env: Environment): string | undefined {
  return env === "staging" ? STAGING_LINK_HOST : undefined;
}

function linkFor(env: Environment, code: string): string | undefined {
  const host = linkHostFor(env);
  if (host === undefined) {
    return undefined;
  }
  const link = writeLink("pairing", host, code);
  return link.ok ? link.url : undefined;
}

export interface Shown {
  /** `K7MPQ-9WX4J`: what the person types on the phone that approves. */
  readonly display: string;
  /** The pairing link a QR holds, where this environment has a link host. */
  readonly link: string | undefined;
  /** When this code stops working; a new one replaces it then. */
  readonly expires: number;
}

export interface JoinInput {
  readonly home: string;
  readonly env: Environment;
  readonly api: string;
  /** The edge's http origin, for the place token. */
  readonly edge: string;
  /** The edge's websocket address, kept so later commands reach it without `--url`. */
  readonly url?: string;
  /** What the person's device list shows this device as. */
  readonly label: string;
  /** Told each code to show, a new one each time the last stops working. */
  readonly shown: (code: Shown) => void;
  /** Told once the offer is in and the person is to approve on their phone. */
  readonly waiting: () => void;
  readonly files?: Files;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly random?: (length: number) => Uint8Array;
  /** Gives up after this long (default 10 minutes). */
  readonly timeoutMs?: number;
}

/** Why a join ended, in words the person can act on. */
export class JoinEnded extends SignInError {
  readonly code: string;

  constructor(code: string, message: string, options?: { readonly cause: unknown }) {
    super(message, options);
    this.code = code;
  }
}

const REASONS: Readonly<Record<string, string>> = {
  declined: "you declined it on your phone",
  expired: "the pairing ran out before it was approved",
  pairing_not_found: "the pairing ran out before it was approved",
  head_conflict: "another device changed the account's device list first: join again",
  wrong_code: "the code typed on the phone wasn't this one",
  rate_limited: "the backend asked this computer to wait too long",
  network: "the backend couldn't be reached",
  pending:
    "this computer couldn't tell whether the device was added, so its keys are kept. Run `lab status` in a minute; if that says the join didn't finish, run `lab forget` and join again",
};

function ended(code: string, cause?: unknown): JoinEnded {
  return new JoinEnded(code, `the join ended: ${REASONS[code] ?? code}`, cause === undefined ? undefined : { cause });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Pairing = ReturnType<SyloCrypto["createPairing"]>["pairing"];

/** The seams of one join: the crypto core, the backend, the clock and the ticket that ties this terminal's requests to its pairing. */
interface Run {
  readonly input: JoinInput;
  readonly files: Files;
  readonly core: SyloCrypto;
  readonly backend: LabBackend;
  readonly wait: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly ticket: Uint8Array;
}

/** How long to wait out a `rate_limited` (rule 127): its `Retry-After`, from a second to a minute. */
function limitedFor(error: LabError): number {
  return Math.min(Math.max(error.retryAfter ?? LIMITED_MS, 1000), 60_000);
}

/** One lab device per environment per computer: a second join would replace the first one's keys, leaving it listed on the phone with no keys behind it. */
function refuseSecondDevice(input: JoinInput): void {
  if (readLab(input.files ?? diskFiles, input.home, input.env) !== undefined) {
    throw new SignInError(
      `this computer already has a lab device for ${input.env}: run \`lab forget\` first (and remove it from your phone's device list), or use it`,
    );
  }
}

/** Joins the account the person's phone approves, and keeps the device in the lab file. Resolves with the record; rejects with `JoinEnded` or `SignInError`. */
export async function joinLab(input: JoinInput): Promise<LabRecord> {
  if (!(LAB_ENVIRONMENTS as readonly string[]).includes(input.env)) {
    throw new SignInError("the lab device joins staging, the personal dev environment or a local stack only");
  }
  refuseSecondDevice(input);
  const now = input.now ?? Date.now;
  const random = input.random ?? ((length: number) => crypto.getRandomValues(new Uint8Array(length)));
  const run: Run = {
    input,
    files: input.files ?? diskFiles,
    core: SyloCrypto.instantiate(await loadCore(), { environment: deploymentOf(input.env) }),
    backend: new LabBackend({ api: input.api, edge: input.edge, ...(input.fetch === undefined ? {} : { fetch: input.fetch }) }),
    wait: input.wait ?? sleep,
    now,
    ticket: random(TICKET_BYTES),
  };
  try {
    const answered = await show(run, now() + (input.timeoutMs ?? JOIN_MS));
    const { pairing, id } = answered;
    const finished = pairing.finish({ peer: answered.share, now: now() });
    const offered = finished.ok ? pairing.offerDevDevice({ label: input.label }) : finished;
    if (!offered.ok) {
      throw ended(offered.code);
    }
    const entryId = offered.entry.id;
    if (!(entryId instanceof Uint8Array)) {
      throw ended("invalid_object");
    }
    const place = await limited(run, () => run.backend.place());
    await limited(run, () => run.backend.offer(id, { ticket: run.ticket, offer: offered.box, place }));
    input.waiting();
    const claimed = await untilClaimed(run, id);
    return await claim({ ...run, pairing, entryId, transfer: claimed.transfer, session: claimed.session });
  } catch (error) {
    throw error instanceof LabError ? ended(error.code) : error;
  } finally {
    run.ticket.fill(0);
    run.core.dropAll();
  }
}

/** The code to show for a pairing the backend gave `lookup` to, and its link where the environment has a link host. */
function shownCode(env: Environment, lookup: string, secret: string, expires: number): Shown {
  const written = writeCode(lookup, secret);
  if (!written.ok) {
    throw ended("unexpected");
  }
  return { display: written.display, link: linkFor(env, written.code), expires };
}

/** Shows a code until the phone answers it, a new pairing and code each time one lapses unanswered; the answer, with the pairing it answered. */
async function show(run: Run, giveUpAt: number): Promise<{ readonly pairing: Pairing; readonly id: Uint8Array; readonly share: Uint8Array }> {
  for (;;) {
    if (run.now() >= giveUpAt) {
      throw ended("expired");
    }
    const exp = run.now() + PAIRING_CODE_MS;
    const made = run.core.createPairing({ kind: "device", me: "joiner", exp });
    const posted = await limited(run, () => run.backend.post({ id: made.id, exp, share: made.share, ticket: run.ticket }));
    run.input.shown(shownCode(run.input.env, posted.lookup, made.secret, exp));
    const answered = await untilAnswered(run, made.id, exp);
    if (answered === "lapsed") {
      made.pairing.drop();
    } else if (answered.state === "answered" && answered.share !== undefined) {
      return { pairing: made.pairing, id: made.id, share: answered.share };
    } else {
      throw ended(answered.state === "declined" ? "declined" : "unexpected");
    }
  }
}

/** Runs `ask`, waiting out each `rate_limited` (rule 127) as the app does: a limit only delays a join. */
async function limited<T>(run: Run, ask: () => Promise<T>): Promise<T> {
  for (let waits = 0; ; waits += 1) {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof LabError) || error.code !== "rate_limited" || waits >= MAX_LIMIT_WAITS) {
        throw error instanceof LabError && error.code === "rate_limited" ? ended("rate_limited") : error;
      }
      await run.wait(limitedFor(error));
    }
  }
}

/**
 * One poll of the pairing in hand every two seconds: what the backend said when it said something, `undefined` for a limit waited out or a
 * backend not reached yet (reached again within a minute, or the join ends as `network`), and the refusal otherwise.
 */
async function pollOnce(run: Run, id: Uint8Array, offline: { since: number | undefined }): Promise<Polled | undefined> {
  await run.wait(POLL_MS);
  try {
    const polled = await run.backend.poll(id, run.ticket);
    offline.since = undefined;
    return polled;
  } catch (error) {
    if (!(error instanceof LabError)) {
      throw error;
    }
    if (error.code === "rate_limited") {
      await run.wait(limitedFor(error));
      return undefined;
    }
    if (error.code !== "network") {
      throw error;
    }
    offline.since ??= run.now();
    if (run.now() - offline.since >= OFFLINE_MS) {
      throw ended("network");
    }
    return undefined;
  }
}

/** Polls the pairing this terminal shows until the phone answers it, or its code lapsed with no one on it. */
async function untilAnswered(run: Run, id: Uint8Array, exp: number): Promise<Polled | "lapsed"> {
  const offline = { since: undefined as number | undefined };
  for (;;) {
    const isLapsed = run.now() >= exp;
    let polled: Polled | undefined;
    try {
      polled = await pollOnce(run, id, offline);
    } catch (error) {
      // A pairing the backend dropped once its code ran out is not an error: a new one is shown.
      if (!(error instanceof LabError && error.code === "pairing_not_found" && isLapsed)) {
        throw error;
      }
      return "lapsed";
    }
    if (polled !== undefined && polled.state !== "open") {
      return polled;
    }
    if (isLapsed) {
      return "lapsed";
    }
  }
}

/** Polls until the person approved (the poll that finds it so claims it) or said no. */
async function untilClaimed(run: Run, id: Uint8Array): Promise<{ readonly transfer: Uint8Array; readonly session: NonNullable<Polled["session"]> }> {
  const until = run.now() + PAIRING_APPROVAL_MS;
  const offline = { since: undefined as number | undefined };
  while (run.now() < until) {
    let polled: Polled | undefined;
    try {
      polled = await pollOnce(run, id, offline);
    } catch (error) {
      throw error instanceof LabError && error.code === "pairing_not_found" ? ended("expired") : error;
    }
    if (polled?.state === "declined") {
      throw ended("declined");
    }
    if (polled?.state === "claimed") {
      if (polled.transfer === undefined || polled.session === undefined) {
        throw ended("unexpected");
      }
      return { transfer: polled.transfer, session: polled.session };
    }
  }
  throw ended("expired");
}

interface Claim extends Run {
  readonly pairing: Pairing;
  readonly entryId: Uint8Array;
  readonly transfer: Uint8Array;
  readonly session: NonNullable<Polled["session"]>;
}

/**
 * The claim (backend API spec, rule 133): the account's chain read with the new session, the transfer opened against it, the file kept, the
 * transfer's head stored, and the device registered. The file is kept first, marked `pending`, so a crash or a lost connection after the head
 * landed leaves keys this computer can still use, never keys that were lost: the file is deleted only when the head is known not to be in the chain.
 * A pending file is finished by the next command that finds the device listed (`openLab`), and refused, with what to do, when it isn't.
 */
async function claim(c: Claim): Promise<LabRecord> {
  const token = c.session.backendToken;
  const chain = await c.backend.chain(token);
  const at = chain.findIndex((head) => lists(c.core, head, c.entryId));
  const opened = c.pairing.openTransfer({ box: c.transfer, heads: at < 0 ? chain : chain.slice(0, at) });
  if (!opened.ok) {
    throw ended(opened.code);
  }
  if (opened.joined !== "device" || !(opened.device instanceof DevDevice)) {
    throw ended("invalid_object");
  }
  const { device, summary } = opened;
  opened.chain.drop();
  const record: LabRecord = {
    v: 1,
    env: c.input.env,
    api: c.input.api,
    ...(c.input.url === undefined ? {} : { url: c.input.url }),
    account: encodeBase64url(summary.account),
    device: encodeBase64url(c.entryId),
    label: c.input.label,
    file: encodeBase64url(device.export()),
    pin: { seq: summary.seq, head: encodeBase64url(summary.head) },
    session: c.session.session,
    joined: c.now(),
    pending: true,
  };
  writeLab(c.files, c.input.home, record);
  if (at < 0) {
    await storeHead(c, token, opened.head);
  }
  const { pending: _pending, ...joined } = record;
  writeLab(c.files, c.input.home, joined);
  // The device is on the account now. Its registration says only what platform it runs on: a failure of it never undoes or hides the join.
  await register(c, token, device, summary).catch(() => undefined);
  return joined;
}

/** A refusal that says the head didn't land (the backend answered, and said no): everything but a failure to reach it or to understand it. */
function isRefusal(error: unknown): boolean {
  return error instanceof LabError && error.code !== "network" && error.code !== "unexpected" && error.code !== "rate_limited";
}

/**
 * Stores the transfer's head. A refusal deletes the file (the device isn't on the account). A failure to reach the backend asks the chain whether
 * the head landed anyway: if it did the join carries on, if it didn't the file goes, and if that can't be told either, the pending file stays.
 */
async function storeHead(c: Claim, token: string, head: Uint8Array): Promise<void> {
  try {
    await c.backend.postHead(token, head);
    return;
  } catch (error) {
    if (isRefusal(error)) {
      rmSync(labFile(c.input.home, c.input.env), { force: true });
      throw error;
    }
    const heads = await c.backend.chain(token).catch(() => undefined);
    if (heads === undefined) {
      throw ended("pending", error);
    }
    if (!heads.some((each) => lists(c.core, each, c.entryId))) {
      rmSync(labFile(c.input.home, c.input.env), { force: true });
      throw error;
    }
  }
}

/** Waits for the transfer's head to show in the chain the backend serves, then registers the device by its own proof (rule 24). */
async function register(
  c: Claim,
  token: string,
  device: DevDevice,
  summary: { readonly account: Uint8Array; readonly seq: number; readonly head: Uint8Array },
): Promise<void> {
  const until = c.now() + HEAD_WAIT_MS;
  let heads = await c.backend.chain(token);
  while (heads.length <= summary.seq) {
    if (c.now() >= until) {
      throw ended("head_missing");
    }
    await c.wait(POLL_MS);
    heads = await c.backend.chain(token);
  }
  const chained = c.core.openChain({ heads, pinned: summary });
  if (!chained.ok) {
    throw ended(chained.code);
  }
  const last = chained.chain.last();
  chained.chain.drop();
  if (!lists(c.core, heads[heads.length - 1] ?? new Uint8Array(), c.entryId)) {
    throw ended("head_missing");
  }
  const prove = (request: { method: string; target: string; body: Uint8Array }): Uint8Array => {
    const proof = device.sign("request-proof", { account: last.account, bundle: last.head, request: c.core.requestDigest(request), at: c.now() }, "background");
    if (!proof.ok) {
      throw ended(proof.code);
    }
    return proof.signed;
  };
  await c.backend.register(token, c.entryId, "terminal", prove);
}

/** Whether `head` lists the device `id`: how the transfer's head is told apart from those before it. */
export function lists(core: SyloCrypto, head: Uint8Array, id: Uint8Array): boolean {
  const decoded = core.decodeObject("bundle", head);
  const devices = decoded.ok && Array.isArray(decoded.object.devices) ? decoded.object.devices : [];
  return devices.some((entry) => {
    const each = typeof entry === "object" && entry !== null && !Array.isArray(entry) && !(entry instanceof Uint8Array) ? Reflect.get(entry, "id") : undefined;
    return each instanceof Uint8Array && encodeBase64url(each) === encodeBase64url(id);
  });
}
