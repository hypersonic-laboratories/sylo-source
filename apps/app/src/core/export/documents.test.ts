// Reading the documents for the export from a chat connection: paced under the limit of 30 reads a minute, a body refused as busy asked again, a
// connection that takes no documents read none, and the name each file gets.
import { describe, expect, it } from "vitest";

import type { DocumentsEvent } from "../chat/store.ts";
import { documentFile, exportDocumentsOf } from "./documents.ts";

type Fake = {
  takesDocuments: boolean;
  onDocuments: (listener: (event: DocumentsEvent) => void) => () => void;
  readDocument: (requestId: string, id: string) => void;
  listDocuments: (requestId: string) => void;
  asked: string[];
};

/** A chat that answers each body with `answer(id, n)`, the nth time that id is asked for. */
function chat(
  answer: (id: string, n: number) => DocumentsEvent extends infer E ? (E extends { requestId: string } ? Omit<E, "requestId"> : never) : never,
): Fake {
  const listeners = new Set<(event: DocumentsEvent) => void>();
  const counts = new Map<string, number>();
  const fake: Fake = {
    takesDocuments: true,
    asked: [],
    onDocuments: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readDocument: (requestId, id) => {
      fake.asked.push(id);
      const n = (counts.get(id) ?? 0) + 1;
      counts.set(id, n);
      queueMicrotask(() => {
        for (const listener of [...listeners]) {
          listener({ ...answer(id, n), requestId } as DocumentsEvent);
        }
      });
    },
    listDocuments: () => undefined,
  };
  return fake;
}

const whole = (text: string) => ({
  kind: "artifact_body" as const,
  outcome: "answered" as const,
  body: { type: "artifact_body" as const, requestId: "x", id: "i", version: 1, format: "md" as const, text, bytes: text.length },
});
const refused = (code: string) => ({ kind: "artifact_body" as const, outcome: "refused" as const, code });
const clock = () => {
  const c = {
    at: 0,
    slept: [] as number[],
    now: () => c.at,
    sleep: async (ms: number) => {
      c.slept.push(ms);
      c.at += ms;
    },
  };
  return c;
};

describe("reading documents for the export", () => {
  it("reads none from a connection that takes none", () => {
    const fake = chat(() => whole("x"));
    fake.takesDocuments = false;
    expect(exportDocumentsOf(fake as never)).toBeUndefined();
  });

  it("reads a body, and leaves one unread that was refused for good", async () => {
    const reader = exportDocumentsOf(chat((id) => (id === "gone" ? refused("not_found") : whole("# Words"))) as never, clock());
    expect(await reader?.body("here")).toBe("# Words");
    expect(await reader?.body("gone")).toBeUndefined();
  });

  it("asks again after a busy, up to three times, and then leaves it", async () => {
    const c = clock();
    const fake = chat((_id, n) => (n < 3 ? refused("busy") : whole("# Later")));
    expect(await exportDocumentsOf(fake as never, c)?.body("late")).toBe("# Later");
    expect(fake.asked).toHaveLength(3);
    const never = chat(() => refused("busy"));
    expect(await exportDocumentsOf(never as never, c)?.body("late")).toBeUndefined();
    expect(never.asked).toHaveLength(4);
  });

  it("keeps to 28 reads in a minute: the 29th waits for the first to age out", async () => {
    const c = clock();
    const reader = exportDocumentsOf(chat(() => whole("# A")) as never, c);
    for (let i = 0; i < 28; i += 1) {
      await reader?.body(`d${i}`);
    }
    expect(c.slept).toEqual([]);
    await reader?.body("d28");
    expect(c.slept.length).toBeGreaterThan(0);
    expect(c.at).toBeGreaterThanOrEqual(60_000);
  });
});

describe("a document's file name", () => {
  it("is its title in plain lower case with the start of its id, so two of one title differ", () => {
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "AI dev laptops 2026: the 5 best!" })).toBe(
      "documents/ai-dev-laptops-2026-the-5-best-abc123.md",
    );
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "Café plan" })).toBe("documents/cafe-plan-abc123.md");
    expect(documentFile({ id: "-_-_-_xxxxxxxxxxxxxxxx", title: "???" })).toBe("documents/document-xxxxxx.md");
  });
  it("ends in .html for a web page, .md otherwise", () => {
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "Café plan", format: "html" })).toBe("documents/cafe-plan-abc123.html");
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "Café plan", format: "md" })).toBe("documents/cafe-plan-abc123.md");
  });
  it("keeps a note that is only an HTML fragment as .md: an export is not renamed into a file a browser would open with full network, outside the app's sandbox", () => {
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "legacy", format: "md", excerpt: "<h1>Hello</h1><p>a note</p>" })).toBe(
      "documents/legacy-abc123.md",
    );
    // a whole page kept as Markdown still is the page it holds (as before)
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "hello", format: "md", excerpt: "<!doctype html><html><body><h1>Hi</h1>" })).toBe(
      "documents/hello-abc123.html",
    );
  });
  it("is the kind of document it is, from its words and its title: .svg, .csv, .json", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h4v4z"/></svg>';
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "logo.svg", excerpt: svg })).toBe("documents/logo-svg-abc123.svg");
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "Logo", excerpt: svg, format: "md" })).toBe("documents/logo-abc123.svg");
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "fruit.csv", excerpt: "a,b\n1,2" })).toBe("documents/fruit-csv-abc123.csv");
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "settings", excerpt: '{"a":1}', bytes: 7 })).toBe("documents/settings-abc123.json");
    // a name alone is nothing
    expect(documentFile({ id: "AbC123xxxxxxxxxxxxxxxx", title: "logo.svg", excerpt: "# A logo" })).toBe("documents/logo-svg-abc123.md");
  });
  it("holds no separator and is at most 40 letters of title", () => {
    const name = documentFile({ id: "q".repeat(22), title: `a/b\\c ${"long ".repeat(30)}` });
    expect(name).not.toMatch(/\\\\|\.\./);
    expect(name.slice("documents/".length).length).toBeLessThanOrEqual(40 + "-qqqqqq.md".length);
  });
});
