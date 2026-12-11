// The newest id's expired put-back: `#purge` keeps its row to say the id was given, and sweeps what it cited once. It once swept those refs
// again on every later change, and a sweep with a candidate still kept reads every note (`namedSources`), so each edit read the whole store.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { NoteStore } from "@sylo/loop/store";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { CountingSealer } from "./test-sealer.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;

/** A store of either kind on a storage of its own. */
async function withStore(kind: "plain" | "sealed", use: (notes: NoteStore) => Promise<void>): Promise<void> {
  // A sealed store wants an account's object, whose own tables hold no plaintext.
  const stub =
    kind === "plain"
      ? persons.get(persons.idFromName(`tombstone-${crypto.randomUUID()}`))
      : syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub as DurableObjectStub, async (_instance, state) => {
    const notes = kind === "plain" ? new PlainStore(state.storage, "local").notes : new SealedStore(state.storage, new CountingSealer()).notes;
    await use(notes);
  });
}

describe("the newest id's expired put-back", () => {
  it.each(["plain", "sealed"] as const)("is swept once, not on every later change (%s)", async (kind) => {
    await withStore(kind, async (notes) => {
      const t0 = 1_000_000;
      // Three facts from one import: they cite one source, which outlives any one of them.
      const imported = await notes.importLines("aaaaaaaaaaaaaaaaaaaaaa", "notes", ["Fact one here", "Fact two here", "Fact three here"], t0);
      expect(imported.outcome).toBe("done");
      // The person forgets the newest (by id, with its put-back).
      const removal = await notes.removeSeen([{ id: 3, version: 1 }], t0 + 1000);
      expect(removal.outcome).toBe("done");
      const named = vi.spyOn(notes as unknown as { namedSources: (at: number) => Set<string> }, "namedSources");
      // Eleven minutes on, three ordinary edits of note 1 (a fade pass, a reinforce, a correction...).
      let at = t0 + 11 * 60_000;
      let version = 1;
      for (let each = 0; each < 3; each++) {
        at += 1000;
        const edit = await notes.edit(1, version, { importance: 0.3 + each / 10 }, at, "you");
        expect(edit.outcome).toBe("done");
        version += 1;
      }
      // The first change past the put-back sweeps it; the others find nothing to sweep.
      expect(named).toHaveBeenCalledTimes(1);
      // The source stays while notes 1 and 2 cite it.
      expect((await notes.list({ limit: 10 })).map((note) => note.sources?.length)).toEqual([1, 1]);
    });
  });
});
