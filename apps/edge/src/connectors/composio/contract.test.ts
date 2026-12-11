// One suite, both backends: `sylo mail` and `sylo calendar` run over our own side's connection to a fake provider, and over a Composio
// connection whose calls go through the adapter and the fake Composio's proxy to the same fake. Each vector must give the same text, the same
// error and the same requests at the provider either way: swapping a connection's backend changes nothing a command does.
import type { ApprovedAction } from "@sylo/cli/approval";
import { syloNamespaces } from "@sylo/cli/catalog";
import { CommandError } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { Connectors, SyloContext } from "@sylo/cli/context";
import { FakeGmail, type FakeMessage, type FakeSending } from "@sylo/cli/fake-gmail";
import { type FakeEvent, FakeGoogleCalendar } from "@sylo/cli/fake-google-calendar";
import { FakeGraph } from "@sylo/cli/fake-graph";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { NO_COMPOSIO } from "@sylo/connectors/composio";
import { ProviderConnection } from "@sylo/connectors/connection";
import { levelAllows, type ProviderDefinition } from "@sylo/connectors/definition";
import { GMAIL } from "@sylo/connectors/providers";
import { FAKE_COMPOSIO_KEY, FAKE_GMAIL_CLIENT, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { ConnectionRecord } from "@sylo/protocol/connectors/record";
import { describe, expect, it } from "vitest";
import type { LogFields } from "../../log.ts";
import { backendConnection, handlerAccount } from "../connectors.ts";
import { composioFromEnv } from "./client.ts";

const NOW = Date.UTC(2026, 9, 6, 12, 0);
const COMMAND_LINE = CommandLine.build(syloNamespaces({ testActions: false }));
const CONNECTION = "conn-me-00000000000001";
const SUBJECT = "me@example.com";
const ANA: FakeMessage = {
  id: "18c0000000000001",
  threadId: "18c0000000000000",
  from: "Ana <ana@example.com>",
  to: "me@example.com",
  subject: "Lunch on Friday",
  date: Date.UTC(2026, 9, 6, 10, 0),
  text: "Are you free on Friday?\r\nSay 1 o'clock.",
  messageId: "<lunch-1@example.com>",
};
const BO: FakeMessage = {
  id: "18c0000000000002",
  threadId: "18c0000000000002",
  from: "bo@example.com",
  to: "me@example.com",
  subject: "Menu",
  date: Date.UTC(2026, 9, 5, 9, 30),
  // biome-ignore lint/security/noSecrets: an email's HTML, which the rule reads as random.
  html: "<html><body><h1>Menu</h1><p>Soup &amp; bread</p></body></html>",
  attachments: [{ name: "menu.pdf", type: "application/pdf", size: 2048 }],
};
const SEND: ApprovedAction = {
  kind: "send",
  members: { to: ["ana@example.com"], cc: ["bo@example.com"], subject: "Café à 1?", text: "Lunch at 1?\nOr 2." },
  connection: CONNECTION,
  run: "turn-1",
};

type Backend = "native" | "composio";

interface Run {
  readonly gmail: FakeGmail;
  readonly composio: FakeComposio | undefined;
  readonly logged: LogFields[];
  readonly ctx: SyloContext;
}

interface Options {
  readonly level?: "read" | "draft" | "act";
  readonly sending?: FakeSending;
  /** How long the adapter waits for Composio. */
  readonly timeoutMs?: number;
  /** The person's day of calls to Composio is used up (the day `NOW` is in). */
  /** The person's time zone, as a device last reported it. */
  readonly zone?: string;
}

/** A person with one Gmail account at `level`, connected through `backend`, and the fake Gmail behind it. */
function person(backend: Backend, options: Options = {}): Run {
  const level = options.level ?? "act";
  const gmail = new FakeGmail();
  gmail.add(SUBJECT, ANA, BO);
  gmail.sending = options.sending ?? "answer";
  const provider = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: gmail.answer, now: () => NOW });
  const scopes = GMAIL.scopes[level] ?? [];
  const common = { provider: "gmail", connection: CONNECTION, label: SUBJECT, subject: SUBJECT, level, connectedAt: NOW, generation: 1 };
  const logged: LogFields[] = [];
  let composio: FakeComposio | undefined;
  let record: ConnectionRecord;
  if (backend === "native") {
    record = { v: 1, ...common, scopes: [...scopes], access: provider.grant(SUBJECT, scopes), accessExpires: NOW + 3600_000 };
  } else {
    composio = new FakeComposio({ upstream: provider, toolkits: [{ slug: "gmail", api: GMAIL.api, managed: true }], now: () => NOW });
    const auth = composio.authConfig("gmail");
    const account = composio.connect({ user: "user-me-000000000001", authConfig: auth, subject: SUBJECT, scopes });
    record = { v: 2, backend: "composio", ...common, composio: { account, user: "user-me-000000000001", auth } };
  }
  const store = new Map<string, unknown>();
  const client =
    composio === undefined
      ? undefined
      : composioFromEnv(
          { COMPOSIO_API_KEY: FAKE_COMPOSIO_KEY },
          {
            log: (_event, fields) => logged.push(fields),
            kv: { get: (key) => store.get(key), put: (key, value) => store.set(key, value) },
            now: () => NOW,
            fetch: composio.fetch,
            ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
          },
          { allows: () => true, record: () => undefined },
        );
  const connection = backendConnection(record, {
    host: { fetch: provider.fetch, now: () => NOW, renew: async () => ({ ok: false, code: "unavailable" }) },
    composio: client ?? NO_COMPOSIO,
  });
  if (connection === undefined) {
    throw new Error("no connection");
  }
  const connectors: Connectors = {
    connection: async (wanted) => {
      if (!levelAllows(level, wanted.level)) {
        throw new CommandError({ code: "level_too_low", message: "The account's access is too low for this." });
      }
      return handlerAccount(connection, undefined, { now: () => NOW, zone: () => options.zone });
    },
  };
  return { gmail, composio, logged, ctx: { ...fakeContext({ now: NOW }).ctx, connectors } };
}

/** What one vector gave on one backend: the model's text, its error, and what reached Gmail. */
async function outcome(run: Run, vector: (run: Run) => Promise<{ readonly text: string; readonly error: string | undefined }>) {
  const { text, error } = await vector(run);
  const kept = (message: {
    readonly id: string;
    readonly threadId: string | undefined;
    readonly headers: Readonly<Record<string, string>>;
    readonly text: string;
  }) => ({
    id: message.id,
    threadId: message.threadId,
    headers: message.headers,
    text: message.text,
  });
  return { text, error, requests: run.gmail.requests, drafts: run.gmail.drafts.map(kept), sent: run.gmail.sent.map(kept) };
}

function command(line: string) {
  return async (run: Run) => {
    const answered = await executeTool(COMMAND_LINE, { command: line }, { manuals: new ManualsRead(), ctx: run.ctx, signal: new AbortController().signal });
    return { text: answered.text, error: answered.error };
  };
}

function carriedOut(action: ApprovedAction) {
  return async (run: Run) => {
    const done = await COMMAND_LINE.carryOut("mail send", action, { ctx: run.ctx, signal: new AbortController().signal, idempotencyKey: "key" });
    return { text: done.text, error: done.error };
  };
}

const VECTORS: [string, ReturnType<typeof command>, Options][] = [
  ["a search", command("sylo mail search --query from:example.com"), {}],
  ["a search matching nothing", command("sylo mail search --query zebra --limit 3"), {}],
  ["a read", command(`sylo mail read --id ${ANA.id}`), {}],
  ["a read of HTML with an attachment", command(`sylo mail read --id ${BO.id}`), {}],
  ["a read of a message the account doesn't have", command("sylo mail read --id 18c00000000000ff"), {}],
  ["a draft", command('sylo mail draft --to ana@example.com --cc bo@example.com --subject Friday --body "Lunch at 1?"'), {}],
  ["an answer drafted in its thread", command(`sylo mail draft --to ana@example.com --subject "Re: Lunch" --body "1 works." --reply ${ANA.id}`), {}],
  ["a draft at read", command('sylo mail draft --to ana@example.com --subject Friday --body "Lunch?"'), { level: "read" }],
  ["an approved send", carriedOut(SEND), {}],
  ["an approved answer, in its thread", carriedOut({ ...SEND, members: { ...SEND.members, reply: ANA.id } }), {}],
  ["a send Gmail fails after taking it", carriedOut(SEND), { sending: "fail" }],
  ["a send at draft", carriedOut(SEND), { level: "draft" }],
];

describe("sylo mail over both backends", () => {
  it.for(VECTORS)("%s gives the same text, error and requests at Gmail through Composio as through our own client", async ([, vector, options]) => {
    const native = await outcome(person("native", options), vector);
    const run = person("composio", options);
    const composio = await outcome(run, vector);
    expect(composio).toEqual(native);
    // Every request to Composio carried the key and named the account and its user; neither the key nor an id reached the model.
    for (const request of run.composio?.requests ?? []) {
      expect(request).toMatchObject({ op: "proxy", key: true, body: { connected_account_id: expect.any(String), user_id: "user-me-000000000001" } });
    }
    expect(run.composio?.requests.length).toBe(composio.requests.length);
    expect(JSON.stringify([composio, run.logged])).not.toContain(FAKE_COMPOSIO_KEY);
    expect(JSON.stringify(composio)).not.toContain("user-me-000000000001");
    for (const credential of run.composio?.credentials() ?? []) {
      expect(JSON.stringify([composio, run.logged])).not.toContain(credential);
    }
  });

  it("sends exactly once when the answer of a send through Composio never comes, and says it may have gone", async () => {
    const run = person("composio", { timeoutMs: 50 });
    run.composio?.fail("proxy", { kind: "after-send" });
    const done = await carriedOut(SEND)(run);
    expect(done.error).toBe("interrupted");
    expect(run.gmail.requests).toEqual(["POST /messages/send"]);
    expect(run.composio?.requests).toHaveLength(1);
  });
});

// Google Calendar and Outlook have no client of our own yet: these stand-ins, Gmail's definition on their API origins, carry our side of the
// same requests straight to the fakes, so the vectors hold what a native replacement must answer before its backend moves.
const STAND_INS = {
  "google-calendar": { ...GMAIL, id: "google-calendar", name: "Google Calendar", namespaces: ["calendar"], api: ["https://www.googleapis.com"] },
  outlook: { ...GMAIL, id: "outlook", name: "Outlook", namespaces: ["mail", "calendar"], api: ["https://graph.microsoft.com"] },
} as const satisfies Record<string, ProviderDefinition>;
const TOOLKITS = { "google-calendar": "googlecalendar", outlook: "outlook" } as const;
const OWNER = { subject: SUBJECT, address: SUBJECT };
const REVIEW: FakeEvent = {
  id: "review00002",
  title: "Project review",
  start: Date.UTC(2026, 9, 7, 14, 0),
  end: Date.UTC(2026, 9, 7, 15, 0),
  place: "Room 4",
  note: "Bring the numbers.",
  guests: [{ address: "ana@example.com", name: "Ana", answer: "accepted" }, { address: "bo@example.com" }],
};
const DENTIST: FakeEvent = { id: "dentist0001", title: "Dentist", start: Date.UTC(2026, 9, 7, 8, 30), end: Date.UTC(2026, 9, 7, 9, 15) };
const TRIP: FakeEvent = { id: "trip0000003", title: "Lisbon trip", start: "2026-10-07", end: "2026-10-09" };
const OUTLOOK_ANA: FakeMessage = { ...ANA, id: "msg-ana-1", threadId: "conv-lunch" };
const OUTLOOK_BO: FakeMessage = { ...BO, id: "msg-bo-2", threadId: "conv-menu" };
const ADD: ApprovedAction = {
  kind: "event",
  members: {
    title: "Coffee",
    start: Date.UTC(2026, 9, 8, 9, 0),
    end: Date.UTC(2026, 9, 8, 9, 30),
    place: "Kiosk",
    attendees: ["ana@example.com"],
    notify: true,
  },
  connection: CONNECTION,
  run: "turn-1",
};
const CHANGE: ApprovedAction = {
  kind: "event",
  members: {
    title: "Project review",
    start: Date.UTC(2026, 9, 7, 16, 0),
    end: Date.UTC(2026, 9, 7, 17, 0),
    target: REVIEW.id,
    attendees: ["ana@example.com", "bo@example.com"],
    notify: true,
  },
  connection: CONNECTION,
  run: "turn-1",
};

type Provider = keyof typeof STAND_INS;

interface ProviderRun {
  readonly google: FakeGoogleCalendar;
  readonly graph: FakeGraph;
  readonly composio: FakeComposio | undefined;
  readonly logged: LogFields[];
  readonly ctx: SyloContext;
}

interface ProviderOptions {
  readonly writing?: FakeSending;
  readonly timeoutMs?: number;
}

/** A person in Lisbon with one `provider` account at `act`, connected through `backend`, the fake calendars and mailbox behind it. */
function connectedTo(backend: Backend, provider: Provider, options: ProviderOptions = {}): ProviderRun {
  const google = new FakeGoogleCalendar();
  google.add(OWNER, DENTIST, REVIEW, TRIP);
  const graph = new FakeGraph();
  graph.addEvents(OWNER, DENTIST, REVIEW, TRIP);
  graph.addMail(OWNER, OUTLOOK_BO, OUTLOOK_ANA);
  google.writing = options.writing ?? "answer";
  graph.writing = options.writing ?? "answer";
  const definition = STAND_INS[provider];
  const upstream = new FakeProviderServer({
    definition,
    client: FAKE_GMAIL_CLIENT,
    api: provider === "outlook" ? graph.answer : google.answer,
    now: () => NOW,
  });
  const scopes = definition.scopes.act ?? [];
  const logged: LogFields[] = [];
  const host = { fetch: upstream.fetch, now: () => NOW, renew: async () => ({ ok: false as const, code: "unavailable" as const }) };
  let composio: FakeComposio | undefined;
  let connection: ReturnType<typeof backendConnection>;
  if (backend === "native") {
    const view = { id: CONNECTION, provider, label: SUBJECT, level: "act" as const };
    connection = new ProviderConnection(view, definition, { generation: 1, access: upstream.grant(SUBJECT, scopes), accessExpires: NOW + 3600_000 }, host);
  } else {
    const toolkit = TOOLKITS[provider];
    composio = new FakeComposio({ upstream, toolkits: [{ slug: toolkit, api: definition.api, managed: true }], now: () => NOW });
    const auth = composio.authConfig(toolkit);
    const user = "user-me-000000000001";
    const record: ConnectionRecord = {
      v: 2,
      backend: "composio",
      provider,
      connection: CONNECTION,
      label: SUBJECT,
      subject: SUBJECT,
      level: "act",
      connectedAt: NOW,
      generation: 1,
      composio: { account: composio.connect({ user, authConfig: auth, subject: SUBJECT, scopes }), user, auth },
    };
    const store = new Map<string, unknown>();
    const client = composioFromEnv(
      { COMPOSIO_API_KEY: FAKE_COMPOSIO_KEY },
      {
        log: (_event, fields) => logged.push(fields),
        kv: { get: (key) => store.get(key), put: (key, value) => store.set(key, value) },
        now: () => NOW,
        fetch: composio.fetch,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      },
      { allows: () => true, record: () => undefined },
    );
    connection = backendConnection(record, { host, composio: client ?? NO_COMPOSIO });
  }
  if (connection === undefined) {
    throw new Error("no connection");
  }
  const connected = connection;
  const connectors: Connectors = { connection: async () => handlerAccount(connected) };
  return { google, graph, composio, logged, ctx: { ...fakeContext({ now: NOW, zone: "Europe/Lisbon" }).ctx, connectors } };
}

function providerCommand(line: string) {
  return async (run: ProviderRun) => {
    const answered = await executeTool(COMMAND_LINE, { command: line }, { manuals: new ManualsRead(), ctx: run.ctx, signal: new AbortController().signal });
    return { text: answered.text, error: answered.error };
  };
}

function providerCarriedOut(name: "calendar add" | "calendar change" | "calendar cancel" | "mail send", action: ApprovedAction) {
  return async (run: ProviderRun) => {
    const done = await COMMAND_LINE.carryOut(name, action, { ctx: run.ctx, signal: new AbortController().signal, idempotencyKey: "key" });
    return { text: done.text, error: done.error };
  };
}

/** What one vector gave: the model's text, its error, and everything that reached the provider's fake. */
async function providerOutcome(run: ProviderRun, vector: (run: ProviderRun) => Promise<{ readonly text: string; readonly error: string | undefined }>) {
  const { text, error } = await vector(run);
  const { google, graph } = run;
  return {
    text,
    error,
    google: { requests: google.requests, created: google.created, changed: google.changed, deleted: google.deleted },
    graph: { requests: graph.requests, created: graph.created, changed: graph.changed, deleted: graph.deleted, drafts: graph.drafts, sent: graph.sent },
  };
}

type ProviderVector = [string, Provider, ReturnType<typeof providerCommand>, ProviderOptions];

const CALENDAR_VECTORS: ProviderVector[] = (["google-calendar", "outlook"] as const).flatMap((provider): ProviderVector[] => [
  [`${provider}: a day's list`, provider, providerCommand("sylo calendar list --from 2026-10-07"), {}],
  [`${provider}: a list by words`, provider, providerCommand("sylo calendar list --from 2026-10-05 --days 7 --query review"), {}],
  [`${provider}: a read`, provider, providerCommand(`sylo calendar read --id ${REVIEW.id}`), {}],
  [`${provider}: a read of an event the calendar doesn't have`, provider, providerCommand("sylo calendar read --id missing0099"), {}],
  [`${provider}: an approved add with a guest`, provider, providerCarriedOut("calendar add", ADD), {}],
  [`${provider}: an approved change`, provider, providerCarriedOut("calendar change", CHANGE), {}],
  [
    `${provider}: a change whose guests moved since the approval`,
    provider,
    providerCarriedOut("calendar change", { ...CHANGE, members: { ...CHANGE.members, attendees: ["ana@example.com"] } }),
    {},
  ],
  [`${provider}: an add the provider fails after taking`, provider, providerCarriedOut("calendar add", ADD), { writing: "fail" }],
  [
    `${provider}: an approved all-day add`,
    provider,
    providerCarriedOut("calendar add", { ...ADD, members: { title: "Trip", start: Date.UTC(2026, 9, 19), end: Date.UTC(2026, 9, 22), all_day: true } }),
    {},
  ],
  [
    `${provider}: an approved cancel, which tells the guests`,
    provider,
    providerCarriedOut("calendar cancel", { kind: "delete", members: { what: "event", items: [REVIEW.id] }, connection: CONNECTION, run: "turn-1" }),
    {},
  ],
]);

const OUTLOOK_MAIL_VECTORS: ProviderVector[] = [
  ["outlook: a mail search", "outlook", providerCommand("sylo mail search --query from:example.com"), {}],
  ["outlook: a read of HTML with an attachment", "outlook", providerCommand(`sylo mail read --id ${OUTLOOK_BO.id}`), {}],
  ["outlook: a read of a message the account doesn't have", "outlook", providerCommand("sylo mail read --id msg-none-9"), {}],
  ["outlook: a draft", "outlook", providerCommand('sylo mail draft --to ana@example.com --subject Friday --body "Lunch at 1?"'), {}],
  [
    "outlook: an answer drafted",
    "outlook",
    providerCommand(`sylo mail draft --to ana@example.com --subject "Re: Lunch" --body "1 works." --reply ${OUTLOOK_ANA.id}`),
    {},
  ],
  ["outlook: an approved send", "outlook", providerCarriedOut("mail send", SEND), {}],
  ["outlook: an approved answer", "outlook", providerCarriedOut("mail send", { ...SEND, members: { ...SEND.members, reply: OUTLOOK_ANA.id } }), {}],
  ["outlook: a send Outlook fails after taking it", "outlook", providerCarriedOut("mail send", SEND), { writing: "fail" }],
];

describe("sylo calendar and Outlook's mail over both backends", () => {
  it.for([...CALENDAR_VECTORS, ...OUTLOOK_MAIL_VECTORS])(
    "%s gives the same text, error and requests at the provider through Composio as through our own side",
    async ([, provider, vector, options]) => {
      const native = await providerOutcome(connectedTo("native", provider, options), vector);
      const run = connectedTo("composio", provider, options);
      const composio = await providerOutcome(run, vector);
      expect(composio).toEqual(native);
      // A vector that never reached the provider proves nothing about the transport.
      expect(native.text).not.toMatch(/^error (internal_error|not_connected|unavailable):/);
      for (const request of run.composio?.requests ?? []) {
        expect(request).toMatchObject({ op: "proxy", key: true, body: { connected_account_id: expect.any(String), user_id: "user-me-000000000001" } });
      }
      expect(JSON.stringify([composio, run.logged])).not.toContain(FAKE_COMPOSIO_KEY);
      expect(JSON.stringify(composio)).not.toContain("user-me-000000000001");
      for (const credential of run.composio?.credentials() ?? []) {
        expect(JSON.stringify([composio, run.logged])).not.toContain(credential);
      }
    },
  );

  it("adds an event exactly once when the answer through Composio never comes, and says it may have been saved", async () => {
    const run = connectedTo("composio", "google-calendar", { timeoutMs: 50 });
    run.composio?.fail("proxy", { kind: "after-send" });
    const done = await providerCarriedOut("calendar add", ADD)(run);
    expect(done.error).toBe("interrupted");
    expect(run.google.created).toHaveLength(1);
    expect(run.composio?.requests).toHaveLength(1);
  });
});
