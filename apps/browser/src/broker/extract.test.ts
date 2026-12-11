// `extract` (the browser-box spec, rule 198) without a Chrome: the function the box runs is one constant, what it is given is data, a page only the person acts on is refused
// before anything runs, the secret-class fields reach it as nodes, and what it finds is written as an observation writes a name or an address. The function itself, against a
// real Chrome, is in extract.chrome.test.ts.
import { readFileSync } from "node:fs";
import { parseExtractFields } from "@sylo/protocol/box/extract";
import { MAX_RESULT_TEXT } from "@sylo/protocol/box/ops";
import { describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import type { Cdp, SendOptions } from "./cdp.ts";
import { EXTRACT_FUNCTION, EXTRACT_WORLD, type Found, specOf, writeExtract } from "./extract.ts";
import { FakeChrome } from "./windows.fixtures.ts";
import { filledValues } from "./wipe.ts";

vi.mock("node:timers/promises", () => import("./virtual-time.world.ts").then((each) => each.timersPromises));

let calls = 0;
function call(op: string, args: Record<string, unknown>): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 39 };
}

/** The function's own answer, as a script world gives it by value. */
interface Reply {
  value?: unknown;
  exceptionDetails?: unknown;
}

/** A Chrome whose page has a password field, and which answers the extract function with `reply`. */
class Chrome extends FakeChrome {
  reply: Reply = { value: { rows: [], more: 0, base: "https://shop.example.com/" } };
  override async send(method: string, params: Record<string, unknown> = {}, options: SendOptions = {}): Promise<unknown> {
    switch (method) {
      case "Accessibility.getFullAXTree":
        return {
          nodes: [
            { nodeId: "1", ignored: false, role: { value: "RootWebArea" }, name: { value: "" }, childIds: ["2", "3"] },
            // biome-ignore lint/style/useNamingConvention: a DevTools field name
            { nodeId: "2", parentId: "1", ignored: false, role: { value: "textbox" }, name: { value: "Password" }, backendDOMNodeId: 21, childIds: [] },
            // biome-ignore lint/style/useNamingConvention: a DevTools field name
            { nodeId: "3", parentId: "1", ignored: false, role: { value: "textbox" }, name: { value: "Search" }, backendDOMNodeId: 22, childIds: [] },
          ],
        };
      case "DOM.describeNode":
        this.sent.push({ method, params, sessionId: options.sessionId });
        return params.backendNodeId === 21
          ? { node: { nodeName: "INPUT", attributes: ["type", "password"] } }
          : { node: { nodeName: "INPUT", attributes: ["type", "search"] } };
      case "DOM.resolveNode":
        this.sent.push({ method, params, sessionId: options.sessionId });
        return { object: { objectId: `node-${String(params.backendNodeId)}` } };
      case "Page.createIsolatedWorld":
        this.sent.push({ method, params, sessionId: options.sessionId });
        return { executionContextId: 7 };
      case "Runtime.callFunctionOn":
        if (params.functionDeclaration === EXTRACT_FUNCTION) {
          this.sent.push({ method, params, sessionId: options.sessionId });
          return {
            result: this.reply.value === undefined ? {} : { value: this.reply.value },
            ...(this.reply.exceptionDetails === undefined ? {} : { exceptionDetails: this.reply.exceptionDetails }),
          };
        }
        return super.send(method, params, options);
      default:
        return super.send(method, params, options);
    }
  }
}

async function at(url: string): Promise<{ chrome: Chrome; driver: BrowserDriver }> {
  const chrome = new Chrome();
  const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
  const target = chrome.targets.get("T1");
  if (target === undefined) {
    throw new Error("no tab");
  }
  target.url = url;
  return { chrome, driver };
}

const base = { rows: "li.item", fields: ["title=a.t@text", "link=a.t@href"] };
const ran = (chrome: Chrome) => chrome.sentOf("Runtime.callFunctionOn").filter((each) => each.params.functionDeclaration === EXTRACT_FUNCTION);

describe("the function", () => {
  it("is one string constant: no part of its source is made from anything", () => {
    const source = readFileSync(new URL("./extract.ts", import.meta.url), "utf8");
    const start = source.indexOf("export const EXTRACT_FUNCTION = `") + "export const EXTRACT_FUNCTION = `".length;
    const literal = source.slice(start, source.indexOf("`;", start));
    expect(literal).toBe(EXTRACT_FUNCTION);
    // A template with a hole, a concatenation or a call anywhere in it would make the source depend on something else.
    expect(literal).not.toContain("${");
    expect(source.slice(source.indexOf("export const EXTRACT_FUNCTION"), start)).not.toMatch(/\+|\(/u);
    expect(source).not.toMatch(/new Function|eval\(/u);
  });

  it("calls only the reads the rule lists, and no focus, scroll, event, request or write", () => {
    const called = new Set([...EXTRACT_FUNCTION.matchAll(/\b([A-Za-z]+)\.call\(/gu)].map((each) => each[1]));
    expect(called).toEqual(
      new Set(["documentQueryAll", "nameOf", "query", "holds", "attribute", "baseOf", "firstOf", "nextOf", "typeOf", "dataOf", "hasAttribute"]),
    );
    const named = new Set([...EXTRACT_FUNCTION.matchAll(/\.(querySelector(?:All)?|getAttribute|hasAttribute|contains|get)\b/gu)].map((each) => each[1]));
    expect(named).toEqual(new Set(["querySelectorAll", "querySelector", "getAttribute", "hasAttribute", "contains", "get"]));
    for (const word of [
      "fetch",
      "XMLHttpRequest",
      "WebSocket",
      "sendBeacon",
      "eval",
      "Function(",
      "focus",
      "blur",
      "scroll",
      "click",
      "dispatchEvent",
      "addEventListener",
      "setAttribute",
      "removeAttribute",
      "innerHTML",
      "outerHTML",
      "insertAdjacent",
      "appendChild",
      "remove(",
      ".value",
      "checked",
      "location",
      "cookie",
      "localStorage",
    ]) {
      // `spec.value` is the cut for one value's length, the one `.value` there is.
      const found = word === ".value" ? EXTRACT_FUNCTION.replaceAll("spec.value", "").includes(word) : EXTRACT_FUNCTION.includes(word);
      expect(found, word).toBe(false);
    }
  });

  it("takes the prototypes' own methods before it touches the page, so a form named like a method is not the method", () => {
    const first = EXTRACT_FUNCTION.indexOf("document");
    expect(EXTRACT_FUNCTION.indexOf("Element.prototype")).toBeLessThan(first);
    expect(EXTRACT_FUNCTION.match(/\bdocument\b/gu)).toHaveLength(2);
    expect(EXTRACT_FUNCTION).toContain("documentQueryAll.call(document, spec.rows)");
  });
});

describe("a call", () => {
  it("runs the constant function in a world of the box's own, with the call's words as data and the secret-class fields as nodes", async () => {
    const { chrome, driver } = await at("https://shop.example.com/list");
    chrome.reply = { value: { rows: [["x"]], more: 0, base: "https://shop.example.com/" } };
    await driver.extract(call("extract", { rows: "li.item", fields: ["t=a.t@text"], skip: 3, limit: 7 }));
    const [sent] = ran(chrome);
    expect(sent?.params.functionDeclaration).toBe(EXTRACT_FUNCTION);
    expect(sent?.params.executionContextId).toBe(7);
    expect(sent?.params.arguments).toEqual([
      { value: specOf("li.item", parseExtractFields(["t=a.t@text"]) ?? [], 3, 7) },
      // the password field only: the search box is no secret
      { objectId: "node-21" },
    ]);
    expect(chrome.sentOf("Page.createIsolatedWorld").map((each) => each.params.worldName)).toContain(EXTRACT_WORLD);
    // Whatever the words, the source sent is the constant.
    expect(JSON.stringify(sent?.params.functionDeclaration)).not.toContain("li.item");
  });

  it("is data all the way: the selector text is in the first argument and nowhere in the code", async () => {
    const { chrome, driver } = await at("https://shop.example.com/list");
    await driver.extract(call("extract", { rows: "div.row-é", fields: ["name_1=span.zz@text"] }));
    const [sent] = ran(chrome);
    expect(String(sent?.params.functionDeclaration)).not.toContain("row-");
    expect(JSON.stringify(sent?.params.arguments)).toContain("div.row-é");
  });

  it("does nothing to the page: no focus, key, mouse, scroll, navigation, script injection or network", async () => {
    const { chrome, driver } = await at("https://shop.example.com/list");
    const before = chrome.sent.length;
    await driver.extract(call("extract", base));
    const methods = new Set(chrome.sent.slice(before).map((each) => each.method));
    for (const method of methods) {
      expect(method, method).not.toMatch(
        /^(Input|Network|Fetch|Emulation|Page\.(navigate|reload|addScript|bringToFront|captureScreenshot|handleJavaScriptDialog)|DOM\.(focus|scrollIntoView|setAttributeValue|setNodeValue|removeNode|performSearch)|Runtime\.evaluate|Target\.(activate|create|close))/u,
      );
    }
    expect(methods.has("Runtime.callFunctionOn")).toBe(true);
  });

  it("is refused on a page only the person acts on before the world is made or anything is read", async () => {
    for (const url of [
      "https://accounts.google.com/signin/v2",
      "https://login.example.com/",
      "https://shop.example.com/oauth/authorize?client_id=a&response_type=code",
    ]) {
      const { chrome, driver } = await at(url);
      const before = chrome.sent.length;
      await expect(driver.extract(call("extract", base)), url).rejects.toMatchObject({ outcome: "refused", code: "secret_field", detail: "person_only" });
      const methods = chrome.sent.slice(before).map((each) => each.method);
      expect(methods).not.toContain("Page.createIsolatedWorld");
      expect(methods).not.toContain("Accessibility.getFullAXTree");
      expect(ran(chrome)).toEqual([]);
    }
  });

  it("refuses a selector the page's engine does not take, and reads a function that threw or answered oddly as failed", async () => {
    const { chrome, driver } = await at("https://shop.example.com/list");
    chrome.reply = { value: { error: "selector" } };
    await expect(driver.extract(call("extract", base))).rejects.toMatchObject({ outcome: "refused", code: "invalid_args", detail: "selector" });
    chrome.reply = { exceptionDetails: { text: "boom" } };
    await expect(driver.extract(call("extract", base))).rejects.toMatchObject({ outcome: "failed", code: "failed" });
    chrome.reply = { value: "rows" };
    await expect(driver.extract(call("extract", base))).rejects.toMatchObject({ outcome: "failed", code: "failed" });
    chrome.reply = { value: { rows: [[3]], more: 0, base: "https://shop.example.com/" } };
    await expect(driver.extract(call("extract", base))).rejects.toMatchObject({ outcome: "failed", code: "failed" });
  });

  it("releases the nodes it passed, whichever way the call ended", async () => {
    const { chrome, driver } = await at("https://shop.example.com/list");
    chrome.reply = { exceptionDetails: {} };
    await driver.extract(call("extract", base)).catch(() => undefined);
    expect(chrome.sentOf("Runtime.releaseObject").map((each) => each.params.objectId)).toContain("node-21");
  });

  it("writes what the function found", async () => {
    const { chrome, driver } = await at("https://shop.example.com/list");
    chrome.reply = { value: { rows: [["Item 1", "/p/1"]], more: 4, base: "https://shop.example.com/list" } };
    expect(JSON.parse(await driver.extract(call("extract", base)))).toEqual({ rows: [["Item 1", "https://shop.example.com/p/1"]], more: 4 });
  });
});

const fields = parseExtractFields(["a=@text", "b=@href", "c=@src"]) ?? [];
const found = (rows: ReadonlyArray<ReadonlyArray<string | null>>, more = 0): Found => ({ rows, more, base: "https://shop.example.com/dir/" });

describe("writing what was found", () => {
  it("writes a value as an observation writes a name: masked, wiped, one line, 200 code points", () => {
    filledValues.add("hunter2hunter2");
    try {
      const written = JSON.parse(writeExtract(found([[`  card 4111 1111 1111 1111\n and hunter2hunter2 ${"word ".repeat(80)}`, null, null]]), fields));
      const [text] = written.rows[0];
      expect([...text]).toHaveLength(200);
      expect(text).not.toMatch(/4111|hunter2/u);
      expect(text).toMatch(/^card /u);
      expect(text).not.toContain("\n");
      expect(written.rows[0].slice(1)).toEqual([null, null]);
    } finally {
      filledValues.forget();
    }
  });

  it("writes an address whole against the page's, and hides one a person acts on, a sign-in mark, a wiped link, a script, a data URL and one with a password", () => {
    filledValues.addLink("https://app.example.com/auth/verify?token=aaaaaaaaaaaaaaaa");
    try {
      const hrefs = [
        "../up?a=1#frag",
        "https://app.example.com/auth/verify?token=aaaaaaaaaaaaaaaa",
        "https://accounts.google.com/signin/v2",
        "javascript:void(0)",
        "data:text/html;base64,AAAA",
        "https://bob:pw@example.com/",
        "mailto:a@example.com",
        "http://[bad",
      ];
      const written = JSON.parse(writeExtract(found(hrefs.map((each) => ["t", each, null])), fields)).rows.map((row: string[]) => row[1]);
      expect(written).toEqual([
        "https://shop.example.com/up?a=1#frag",
        "(hidden)",
        "(hidden)",
        "(hidden)",
        "(hidden)",
        "(hidden)",
        "mailto:a@example.com",
        "(hidden)",
      ]);
    } finally {
      filledValues.forget();
    }
  });

  it("shows a uuid in an address of the page's own site only when it is given that site", () => {
    const uuid = [8, 4, 4, 4, 12].map((length) => "0f3a9c7e".repeat(2).slice(0, length)).join("-");
    const rows = found([["t", `/bokning/kop/${uuid}/`, null]]);
    const own = JSON.parse(writeExtract(rows, fields, "shop.example.com")).rows[0][1];
    const none = JSON.parse(writeExtract(rows, fields)).rows[0][1];
    expect(own).toBe(`https://shop.example.com/bokning/kop/${uuid}/`);
    expect(JSON.parse(writeExtract(rows, fields, "www.shop.example.com")).rows[0][1]).toBe(own);
    expect(JSON.parse(writeExtract(rows, fields, "example.com")).rows[0][1]).toBe(none);
    expect(none).toBe("https://shop.example.com/bokning/kop/[secret]/");
  });

  it("writes src as it writes href", () => {
    const written = JSON.parse(writeExtract(found([["t", null, "/img/1.png"]]), fields));
    expect(written.rows[0][2]).toBe("https://shop.example.com/img/1.png");
  });

  it("cuts at whole rows within 20000 code points and counts every row it left out", () => {
    const row = ["lorem ".repeat(33), "ipsum ".repeat(33), "dolor ".repeat(33)].map((each) => each.trim());
    const text = writeExtract(
      found(
        Array.from({ length: 100 }, () => row),
        5,
      ),
      parseExtractFields(["a=@text", "b=@title", "c=@alt"]) ?? [],
    );
    const written = JSON.parse(text) as { rows: string[][]; more: number };
    expect([...text].length).toBeLessThanOrEqual(MAX_RESULT_TEXT);
    expect([...text].length).toBeGreaterThan(MAX_RESULT_TEXT - 700);
    expect(written.rows.length).toBeLessThan(100);
    expect(written.rows.every((each) => each.length === 3 && each[0] === row[0] && each[1] === row[1] && each[2] === row[2])).toBe(true);
    expect(written.rows.length + written.more).toBe(105);
  });

  it("writes a short answer whole", () => {
    expect(writeExtract(found([["a", null, null]], 2), fields)).toBe('{"rows":[["a",null,null]],"more":2}');
    expect(writeExtract(found([], 0), fields)).toBe('{"rows":[],"more":0}');
  });
});
