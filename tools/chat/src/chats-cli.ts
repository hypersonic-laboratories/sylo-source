// `pnpm chat people chats-run --user <a> --with <b>`: two dev users, each on a scripted phone (./chats-phone.ts), write to each other through a deployment's real
// edge and backend, and the run says for each step what it saw (./chats-path.ts). `chats-home-run` is the same two with the first one's Sylo moved to a scripted
// computer of theirs mid-chat (./chats-home.ts). Staging, a dev environment or a local stack, as every step of `people`. The run sheet is docs/ops/chats-run.md.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SyloCrypto } from "@sylo/crypto";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { HomePath } from "./chats-home.ts";
import { ChatsPath, type PhoneSide, type StoredFile, type Watched } from "./chats-path.ts";
import { ChatPhone, given, phoneFile, savedPhone, settleLockOut, stored } from "./chats-phone.ts";
import { ChatServer } from "./chats-server.ts";
import { apiFor, serverOf } from "./credentials.ts";
import { unlockLog } from "./device.ts";
import { LabClient } from "./lab-client.ts";
import { address, deploymentOf, type Environment } from "./options.ts";
import { PeopleError, type PeopleStore, ScriptedPerson } from "./people.ts";
import { PeopleBackend } from "./people-backend.ts";
import { identityLine, loadTestBuild, PeopleDevice } from "./people-device.ts";
import { PeersSigner, RequestsPerson } from "./people-requests.ts";
import { refuseProduction } from "./people-requests-cli.ts";
import { DevSession, type Files, SignInError } from "./sign-in.ts";

/** What a scripted phone calls itself in `hello`, and how long one wait on that connection lasts. */
const CHATS_CLIENT = "sylo-chat-chats/0.1.0";
const CONNECT_MS = 30_000;

export interface ChatsRun {
  readonly env: Environment;
  readonly api: string | undefined;
  readonly user: string;
  readonly other: string;
  /** Where a local stack writes its logs, what its stand-in for the push service was asked to send and its databases' files (docs/ops/chats-run.md). */
  readonly watch?: string;
  /** A file a deployment's edge events go to while the run runs (`pnpm edge:tail`), for its log step. */
  readonly tail?: string;
  /** For `chats-home-run`: wait out the 10 minutes of rule 32 for real, for the bell with no nudge. */
  readonly bound?: boolean;
}

export interface ChatsIo {
  readonly home: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly files: Files;
  readonly store: PeopleStore;
  readonly say: (line: string) => void;
}

/** A dev user signed in on their phone. The account begins with it: one that began on a terminal has no key that can lock a phone out. */
export async function phoneOf(run: Pick<ChatsRun, "env" | "api">, user: string, io: ChatsIo): Promise<PhoneSide> {
  const { env } = run;
  const api = apiFor({ env, api: run.api, environ: io.environ, home: io.home });
  if (api === undefined) {
    throw new SignInError("the chat run signs in at a backend: give its address with --api or SYLO_API_URL");
  }
  refuseProduction(api);
  const server = serverOf(io.environ);
  const options = { environment: deploymentOf(env), allowTestInputs: true, ...(server === undefined ? {} : { server }) };
  const crypto = SyloCrypto.instantiate(await loadTestBuild(), options);
  const place = { files: io.files, path: phoneFile(io.home, env), user };
  const { keys, genesis } = savedPhone(crypto, place, Date.now());
  const session = new DevSession({ home: io.home, env, user, api, files: io.files, identity: () => Promise.resolve(keys.device.info().identity) });
  let device: PeopleDevice | undefined;
  const backend = new PeopleBackend({ api, backendToken: async () => (await session.token()).backendToken }, (request) => {
    if (device === undefined) {
      throw new PeopleError("a write before the chain was read");
    }
    return device.prove(request, Date.now());
  });
  if ((await session.token()).account === undefined) {
    const began = await backend.postHead(genesis);
    if (!began.ok && began.code === "head_conflict") {
      throw new PeopleError(`${user}'s account began on another device, so no phone here holds its keys: the chat run needs dev users of its own`);
    }
    stored(began, `${user}'s first head`);
    await session.renewed();
  }
  const heads = stored(await backend.heads(), `${user}'s chain`);
  settleLockOut(keys, place, heads);
  const opened = PeopleDevice.open({ crypto, test: crypto, keys, heads });
  ({ device } = given(opened, `${user}'s stored chain`));
  const person = new ScriptedPerson({ user, device, backend, store: io.store, linkHost: STAGING_LINK_HOST, lineMaker: identityLine });
  person.remembered();
  const phone = new ChatPhone({ keys, device, backend, place });
  await phone.register();
  const log = unlockLog({ api, backendToken: async () => (await session.token()).backendToken });
  // What the app says over its own connection: which contacts and blocks the person has now, each as the script keeps it.
  const tells = async (): Promise<void> => {
    await person.pinsAgain();
    const signer = new PeersSigner({ crypto, device: keys, chain: phone.device.chain, log });
    const credentials = { source: session.source, userId: user, token: async () => (await session.token()).edgeToken, signer: () => Promise.resolve(signer) };
    const line = await LabClient.connect({ url: edgeOf(run.env, io), credentials, timeoutMs: CONNECT_MS, client: CHATS_CLIENT });
    try {
      await new RequestsPerson({ person, line, signer, waitMs: CONNECT_MS }).ready();
    } finally {
      line.close();
    }
  };
  return { person, phone, tells };
}

/** The edge's address for a connection to the person's Sylo; never production's. */
function edgeOf(env: Environment, io: ChatsIo): string {
  const url = address(env, undefined, io.home);
  refuseProduction(url);
  return url;
}

/** Runs the whole path between two phones; whether every step passed. */
export async function runChats(run: ChatsRun, io: ChatsIo): Promise<boolean> {
  const url = new URL(edgeOf(run.env, io));
  const server = new ChatServer({ edge: `${url.protocol === "wss:" ? "https" : "http"}://${url.host}` });
  const [a, b] = [await phoneOf(run, run.user, io), await phoneOf(run, run.other, io)];
  return await new ChatsPath({ a, b, server, say: io.say, watched: watchedOf(run, io) }).run();
}

/** Runs the path with the first user's Sylo on their computer; whether every step that ran passed. */
export async function runChatsHome(run: ChatsRun, io: ChatsIo): Promise<boolean> {
  const url = new URL(edgeOf(run.env, io));
  const edge = `${url.protocol === "wss:" ? "https" : "http"}://${url.host}`;
  const server = new ChatServer({ edge });
  const [a, b] = [await phoneOf(run, run.user, io), await phoneOf(run, run.other, io)];
  return await new HomePath({ a, b, server, edge, say: io.say, watched: watchedOf(run, io), bound: run.bound === true }).run();
}

/** What the run looks at beside the routes: a local stack's logs, pushes and databases, or a deployment's edge events as a tail wrote them. */
function watchedOf({ watch, tail }: Pick<ChatsRun, "watch" | "tail">, io: ChatsIo): Watched {
  const reads = (path: string): string => {
    try {
      return io.files.readText(path);
    } catch {
      return "";
    }
  };
  if (watch === undefined) {
    return tail === undefined ? {} : { logs: () => [reads(tail)] };
  }
  return {
    logs: () => [reads(join(watch, "edge.log")), reads(join(watch, "backend.log"))],
    pushes: () => reads(join(watch, "pushes.jsonl")),
    stored: () => [...storedIn(join(watch, "edge-state"), "edge"), ...storedIn(join(watch, "postgres"), "backend")],
  };
}

/** Every file a local stack's database keeps under `folder`, as bytes; none where it keeps nothing there. */
export function storedIn(folder: string, place: StoredFile["place"]): StoredFile[] {
  let names: string[];
  try {
    names = readdirSync(folder, { recursive: true, encoding: "utf8" });
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      return [{ place, bytes: readFileSync(join(folder, name)) }];
    } catch {
      // A folder, or a file the database took away meanwhile.
      return [];
    }
  });
}
