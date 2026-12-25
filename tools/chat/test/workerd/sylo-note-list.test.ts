// `sylo note list` from a terminal (../../src/sylo-cli.ts) against real, sealed Sylos in workerd, each over its own object's route: the dev device signs the
// session, and what is printed is what that Sylo keeps.
import { env } from "cloudflare:workers";
import { type ChatEvent, ChatSession, type Step } from "@sylo/protocol/client/session";
import { afterEach, describe, expect, it, vi } from "vitest";
import { USER_ID_HEADER } from "../../../../apps/edge/src/connect.ts";
import { syloStub } from "../../../../apps/edge/src/sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../../../../apps/edge/src/test-backend.ts";
import { drainAtEnd } from "../../../../apps/edge/src/test-device.ts";
import { SigningDevice } from "../../src/device.ts";
import { runLine, type SyloLink } from "../../src/sylo-cli.ts";

const WAIT_MS = 15_000;
const NONE = { text: "Read as: list, 10 a page, page 1.\nNo notes yet.", exit: 0 };

afterEach(() => {
  vi.restoreAllMocks();
});

/** The terminal's session over a socket of the object's own, as the edge Worker opens one. */
class ObjectLink implements SyloLink {
  readonly session: ChatSession;
  readonly events: ChatEvent[] = [];
  readonly #socket: WebSocket;

  private constructor(socket: WebSocket, signer: SigningDevice) {
    this.#socket = socket;
    this.session = new ChatSession({ afterSeq: 0, client: "sylo-note-list-test/1.0", newId: () => crypto.randomUUID(), zone: () => "UTC", signer });
    socket.addEventListener("message", ({ data }) => {
      this.apply(this.session.received(typeof data === "string" ? data : new Uint8Array(data)));
    });
    socket.accept();
    this.apply(this.session.connected());
  }

  static async open(name: string, signer: SigningDevice): Promise<ObjectLink> {
    const headers = { upgrade: "websocket", [USER_ID_HEADER]: name };
    const { webSocket, status } = await syloStub(env, name).fetch("https://sylo.invalid/connect", { headers });
    if (webSocket === null) {
      throw new Error(`no WebSocket: ${status}`);
    }
    drainAtEnd(name, env);
    return new ObjectLink(webSocket, signer);
  }

  apply(step: Step): void {
    for (const frame of step.frames) {
      this.#socket.send(frame);
    }
    for (const { token, pending } of step.signing ?? []) {
      void pending.then((signed) => this.apply(this.session.signed(token, signed)));
    }
    this.events.push(...step.events);
  }

  until<T>(what: string, check: () => T | undefined): Promise<T> {
    return vi.waitFor(
      () => {
        const found = check();
        if (found === undefined) {
          throw new Error(`timed out waiting for ${what}`);
        }
        return found;
      },
      { timeout: WAIT_MS, interval: 10 },
    );
  }

  close(): void {
    this.#socket.close(1000);
  }
}

/** Answers the Sylos' requests for their backend from `backend`. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(request);
  });
}

describe("sylo note list from a terminal", { timeout: 60_000 }, () => {
  it("prints the notes the dev user's own Sylo keeps, newest first, under a session their device signed", async () => {
    const people = [new TestPerson(), new TestPerson()];
    serve(new TestBackend(...people));
    const signed: Uint8Array[] = [];
    const links = await Promise.all(
      people.map(({ name, crypto, device, chain }) =>
        ObjectLink.open(name, new SigningDevice({ crypto, device, chain, log: (intent) => signed.push(intent) })),
      ),
    );
    const [mine, other] = links as [ObjectLink, ObjectLink];
    const list = (link: ObjectLink) => runLine(["note", "list"], () => Promise.resolve(link));
    await Promise.all(links.map((link) => link.until("the sync", () => (link.session.isOpen && !link.session.isSyncing ? true : undefined))));
    expect(signed).toHaveLength(2);
    expect(await list(mine)).toEqual(NONE);
    for (const [at, text] of ["The spare key is with Maya", "Bins go out on Tuesday"].entries()) {
      const opId = `note-${at}`;
      mine.apply(mine.session.addNote(opId, text));
      await mine.until("the note's answer", () => mine.events.find((event) => event.kind === "note_result" && event.opId === opId));
    }
    const { text, exit } = await list(mine);
    expect(exit).toBe(0);
    expect(text).toMatch(/^Read as: list, 10 a page, page 1\.\n#2 .*Bins go out on Tuesday.*\n#1 .*The spare key is with Maya.*$/u);
    expect(await list(other)).toEqual(NONE);
    for (const link of links) {
      link.close();
    }
  });
});
