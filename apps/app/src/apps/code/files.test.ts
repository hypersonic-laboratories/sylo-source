// Opening a file a reply names: the path made whole, the words for each failure, and the parts put back together only when they all agree.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { REMOTE_FILE_PART_BYTES } from "@sylo/protocol/client/remote-files";
import { describe, expect, it, vi } from "vitest";

import { fetchFile, fetchFolder, fileWords, folderWords, hasExtension, isPicture, mimeOf, PARTS_IN_FLIGHT, pathsNamed, resolveCodePath } from "./files";
import { FILES_FOLDER, filePartOf, fixtureBytes, listingOf, OUTSIDE_FOLDER } from "./fixture-files";
import type { FilePart } from "./source";

const never = () => false;

/** Runs `work` on a virtual clock, so the order and overlap of the waits it sleeps are exact and a loaded runner cannot reorder them. */
async function inVirtualTime<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const done = work();
    let finished = false;
    void done.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      },
    );
    for (let step = 0; !finished; step += 1) {
      if (step > 10_000) {
        throw new Error("the work never ended in virtual time");
      }
      await vi.advanceTimersByTimeAsync(1);
    }
    return await done;
  } finally {
    vi.useRealTimers();
  }
}

describe("the path made whole", () => {
  it("types a video by its name, and does not draw one as a picture", () => {
    expect(mimeOf("clip.mp4")).toBe("video/mp4");
    expect(mimeOf("clip.M4V")).toBe("video/mp4");
    expect(mimeOf("take.mov")).toBe("video/quicktime");
    expect(mimeOf("take.webm")).toBe("video/webm");
    expect(isPicture("clip.mp4")).toBe(false);
  });

  it("types audio by its name, and does not draw it as a picture", () => {
    expect(mimeOf("hero-drive.wav")).toBe("audio/wav");
    expect(mimeOf("a.MP3")).toBe("audio/mpeg");
    expect(mimeOf("a.m4a")).toBe("audio/mp4");
    expect(mimeOf("a.flac")).toBe("audio/flac");
    expect(isPicture("a.wav")).toBe(false);
  });

  const folder = "~/Developer/sylo-cloud";
  it("puts a relative path in the session's folder and leaves a home or absolute one alone", () => {
    expect(resolveCodePath("docs/a.md", folder)).toBe("~/Developer/sylo-cloud/docs/a.md");
    expect(resolveCodePath("./docs/a.md", folder)).toBe("~/Developer/sylo-cloud/docs/a.md");
    expect(resolveCodePath("~/Notes/a.md", folder)).toBe("~/Notes/a.md");
    expect(resolveCodePath("/Users/maya/app/a.png", folder)).toBe("/Users/maya/app/a.png");
    expect(resolveCodePath("docs/a.md", "/Users/maya/app/")).toBe("/Users/maya/app/docs/a.md");
  });

  it("never reads a relative link from the root when the session's folder is not known", () => {
    expect(resolveCodePath("docs", "")).toBeUndefined();
    expect(resolveCodePath("docs", "test-p3-rs")).toBeUndefined();
    expect(resolveCodePath("~/docs", "")).toBe("~/docs");
    expect(resolveCodePath("docs", "~")).toBe("~/docs");
  });

  it("settles . and .. because the host takes neither", () => {
    expect(resolveCodePath("docs/../src/./a.ts", folder)).toBe("~/Developer/sylo-cloud/src/a.ts");
    expect(resolveCodePath("../other/a.ts", folder)).toBe("~/Developer/other/a.ts");
    expect(resolveCodePath("/a/b/../c.ts", folder)).toBe("/a/c.ts");
  });

  it("leaves a link to the folder itself to the host, which says it is not a file", () => {
    expect(resolveCodePath(".", folder)).toBe("~/Developer/sylo-cloud");
  });

  it("names nothing when it climbs out of the home folder or the root, or has no file", () => {
    expect(resolveCodePath("../../../../a.md", folder)).toBeUndefined();
    expect(resolveCodePath("/../a.md", folder)).toBeUndefined();
    expect(resolveCodePath("~/..", folder)).toBeUndefined();
    expect(resolveCodePath("docs/a.md", "Developer/app")).toBeUndefined();
    expect(resolveCodePath(`${"a/".repeat(600)}b.md`, folder)).toBeUndefined();
  });
});

describe("what a file is by its name", () => {
  it("knows pictures and the types the viewers read", () => {
    expect(isPicture("chart.PNG")).toBe(true);
    expect(isPicture("a.jpeg")).toBe(true);
    expect(isPicture("a.md")).toBe(false);
    expect(isPicture("png")).toBe(false);
    expect(mimeOf("a.md")).toBe("text/markdown");
    expect(mimeOf("plan.pdf")).toBe("application/pdf");
    expect(mimeOf("x.unknown")).toBe("application/octet-stream");
  });
});

describe("the words for a file that would not open", () => {
  it("says what happened, in plain sentences", () => {
    expect(fileWords("not_found", undefined, "Bison")).toBe("That file isn’t there anymore.");
    expect(fileWords("not_found", "not_a_file", "Bison")).toBe("That isn’t a file.");
    expect(fileWords("outside_folders", undefined, "Bison")).toMatch(/outside the folders/);
    expect(fileWords("not_allowed", "secret_store", "Bison")).toMatch(/secret/);
    expect(fileWords("not_allowed", "not_previewable", "Bison")).toMatch(/can’t be shown here/);
    expect(fileWords("rate_limited", undefined, "Bison")).toMatch(/Wait a minute/);
    expect(fileWords("too_large", undefined, "Bison")).toMatch(/too big/);
    expect(fileWords("unsupported", undefined, "Bison")).toMatch(/Bison needs an update|Sylo on Bison/);
    expect(fileWords("offline", undefined, "Bison")).toMatch(/Bison is idle/);
    expect(fileWords("zzz", undefined, "Bison")).toMatch(/Couldn’t open/);
    for (const code of ["not_found", "outside_folders", "not_allowed", "too_large", "unsupported", "offline", "no_keys", "no_answer", "failed"]) {
      expect(fileWords(code, undefined, "Bison")).not.toMatch(/agent|assistant|bot|—/i);
    }
  });
});

const hostOf = (rel: string) => (part: number) => Promise.resolve(filePartOf(FILES_FOLDER, `${FILES_FOLDER}/${rel}`, part));

describe("fetching a file part by part", () => {
  it("puts the parts of a long file back together as the host cut them", async () => {
    const want = fixtureBytes("src/sync/generated.ts") as Uint8Array;
    expect(want.length).toBeGreaterThan(REMOTE_FILE_PART_BYTES * 2);
    const seen: string[] = [];
    const got = await fetchFile(hostOf("src/sync/generated.ts"), { aborted: never, progress: (done, parts) => seen.push(`${done}/${parts}`) });
    expect(got.ok).toBe(true);
    if (got.ok) {
      expect(got.name).toBe("generated.ts");
      expect(got.size).toBe(want.length);
      expect(Array.from(got.bytes)).toEqual(Array.from(want));
    }
    expect(seen[0]).toMatch(/^1\//);
    expect(seen.at(-1)).toBe(`${Math.ceil(want.length / REMOTE_FILE_PART_BYTES)}/${Math.ceil(want.length / REMOTE_FILE_PART_BYTES)}`);
  });

  it("asks for the first part alone, then no more than a few at once", async () => {
    let inFlight = 0;
    let most = 0;
    const asked: number[] = [];
    const file = async (part: number): Promise<FilePart> => {
      asked.push(part);
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return filePartOf(FILES_FOLDER, `${FILES_FOLDER}/src/sync/generated.ts`, part);
    };
    const got = await inVirtualTime(() => fetchFile(file, { aborted: never }));
    expect(got.ok).toBe(true);
    expect(asked[0]).toBe(1);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(PARTS_IN_FLIGHT);
    expect([...asked].sort((a, b) => a - b)).toEqual(Array.from({ length: asked.length }, (_, i) => i + 1));
  });

  it("asks for the last part only when every other has come, because the host lets the file go with it", async () => {
    const parts = Math.ceil((fixtureBytes("src/sync/generated.ts") as Uint8Array).length / REMOTE_FILE_PART_BYTES);
    const done = new Set<number>();
    let early = false;
    const file = async (part: number): Promise<FilePart> => {
      if (part === parts && done.size < parts - 1) early = true;
      await new Promise((resolve) => setTimeout(resolve, part === 2 ? 15 : 1));
      done.add(part);
      return filePartOf(FILES_FOLDER, `${FILES_FOLDER}/src/sync/generated.ts`, part);
    };
    expect((await inVirtualTime(() => fetchFile(file, { aborted: never }))).ok).toBe(true);
    expect(parts).toBeGreaterThan(2);
    expect(early).toBe(false);
  });

  it("ends with the host's reason when the first part is refused, and asks no more", async () => {
    const file = vi.fn(hostOf(".env"));
    expect(await fetchFile(file, { aborted: never })).toEqual({ ok: false, code: "not_allowed", detail: "secret_store" });
    expect(file).toHaveBeenCalledTimes(1);
    expect(await fetchFile(hostOf("nope.md"), { aborted: never })).toEqual({ ok: false, code: "not_found" });
  });

  it("ends with the reason when a later part is refused", async () => {
    const file = async (part: number): Promise<FilePart> =>
      part === 3 ? { ok: false, code: "no_answer" } : filePartOf(FILES_FOLDER, `${FILES_FOLDER}/src/sync/generated.ts`, part);
    expect(await fetchFile(file, { aborted: never })).toEqual({ ok: false, code: "no_answer" });
  });

  it("hands over nothing when a part disagrees, is the wrong length, or is not the part asked for", async () => {
    const path = `${FILES_FOLDER}/src/sync/generated.ts`;
    const real = (part: number) => filePartOf(FILES_FOLDER, path, part);
    const cases: Record<string, (part: number) => FilePart> = {
      "another size": (part) => (part === 2 ? { ...(real(2) as Extract<FilePart, { ok: true }>), size: 99_999 } : real(part)),
      "another name": (part) => (part === 2 ? { ...(real(2) as Extract<FilePart, { ok: true }>), name: "other.ts" } : real(part)),
      "another part": (part) => (part === 2 ? real(3) : real(part)),
      "a short part": (part) => (part === 2 ? { ...(real(2) as Extract<FilePart, { ok: true }>), data: encodeBase64url(new Uint8Array(10)) } : real(part)),
      "not base64url": (part) => (part === 2 ? { ...(real(2) as Extract<FilePart, { ok: true }>), data: "***" } : real(part)),
      "too many parts": (part) => ({ ...(real(part) as Extract<FilePart, { ok: true }>), parts: 9999 }),
      "a file past the limit": (part) => ({ ...(real(part) as Extract<FilePart, { ok: true }>), size: 5_000_000, parts: 352 }),
    };
    for (const [name, make] of Object.entries(cases)) {
      const got = await fetchFile((part) => Promise.resolve(make(part)), { aborted: never });
      expect(got, name).toEqual({ ok: false, code: "failed" });
    }
  });

  it("stops when the person closed it first", async () => {
    let closed = false;
    const file = vi.fn(async (part: number) => {
      const answer = filePartOf(FILES_FOLDER, `${FILES_FOLDER}/src/sync/generated.ts`, part);
      if (part === 1) closed = true;
      return answer;
    });
    expect(await fetchFile(file, { aborted: () => closed })).toEqual({ ok: false, code: "aborted" });
    expect(file).toHaveBeenCalledTimes(1);
  });
});

describe("the scripted host", () => {
  it("answers as the real one does for a folder, a secret, a missing file and a part past the end", () => {
    expect(filePartOf(FILES_FOLDER, `${FILES_FOLDER}/docs/sync-fix.md`, 1)).toMatchObject({ ok: true, name: "sync-fix.md", part: 1, parts: 1 });
    expect(filePartOf(FILES_FOLDER, "/Users/maya/Developer/sylo-cloud/docs/sync-fix.md", 1)).toMatchObject({ ok: true });
    expect(filePartOf(FILES_FOLDER, `${FILES_FOLDER}/.env`, 1)).toMatchObject({ ok: false, code: "not_allowed", detail: "secret_store" });
    expect(filePartOf(FILES_FOLDER, `${FILES_FOLDER}/keys/server.pem`, 1)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(filePartOf(FILES_FOLDER, "~/Documents/a.md", 1)).toEqual({ ok: false, code: "outside_folders" });
    expect(filePartOf(FILES_FOLDER, `${OUTSIDE_FOLDER}/report.md`, 1)).toMatchObject({ ok: true, name: "report.md" });
    expect(listingOf(FILES_FOLDER, OUTSIDE_FOLDER)).toMatchObject({ ok: true, name: "owner-proxy" });
    expect(filePartOf(FILES_FOLDER, `${FILES_FOLDER}/nope.md`, 1)).toEqual({ ok: false, code: "not_found" });
    expect(filePartOf(FILES_FOLDER, `${FILES_FOLDER}/docs/sync-fix.md`, 2)).toMatchObject({ ok: false });
  });
});

describe("a folder", () => {
  it("is told from a file by the extension of its name, which a dot at the start or none does not give", () => {
    expect(hasExtension("notes.md")).toBe(true);
    expect(hasExtension("v1.2")).toBe(true);
    for (const name of ["docs", ".env", "Makefile", ".git", "trailing."]) expect(hasExtension(name), name).toBe(false);
  });

  it("has words for each way it would not open, and none that say file", () => {
    expect(folderWords("not_found", "not_a_folder", "Bison")).toBe("That isn’t a folder.");
    expect(folderWords("not_found", undefined, "Bison")).toBe("That folder isn’t there anymore.");
    expect(folderWords("outside_folders", undefined, "Bison")).toBe("That folder is outside the folders this session works in.");
    expect(folderWords("not_allowed", "secret_store", "Bison")).toBe("Hidden and secret folders never open here.");
    expect(folderWords("needs_permission", "full_disk_access", "Bison")).toBe(
      "Bison needs Full Disk Access to show that folder. Open Sylo there and allow it.",
    );
    expect(folderWords("unsupported", undefined, "Bison")).toBe("Sylo on Bison needs an update to show folders. Open Sylo on that Mac and update it.");
    expect(folderWords("offline", undefined, "Bison")).toBe("Bison is idle. Try again when it’s back.");
    for (const code of ["failed", "unexpected", "rate_limited", "needs_permission", "no_keys", "unavailable"]) {
      expect(folderWords(code, undefined, "Bison"), code).not.toMatch(/file/i);
    }
  });

  it("keeps the entries a row can show, and counts the rest as not shown", async () => {
    const entries = [
      { name: "a", kind: "folder" as const },
      { name: "b/c", kind: "file" as const },
      { name: "", kind: "file" as const },
      ...Array.from({ length: 200 }, (_, n) => ({ name: `f${n}`, kind: "file" as const })),
    ];
    const got = await fetchFolder(async () => ({ ok: true, name: "src", entries, more: 5, truncated: true }), { aborted: never });
    expect(got).toMatchObject({ ok: true, name: "src", more: 5 + 2 + 1, truncated: true });
    expect(got.ok && got.entries).toHaveLength(200);
    expect(await fetchFolder(async () => ({ ok: false, code: "not_found", detail: "not_a_folder" }), { aborted: never })).toEqual({
      ok: false,
      code: "not_found",
      detail: "not_a_folder",
    });
    expect(await fetchFolder(async () => ({ ok: true, name: "src", entries: [], more: 0, truncated: false }), { aborted: () => true })).toEqual({
      ok: false,
      code: "aborted",
    });
  });
});

describe("where else a bare file name may be", () => {
  const rows = [
    { kind: "assistant", id: "a1", text: "The list is in **MANTLE-CONTENT.md**, and see (coordinator/quoll39/MANTLE-CONTENT.md)." },
    { kind: "steps", id: "s1", steps: [{ id: "t1", name: "Write", detail: "quoll39/MANTLE-CONTENT.md", path: "/Users/maya/work/quoll39/MANTLE-CONTENT.md" }] },
    { kind: "steps", id: "s2", steps: [{ id: "t2", name: "Write", detail: "x/other.md", path: "/Users/maya/work/other.md" }] },
  ] as const;

  it("lists the paths this session wrote or named that end in the name, newest first", () => {
    expect(pathsNamed(rows as never, "MANTLE-CONTENT.md")).toEqual(["/Users/maya/work/quoll39/MANTLE-CONTENT.md", "coordinator/quoll39/MANTLE-CONTENT.md"]);
  });

  it("needs the whole relative path to match, and leaves absolute links alone", () => {
    expect(pathsNamed(rows as never, "quoll39/MANTLE-CONTENT.md")).toHaveLength(2);
    expect(pathsNamed(rows as never, "other/MANTLE-CONTENT.md")).toEqual([]);
    expect(pathsNamed(rows as never, "/Users/maya/a/MANTLE-CONTENT.md")).toEqual([]);
    expect(pathsNamed(rows as never, "../MANTLE-CONTENT.md")).toEqual([]);
  });

  it("says which paths it tried", () => {
    expect(fileWords("not_found", undefined, "Bison", ["~/a/x.md", "/b/x.md"])).toContain("~/a/x.md, /b/x.md");
    expect(fileWords("not_found", "not_a_file", "Bison", ["~/a"])).not.toContain("~/a");
  });
});
