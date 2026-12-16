import type { HostDetails, HostState } from "@sylo/loop/hosts";
import { CAP_NAMES, type Cap, type Speech } from "@sylo/protocol/client/caps";
import { encodeServerFrame, type Phase } from "@sylo/protocol/client/codec";
import {
  hostStates,
  MAX_LOCALE,
  RETURN_SCHEME,
  type RemoteReadiness,
  type Role,
  remoteReadinessSchema,
  type ServerFrame,
  VIEW_HANDS_MINOR,
} from "@sylo/protocol/client/frames";
import { hostChannelKinds } from "@sylo/protocol/data-plane";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { CLIENT_KINDS, type ClientKind } from "./analytics/events.ts";
import { type DesktopPlatform, type DeviceAgent, type DeviceKind, deviceAgentRead, deviceAgentText } from "./connect.ts";
import type { KeptChannel } from "./remote-stream.ts";
import type { VaultConn } from "./web-vault-connection.ts";

/**
 * What a connection keeps in its attachment, which survives hibernation: whose it is and the minor it speaks, its phase, for an open client
 * connection whose sync waits for keys (your Sylo is sealed) the `afterSeq` its replay starts after, and for a host's, which host it is and what
 * it said of itself. A host's label is the person's content: it's kept here, with its connection, and never in storage (rule 79).
 */
interface Attachment {
  readonly phase: Phase;
  readonly role: Role;
  readonly minor: number;
  /**
   * The capabilities its `welcome` named, as places in this version's `CAP_NAMES` (as a host's ops are kept), so the attachment stays far under its 2 KiB; present,
   * even when empty, exactly when its `hello` carried `caps` and the connection speaks `CAPS_MINOR` (client protocol, rule 10).
   */
  readonly caps?: readonly number[];
  readonly syncAfter?: number;
  /** A host's connection: its own id for this connection, so a newer one can tell itself from the one it replaces. */
  readonly connection?: string;
  readonly hostId?: string;
  readonly host?: HostDetails;
  /** A companion's connection: the grant its edge token named, and once its hello came, its challenge, `afterSeq` and zone (rule 250). */
  readonly grant?: string;
  readonly challenge?: string;
  readonly afterSeq?: number;
  readonly zone?: string;
  /** The zone a client's hello said, kept with its connection so a Sylo that wakes from hibernation still knows where the device is when the person acts from it. */
  readonly helloZone?: string;
  /** The language and region its hello said (rule 990), kept with the zone until the proof opens the connection. */
  readonly locale?: string;
  /** The devices whose session intents this connection sent, so a device's removal closes it (rule 258). */
  readonly signers?: readonly string[];
  /** When a client's connection was accepted (epoch milliseconds): how long it went before a device proved it is counted from here, across hibernation. */
  readonly acceptedAt?: number;
  /** The kind of client an unproven connection's hello named (`clientOf`), for the log of its proof or its end after hibernation; dropped at the proof. */
  readonly helloClient?: ClientKind;
  /**
   * For each of `signers`, at its place, the key id of the key that signed its session intent (crypto objects spec, rule 52), or "" where
   * none was kept: what decides whether a rotation keeps the connection. Absent on a connection opened before it was kept.
   */
  readonly signerKeys?: readonly string[];
  /** The connection has stills on (rule 868): kept here so a Sylo that wakes from hibernation still knows who watches. */
  readonly thumbs?: true;
  /** The app on this connection said it is hidden (rule 1018), and when the edge heard it (epoch milliseconds): the connection is open, and nobody is looking through it. */
  readonly hidden?: number;
  /** The client's hello named a store build (`hello.client` starts `sylo-app-store/`): kept so a Sylo that wakes from hibernation still knows which device a message came from. */
  readonly store?: true;
  /** The two-letter country the network puts the connection in (`COUNTRY_HEADER`): for the one gate that is by country (Uncensored's region), never stored past the connection. */
  readonly country?: string;
  /** The client's hello carried the mark that it speaks the words of Transcendence acting first (client protocol, rule 224). */
  readonly actsFirst?: true;
  /** The connection's `hello.client` carried `+home-back` (client protocol, rule 997). */
  readonly homeBack?: true;
  /**
   * The first 12 characters of the computer id the connection's `hello.client` named with `+m.` (client protocol, rule 824): which computer, a Mac or a
   * Windows PC, a desktop app runs on.
   */
  readonly machine?: string;
  /** The URL scheme the connection's `hello.client` named with `+s.` (client protocol, rule 105): its build's own, for a native return. */
  readonly scheme?: string;
  /** The computer a browser's companion said it runs on (client protocol, rule 1103): its name lives only as long as this connection. */
  readonly where?: { readonly machine: string; readonly computer?: string };
  /** The kind of device the edge Worker said a client's connection comes from: words for where a request opened, nothing it grants. */
  readonly kind?: DeviceKind;
  /** The system the edge Worker read the desktop app's webview as running on, a Mac or a Windows PC: words for where a message came from, nothing it grants. */
  readonly desktop?: DesktopPlatform;
  /** The browser and system the edge Worker read of a client's `User-Agent`, as `deviceAgentText` writes them: words for where a message came from, nothing it grants. */
  readonly agent?: string;
  /** A vault connection's state (client protocol, rule 1077): its challenge, the device it proved and the statement it is unlocked by. */
  readonly vault?: VaultConn;
  /** A device's open session and list channels of the data plane, as ids and numbers only (`KEPT_CHANNEL`): a woken object rebuilds its streams from them. */
  readonly channels?: readonly KeptChannel[];
  /** A host's advertised data-plane kinds, one bit each in the order of `hostChannelKinds`; absent when it advertised none. */
  readonly dataKinds?: number;
  /**
   * The connection speaks `chats` and its sync came after the backfill was done (client protocol, rules 1105 and 1107): it is sent `chat` where `thread` was
   * sent, for as long as it stays open. Kept here so a Sylo that wakes from hibernation still knows.
   */
  readonly chats?: true;
  /**
   * The nonce a proven connection's `hello` carried (client protocol, capability `server_proof`, rule 1168), base64url: every `rekey` sent to it, after a
   * hibernation too, carries a proof for it. Kept only where the place has a server's identity and the connection settled the capability.
   */
  readonly serverNonce?: string;
}

/** The tag of a vault connection's socket, which no fan-out of the object loops over (client protocol, rule 1077): never accepted with the client tag. */
export const VAULT_TAG = "vault";

/** The longest zone name a connection keeps: an IANA name is far shorter. */
const MAX_ZONE = 64;

const MACHINE_PREFIX = /^[A-Za-z0-9_-]{12}$/;

/** How a host's details are kept: its ops as their places in this version's list, so the attachment stays far under its 2 KiB. */
interface KeptHost {
  readonly state: HostState;
  readonly ops: readonly number[];
  readonly since: number;
  readonly label?: string;
  readonly lines?: boolean;
  // How Remote stands, as the host said: kept with its connection across hibernation, never in storage.
  readonly remote?: RemoteReadiness;
  readonly away?: "asleep";
}

const PHASES = ["hello", "host_hello", "companion", "vault", "open"] as const satisfies readonly Phase[];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
// A grant's id and a challenge: 32 bytes in base64url. A device's id: 16 bytes.
const BYTES_32 = /^[A-Za-z0-9_-]{43}$/;
const DEVICE = /^[A-Za-z0-9_-]{22}$/;
/** The most devices a connection is kept as having sent session intents of: a device signs its own, so one or two. */
const MAX_SIGNERS = 4;

function attachmentOf(socket: WebSocket): Attachment {
  const attachment: unknown = socket.deserializeAttachment();
  if (typeof attachment !== "object" || attachment === null) {
    return { phase: "hello", role: "client", minor: 0 };
  }
  const { phase, role, minor, syncAfter, connection, hostId, host } = attachment as Record<string, unknown>;
  const read: Attachment = {
    phase: PHASES.find((known) => known === phase) ?? "hello",
    // Unreadable, a connection is a client's, which takes no host frame.
    role: role === "host" || role === "companion" || role === "vault" ? role : "client",
    minor: isCount(minor) ? minor : 0,
  };
  const kept = keptHostOf(host);
  return {
    ...read,
    ...(read.phase === "open" && isCount(syncAfter) ? { syncAfter } : {}),
    ...(typeof connection === "string" ? { connection } : {}),
    ...(typeof hostId === "string" && ID.test(hostId) ? { hostId } : {}),
    ...(kept === undefined ? {} : { host: kept }),
    ...companionMembers(attachment as Record<string, unknown>),
    ...deviceMembers(attachment as Record<string, unknown>),
    ...proofMembers(attachment as Record<string, unknown>),
    ...whereMember((attachment as Record<string, unknown>).where),
    ...capsMember((attachment as Record<string, unknown>).caps),
    ...vaultMember((attachment as Record<string, unknown>).vault),
    ...channelsMember((attachment as Record<string, unknown>).channels),
    ...(isCount((attachment as Record<string, unknown>).dataKinds) ? { dataKinds: (attachment as Record<string, unknown>).dataKinds as number } : {}),
    ...((attachment as Record<string, unknown>).chats === true ? { chats: true as const } : {}),
    ...nonceMember((attachment as Record<string, unknown>).serverNonce),
  };
}

// The computer a companion said it runs on, read only as it was written: an id as `machine` is made, and a name as short as a host's label.
function whereMember(where: unknown): { readonly where?: { readonly machine: string; readonly computer?: string } } {
  if (typeof where !== "object" || where === null) {
    return {};
  }
  const { machine, computer } = where as Record<string, unknown>;
  return typeof machine === "string" && ID.test(machine)
    ? { where: { machine, ...(typeof computer === "string" && computer !== "" ? { computer } : {}) } }
    : {};
}

// A channel is kept as [chan, 0 session | 1 list, hostId, session, task, hostChan] and, for a session whose first answer a device still waits for, [..., epoch, seq] or [..., -1, -1]
// of the position the device holds (-1: none): the attachment holds 2 KiB in all.
function channelsMember(channels: unknown): { readonly channels?: readonly KeptChannel[] } {
  if (!Array.isArray(channels)) {
    return {};
  }
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the attachment read member by member, each only when it reads as it was written
  const read = channels.flatMap((each: unknown): KeptChannel[] => {
    if (!Array.isArray(each) || (each.length !== 6 && each.length !== 8)) {
      return [];
    }
    const [chan, kind, hostId, session, task, hostChan, epoch, seq] = each as unknown[];
    if (
      !isCount(chan) ||
      !isCount(hostChan) ||
      (kind !== 0 && kind !== 1) ||
      typeof hostId !== "string" ||
      !ID.test(hostId) ||
      typeof session !== "string" ||
      typeof task !== "string"
    ) {
      return [];
    }
    const waiting =
      each.length === 8 && typeof epoch === "number" && typeof seq === "number"
        ? { waiting: true as const, ...(epoch >= 0 && seq >= 0 ? { have: { epoch, seq } } : {}) }
        : {};
    return [
      { chan, kind: kind === 0 ? "session" : "list", hostId, hostChan, ...(session === "" ? {} : { session }), ...(task === "" ? {} : { task }), ...waiting },
    ];
  });
  return read.length === 0 ? {} : { channels: read };
}

// A vault connection's state, only when every member reads as it was written: one that does not is no state, which a connection reads as locked and unproved.
function vaultMember(vault: unknown): { readonly vault?: VaultConn } {
  if (typeof vault !== "object" || vault === null) {
    return {};
  }
  const { challenge, helloAt, device, unlock } = vault as Record<string, unknown>;
  if (typeof challenge !== "string" || !BYTES_32.test(challenge) || !isCount(helloAt)) {
    return {};
  }
  const held = typeof unlock === "object" && unlock !== null ? (unlock as Record<string, unknown>) : undefined;
  // an attachment written before the statement's own end was kept reads it as the end the connection had
  const statement =
    held !== undefined && typeof held.id === "string" && BYTES_32.test(held.id) && isCount(held.until)
      ? { id: held.id, until: held.until, statementUntil: isCount(held.statementUntil) ? held.statementUntil : held.until }
      : undefined;
  return {
    vault: {
      challenge,
      helloAt,
      ...(typeof device === "string" && DEVICE.test(device) ? { device } : {}),
      ...(statement === undefined ? {} : { unlock: statement }),
    },
  };
}

// The capabilities a connection kept, each only when it is a place in this version's list: an index from another version that no longer names one is dropped.
function capsMember(caps: unknown): { readonly caps?: readonly number[] } {
  if (!Array.isArray(caps)) {
    return {};
  }
  const places = caps.filter((index: unknown): index is number => isCount(index) && index < CAP_NAMES.length);
  return { caps: [...new Set(places)].sort((a, b) => a - b) };
}

// A proven connection's nonce, only as it was written: 32 bytes in base64url.
function nonceMember(nonce: unknown): { readonly serverNonce?: string } {
  return typeof nonce === "string" && BYTES_32.test(nonce) ? { serverNonce: nonce } : {};
}

const COUNTRY = /^[A-Z]{2}$/u;
function countryMember(country: unknown): { readonly country?: string } {
  return typeof country === "string" && COUNTRY.test(country) ? { country } : {};
}

// What a connection keeps about its device, each only when it reads as it was written.
function deviceMembers(read: Record<string, unknown>): Partial<Attachment> {
  const { thumbs, hidden, store, actsFirst, homeBack, machine, scheme, kind, desktop, agent, helloZone, country } = read;
  return {
    ...(typeof helloZone === "string" && helloZone.length <= MAX_ZONE ? { helloZone } : {}),
    ...(thumbs === true ? { thumbs: true as const } : {}),
    ...(isCount(hidden) ? { hidden } : {}),
    ...(store === true ? { store: true as const } : {}),
    ...countryMember(country),
    ...(actsFirst === true ? { actsFirst: true as const } : {}),
    ...(homeBack === true ? { homeBack: true as const } : {}),
    ...(typeof machine === "string" && MACHINE_PREFIX.test(machine) ? { machine } : {}),
    ...(typeof scheme === "string" && RETURN_SCHEME.test(scheme) ? { scheme } : {}),
    ...kindMember(kind),
    ...(desktop === "macos" || desktop === "windows" ? { desktop } : {}),
    ...(deviceAgentRead(agent) === undefined ? {} : { agent: String(agent) }),
  };
}

// When a client's connection was accepted and the client its hello named, each only when it reads as it was written.
function proofMembers({ acceptedAt, helloClient }: Record<string, unknown>): { readonly acceptedAt?: number; readonly helloClient?: ClientKind } {
  const client = CLIENT_KINDS.find((known) => known === helloClient);
  return { ...(isCount(acceptedAt) ? { acceptedAt } : {}), ...(client === undefined ? {} : { helloClient: client }) };
}

function kindMember(kind: unknown): { readonly kind?: DeviceKind } {
  return kind === "phone" || kind === "computer" || kind === "browser" ? { kind } : {};
}

// What a companion's connection keeps, and the signers of a client's, each only when it reads as it was written.
function companionMembers({ grant, challenge, afterSeq, zone, locale, signers, signerKeys }: Record<string, unknown>): Partial<Attachment> {
  const kept = Array.isArray(signers) ? signers.filter((signer): signer is string => typeof signer === "string" && DEVICE.test(signer)) : [];
  // The keys are read only when they pair with the signers one to one; otherwise none is known, and a rotation closes the connection.
  const read = Array.isArray(signerKeys) ? signerKeys.filter((key): key is string => typeof key === "string" && (key === "" || BYTES_32.test(key))) : [];
  const keys = Array.isArray(signers) && kept.length === signers.length && read.length === kept.length ? read : [];
  return {
    ...(typeof grant === "string" && BYTES_32.test(grant) ? { grant } : {}),
    ...(typeof challenge === "string" && BYTES_32.test(challenge) ? { challenge } : {}),
    ...(isCount(afterSeq) ? { afterSeq } : {}),
    ...(typeof zone === "string" ? { zone } : {}),
    ...(typeof locale === "string" && locale.length <= MAX_LOCALE ? { locale } : {}),
    ...(kept.length > 0 ? { signers: kept } : {}),
    ...(kept.length > 0 && keys.length > 0 ? { signerKeys: keys } : {}),
  };
}

function write(socket: WebSocket, attachment: Attachment): void {
  const { host, channels, ...rest } = attachment;
  const kept =
    channels === undefined
      ? rest
      : {
          ...rest,
          channels: channels.map((each) => {
            const base = [each.chan, each.kind === "session" ? 0 : 1, each.hostId, each.session ?? "", each.task ?? "", each.hostChan];
            return each.waiting === true ? [...base, each.have?.epoch ?? -1, each.have?.seq ?? -1] : base;
          }),
        };
  socket.serializeAttachment(host === undefined ? kept : { ...kept, host: keep(host) });
}

/**
 * Starts a connection's attachment as it's accepted: whose it is, before its `hello` the highest minor the server speaks, for a companion's
 * the grant the edge says its token names, and for a client's when it was accepted.
 */
export function setAccepted(
  socket: WebSocket,
  role: Role,
  minor: number,
  more: { readonly grant?: string; readonly kind?: DeviceKind; readonly desktop?: DesktopPlatform; readonly agent?: DeviceAgent } = {},
): void {
  const { grant, kind, desktop, agent } = more;
  const agentText = deviceAgentText(agent);
  write(socket, {
    phase: "hello",
    role,
    minor,
    ...(role === "host" ? { connection: crypto.randomUUID() } : {}),
    ...(role === "client" ? { acceptedAt: Date.now() } : {}),
    ...(grant === undefined ? {} : { grant }),
    ...(kind === undefined ? {} : { kind }),
    ...(desktop === undefined ? {} : { desktop }),
    ...(agentText === "" ? {} : { agent: agentText }),
  });
}

/** The kind of device a client's connection comes from, as the edge Worker named it; none where it named none. */
export function deviceKindOfSocket(socket: WebSocket): DeviceKind | undefined {
  return attachmentOf(socket).kind;
}

/** The browser and system the edge Worker read of a client's or a browser's `User-Agent`; none where it read none. */
export function deviceAgentOfSocket(socket: WebSocket): DeviceAgent | undefined {
  return deviceAgentRead(attachmentOf(socket).agent);
}

/** The system the edge Worker read a desktop app's connection as running on, a Mac or a Windows PC; none for any other connection. */
export function desktopPlatformOfSocket(socket: WebSocket): DesktopPlatform | undefined {
  return attachmentOf(socket).desktop;
}

/** A companion's connection after its hello (rule 250): waiting for `companion`, with its challenge, the `afterSeq` and zone it said. */
export function setChallenged(
  socket: WebSocket,
  waiting: { readonly minor: number; readonly challenge: string; readonly afterSeq: number; readonly zone?: string; readonly locale?: string },
): void {
  write(socket, { ...attachmentOf(socket), phase: "companion", ...waiting });
}

/** A companion's connection: the grant its token named, its challenge, and the `afterSeq` and zone its hello said; none for another's. */
export function companionOf(
  socket: WebSocket,
): { readonly grant?: string; readonly challenge?: string; readonly afterSeq: number; readonly zone?: string; readonly locale?: string } | undefined {
  const { role, grant, challenge, afterSeq, zone, locale } = attachmentOf(socket);
  if (role !== "companion") {
    return undefined;
  }
  return {
    ...(grant === undefined ? {} : { grant }),
    ...(challenge === undefined ? {} : { challenge }),
    afterSeq: afterSeq ?? 0,
    ...(zone === undefined ? {} : { zone }),
    ...(locale === undefined ? {} : { locale }),
  };
}

/** Keeps that a connection has stills on or no longer does (rule 868). */
export function setThumbs(socket: WebSocket, on: boolean): void {
  const { thumbs: _, ...attachment } = attachmentOf(socket);
  write(socket, on ? { ...attachment, thumbs: true } : attachment);
}

/** Keeps the zone a client's hello said with its connection, which survives hibernation. */
export function setHelloZone(socket: WebSocket, zone: string): void {
  write(socket, { ...attachmentOf(socket), helloZone: zone });
}

/** The zone a client's hello said, or undefined where it said none (or the connection is no client's). */
export function helloZoneOf(socket: WebSocket): string | undefined {
  return attachmentOf(socket).helloZone;
}

/** Whether a connection has stills on. */
export function thumbsOf(socket: WebSocket): boolean {
  return attachmentOf(socket).thumbs === true;
}

/** Keeps that a connection's app is hidden since `at`, or in front again with none (rule 1018). */
export function setHidden(socket: WebSocket, at: number | undefined): void {
  const { hidden: _, ...attachment } = attachmentOf(socket);
  write(socket, at === undefined ? attachment : { ...attachment, hidden: at });
}

/** When a connection's app said it is hidden (epoch milliseconds), or undefined while it is in front. */
export function hiddenSinceOf(socket: WebSocket): number | undefined {
  return attachmentOf(socket).hidden;
}

/** Whether a connection's app said it is hidden: nobody is looking through it (rule 1018). */
export function isHidden(socket: WebSocket): boolean {
  return attachmentOf(socket).hidden !== undefined;
}

/** Keeps that a connection's `hello` named a store build of the app. */
export function setStore(socket: WebSocket): void {
  write(socket, { ...attachmentOf(socket), store: true });
}

/** Whether a connection's `hello` named a store build of the app. */
export function isStoreSocket(socket: WebSocket): boolean {
  return attachmentOf(socket).store === true;
}

/** Keeps the country the network put a connection in, when it is two letters. */
export function setCountry(socket: WebSocket, country: string | undefined): void {
  if (country !== undefined && /^[A-Z]{2}$/u.test(country)) {
    write(socket, { ...attachmentOf(socket), country });
  }
}

/** The country the network put a connection in, or undefined when none was named. */
export function countryOf(socket: WebSocket): string | undefined {
  return attachmentOf(socket).country;
}

/** Keeps that a connection's `hello.client` carried the mark of Transcendence acting first. */
export function setActsFirst(socket: WebSocket): void {
  write(socket, { ...attachmentOf(socket), actsFirst: true });
}

/** A connection whose `hello.client` carried `+home-back`: it is told the Sylo came back to the cloud (client protocol, rule 997). */
export function setHomeBack(socket: WebSocket): void {
  write(socket, { ...attachmentOf(socket), homeBack: true });
}

/** Keeps the URL scheme a connection's `hello.client` named with `+s.` (client protocol, rule 105). */
export function setScheme(socket: WebSocket, scheme: string): void {
  write(socket, { ...attachmentOf(socket), scheme });
}

/** The URL scheme a connection's build said is its own, or undefined for the app's. */
export function schemeOfSocket(socket: WebSocket): string | undefined {
  return attachmentOf(socket).scheme;
}

/** Keeps the computer a connection's `hello.client` named with `+m.`: the first 12 characters of the id its Mac keeps (client protocol, rule 824). */
export function setMachine(socket: WebSocket, machine: string): void {
  write(socket, { ...attachmentOf(socket), machine });
}

/** Keeps the computer a browser's companion said it runs on (client protocol, rule 1103); a later one replaces it. */
export function setWhere(socket: WebSocket, where: { readonly machine: string; readonly computer?: string }): void {
  write(socket, { ...attachmentOf(socket), where });
}

/** The computer a browser's companion said it runs on, or none. */
export function whereOf(socket: WebSocket): { readonly machine: string; readonly computer?: string } | undefined {
  return attachmentOf(socket).where;
}

/** The computer a connection's `hello.client` named, as the first 12 characters of its id. */
export function machineOfSocket(socket: WebSocket): string | undefined {
  return attachmentOf(socket).machine;
}

/** Whether a connection's `hello.client` carried `+home-back`. */
export function carriesHomeBack(socket: WebSocket): boolean {
  return attachmentOf(socket).homeBack === true;
}

/** Whether a connection's `hello.client` carried the mark of Transcendence acting first. */
export function carriesActsFirst(socket: WebSocket): boolean {
  return attachmentOf(socket).actsFirst === true;
}

/**
 * Keeps that a client's connection sent a session intent `device` signed (rule 258), the newest few, and with it the key id of the key that
 * signed it (`key`, in base64url), when the caller has one: a rotation keeps the connection only by that key (crypto objects spec, rule 52).
 */
export function addSigner(socket: WebSocket, device: string, key?: string): void {
  const attachment = attachmentOf(socket);
  const before = (attachment.signers ?? []).map((signer, at) => ({ signer, key: attachment.signerKeys?.[at] ?? "" }));
  const kept = [...before.filter((each) => each.signer !== device), { signer: device, key: key ?? "" }].slice(-MAX_SIGNERS);
  write(socket, { ...attachment, signers: kept.map((each) => each.signer), signerKeys: kept.map((each) => each.key) });
}

/**
 * A rotation's pin (crypto objects spec, rules 52 and 341): a connection one of whose session intents was signed by a key of the entry the
 * rotation keeps (`keys`, key ids in base64url) is bound to that entry's new id (`now`) from then on, with no new proof, and to nothing
 * else. Answers whether it was. A connection that kept no signing key, or only other keys, is left as it was, for its device's removal to close.
 */
export function bindToKept(socket: WebSocket, keys: readonly string[], now: string): boolean {
  const attachment = attachmentOf(socket);
  const proved = (attachment.signerKeys ?? []).find((key, at) => key !== "" && keys.includes(key) && attachment.signers?.[at] !== undefined);
  if (proved === undefined) {
    return false;
  }
  write(socket, { ...attachment, signers: [now], signerKeys: [proved] });
  return true;
}

/** The key ids kept for a connection's signers, at their places ("" where none was): what a rotation judges it by (`bindToKept`). */
export function signerKeysOf(socket: WebSocket): readonly string[] {
  return attachmentOf(socket).signerKeys ?? [];
}

/** The devices whose session intents a connection sent. */
export function signersOf(socket: WebSocket): readonly string[] {
  return attachmentOf(socket).signers ?? [];
}

/**
 * Whether a client's connection is proven: once a session intent a listed device signed verified on it, or a home channel's proof opened it, either
 * of which puts its device among `signers` (rotation rebinds them, removal closes the connection). A Sylo that keeps nothing sealed drops every session,
 * so there each is proven from its accept. A companion's, host's, box's or vault's connection proves itself its own way, which this does not judge.
 */
export function isProven(socket: WebSocket, keeping: "sealed" | "plaintext"): boolean {
  const { role, signers } = attachmentOf(socket);
  return role !== "client" || keeping === "plaintext" || (signers ?? []).length > 0;
}

/** When a client's connection was accepted (epoch milliseconds); none for another's, or one accepted before this was kept. */
export function acceptedAtOf(socket: WebSocket): number | undefined {
  return attachmentOf(socket).acceptedAt;
}

/** Keeps the kind of client an unproven connection's hello named. */
export function setHelloClient(socket: WebSocket, client: ClientKind): void {
  write(socket, { ...attachmentOf(socket), helloClient: client });
}

/** The kind of client an unproven connection's hello named; none before its hello, or where none was kept. */
export function helloClientOf(socket: WebSocket): ClientKind | undefined {
  return attachmentOf(socket).helloClient;
}

/** Drops the hello's client kind from a connection that proved itself: its attachment keeps the room for the data plane's channels. */
export function dropHelloClient(socket: WebSocket): void {
  const { helloClient, ...attachment } = attachmentOf(socket);
  if (helloClient !== undefined) {
    write(socket, attachment);
  }
}

/** A vault connection after its hello (rule 1077): waiting for `vault_proof`, with the challenge it must sign and when the hello came. */
export function setVaultChallenged(socket: WebSocket, waiting: { readonly minor: number; readonly challenge: string; readonly helloAt: number }): void {
  write(socket, { ...attachmentOf(socket), phase: "vault", minor: waiting.minor, vault: { challenge: waiting.challenge, helloAt: waiting.helloAt } });
}

/** Keeps a vault connection's state, and moves it to `phase` where one is given. */
export function setVault(socket: WebSocket, vault: VaultConn, phase?: Phase): void {
  const attachment = attachmentOf(socket);
  write(socket, { ...attachment, phase: phase ?? attachment.phase, vault });
}

/** A vault connection's state; none for another's, and for one that has not had its hello. */
export function vaultOf(socket: WebSocket): VaultConn | undefined {
  const attachment = attachmentOf(socket);
  return attachment.role === "vault" ? attachment.vault : undefined;
}

/**
 * Whether the connection's latest sync held chat entries (rules 1105 and 1107): when `live` it is sent `chat` where `thread` was sent from now on, and
 * otherwise `thread` again, so a sync that held marks is never followed by entries.
 */
export function setChatsLive(socket: WebSocket, live = true): void {
  const { chats: _chats, ...attachment } = attachmentOf(socket);
  write(socket, live ? { ...attachment, chats: true } : attachment);
}

/** Whether a connection is sent `chat` in place of `thread`: it speaks `chats` and its sync came after the backfill (rule 1107). */
export function chatsLiveOf(socket: WebSocket): boolean {
  return attachmentOf(socket).chats === true;
}

/** A connection's phase. A connection without one hasn't sent `hello`. */
export function phaseOf(socket: WebSocket): Phase {
  return attachmentOf(socket).phase;
}

/** Whose a connection is: a client's unless it was accepted as a host's. */
export function roleOf(socket: WebSocket): Role {
  return attachmentOf(socket).role;
}

/** The minor a connection speaks once its `hello` is taken; before then, the highest the server speaks. */
export function minorOf(socket: WebSocket): number {
  return attachmentOf(socket).minor;
}

/** What a connection speaks (`caps.ts`): its minor, and the capabilities its `welcome` named, none before its `hello`. */
export function speechOf(socket: WebSocket): Speech {
  const { minor, caps } = attachmentOf(socket);
  return { minor, caps: new Set((caps ?? []).flatMap((index) => CAP_NAMES[index] ?? [])) };
}

/** The capabilities a connection's `welcome` names, or undefined where its `hello` carried none: the answer a later `welcome` repeats. */
export function capsAnsweredOf(socket: WebSocket): readonly Cap[] | undefined {
  const { caps } = attachmentOf(socket);
  return caps?.flatMap((index) => CAP_NAMES[index] ?? []);
}

/** Keeps the capabilities a connection's `welcome` names, in this version's list, or none where its `hello` carried no `caps` (client protocol, rule 10). */
export function setCaps(socket: WebSocket, settled: readonly Cap[] | undefined): void {
  const { caps: _, ...attachment } = attachmentOf(socket);
  write(socket, settled === undefined ? attachment : { ...attachment, caps: settled.map((name) => CAP_NAMES.indexOf(name)).filter((index) => index >= 0) });
}

/** Keeps the nonce a proven connection's `hello` carried (rule 1168), which every proof sent to it names. */
export function setServerNonce(socket: WebSocket, nonce: string): void {
  write(socket, { ...attachmentOf(socket), serverNonce: nonce });
}

/** The nonce of a proven connection (rule 1168), or undefined for every other. */
export function serverNonceOf(socket: WebSocket): string | undefined {
  return attachmentOf(socket).serverNonce;
}

/** Moves a connection to `phase`, speaking `minor` (by default what it spoke), keeping whose it is and, for a host's, which host it is. */
export function setPhase(socket: WebSocket, phase: Phase, minor?: number): void {
  const { syncAfter: _, afterSeq: __, zone: ___, ...attachment } = attachmentOf(socket);
  write(socket, { ...attachment, phase, minor: minor ?? attachment.minor });
}

/** Whether an open connection has had its sync: one opened while your Sylo was sealed waits for keys, and takes no frame but presence and rekey. */
export function isSynced(socket: WebSocket): boolean {
  const attachment = attachmentOf(socket);
  return attachment.phase === "open" && attachment.syncAfter === undefined;
}

/** The `afterSeq` an open connection's sync waits to replay after, or undefined once it has had its sync. */
export function syncAfterOf(socket: WebSocket): number | undefined {
  return attachmentOf(socket).syncAfter;
}

/** Opens a connection whose sync waits for keys, replaying after `afterSeq` once they come. */
export function setAwaitingSync(socket: WebSocket, afterSeq: number, minor?: number): void {
  const { afterSeq: _, zone: __, ...attachment } = attachmentOf(socket);
  write(socket, { ...attachment, phase: "open", minor: minor ?? attachment.minor, syncAfter: afterSeq });
}

/** The host an open host's connection belongs to, once its `host_hello` passed; none for a client's, or one it no longer stands for. */
export function hostIdOf(socket: WebSocket): string | undefined {
  const attachment = attachmentOf(socket);
  return attachment.role === "host" && attachment.phase === "open" ? attachment.hostId : undefined;
}

/** A host connection's own id, which tells two connections of one host apart. */
export function connectionOf(socket: WebSocket): string | undefined {
  return attachmentOf(socket).connection;
}

/** Opens a host's connection for the host whose `host_hello` passed. */
export function setHost(socket: WebSocket, hostId: string): void {
  write(socket, { ...attachmentOf(socket), phase: "open", hostId });
}

/** A host's connection stands for its host no more: a newer one replaced it, or the host was unlinked. Its close then changes nothing. */
export function dropHost(socket: WebSocket): void {
  const { hostId: _, host: __, ...attachment } = attachmentOf(socket);
  write(socket, attachment);
}

/** What an open host's connection keeps of what the host said, across hibernation. */
export function hostDetailsOf(socket: WebSocket): HostDetails | undefined {
  return attachmentOf(socket).host;
}

export function setHostDetails(socket: WebSocket, details: HostDetails): void {
  write(socket, { ...attachmentOf(socket), host: details });
}

function keep(details: HostDetails): KeptHost {
  return {
    state: details.state,
    ops: details.ops.flatMap((op) => indexOf(op)),
    since: details.since,
    ...(details.label === undefined ? {} : { label: details.label }),
    ...(details.lines === true ? { lines: true } : {}),
    ...(details.remote === undefined ? {} : { remote: details.remote }),
    ...(details.away === undefined ? {} : { away: details.away }),
  };
}

function indexOf(op: string): number[] {
  const index = deviceHostOps.indexOf(op);
  return index < 0 ? [] : [index];
}

function keptHostOf(value: unknown): HostDetails | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { state, ops, since, label, lines, remote, away } = value as Record<string, unknown>;
  const known = hostStates.find((each) => each === state);
  if (known === undefined || !Array.isArray(ops) || !isCount(since)) {
    return undefined;
  }
  const named = ops.flatMap((index: unknown) => {
    const op = isCount(index) ? deviceHostOps[index] : undefined;
    return op === undefined ? [] : [op];
  });
  const readiness = remoteReadinessSchema.safeParse(remote);
  return {
    state: known,
    ops: named,
    since,
    ...(typeof label === "string" ? { label } : {}),
    ...(lines === true ? { lines: true } : {}),
    ...(readiness.success ? { remote: readiness.data } : {}),
    ...(away === "asleep" ? { away } : {}),
  };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * A view's frame as text for `socket`. The codec refuses, as `unknown_frame`, to write a sealed offer that carries `hands` to a connection below
 * `VIEW_HANDS_MINOR`, so the offer for a task in the person's own Chrome was never sent to a client below it, which then waited for it for ever. This leaves
 * out that one member (rule 766): a client below it could not use the grant and loses nothing by its absence. Every other member the codec gates stays
 * refused (a sensitive fact is never written without its mark), so this is no general stand-in for `encodeServerFrame`.
 */
export function encodeViewFrame(socket: WebSocket, frame: ServerFrame): string {
  const speech = speechOf(socket);
  if (frame.type === "view_offer" && frame.hands !== undefined && speech.minor < VIEW_HANDS_MINOR) {
    const { hands: _, ...rest } = frame;
    return encodeServerFrame(rest, speech);
  }
  return encodeServerFrame(frame, speech);
}

/** Sends to a connection that may be closing. A closed one takes nothing; the client resends what it didn't see acknowledged. */
export function trySend(socket: WebSocket, text: string): void {
  try {
    socket.send(text);
  } catch {
    // Closed meanwhile: its close event follows.
  }
}

/** The code to answer a client's close with: its own, or 1000 when its own can't be sent. */
export function answeringCloseCode(received: number): number {
  // Valid to receive but not to send: 1005 (no code given) and 1006 (dropped without a close frame), like 1004, 1015 and anything outside 1000
  // to 4999. Answering with one of them throws, and the client's close never completes.
  const sendable = received >= 1000 && received <= 4999 && received !== 1004 && received !== 1005 && received !== 1006 && received !== 1015;
  return sendable ? received : 1000;
}

/** The data-plane channels a device's connection holds open (session and list), kept with it across hibernation. */
export function channelsOf(socket: WebSocket): readonly KeptChannel[] {
  return attachmentOf(socket).channels ?? [];
}

/** Keeps a device's channels in its attachment; false, and nothing changed, when they do not fit its 2 KiB. */
export function setChannels(socket: WebSocket, channels: readonly KeptChannel[]): boolean {
  const { channels: _, ...attachment } = attachmentOf(socket);
  try {
    write(socket, channels.length === 0 ? attachment : { ...attachment, channels });
    return true;
  } catch {
    return false;
  }
}

/** The data-plane kinds a host's connection advertised (device-host rule 120), or undefined when it advertised none. */
export function dataKindsOf(socket: WebSocket): readonly string[] | undefined {
  const { dataKinds } = attachmentOf(socket);
  return dataKinds === undefined ? undefined : hostChannelKinds.filter((_, index) => (dataKinds & (1 << index)) !== 0);
}

/** Keeps the kinds a host advertised in `host_hello.data`. */
export function setDataKinds(socket: WebSocket, kinds: readonly string[] | undefined): void {
  const { dataKinds: _, ...attachment } = attachmentOf(socket);
  const mask = (kinds ?? []).reduce((sum, kind) => sum | (1 << Math.max(0, hostChannelKinds.indexOf(kind as (typeof hostChannelKinds)[number]))), 0);
  write(socket, kinds === undefined || kinds.length === 0 ? attachment : { ...attachment, dataKinds: mask });
}
