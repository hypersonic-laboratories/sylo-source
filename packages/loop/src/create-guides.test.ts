// The making guides (create-an-app, create-a-skill, create-a-soul): the app guide's reference table is the bundle standard's own, so the guide can't drift from the API.
import { apiReference } from "@sylo/bundle/api";
import { appManifest } from "@sylo/bundle/manifest";
import { TEMPLATES } from "@sylo/bundle/templates";
import { syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, it } from "vitest";
import { MAKING_GUIDES } from "./making-guides.ts";
import { LAB_SKILLS } from "./mode-skills.ts";
import { LAB_MAKING_TEXT } from "./prompt-text.ts";

describe("the making guides", () => {
  it("carry the app API table exactly as the standard generates it", () => {
    expect(LAB_MAKING_TEXT["create-an-app"]).toContain(apiReference());
  });

  it("are offered by the lab mode and read whole by one skill read", () => {
    expect(LAB_SKILLS.making?.map((each) => each.id)).toEqual(["create-an-app", "create-a-skill", "create-a-soul", "about-your-sylo"]);
    for (const guide of MAKING_GUIDES) {
      expect(guide.asks?.length, guide.id).toBeGreaterThan(0);
      // `sylo skill read` prints at most 20,000 characters with its one-line header, so a guide stays under that less the header.
      expect(guide.body.length, guide.id).toBeLessThan(19_900);
      for (const step of guide.id === "about-your-sylo"
        ? []
        : ["sylo bundle template", "sylo bundle draft", "sylo bundle put", "sylo bundle check", "sylo bundle install"]) {
        expect(guide.body, `${guide.id} ${step}`).toContain(step);
      }
    }
  });

  it("tell the app to ask for a place when it needs one, and to show every failed call", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain("cannot read the device's location");
    expect(app).toContain('Never leave a screen on "Finding where you are"');
    expect(app).toContain("`no_host`");
    expect(app).toContain("Open-Meteo");
    expect(app).toContain("ok, but");
    expect(app).toContain("never a blank screen or a spinner");
  });

  it("send an app made from an attached design to the design's markup, not its words", () => {
    expect(LAB_MAKING_TEXT["create-an-app"]).toContain("`sylo chat file --attachment <id> --source`");
  });

  it("say the install answer is for your Sylo, to tell in its own words, never to be quoted", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain("The install answer is for you: tell them in your own words (step 6).");
    expect(app).not.toContain("quote the whole install answer");
  });

  it("send the app to the glyph pack by search and keep the tile its own drawing, with no glyph svg to write", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain("`app.glyph`");
    expect(app).toContain("sylo bundle glyphs");
    expect(app).toContain("write no `glyph/*.svg`");
    expect(app).not.toContain("glyph/idle.svg");
    expect(app).toContain("may be its own drawing");
  });

  it("make actions step one for an app and tell the person where it went", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app.indexOf("Design the actions first")).toBeGreaterThan(0);
    expect(app).toContain("sylo.app.call");
    expect(app).toContain("sylo <app-id> --help");
    expect(app).toContain("usage-direct");
    expect(app).toContain("secrets.ask");
    expect(LAB_MAKING_TEXT["create-a-soul"]).toContain("sylo bundle use --previous");
    expect(LAB_MAKING_TEXT["create-a-soul"]).toContain("sylo bundle use --id default");
  });

  it("asks what a bare app ask should do before anything starts, and never writes a page for an app", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain('"What should it do?"');
    expect(app).toContain("Start nothing and invent no app");
    expect(app).toContain("never run `sylo doc show`");
  });

  it("make every app readable by Sylo and have ai apps ask memory first", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain("Every app has a read action");
    expect(app).toContain("memory.search");
    expect(app).toContain("an app that calls `ai.*` about the person calls `memory.search` first");
  });

  it("teach a chart in inline SVG for both colour schemes, the unset key as a pass, the screen's error words and the result limit", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain("## Charts");
    expect(app).toContain("viewBox");
    expect(app).toContain("prefers-color-scheme: dark");
    expect(app).toContain("self-test: needs key <name>");
    expect(app).toContain("`no_key`");
    expect(app).toContain("start of its message");
    expect(app).toContain("at most 256 KiB");
    expect(app).toContain("sylo bundle share --id <id>");
    expect(app).toContain("never `module.exports` or `require`");
    expect(app).toContain("only after `sylo bundle install` answered `Installed` or `Replaced`");
  });

  it("keep a read answer short and a chart right: no raw rows, twice the window for a change, the unit a person reads, a capped chart that fits a desktop", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain("returns a summary under 3,000 characters");
    expect(app).toContain("never raw rows");
    expect(app).toContain("fetch twice the window (2N days)");
    expect(app).toContain('say "no figure for <date>"');
    expect(app).toContain("Convert to the unit a person reads before scaling");
    expect(app).toContain("max-width:440px");
    expect(app).toContain('font-size="11"');
    expect(app).toContain("non-scaling-stroke");
    expect(app).toContain("minmax(300px,1fr)");
    expect(app).not.toMatch(/320 120" width/u);
  });

  it("show how an app pages a large feed under the fetch and run limits, and that a refusal names the limit it met", () => {
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain("## A large feed");
    expect(app).toContain("is refused, naming it");
    expect(app).toContain("`fetch_too_large`");
    expect(app).toContain("filter at the source");
    expect(app).toContain("a few pages a run with the cursor kept by `sylo.kv.set` for the next run");
    expect(app).toContain("trimmed rows in a table");
  });

  it("declare a key inside app: every json example parses as a manifest, and none has a top-level secrets", () => {
    const blocks = [...LAB_MAKING_TEXT["create-an-app"].matchAll(/```json\n([\s\S]*?)\n```/gu)].map(
      (each) => JSON.parse(each[1] ?? "") as Record<string, unknown>,
    );
    expect(blocks.length).toBeGreaterThan(0);
    const head = { sylo: 1, kind: "app", id: "x", version: 1, title: "X", subtitle: "x", description: "x", by: "x", can: ["x"], cannot: ["x"] };
    let keyed = 0;
    for (const block of blocks) {
      expect(block, "a top-level secrets is dropped without a word").not.toHaveProperty("secrets");
      const manifest = appManifest.parse({ ...head, view: undefined, ...block, app: { view: "view/index.html", ...(block.app as object) } });
      keyed += manifest.app.secrets?.length ?? 0;
    }
    expect(keyed).toBeGreaterThan(0);
    const app = LAB_MAKING_TEXT["create-an-app"];
    expect(app).toContain("Declare each in `app.secrets`");
    expect(app).toContain("with `secrets.status`, never a net call");
  });

  it("show the skill template word for word, which reads the week's to-dos with `sylo todo list`", () => {
    const skill = LAB_MAKING_TEXT["create-a-skill"];
    expect(skill).toContain(`\`\`\`json\n${TEMPLATES.skill["sylo.json"]}\`\`\``);
    expect(skill).toContain(`\`\`\`markdown\n${TEMPLATES.skill["SKILL.md"]}\`\`\``);
    expect(TEMPLATES.skill["SKILL.md"]).toContain("`sylo todo list`");
    expect(JSON.parse(TEMPLATES.skill["sylo.json"] ?? "{}").skill.uses).toContain("todo list");
  });

  it("name only commands this build has, in the skill template and in the skill guide", () => {
    const line = syloCommandLine({ bundles: true, testActions: false });
    const skill = LAB_MAKING_TEXT["create-a-skill"];
    const named = [TEMPLATES.skill["SKILL.md"] ?? "", skill].flatMap((text) =>
      [...text.matchAll(/`sylo ([a-z]+) ([a-z]+)/gu)].map(([, namespace, action]) => `${namespace} ${action}`),
    );
    const uses: string[] = JSON.parse(TEMPLATES.skill["sylo.json"] ?? "{}").skill.uses;
    expect(named.length).toBeGreaterThan(10);
    for (const command of [...named, ...uses]) {
      const [namespace = "", action = ""] = command.split(" ");
      expect(line.manualOf(namespace, action), command).toBeDefined();
    }
  });
});
