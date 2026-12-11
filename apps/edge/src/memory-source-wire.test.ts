// Where the facts your Sylo's own upkeep of its memory writes came from, through the real wiring of the object in workerd (client protocol, rule 1032): the nightly
// tidy and the passes that re-judge, clean up, move details and weigh are handed `memory`, never the conversation. Each desk's own tests inject a source; this is
// the one that holds what `Sylo` hands each of them. The desks are the real ones, each constructed by the object; the host it was given is kept as it is built.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { NoteStore } from "@sylo/loop/store";
import { describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

type Step = <T>(task: (notes: Pick<NoteStore, "edit">) => Promise<T>) => Promise<T>;
interface Stepping {
  readonly step: Step;
}

const built = vi.hoisted(() => ({
  rejudge: [] as unknown[],
  cleanup: [] as unknown[],
  "details-move": [] as unknown[],
  "note-weight": [] as unknown[],
  dreaming: [] as unknown[],
}));

vi.mock("./rejudge-desk.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./rejudge-desk.ts")>();
  return {
    ...actual,
    // biome-ignore lint/style/useNamingConvention: the name the module exports
    RejudgeDesk: class extends actual.RejudgeDesk {
      constructor(host: ConstructorParameters<typeof actual.RejudgeDesk>[0]) {
        super(host);
        built.rejudge.push(host);
      }
    },
  };
});
vi.mock("./cleanup-desk.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cleanup-desk.ts")>();
  return {
    ...actual,
    // biome-ignore lint/style/useNamingConvention: the name the module exports
    CleanupDesk: class extends actual.CleanupDesk {
      constructor(host: ConstructorParameters<typeof actual.CleanupDesk>[0]) {
        super(host);
        built.cleanup.push(host);
      }
    },
  };
});
vi.mock("./details-move-desk.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./details-move-desk.ts")>();
  return {
    ...actual,
    // biome-ignore lint/style/useNamingConvention: the name the module exports
    DetailsMoveDesk: class extends actual.DetailsMoveDesk {
      constructor(host: ConstructorParameters<typeof actual.DetailsMoveDesk>[0]) {
        super(host);
        built["details-move"].push(host);
      }
    },
  };
});
vi.mock("./note-weight-desk.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./note-weight-desk.ts")>();
  return {
    ...actual,
    // biome-ignore lint/style/useNamingConvention: the name the module exports
    NoteWeightDesk: class extends actual.NoteWeightDesk {
      constructor(host: ConstructorParameters<typeof actual.NoteWeightDesk>[0]) {
        super(host);
        built["note-weight"].push(host);
      }
    },
  };
});
vi.mock("./dreaming-desk.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./dreaming-desk.ts")>();
  return {
    ...actual,
    // biome-ignore lint/style/useNamingConvention: the name the module exports
    DreamingDesk: class extends actual.DreamingDesk {
      constructor(host: ConstructorParameters<typeof actual.DreamingDesk>[0]) {
        super(host);
        built.dreaming.push(host);
      }
    },
  };
});

const MEMORY = { app: "memory", by: "sylo" };
const PASSES = ["rejudge", "cleanup", "details-move", "note-weight"] as const;

describe("the source the object gives its upkeep of memory", () => {
  it("hands the nightly tidy memory, never the conversation", async () => {
    const device = await connect("memory-source-dreaming");
    const host = built.dreaming.at(-1) as { readonly source?: unknown } | undefined;
    expect(host, "the object builds the nightly tidy").toBeDefined();
    expect(host?.source).toEqual(MEMORY);
    device.close();
  });

  for (const pass of PASSES) {
    it(`stamps a fact the ${pass} pass changes the words of with memory, over the person's own source`, async () => {
      const name = `memory-source-${pass}`;
      const device = await connect(name);
      const host = built[pass].at(-1) as Stepping | undefined;
      expect(host, `the object builds the ${pass} desk`).toBeDefined();
      const { step } = host as Stepping;
      // The step belongs to the object: it runs in the object's own context, writing to its own storage.
      const kept = await runInDurableObject(syloStub(env, name), async (_instance, state) => {
        const store = new PlainStore(state.storage, "local");
        // a fact your Sylo kept from the person's chat: the upkeep passes may reword it, but never a note the person wrote themselves (the floor under every background pass)
        const made = await store.notes.add("Ana likes tea", 1_790_000_000_000, { by: "sylo", outside: false, source: { app: "chat", by: "person" } });
        await step((notes) => notes.edit(made.id, made.version, { text: "Ana likes green tea" }, 1_790_000_000_001, "sylo"));
        return (await store.notes.list({ limit: 5 })).find((note) => note.id === made.id);
      });
      expect(kept?.text).toBe("Ana likes green tea");
      expect(kept?.source).toEqual(MEMORY);
      device.close();
    });
  }
});
