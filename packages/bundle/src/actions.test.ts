import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { appActions } from "./actions.ts";
import { checkBundle } from "./check.ts";
import { appManifest } from "./manifest.ts";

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

const base = folder(`${root}templates/app`);

function variant(view: string, change?: (app: Record<string, unknown>) => void): Record<string, Uint8Array> {
  const manifest = JSON.parse(new TextDecoder().decode(base["sylo.json"])) as { app: Record<string, unknown> };
  change?.(manifest.app);
  return { ...base, "sylo.json": enc.encode(JSON.stringify(manifest)), "view/index.html": enc.encode(view) };
}

async function problems(files: Record<string, Uint8Array>): Promise<Array<[number, string]>> {
  const result = await checkBundle(files);
  return result.ok ? [] : result.problems.map((found) => [found.rule, found.path]);
}

describe("actions in the manifest", () => {
  test("every declared table has the generated actions, and custom ones follow", () => {
    const manifest = appManifest.parse({
      sylo: 1,
      kind: "app",
      id: "habits",
      version: 1,
      title: "Habits",
      subtitle: "s",
      description: "d",
      by: "b",
      can: ["x"],
      cannot: ["y"],
      app: {
        view: "view/index.html",
        tables: { runs: { fields: { km: { type: "number" } } } },
        actions: { "week-total": { says: "Adds up this week's runs", kind: "read", args: { week: { type: "text" } } } },
      },
    });
    const names = appActions(manifest.app).map((entry) => `${entry.from}:${entry.name}`);
    expect(names).toEqual(["table:list", "table:get", "table:add", "table:update", "table:remove", "table:search", "custom:week-total"]);
  });

  test("an app with no table has no generated actions", () => {
    const manifest = appManifest.parse({ ...JSON.parse(new TextDecoder().decode(base["sylo.json"])), app: { view: "view/index.html" } });
    expect(appActions(manifest.app)).toEqual([]);
  });

  test("a custom action named like a generated one is rule 35", async () => {
    const files = variant("<p>x</p>", (app) => {
      app.actions = { add: { says: "Adds", kind: "write" } };
    });
    expect(await problems(files)).toEqual([[35, "sylo.json#app.actions.add"]]);
  });

  test("a malformed action is rule 34", async () => {
    const files = variant("<p>x</p>", (app) => {
      app.actions = { go: { says: "", kind: "maybe" } };
    });
    expect((await problems(files)).map(([rule]) => rule)).toContain(34);
  });
});

describe("parity: what the screen does, Sylo can do", () => {
  const actions = (app: Record<string, unknown>): void => {
    app.actions = { refresh: { says: "Reloads the numbers", kind: "read" } };
  };

  test("app.call of a declared custom or generated action passes", async () => {
    const files = variant('<script>sylo.app.call("refresh", {}); sylo.app.call("add", {table: "items", row: {}});</script>', actions);
    expect(await problems(files)).toEqual([]);
  });

  test("app.call of an undeclared action is rule 36", async () => {
    expect(await problems(variant('<script>sylo.app.call("nuke", {});</script>', actions))).toEqual([[36, "view/index.html"]]);
  });

  test("a kv write no uiOnly prefix covers is rule 37, one it covers passes", async () => {
    expect(await problems(variant('<script>sylo.kv.set("theme", "dark");</script>'))).toEqual([[37, "view/index.html"]]);
    expect(await problems(variant('<script>sylo.call("kv.delete", {key: "theme"});</script>'))).toEqual([[37, "view/index.html"]]);
    const marked = (app: Record<string, unknown>): void => {
      app.kv = { uiOnly: [{ prefix: "ui.", why: "Only remembers the colour you picked" }] };
    };
    expect(await problems(variant('<script>sylo.kv.set("ui.theme", "dark"); sylo.kv.set(`ui.x`, 1);</script>', marked))).toEqual([]);
    expect(await problems(variant('<script>sylo.kv.set("theme", "dark");</script>', marked))).toEqual([[37, "view/index.html"]]);
  });

  test("a kv write whose key cannot be read is rule 37", async () => {
    expect(await problems(variant("<script>sylo.kv.set(name, 1);</script>"))).toEqual([[37, "view/index.html"]]);
  });

  test("a kv read is free", async () => {
    expect(await problems(variant('<script>sylo.kv.get("theme"); sylo.call("kv.get", {key: "x"});</script>'))).toEqual([]);
  });

  test("a table the manifest does not declare is rule 37", async () => {
    expect(await problems(variant('<script>sylo.db.table("secrets").add({});</script>'))).toEqual([[37, "view/index.html"]]);
    expect(await problems(variant('<script>sylo.call("db.add", {table: "secrets", row: {}});</script>'))).toEqual([[37, "view/index.html"]]);
    expect(await problems(variant('<script>sylo.db.table("items").add({});</script>'))).toEqual([]);
  });

  test("scripts in other view files are read too", async () => {
    const files = { ...variant("<p>x</p>"), "view/app.js": enc.encode('sylo.app.call("nuke", {})') };
    expect(await problems(files)).toEqual([[36, "view/app.js"]]);
  });

  test("no action and no table is a warning, not a failure", async () => {
    const quiet = await checkBundle(
      variant("<p>x</p>", (app) => {
        app.tables = {};
      }),
    );
    expect(quiet.ok && quiet.warnings.map((warning) => warning.rule)).toEqual([38]);
    const shipped = await checkBundle(base);
    expect(shipped.ok && shipped.warnings).toEqual([]);
  });

  test("a screen that shows data with no action is a failure, a calculator stays a warning", async () => {
    const bare = (app: Record<string, unknown>) => {
      app.tables = {};
    };
    const net = await checkBundle(
      variant("<p>x</p>", (app) => {
        bare(app);
        app.capabilities = [{ api: "host.fetch", why: "Read the status on your Mac" }];
      }),
    );
    expect(net.ok ? [] : net.problems.map((found) => found.rule)).toEqual([38]);
    const kv = await checkBundle(variant('<script>sylo.kv.get("last")</script>', bare));
    expect(kv.ok ? [] : kv.problems.map((found) => found.rule)).toEqual([38]);
    const declared = await checkBundle(
      variant("<p>x</p>", (app) => {
        bare(app);
        app.capabilities = [{ api: "host.fetch", why: "Read the status on your Mac" }];
        app.actions = { read: { says: "What the screen shows.", kind: "read" } };
      }),
    );
    expect(declared.ok && declared.warnings).toEqual([]);
  });

  test("a problem never carries source text beyond the name", async () => {
    const result = await checkBundle(variant('<script>const secret = "hunter2"; sylo.app.call("nuke", {secret});</script>'));
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });
});

describe("the published vectors for the action rules", () => {
  interface Vector {
    id: string;
    operation: string;
    inputs: { files: Record<string, string | { hex: string }> };
    expected: { valid: boolean; rules: number[] };
  }
  const file = JSON.parse(readFileSync(`${root}../../docs/specs/bundle/v1.vectors.json`, "utf8")) as { cases: Vector[] };
  const mine = file.cases.filter((one) => /^(action|view)-/.test(one.id));

  test("the action cases are there", () => {
    expect(mine.length).toBeGreaterThanOrEqual(7);
  });

  test.for(mine.map((one) => [one.id, one] as const))("%s", async ([, one]) => {
    const files = Object.fromEntries(Object.entries(one.inputs.files).map(([path, text]) => [path, enc.encode(text as string)]));
    const result = await checkBundle(files);
    const rules = result.ok ? [] : [...new Set(result.problems.map((found) => found.rule))].sort((a, b) => a - b);
    expect({ valid: result.ok, rules }).toEqual({ valid: one.expected.valid, rules: one.expected.rules });
  });
});

describe("a screen writes only the fields its table declares", () => {
  // the template's table `items` declares `text` and `done`; the pod refuses a write of any other field with `invalid`
  const wrap = (script: string): string => `<script>${script}</script>`;

  test("a field the table does not declare, through an alias or the chain, is rule 37", async () => {
    const aliased = wrap('const I = sylo.db.table("items"); I.add({ text: "x", due: 1 });');
    const chained = wrap('await sylo.db.table("items").update(row.id, { done: true, note: "x" });');
    expect(await problems(variant(aliased))).toEqual([[37, "view/index.html"]]);
    expect(await problems(variant(chained))).toEqual([[37, "view/index.html"]]);
  });

  test("declared fields, nested values and another table's own check are not flagged", async () => {
    const fine = wrap(
      'const I = sylo.db.table("items"); await I.add({ text: "x", done: false }); await I.update(rows.get(a + "|" + b).id, { done: !row.done });',
    );
    expect(await problems(variant(fine))).toEqual([]);
  });

  test("the habit tracker's tick, a `done` flag its table never declared, is caught", async () => {
    const view = wrap('const D = sylo.db.table("days"); await D.add({ habit: id, day: k, done: true });');
    const files = variant(view, (app) => {
      app.tables = { days: { fields: { habit: { type: "text", max: 40, required: true }, day: { type: "text", max: 10, required: true } } } };
    });
    expect(await problems(files)).toEqual([[37, "view/index.html"]]);
  });
});
