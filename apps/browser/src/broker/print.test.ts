// A page that asks to print (the browser-box spec, rule 137, change `printed-and-downloaded-pdfs`): the page's `window.print` tells a world of the box's in
// place of printing, the box reads it after an action settles, and makes the PDF of a top-level document's ask with the checks of a look, kept as a download.
import { runInNewContext } from "node:vm";
import { readObservation } from "@sylo/protocol/box/observation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver, type Printer } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import { PRINT_SCAN_EXPRESSION, printHolds } from "./cover.ts";
import { ADD_SCRIPT } from "./key-gate.ts";
import { countScript, PRINT_WORLD, type PrintAsked, printedName, printLine, printScript, READ_EXPRESSION } from "./print.ts";
import { advanceUntilSettled } from "./virtual-time.world.ts";
import { FakeChrome } from "./windows.fixtures.ts";

vi.mock("node:timers/promises", () => import("./virtual-time.world.ts").then((each) => each.timersPromises));

const EVENT = "sylo-print-test";
const PDF = "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n";

/** A document of a frame: its own page world and the box's world share the document, as Chrome's worlds share the DOM. */
function frame(top?: Record<string, unknown>, crossOrigin = false): { page: Record<string, unknown>; box: Record<string, unknown>; printed: () => number } {
  const document = new EventTarget();
  let printed = 0;
  const page: Record<string, unknown> = { document, print: () => (printed += 1) };
  page.CustomEvent = CustomEvent;
  page.Proxy = Proxy;
  page.window = page;
  if (top === undefined) {
    page.top = page;
  } else {
    Object.defineProperty(page, "top", {
      get: () => {
        if (crossOrigin) {
          throw new Error("Blocked a frame from accessing a cross-origin frame.");
        }
        return top;
      },
    });
  }
  const box: Record<string, unknown> = { document };
  runInNewContext(printScript(EVENT), page);
  runInNewContext(countScript(EVENT), box);
  return { page, box, printed: () => printed };
}

describe("the page's side and the box's world", () => {
  it("prints nothing and counts the top document's call, a same-origin frame's apart, and nothing of a frame it can't reach", () => {
    const top = frame();
    const read = (): unknown => runInNewContext(READ_EXPRESSION, top.box);
    expect(read()).toBe("none");
    runInNewContext("window.print()", top.page);
    expect(top.printed()).toBe(0);
    expect(read()).toBe("top");
    expect(read()).toBe("none");
    const child = frame(top.page);
    runInNewContext("window.print()", child.page);
    expect(read()).toBe("frame");
    const other = frame(top.page, true);
    runInNewContext("window.print()", other.page);
    expect(read()).toBe("none");
    // The stand-in keeps the page's own function's name and length.
    expect(runInNewContext("[window.print.name, window.print.length]", top.page)).toEqual(["print", 0]);
  });

  it("finds in a whole-document scan what a look would cover, and fails closed on what it can't read", () => {
    expect(printHolds(PLAIN)).toBe(false);
    expect(printHolds({ ...PLAIN, texts: [["Card number 4111 1111 1111 1111", []]] })).toBe(true);
    expect(printHolds({ ...PLAIN, fields: [[0, 0, 10, 10]] })).toBe(true);
    expect(printHolds({ ...PLAIN, over: true })).toBe(true);
    expect(printHolds({ fields: [], texts: [] })).toBe(true);
    expect(printHolds(undefined)).toBe(true);
  });

  it("names the PDF after the tab's title, with room for its type, and says what came of each ask", () => {
    expect(printedName("  Receipt 42 ")).toBe("Receipt 42.pdf");
    expect(printedName("")).toBe("page.pdf");
    expect(printedName("x".repeat(300))).toBe(`${"x".repeat(100)}.pdf`);
    expect(printLine("top", { kept: "d3" })).toBe("The page asked to print, and the browser saved the page as a PDF, d3, in place of printing it.");
    expect(printLine("frame")).toContain("A frame of the page asked to print");
    expect(printLine("top", "secret")).toContain("made no PDF of it: the page holds a filled field, a password, card or code field, or a card number");
    expect(printLine("top", "held")).toBe("The page asked to print, and the browser made no PDF of it: the person holds its window.");
    expect(printLine("top", "failed")).toBe("The page asked to print, and the browser couldn't make a PDF of it.");
  });
});

let calls = 0;
const call = (op: string, args: Record<string, unknown> = {}): RunningCall => {
  calls += 1;
  return { callId: `p${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 44 };
};

interface World {
  readonly chrome: FakeChrome;
  readonly driver: BrowserDriver;
  readonly kept: { readonly frameId: string; readonly file: string; readonly bytes: string }[];
  /** What the page's press asks from now on. */
  asks(asked: PrintAsked): void;
  click(): Promise<string>;
  readonly pending: Set<string>;
  keeps: (name: string | undefined) => void;
  /** Whether the person holds the window from now on. */
  holds: (held: boolean) => void;
  /** What each whole-document scan of the page finds from now on: one answer a read, the last one kept. */
  scans: (...answers: unknown[]) => void;
  readonly target: string;
}

/** A page with nothing a look would cover, as a scan of it reads it. */
const PLAIN = {
  fields: [],
  texts: [
    ["Receipt 42", []],
    ["Total 12.50", []],
  ],
  over: false,
};

async function world(): Promise<World> {
  vi.useFakeTimers();
  const chrome = new FakeChrome();
  chrome.titleOf = () => "Receipt 42";
  let asked: PrintAsked = "none";
  let pressed: PrintAsked = "none";
  let scans: unknown[] = [PLAIN];
  const send = chrome.send.bind(chrome);
  chrome.send = async (method, params = {}, options = {}) => {
    if (method === "Runtime.evaluate" && params.expression === PRINT_SCAN_EXPRESSION) {
      chrome.sent.push({ method, params, sessionId: options.sessionId });
      const answer = scans.length > 1 ? scans.shift() : scans[0];
      return { result: { type: "object", value: answer } };
    }
    if (method === "Runtime.evaluate" && params.expression === READ_EXPRESSION) {
      chrome.sent.push({ method, params, sessionId: options.sessionId });
      const answer = pressed;
      pressed = "none";
      return { result: { type: "string", value: answer } };
    }
    if (method === "Page.printToPDF") {
      chrome.sent.push({ method, params, sessionId: options.sessionId });
      return { data: Buffer.from(PDF).toString("base64") };
    }
    if (method === "Page.navigate" && String(params.url).endsWith(".pdf")) {
      chrome.sent.push({ method, params, sessionId: options.sessionId });
      return { errorText: "net::ERR_ABORTED", isDownload: true };
    }
    return send(method, params, options);
  };
  chrome.onMouse = (type) => {
    if (type === "mouseReleased") {
      pressed = asked;
    }
  };
  const kept: World["kept"] = [];
  const pending = new Set<string>();
  let name: string | undefined = "d1";
  let held = false;
  const printer: Printer = {
    pending: () => pending,
    held: async () => held,
    keep: async (frameId, file, bytes) => {
      kept.push({ frameId, file, bytes: Buffer.from(bytes).toString() });
      return name;
    },
  };
  const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
  driver.keepsPrints(printer);
  await advanceUntilSettled(driver.act(call("open", { url: "https://shop.example.com/button" })));
  const read = readObservation(await advanceUntilSettled(driver.observe({}, call("observe"))));
  const button = read.ok ? read.observation.nodes.find((each) => each.role === "button") : undefined;
  const target = [...chrome.targets.values()][0]?.id ?? "";
  return {
    chrome,
    driver,
    kept,
    pending,
    target,
    asks: (each) => {
      asked = each;
    },
    keeps: (each) => {
      name = each;
    },
    holds: (each) => {
      held = each;
    },
    scans: (...answers) => {
      scans = answers;
    },
    click: async () =>
      (await advanceUntilSettled(driver.act(call("click", { ref: String(button?.ref), role: "button", name: button?.name ?? "" })))).split("\n")[0] ?? "",
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a page that asks to print, in the driver", () => {
  it("puts the page's stand-in and the box's count in each tab, from each document's start", async () => {
    const w = await world();
    const added = w.chrome.sentOf(ADD_SCRIPT).map((sent) => sent.params);
    const event = added.map((each) => String(each.source).match(/sylo-print-[0-9a-f-]+/)?.[0]).find((each) => each !== undefined) ?? "none";
    expect(added).toContainEqual({ source: printScript(event), runImmediately: true });
    expect(added.some((each) => each.worldName === PRINT_WORLD && String(each.source).includes("__syloPrints"))).toBe(true);
    // No runtime domain is enabled for it (rule 39).
    expect(w.chrome.sentOf("Runtime.enable")).toEqual([]);
    expect(w.chrome.sentOf("Runtime.addBinding")).toEqual([]);
  });

  it("makes the PDF of a page whose press asked, keeps it as a download of the tab, and says so in the press's line", async () => {
    const w = await world();
    w.asks("top");
    expect(await w.click()).toContain("The page asked to print, and the browser saved the page as a PDF, d1, in place of printing it.");
    expect(w.kept).toEqual([{ frameId: w.target, file: "Receipt 42.pdf", bytes: PDF }]);
    expect(w.chrome.sentOf("Page.printToPDF")).toHaveLength(1);
    // Asked once, made once: the next press that asks nothing makes none.
    w.asks("none");
    expect(await w.click()).not.toContain("print");
    expect(w.chrome.sentOf("Page.printToPDF")).toHaveLength(1);
  });

  it("makes none of a tab a fill, a payment or a checkout waits on, as a look takes no picture of it", async () => {
    const w = await world();
    w.pending.add(w.target);
    w.asks("top");
    expect(await w.click()).toContain("made no PDF of it: the page holds a filled field, a password, card or code field, or a card number, code or token");
    expect(w.chrome.sentOf("Page.printToPDF")).toEqual([]);
    expect(w.kept).toEqual([]);
  });

  it("makes none of a window the person holds, as a look takes no picture of it (rule 51)", async () => {
    const w = await world();
    w.holds(true);
    w.asks("top");
    expect(await w.click()).toContain("The page asked to print, and the browser made no PDF of it: the person holds its window.");
    expect(w.chrome.sentOf("Page.printToPDF")).toEqual([]);
    expect(w.kept).toEqual([]);
  });

  it("makes none of a page with anything a look would cover, anywhere in it, as a PDF holds the words a cover hides", async () => {
    const secret = "made no PDF of it: the page holds a filled field";
    const cases: unknown[] = [
      // A card number the page shows as text, past the visible area.
      {
        fields: [],
        texts: [
          ["Card", []],
          ["4111 1111 1111 1111", []],
        ],
        over: false,
      },
      // A field the person filled, however it is drawn.
      { fields: [[0, 2400, 200, 20]], texts: [["Search", []]], over: false },
      // Text past what the box reads, and a scan that can't be read.
      { ...PLAIN, over: true },
      "visible",
    ];
    for (const scan of cases) {
      const w = await world();
      w.scans(scan);
      w.asks("top");
      expect(await w.click()).toContain(secret);
      expect(w.chrome.sentOf("Page.printToPDF")).toEqual([]);
      expect(w.kept).toEqual([]);
      vi.useRealTimers();
    }
  });

  it("keeps none when the page showed a code while its PDF was made, read again after", async () => {
    const w = await world();
    w.scans(PLAIN, { fields: [], texts: [["Your code is 482913", []]], over: false });
    w.asks("top");
    expect(await w.click()).toContain("made no PDF of it: the page holds a filled field");
    expect(w.chrome.sentOf("Page.printToPDF")).toHaveLength(1);
    expect(w.chrome.sentOf("Runtime.evaluate").filter((each) => each.params.expression === PRINT_SCAN_EXPRESSION)).toHaveLength(2);
    expect(w.kept).toEqual([]);
  });

  it("makes none for a frame's ask, and says when the PDF couldn't be kept", async () => {
    const w = await world();
    w.asks("frame");
    expect(await w.click()).toContain("A frame of the page asked to print, and the browser made no PDF");
    expect(w.chrome.sentOf("Page.printToPDF")).toEqual([]);
    w.asks("top");
    w.keeps(undefined);
    expect(await w.click()).toContain("The page asked to print, and the browser couldn't make a PDF of it.");
  });
});

describe("an open Chrome saves as a download (rule 42)", () => {
  it("is done, the tab left on its page, where it was load_failed", async () => {
    const w = await world();
    const line = (await advanceUntilSettled(w.driver.act(call("open", { url: "https://shop.example.com/bill.pdf" })))).split("\n")[0];
    expect(line).toContain("Opened https://shop.example.com/bill.pdf, which the browser saved as a download.");
  });
});
