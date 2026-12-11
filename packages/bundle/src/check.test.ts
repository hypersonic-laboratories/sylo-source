// biome-ignore-all lint/security/noSecrets: the inputs are SVG and JSON snippets, not secrets.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { checkBundle, outsideCode, personalityProblem, skillLayoutProblem } from "./check.ts";
import { checkGlyph } from "./glyph.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const enc = new TextEncoder();

function folder(dir: string, prefix = ""): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      Object.assign(out, folder(full, `${prefix}${name}/`));
    } else {
      out[`${prefix}${name}`] = new Uint8Array(readFileSync(full));
    }
  }
  return out;
}

function withFile(base: Record<string, Uint8Array>, path: string, text: string | undefined): Record<string, Uint8Array> {
  const copy = { ...base };
  if (text === undefined) {
    delete copy[path];
  } else {
    copy[path] = enc.encode(text);
  }
  return copy;
}

function withManifest(base: Record<string, Uint8Array>, change: (manifest: Record<string, unknown>) => void): Record<string, Uint8Array> {
  const manifest = JSON.parse(new TextDecoder().decode(base["sylo.json"])) as Record<string, unknown>;
  change(manifest);
  return withFile(base, "sylo.json", JSON.stringify(manifest));
}

async function rules(files: Record<string, Uint8Array>): Promise<number[]> {
  const result = await checkBundle(files);
  return result.ok ? [] : [...new Set(result.problems.map((problem) => problem.rule))].sort((a, b) => a - b);
}

const app = folder(`${root}templates/app`);
const skill = folder(`${root}templates/skill`);
const skillText = (): string => new TextDecoder().decode(skill["SKILL.md"]);
const soul = folder(`${root}templates/soul`);
const usage = folder(`${root}examples/usage`);
// the glyph files an older bundle shipped, before an app named a glyph of the pack
const OLD_IDLE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 19.5v-6M12 19.5v-14M18.5 19.5v-9"/></g></svg>';
const OLD_SELECTED =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="currentColor"><rect x="3.5" y="11.5" width="4" height="9" rx="1.25"/><rect x="10" y="4" width="4" height="16.5" rx="1.25"/><rect x="16.5" y="8" width="4" height="12.5" rx="1.25"/></g></svg>';
const direct = folder(`${root}examples/usage-direct`);

describe("the shipped templates and example", () => {
  test.for([
    ["app", app, "app"],
    ["skill", skill, "skill"],
    ["soul", soul, "soul"],
    ["usage", usage, "app"],
    ["usage-direct", direct, "app"],
  ] as const)("%s passes", async ([, files, kind]) => {
    const result = await checkBundle(files);
    expect(result.ok ? "ok" : result.problems).toBe("ok");
    if (result.ok) {
      expect(result.manifest.kind).toBe(kind);
      expect(result.hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("an older bundle's glyph files are still normalized and keep their hash when already normal, though only the pack's glyph is drawn", async () => {
    const old = {
      ...usage,
      "glyph/idle.svg": enc.encode(OLD_IDLE),
      "glyph/selected.svg": enc.encode(OLD_SELECTED),
    };
    const result = await checkBundle(old);
    if (!result.ok) {
      throw new Error("usage");
    }
    expect(result.glyphs.idle).toContain('viewBox="0 0 24 24"');
    const again = await checkBundle(result.files);
    expect(again.ok && again.hash).toBe(result.hash);
  });

  test("files outside the layout are ignored and do not change the hash", async () => {
    const plain = await checkBundle(app);
    const extra = await checkBundle({ ...app, "notes/todo.txt": enc.encode("x"), LICENSE: enc.encode("y") });
    expect(plain.ok && extra.ok && extra.hash === plain.hash).toBe(true);
  });
});

describe("limits fail with their rule", () => {
  test("a missing manifest is rule 4", async () => expect(await rules(withFile(app, "sylo.json", undefined))).toContain(4));
  test("a manifest that is not JSON is rule 4", async () => expect(await rules(withFile(app, "sylo.json", "{nope"))).toEqual([4]));
  test("an unknown kind is rule 5", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          m.kind = "widget";
        }),
      ),
    ).toEqual([5]));
  test("a bad id is rule 6", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          m.id = "Bad_Id";
        }),
      ),
    ).toEqual([6]));
  test("version 0 is rule 7", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          m.version = 0;
        }),
      ),
    ).toEqual([7]));
  test("an empty title is rule 8", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          m.title = "";
        }),
      ),
    ).toEqual([8]));
  test("no can is rule 9", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          m.can = [];
        }),
      ),
    ).toEqual([9]));
  test("an http source is rule 10", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          m.source = "http://example.com/x";
        }),
      ),
    ).toEqual([10]));
  test("net without origins is rule 13", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          (m.app as { capabilities: unknown }).capabilities = [{ api: "net", why: "Look something up" }];
        }),
      ),
    ).toEqual([13]));
  test("a capability named twice is rule 12", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          (m.app as { capabilities: unknown }).capabilities = [
            { api: "ai", why: "a" },
            { api: "ai", why: "b" },
          ];
        }),
      ),
    ).toEqual([12]));
  test("an unknown capability is rule 12", async () =>
    expect(
      await rules(
        withManifest(app, (m) => {
          (m.app as { capabilities: unknown }).capabilities = [{ api: "root", why: "a" }];
        }),
      ),
    ).toEqual([12]));
  test("a missing view is rule 16", async () => expect(await rules(withFile(app, "view/index.html", undefined))).toEqual([16]));
  test("a view file of another type is rule 16", async () => expect(await rules(withFile(app, "view/run.exe", "x"))).toEqual([16]));
  test("a view page over 512 KiB is rule 16", async () => expect(await rules(withFile(app, "view/index.html", "a".repeat(512 * 1024 + 1)))).toEqual([16]));
  test("an app that names no glyph and ships none is rule 17", async () => {
    const bare = withManifest(app, (manifest) => Object.assign(manifest.app as Record<string, unknown>, { glyph: undefined }));
    expect(await rules(bare)).toEqual([17]);
  });
  test("a glyph id that is not in the pack is rule 47, and one that is passes with no glyph files", async () => {
    expect(await rules(withManifest(app, (manifest) => ((manifest.app as Record<string, unknown>).glyph = "my-own-picture")))).toEqual([47]);
    expect(await rules(withManifest(app, (manifest) => ((manifest.app as Record<string, unknown>).glyph = "gauge")))).toEqual([]);
    expect(Object.keys(app).filter((path) => path.startsWith("glyph/"))).toEqual([]);
  });
  test("an older bundle with glyph files and no id still passes, with a warning to name a glyph", async () => {
    const old = { ...usage, "glyph/idle.svg": enc.encode(OLD_IDLE), "glyph/selected.svg": enc.encode(OLD_SELECTED) };
    const bare = withManifest(old, (manifest) => Object.assign(manifest.app as Record<string, unknown>, { glyph: undefined }));
    const result = await checkBundle(bare);
    expect(result.ok && result.warnings.some((warning) => warning.rule === 47)).toBe(true);
  });
  test("65 files is rule 2", async () => {
    const files = { ...app };
    for (let i = 0; i < 65; i += 1) {
      files[`view/f${i}.js`] = enc.encode("x");
    }
    expect(await rules(files)).toEqual([2, 16]);
  });
  test("a path with .. is rule 1", async () => expect(await rules({ ...app, "../evil": enc.encode("x") })).toEqual([1]));
  test("a skill with front matter is rule 25", async () => expect(await rules(withFile(skill, "SKILL.md", "---\nname: x\n---\nDo it."))).toEqual([25]));
  test("a skill with HTML is rule 25", async () => expect(await rules(withFile(skill, "SKILL.md", "Do <b>it</b>."))).toEqual([25]));
  test("a skill with HTML is rule 25 only, the layout is not also reported", async () =>
    expect(await rules(withFile(skill, "SKILL.md", `${skillText().replace("Looks back", "Looks <b>back</b>")}`))).toEqual([25]));
  test("a skill without Done when is rule 45, naming the heading", async () => {
    const files = withFile(skill, "SKILL.md", skillText().replace(/## Done when\n\n.*\n\n/, ""));
    expect(await rules(files)).toEqual([45]);
    const result = await checkBundle(files);
    expect(result.ok ? [] : result.problems).toEqual([{ path: "SKILL.md", rule: 45, message: 'SKILL.md layout: the ## heading "Done when" is missing' }]);
  });
  test("a skill whose title differs from the manifest is rule 45", async () =>
    expect(await rules(withFile(skill, "SKILL.md", skillText().replace("# Weekly review", "# Review")))).toEqual([45]));
  test("a skill with Sources before Done when is rule 45", async () => {
    const text = skillText().replace("## Done when", "## Zzz").replace("## Sources", "## Done when").replace("## Zzz", "## Sources");
    expect(skillLayoutProblem(text, "Weekly review")).toBe('the ## heading "Done when" is out of place');
  });
  test("a skill with seven jobs or none is rule 45", () => {
    const jobs = (n: number): string =>
      skillText().replace(/## Look back[\s\S]*?(?=## Ask)/, Array.from({ length: n }, (_, i) => `## Job ${i}\n\nDo it.\n\n`).join(""));
    expect(skillLayoutProblem(jobs(6), "Weekly review")).toBeUndefined();
    expect(skillLayoutProblem(jobs(7), "Weekly review")).toBeDefined();
    expect(skillLayoutProblem(jobs(0), "Weekly review")).toBeDefined();
  });
  test("Pitfalls must come last and a heading in a fence is ignored", () => {
    expect(skillLayoutProblem(`${skillText()}\n## Extra\n`, "Weekly review")).toBeDefined();
    expect(skillLayoutProblem(skillText().replace("Keep it brief.", "```\n## Extra\n```\nKeep it brief."), "Weekly review")).toBeUndefined();
    expect(skillLayoutProblem(skillText().replace("## Ask", "### Detail\n\n## Ask  "), "Weekly review")).toBeUndefined();
  });
  test("a purpose line must exist and not be a heading", () => {
    expect(skillLayoutProblem(skillText().replace(/Looks back.*\n/, "## Not a purpose\n"), "Weekly review")).toBeDefined();
    expect(skillLayoutProblem(skillText().replace("# Weekly review\n\n", "# Weekly review\n"), "Weekly review")).toBeDefined();
  });
  test("skill members: covers, needs, aliases and tasks pass; an unknown need or 25 words is rule 24", async () => {
    const skillWith = (member: Record<string, unknown>) => withManifest(skill, (m) => (m.skill = { asks: ["Do it"], ...member }));
    expect(await rules(skillWith({ covers: ["book-a-flight"], needs: ["browser", "app:notes"], aliases: ["old-name"], tasks: ["check-one"] }))).toEqual([]);
    expect(await rules(skillWith({ needs: ["telepathy"] }))).toEqual([24]);
    expect(await rules(skillWith({ needs: ["browser", "mail", "calendar", "remote", "app:x"] }))).toEqual([24]);
    expect(await rules(skillWith({ words: Array.from({ length: 25 }, (_, i) => `word ${i}`) }))).toEqual([24]);
    expect(await rules(skillWith({ asks: ["1", "2", "3", "4", "5", "6"] }))).toEqual([]);
    expect(await rules(skillWith({ asks: ["1", "2", "3", "4", "5", "6", "7"] }))).toEqual([24]);
    expect(await rules(skillWith({ aliases: ["a", "b", "c", "d", "e"] }))).toEqual([24]);
  });
  test("a skill with nine references is rule 26", async () => {
    const files = { ...skill };
    for (let i = 0; i < 9; i += 1) {
      files[`references/r${i}.md`] = enc.encode("Text.");
    }
    expect(await rules(files)).toEqual([26]);
  });
  test("a soul over 800 code points is rule 28", async () => expect(await rules(withFile(soul, "SOUL.md", "a".repeat(801)))).toEqual([28]));
  test("a soul with a carriage return is rule 28", async () => expect(await rules(withFile(soul, "SOUL.md", "one\r\ntwo"))).toEqual([28]));
  test("a soul over 280 tokens is rule 28 though under 800 code points", async () =>
    expect(await rules(withFile(soul, "SOUL.md", "한".repeat(100)))).toEqual([28]));
  test("an icon that is not square is rule 22", async () => {
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 0, 0, 0, 1, 0]);
    expect(await rules({ ...app, "icon.png": png })).toEqual([22]);
  });
  test("a square 512 icon passes", async () => {
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 0, 0, 0, 2, 0]);
    expect(await rules({ ...app, "icon.png": png })).toEqual([]);
  });
  test("problems never carry file content", async () => {
    const result = await checkBundle(withFile(app, "view/index.html", undefined));
    expect(JSON.stringify(result)).not.toContain("Add something");
  });
  test("personality rule matches the client protocol's limits", () => {
    expect(personalityProblem("Plain and kind.")).toBeUndefined();
    expect(personalityProblem(" leading")).toBeDefined();
    expect(personalityProblem("a".repeat(801))).toBeDefined();
  });
});

const IDLE =
  '<svg viewBox="0 0 24 24"><path d="M5 19V9m7 10V5m7 14v-6" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';

describe("glyphs", () => {
  test("a good idle glyph is normalized", () => {
    const result = checkGlyph(IDLE.replace("1.75", "1.7500"), "idle");
    expect(result.ok && result.svg).toContain('<path d="M5 19V9m7 10V5m7 14v-6"');
    expect(result.ok && result.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  });
  test.for([
    ["a script element", '<svg viewBox="0 0 24 24"><script>alert(1)</script></svg>', 18],
    ["an onload attribute", '<svg viewBox="0 0 24 24" onload="x()"></svg>', 18],
    ["a style attribute", IDLE.replace("<path ", '<path style="x:y" '), 18],
    ["a url() paint", IDLE.replace('stroke="currentColor"', 'stroke="url(#a)"'), 18],
    ["a colour", IDLE.replace('stroke="currentColor"', 'stroke="#ff0000"'), 18],
    ["a transform on a group", '<svg viewBox="0 0 24 24"><g transform="scale(2)"><path d="M5 5L9 9"/></g></svg>', 18],
    ["a comment", `<!-- hi -->${IDLE}`, 18],
    ["a wrong viewBox", IDLE.replace("0 0 24 24", "0 0 48 48"), 18],
    ["a wrong stroke width", IDLE.replace("1.75", "2"), 19],
    ["square caps", IDLE.replace('"round" stroke-linejoin', '"square" stroke-linejoin'), 19],
    ["a filled idle shape", IDLE.replace('fill="none"', 'fill="currentColor"'), 19],
    ["a drawing outside the box", IDLE.replace("M5 19", "M0.5 19"), 20],
    [
      "a curve that bulges outside the box",
      '<svg viewBox="0 0 24 24"><path d="M6 12C6 -8 18 -8 18 12" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      20,
    ],
    [
      "an arc that bulges outside the box",
      '<svg viewBox="0 0 24 24"><path d="M12 2A12 12 0 0 1 12 30" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      20,
    ],
    ["an infinite number", IDLE.replace('d="M5 19V9m7 10V5m7 14v-6"', 'd="M5 5L1e999 1e999l-1e999 -1e999"'), 18],
    ["a rect that overflows to NaN", '<svg viewBox="0 0 24 24"><rect x="-1e999" width="1e999" height="4" y="4" fill="currentColor"/></svg>', 18],
    ["too many bytes", `${IDLE}${" ".repeat(4100)}`, 21],
    ["too many commands", IDLE.replace('d="M5 19V9m7 10V5m7 14v-6"', `d="M5 5${"l1 0".repeat(401)}"`), 21],
  ] as const)("%s is refused (rule %d)", ([, svg, rule]) => {
    const result = checkGlyph(svg, "idle");
    expect(result.ok ? [] : result.problems.map((problem) => problem.rule)).toEqual([rule]);
  });
  test("a selected element stroked with no fill is refused (it would draw black)", () => {
    const svg =
      '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="8" height="8" fill="currentColor"/><path d="M14 14l6 6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    expect(checkGlyph(svg, "selected").ok).toBe(false);
  });
  test("a selected glyph must be solid", () => {
    expect(checkGlyph(IDLE, "selected").ok).toBe(false);
    expect(checkGlyph('<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor"/></svg>', "selected").ok).toBe(true);
  });
  test("a full-circle arc is measured by its bulge", () => {
    const ok = checkGlyph(
      '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      "idle",
    );
    expect(ok.ok).toBe(true);
  });
});

describe("app code that runs in the pod (rules 40 to 43)", () => {
  type Part = { secrets: { origins: string[] }[]; server?: { schedule: { run: string }[] } | undefined; capabilities: { api: string; why?: string }[] };
  const edit = (change: (part: Part) => void) => withManifest(direct, (manifest) => change(manifest.app as Part));

  test("a secret sent to an origin the net capability does not list is refused", async () => {
    const files = edit((part) => {
      part.secrets.forEach((entry) => {
        entry.origins = ["https://example.com"];
      });
    });
    expect(await rules(files)).toEqual([42]);
  });

  test("a schedule that runs a function the server does not list is refused", async () => {
    const files = edit((part) => {
      part.server?.schedule.forEach((entry) => {
        entry.run = "other";
      });
    });
    expect(await rules(files)).toEqual([41]);
  });

  test("a schedule without the background capability is refused", async () => {
    const files = edit((part) => {
      part.capabilities = part.capabilities.filter((entry) => entry.api !== "background");
    });
    expect(await rules(files)).toEqual([43]);
  });

  test("server code over 256 KiB, a missing entry and a non-js file are each refused", async () => {
    expect(await rules(withFile(direct, "server/big.js", `//${"x".repeat(256 * 1024)}`))).toEqual([40]);
    expect(await rules(withFile(direct, "server/index.js", undefined))).toEqual([40]);
    expect(await rules(withFile(direct, "server/data.json", "{}"))).toEqual([40]);
  });

  test("server files with no server member are refused", async () => {
    const files = edit((part) => {
      part.server = undefined;
      part.capabilities = part.capabilities.filter((entry) => entry.api !== "background");
    });
    expect(await rules(files)).toEqual([40]);
  });

  test("keys need the net capability", async () => {
    const files = edit((part) => {
      part.capabilities = [{ api: "background", why: "x" }];
    });
    expect(await rules(files)).toContain(42);
  });
});

describe("HTML is judged outside code (rules 25 and 26)", () => {
  test("outsideCode drops fenced blocks and inline spans", () => {
    expect(outsideCode("a `<id>` b\n```\n<x>\n```\nc <b>")).toBe("a  b\nc <b>");
  });
});

describe("rule 46: what the app's frame refuses", () => {
  const base = folder(join(root, "templates/app"));
  const view = (script: string) => withFile(base, "view/index.html", `<!doctype html><script>\nconst items = sylo.db.table("items");\n${script}\n</script>`);

  test.each([
    ["prompt('city?')", "prompt()"],
    ["window.alert('x')", "alert()"],
    ["if (confirm('sure?')) {}", "confirm()"],
    ["window.open('https://example.com')", "window.open"],
    ["localStorage.setItem('a', '1')", "localStorage"],
    ["sessionStorage.getItem('a')", "sessionStorage"],
    ["indexedDB.open('x')", "indexedDB"],
    ["document.cookie = 'a=1'", "document.cookie"],
    ["navigator.geolocation.getCurrentPosition(() => {})", "navigator.geolocation"],
  ])("refuses %s with its replacement named", async (script, name) => {
    const result = await checkBundle(view(script));
    expect(result.ok).toBe(false);
    const found = result.ok ? [] : result.problems.filter((each) => each.rule === 46);
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain(name);
  });

  test("a <form> is allowed: only a form with no submit handler gets a warning", async () => {
    const page = (markup: string, script = "") =>
      withFile(base, "view/index.html", `<!doctype html>${markup}<script>\nconst items = sylo.db.table("items");${script}\n</script>`);
    const warned = async (html: ReturnType<typeof page>) => {
      const result = await checkBundle(html);
      expect(result.ok).toBe(true);
      return result.ok ? result.warnings.filter((each) => each.rule === 46 && each.message.includes("<form>")).length : -1;
    };
    expect(await warned(page('<form id="f"><input><button>Find</button></form>'))).toBe(1);
    expect(await warned(page('<form id="f" onsubmit="go(); return false"><input></form>'))).toBe(0);
    expect(await warned(page('<form id="f"><input></form>', 'document.getElementById("f").onsubmit = (e) => { e.preventDefault(); };'))).toBe(0);
    expect(await warned(page('<form id="f"><input></form>', "document.addEventListener('submit', () => {});"))).toBe(0);
    expect(await warned(page("<!-- no <form> here --><input><button>Find</button>"))).toBe(0);
  });

  test("passes the template, a comment that names a primitive, and a field called prompt", async () => {
    expect((await checkBundle(base)).ok).toBe(true);
    expect((await checkBundle(view("// never prompt() or localStorage\nconst q = { prompt: 'x' }; sylo.ai.ask(q.prompt)"))).ok).toBe(true);
  });

  test("warns, and does not refuse, a stored day from toISOString", async () => {
    const result = await checkBundle(view("const day = new Date().toISOString().slice(0, 10);"));
    expect(result.ok).toBe(true);
    expect(result.ok ? result.warnings.some((each) => each.rule === 46) : false).toBe(true);
  });
});

describe("rule 46 reads script bodies only", () => {
  const base = folder(join(root, "templates/app"));
  test("prose in the markup that names prompt( is not a call", async () => {
    const html = '<!doctype html><p>Enter a prompt (optional) and confirm (yes or no)</p><script>const items = sylo.db.table("items");</script>';
    expect((await checkBundle(withFile(base, "view/index.html", html))).ok).toBe(true);
  });
});
