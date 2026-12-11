// A checkout's read and press (the browser-box spec, rules 111 to 119) against a scripted Chrome whose frames, elements and focus behave as
// Chrome's do: the merchant from the top-level document, the total from its own words alone, the card field in any frame, the pending
// checkout kept and used once, and the press held, with nothing pressed, when the page read again isn't what was read and approved.
import { readObservation } from "@sylo/protocol/box/observation";
import { readBoxCheckout, readBoxPressed } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { AxNode, AxProperty } from "./ax.ts";
import type { RunningCall } from "./calls.ts";
import type { Cdp, CdpEvent, SendOptions } from "./cdp.ts";
import type { ChromeProcess } from "./chrome.ts";
import type { Neko } from "./neko.ts";
import { EMPTY_SCAN, pageScriptAnswer } from "./page-scripts.world.ts";
import { BoxRuntime } from "./runtime.ts";

const RUN = "run-7";
const CHECKOUT_ID = Uint8Array.from({ length: 16 }, (_, index) => index);

/** An element as `DOM.describeNode` says it, with what it holds and whether it is still in its document. */
interface Element {
  readonly nodeName: string;
  attributes: string[];
  value: string;
  connected: boolean;
  /** Its accessible name; for text, what it shows, which may echo another element's value. */
  name: () => string;
  /** The frame an iframe holds. */
  readonly holds?: string;
}

/** A frame's document: on a session, of an origin, with its elements in tree order. */
interface Frame {
  readonly frameId: string;
  readonly session: string;
  loaderId: string;
  url: string;
  origin: string;
  readonly parentId?: string;
  title: () => string;
  readonly elements: Map<number, Element>;
}

const EDITABLE: readonly AxProperty[] = [
  { name: "focusable", value: { type: "booleanOrUndefined", value: true } },
  { name: "editable", value: { type: "token", value: "plaintext" } },
  { name: "settable", value: { type: "booleanOrUndefined", value: true } },
];

/** A Chrome of one tab whose page is a shop's checkout, each frame a document of its own. */
class FakeChrome {
  readonly open = true;
  readonly frames = new Map<string, Frame>();
  /** The security state each tab's session reports when its domain is enabled. */
  securityState = "secure";
  focus: { frameId: string; element: number } | undefined;
  /** What a page's script does as an element takes the focus: moves it elsewhere, or navigates. */
  onFocus: ((element: number) => void) | undefined;
  readonly typed: { readonly element: number | undefined; readonly text: string }[] = [];
  readonly keys: string[] = [];
  /** The element each mouse press landed on, as last measured. */
  readonly presses: (number | undefined)[] = [];
  /** Every mouse event's type, in order, and what the page does as the pointer moves (a hover that opens a menu over a control). */
  readonly mouse: string[] = [];
  onMove: (() => void) | undefined;
  /** Elements something else covers, which a click or a fill finds obscured. */
  readonly covered = new Set<number>();
  readonly #contexts = new Map<number, string>();
  readonly #listeners = new Set<(event: CdpEvent) => void>();
  #measured: number | undefined;

  on(listener: (event: CdpEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {}

  emit(event: CdpEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }

  frame(frameId: string): Frame {
    const found = this.frames.get(frameId);
    if (found === undefined) {
      throw new Error(`no frame ${frameId}`);
    }
    return found;
  }

  element(id: number): Element {
    for (const frame of this.frames.values()) {
      const found = frame.elements.get(id);
      if (found !== undefined) {
        return found;
      }
    }
    throw new Error(`No node with given id found: ${id}`);
  }

  #frameOf(id: number): Frame {
    const found = [...this.frames.values()].find((frame) => frame.elements.has(id));
    if (found === undefined) {
      throw new Error(`No node with given id found: ${id}`);
    }
    return found;
  }

  // The broker's settle probe and page scans, as Chrome answers them for this page (page-scripts.world.ts); undefined for anything else.
  #pageScript(method: string, params: Record<string, unknown>, session: string): unknown {
    if (method === "Runtime.getProperties" && params.objectId === EMPTY_SCAN) {
      return { result: [] };
    }
    const root = this.#contexts.get(Number(params.contextId)) ?? this.#rootOf(session);
    return method === "Runtime.evaluate" ? pageScriptAnswer(params.expression, { url: this.frame(root).url }) : undefined;
  }

  async send(method: string, params: Record<string, unknown> = {}, options: SendOptions = {}): Promise<unknown> {
    const session = options.sessionId ?? "";
    const scripted = this.#pageScript(method, params, session);
    if (scripted !== undefined) {
      return scripted;
    }
    switch (method) {
      case "Target.getTargets":
        return { targetInfos: [{ targetId: "T1", type: "page", url: this.frame("T1").url, title: this.frame("T1").title(), attached: false }] };
      case "Target.attachToTarget":
        return { sessionId: "S1" };
      case "Browser.getWindowForTarget":
        return { windowId: 1 };
      case "Security.enable":
        queueMicrotask(() =>
          this.emit({
            method: "Security.visibleSecurityStateChanged",
            sessionId: session,
            params: { visibleSecurityState: { securityState: this.securityState } },
          }),
        );
        return {};
      case "Page.getFrameTree":
        return { frameTree: this.#tree(this.#rootOf(session)) };
      case "Accessibility.getFullAXTree":
        return { nodes: this.#axNodes(typeof params.frameId === "string" ? params.frameId : this.#rootOf(session)) };
      case "Accessibility.getPartialAXTree": {
        const id = Number(params.backendNodeId);
        return { nodes: this.#axNodes(this.#frameOf(id).frameId).filter((node) => node.backendDOMNodeId === id) };
      }
      case "DOM.describeNode":
        return { node: this.#describe(this.#idOf(params)) };
      case "DOM.resolveNode":
        this.element(Number(params.backendNodeId));
        return { object: { objectId: `node:${String(params.backendNodeId)}` } };
      case "Runtime.callFunctionOn":
        return this.#call(String(params.objectId), String(params.functionDeclaration), params.arguments as { objectId?: string }[] | undefined);
      case "Runtime.getProperties":
        return { result: this.#listed(String(params.objectId)).map((id, index) => ({ name: String(index), value: { objectId: `node:${id}` } })) };
      case "Page.createIsolatedWorld": {
        const id = this.#contexts.size + 1;
        this.#contexts.set(id, String(params.frameId));
        return { executionContextId: id };
      }
      case "Runtime.evaluate": {
        const active = this.#activeIn(this.#contexts.get(Number(params.contextId)) ?? this.#rootOf(session));
        return active === undefined ? { result: { type: "object", subtype: "null", value: null } } : { result: { type: "object", objectId: `node:${active}` } };
      }
      case "DOM.focus":
        this.focus = { frameId: this.#frameOf(Number(params.backendNodeId)).frameId, element: Number(params.backendNodeId) };
        this.onFocus?.(Number(params.backendNodeId));
        return {};
      case "DOM.getFrameOwner": {
        const owner = [...this.frames.values()].flatMap((frame) => [...frame.elements].filter(([, element]) => element.holds === params.frameId));
        return { backendNodeId: owner[0]?.[0] };
      }
      case "DOM.getContentQuads":
        this.#measured = Number(params.backendNodeId);
        return { quads: [[0, 0, 40, 0, 40, 20, 0, 20]] };
      case "DOM.getNodeForLocation":
        return { backendNodeId: this.#measured !== undefined && this.covered.has(this.#measured) ? COVER : this.#measured };
      case "Input.dispatchMouseEvent":
        return this.#moused(params);
      case "Input.dispatchKeyEvent":
        this.#keyed(params);
        return {};
      case "Input.insertText": {
        const target = this.focus === undefined ? undefined : this.element(this.focus.element);
        this.typed.push({ element: this.focus?.element, text: String(params.text) });
        if (target !== undefined) {
          target.value += String(params.text);
        }
        return {};
      }
      default:
        return {};
    }
  }

  #moused(params: Record<string, unknown>): unknown {
    this.mouse.push(String(params.type));
    if (params.type === "mouseMoved") {
      this.onMove?.();
    }
    if (params.type === "mousePressed") {
      this.presses.push(this.#measured);
    }
    return {};
  }

  #rootOf(session: string): string {
    return [...this.frames.values()].find(
      (frame) => frame.session === session && (frame.parentId === undefined || this.frame(frame.parentId).session !== session),
    )?.frameId as string;
  }

  #tree(frameId: string): unknown {
    const frame = this.frame(frameId);
    const children = [...this.frames.values()].filter((each) => each.parentId === frameId && each.session === frame.session);
    return {
      frame: {
        id: frame.frameId,
        loaderId: frame.loaderId,
        url: frame.url,
        securityOrigin: frame.origin,
        ...(frame.parentId === undefined ? {} : { parentId: frame.parentId }),
      },
      childFrames: children.map((child) => this.#tree(child.frameId)),
    };
  }

  #axNodes(frameId: string): AxNode[] {
    const frame = this.frame(frameId);
    const children = [...frame.elements.keys()].map(String);
    const root: AxNode = { nodeId: `${frameId}-root`, ignored: false, role: { value: "RootWebArea" }, name: { value: frame.title() }, childIds: children };
    const nodes = [...frame.elements].map(([id, element]): AxNode => {
      // biome-ignore lint/style/useNamingConvention: the DevTools protocol's own name.
      const base = { nodeId: String(id), ignored: false, parentId: root.nodeId, backendDOMNodeId: id, name: { value: element.name() } };
      if (element.nodeName === "INPUT") {
        return { ...base, role: { value: "textbox" }, value: { value: element.value }, properties: EDITABLE };
      }
      if (element.nodeName === "IFRAME") {
        // As Chrome says it: a frame element with role presentation or none is IframePresentational.
        const presentational = element.attributes.some(
          (value, index) => index % 2 === 1 && element.attributes[index - 1] === "role" && /^(presentation|none)$/.test(value),
        );
        return { ...base, role: { value: presentational ? "IframePresentational" : "Iframe" } };
      }
      return { ...base, role: { value: element.nodeName === "BUTTON" ? "button" : "StaticText" } };
    });
    return [root, ...nodes];
  }

  #idOf(params: Record<string, unknown>): number {
    return typeof params.objectId === "string" ? Number(params.objectId.split(":")[1]) : Number(params.backendNodeId);
  }

  #describe(id: number): unknown {
    const element = this.element(id);
    const content = element.holds === undefined ? {} : { frameId: element.holds, contentDocument: { frameId: element.holds } };
    return { backendNodeId: id, nodeName: element.nodeName, attributes: element.attributes, ...content };
  }

  #call(objectId: string, script: string, args: readonly { objectId?: string }[] = []): unknown {
    const id = Number(objectId.split(":")[1]);
    // Whether the element at a point is this one or inside it: here, only itself.
    if (script.includes("parentNode")) {
      return { result: { type: "boolean", value: args[0]?.objectId === objectId } };
    }
    if (script.includes("isConnected")) {
      return { result: { type: "boolean", value: this.element(id).connected } };
    }
    if (script.includes("compareDocumentPosition")) {
      return { result: { type: "object", objectId: `list:${id}` } };
    }
    if (script.includes('this.value = ""')) {
      this.element(id).value = "";
      return { result: { type: "undefined" } };
    }
    return { result: { type: "boolean", value: true } };
  }

  // The inputs before a password field in its document, as the broker's script lists them: enabled and shown ones only.
  #listed(objectId: string): number[] {
    const id = Number(objectId.split(":")[1]);
    const ids = [...this.#frameOf(id).elements.keys()];
    return ids.slice(0, ids.indexOf(id)).filter((each) => this.element(each).nodeName === "INPUT" && this.element(each).connected);
  }

  // The focused element of a frame's document, or the frame element of the child frame that holds the focus.
  #activeIn(frameId: string): number | undefined {
    for (let at = this.focus; at !== undefined; ) {
      if (at.frameId === frameId) {
        return at.element;
      }
      const holder = this.frame(at.frameId).parentId;
      const owner = [...(holder === undefined ? [] : this.frame(holder).elements)].find(([, element]) => element.holds === at?.frameId);
      at = holder === undefined || owner === undefined ? undefined : { frameId: holder, element: owner[0] };
    }
    return undefined;
  }

  #keyed(params: Record<string, unknown>): void {
    if (params.type === "keyUp") {
      return;
    }
    this.keys.push(`${Number(params.modifiers) === 2 ? "ctrl+" : ""}${String(params.key)}`);
    if (params.key === "Backspace" && this.focus !== undefined) {
      this.element(this.focus.element).value = "";
    }
  }
}

const TOTAL = 11;
const PLACE = 12;
const NOTE = 13;
const ALSO = 14;
const CARD = 21;
const FRAME = 20;
const COVER = 9999;

interface Shop {
  total: string;
  /** The card number field's frame, of another site, when the page wants a card typed. */
  readonly card: boolean;
  readonly frameTotal?: string;
  /** A second line of words after the total's. */
  readonly also?: string;
  /** The card frame's element says `role="presentation"`, as Stripe.js's card element's does. */
  readonly presentational?: boolean;
}

/** A checkout at shop.example.com: a total line, a field for a note, the button that pays, and optionally a card frame of pay.example.net. */
function checkout(shop: Shop): FakeChrome {
  const fake = new FakeChrome();
  const text = (name: () => string): Element => ({ nodeName: "P", attributes: [], value: "", connected: true, name });
  const top = new Map<number, Element>([
    [TOTAL, text(() => shop.total)],
    ...(shop.also === undefined ? [] : ([[ALSO, text(() => shop.also ?? "")]] as const)),
    [NOTE, { nodeName: "INPUT", attributes: ["id", "note"], value: "", connected: true, name: () => "Note for the seller" }],
    [PLACE, { nodeName: "BUTTON", attributes: [], value: "", connected: true, name: () => "Place order" }],
    [COVER, { nodeName: "DIV", attributes: [], value: "", connected: true, name: () => "" }],
  ]);
  if (shop.card) {
    const attributes = ["src", "https://pay.example.net/card", ...(shop.presentational === true ? ["role", "presentation"] : [])];
    top.set(FRAME, { nodeName: "IFRAME", attributes, value: "", connected: true, name: () => "Card", holds: "F2" });
  }
  fake.frames.set("T1", {
    frameId: "T1",
    session: "S1",
    loaderId: "L1",
    url: "https://shop.example.com/checkout",
    origin: "https://shop.example.com",
    title: () => "Checkout",
    elements: top,
  });
  if (shop.card) {
    const frame = new Map<number, Element>([
      [CARD, { nodeName: "INPUT", attributes: ["id", "cardnumber", "autocomplete", "cc-number"], value: "", connected: true, name: () => "Card number" }],
    ]);
    if (shop.frameTotal !== undefined) {
      const said = shop.frameTotal;
      frame.set(22, { nodeName: "P", attributes: [], value: "", connected: true, name: () => said });
    }
    fake.frames.set("F2", {
      frameId: "F2",
      session: "S1",
      loaderId: "L2",
      url: "https://pay.example.net/card",
      origin: "https://pay.example.net",
      parentId: "T1",
      title: () => "Card",
      elements: frame,
    });
  }
  return fake;
}

/**
 * An embedded checkout shaped like Stripe's demo: the merchant's page holds one iframe, and the order summary's total, the card field and the button that
 * pays are all that frame's own nodes. The top-level document states no total.
 */
function embedded(inner: { readonly origin: string; readonly total: () => string; readonly card: boolean; readonly top?: string }): FakeChrome {
  const fake = new FakeChrome();
  const top = inner.top ?? "https://shop.example.com";
  const text = (name: () => string): Element => ({ nodeName: "P", attributes: [], value: "", connected: true, name });
  fake.frames.set("T1", {
    frameId: "T1",
    session: "S1",
    loaderId: "L1",
    url: `${top}/checkout`,
    origin: top,
    title: () => "Checkout",
    elements: new Map<number, Element>([
      [TOTAL, text(() => "Full page")],
      [
        FRAME,
        {
          nodeName: "IFRAME",
          attributes: ["src", `${inner.origin}/v3/embedded-checkout-inner.html`],
          value: "",
          connected: true,
          name: () => "Checkout",
          holds: "F2",
        },
      ],
    ]),
  });
  const frame = new Map<number, Element>([
    [30, text(() => "Subtotal $32.00")],
    [31, text(() => "Total due")],
    [32, text(inner.total)],
  ]);
  if (inner.card) {
    frame.set(CARD, {
      nodeName: "INPUT",
      attributes: ["id", "cardnumber", "autocomplete", "cc-number"],
      value: "",
      connected: true,
      name: () => "Card number",
    });
  }
  frame.set(PLACE, { nodeName: "BUTTON", attributes: [], value: "", connected: true, name: () => "Pay" });
  fake.frames.set("F2", {
    frameId: "F2",
    session: "S1",
    loaderId: "L2",
    url: `${inner.origin}/v3/embedded-checkout-inner.html`,
    origin: inner.origin,
    parentId: "T1",
    title: () => "Checkout",
    elements: frame,
  });
  return fake;
}

async function payControl(world: Box): Promise<{ ref: string; role: string; name?: string }> {
  return nodeIn(String((await world.run("observe")).text), "button", "Pay");
}

let calls = 0;
function call(op: string, args: Record<string, unknown> = {}, minor = 6): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 15_000, cancelled: new AbortController().signal, connection: 1, minor };
}

/** The node an observation lists with this role and a name holding `name`, as a call names it. */
function nodeIn(text: string, role: string, name: string): { ref: string; role: string; name?: string } {
  const read = readObservation(text);
  if (!read.ok) {
    throw new Error(`not an observation:\n${text}`);
  }
  const found = read.observation.nodes.find((each) => each.role === role && (each.name ?? "").includes(name));
  if (found?.ref === undefined) {
    throw new Error(`no ${role} "${name}" in:\n${text}`);
  }
  return { ref: found.ref, role: found.role, ...(found.name === undefined ? {} : { name: found.name }) };
}

interface Box {
  readonly fake: FakeChrome;
  /** What the runtime answers a call, as `Calls` would put it: its text, or how it ended. */
  run(op: string, args?: Record<string, unknown>, minor?: number): Promise<{ text?: string; outcome?: string; code?: string }>;
  /** The button that pays, as the latest observation lists it. */
  control(): Promise<{ ref: string; role: string; name?: string }>;
}

async function box(fake: FakeChrome): Promise<Box> {
  const chrome = { start: async () => fake as unknown as Cdp, stop: async () => undefined, running: true, version: "150.0", sandboxed: async () => true };
  const neko = { start: async () => undefined, stop: async () => undefined };
  const runtime = new BoxRuntime({
    chrome: chrome as unknown as ChromeProcess,
    neko: neko as unknown as Neko,
    profile: "/nowhere",
    start: "AAECAwQFBgcICQoLDA0ODw",
    random: () => CHECKOUT_ID.slice(),
  });
  await runtime.start();
  const run: Box["run"] = async (op, args = {}, minor = 6) => {
    try {
      return { text: await runtime.run(call(op, args, minor)) };
    } catch (error) {
      const { outcome, code } = error as { outcome: string; code?: string };
      return { outcome, ...(code === undefined ? {} : { code }) };
    }
  };
  return { fake, run, control: async () => nodeIn(String((await run("observe")).text), "button", "Place order") };
}

const ID = "AAECAwQFBgcICQoLDA0ODw";

describe("a checkout's read", () => {
  it("reads the merchant from the top-level page and the total from its own words, and keeps a pending checkout for the site's card", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: false }));
    const answer = await world.run("checkout_read", { run: RUN, ...(await world.control()) });
    expect(JSON.parse(String(answer.text))).toEqual({ checkout: ID, top: "https://shop.example.com", amount: 2499, currency: "USD", card: "site" });
    expect(readBoxCheckout(String(answer.text))).toMatchObject({ kind: "certain", card: { kind: "site" } });
    expect(world.fake.presses).toEqual([]);
  });

  it("gives no still of the tab while a checkout is pending in it", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: false }));
    await world.run("checkout_read", { run: RUN, ...(await world.control()) });
    expect(await world.run("window_thumb", {}, 18)).toEqual({ outcome: "refused", code: "secret_field" });
  });

  it("names an empty card number field in another site's frame, and none once the person filled it", async () => {
    const shop = checkout({ total: "Total: $24.99", card: true });
    const world = await box(shop);
    const answer = JSON.parse(String((await world.run("checkout_read", { run: RUN, ...(await world.control()) })).text)) as Record<string, unknown>;
    expect(answer).toMatchObject({ card: "field", role: "textbox", name: "Card number" });
    const page = String((await world.run("observe")).text);
    expect(answer.field).toBe(nodeIn(page, "textbox", "Card number").ref);
    shop.element(CARD).value = "4242 4242 4242 4242";
    const typed = JSON.parse(String((await world.run("checkout_read", { run: RUN, ...(await world.control()) })).text)) as Record<string, unknown>;
    expect(typed.card).toBe("site");
  });

  it("names the card number field in a frame whose element is presentational, as Stripe.js's card element's is", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: true, presentational: true }));
    const answer = await world.run("checkout_read", { run: RUN, ...(await world.control()) });
    expect(readBoxCheckout(String(answer.text))).toMatchObject({ kind: "certain", card: { kind: "field", role: "textbox", name: "Card number" } });
    expect(String((await world.run("observe")).text)).toContain('textbox "Card number"');
  });

  it("counts no child frame's words: a total only another site's frame shows is no total", async () => {
    const world = await box(checkout({ total: "Your order", card: true, frameTotal: "Total: $1.00" }));
    expect(JSON.parse(String((await world.run("checkout_read", { run: RUN, ...(await world.control()) })).text))).toEqual({
      top: "https://shop.example.com",
      uncertain: "no_total",
    });
  });

  it("reads a page whose only total is a charge phrase, and says so", async () => {
    const shop = { total: "You'll be charged $48.00 today", card: false };
    const world = await box(checkout(shop));
    const control = await world.control();
    const answer = JSON.parse(String((await world.run("checkout_read", { run: RUN, ...control })).text)) as Record<string, unknown>;
    expect(answer).toMatchObject({ amount: 4800, currency: "USD", card: "site", from: "charge" });
    expect(readBoxCheckout(JSON.stringify(answer))).toMatchObject({ kind: "certain", amount: 4800, from: "charge" });
    // The press reads the page again (rule 110) and presses at the approved amount; at another amount it holds and presses nothing.
    shop.total = "You'll be charged $96.00 today";
    expect(await world.run("checkout_submit", { checkout: answer.checkout, ...control, amount: 4800, currency: "USD" })).toMatchObject({
      outcome: "refused",
      code: "changed",
    });
    expect(world.fake.presses).toEqual([]);
  });

  it("holds, pressing nothing, when what states the total changed kind after the read: a total label, then only a charge phrase, or the reverse", async () => {
    for (const [before, after] of [
      ["Total: $8.00", "Due now: $8.00"],
      ["Due now: $8.00", "Total: $8.00"],
    ] as const) {
      const shop = { total: before, card: false };
      const world = await box(checkout(shop));
      const control = await world.control();
      const answer = JSON.parse(String((await world.run("checkout_read", { run: RUN, ...control })).text)) as Record<string, unknown>;
      expect(answer, before).toMatchObject({ amount: 800, currency: "USD" });
      shop.total = after;
      expect(await world.run("checkout_submit", { checkout: answer.checkout, ...control, amount: 800, currency: "USD" }), `${before} then ${after}`).toEqual({
        outcome: "refused",
        code: "changed",
      });
      expect(world.fake.presses).toEqual([]);
    }
  });

  it("presses a charge phrase's read at the approved amount", async () => {
    const world = await box(checkout({ total: "You'll be charged $48.00 today", card: false }));
    const control = await world.control();
    const answer = JSON.parse(String((await world.run("checkout_read", { run: RUN, ...control })).text)) as Record<string, unknown>;
    const pressed = await world.run("checkout_submit", { checkout: answer.checkout, ...control, amount: 4800, currency: "USD" });
    expect(readBoxPressed(String(pressed.text))).toBe(answer.checkout);
    expect(world.fake.presses).toEqual([PLACE]);
  });

  it("reads a charge phrase with a unit or a period as no total", async () => {
    for (const total of ["You'll be charged $8.00 / user", "You'll be charged $4.00 / month", "Payment due $4.00 for 3 seats"]) {
      const world = await box(checkout({ total, card: false }));
      expect(JSON.parse(String((await world.run("checkout_read", { run: RUN, ...(await world.control()) })).text)), total).toEqual({
        top: "https://shop.example.com",
        uncertain: "no_total",
      });
    }
  });

  it("marks a read that stands beside a charge label that does not agree with it", async () => {
    const read = async (shop: Shop): Promise<unknown> => {
      const world = await box(checkout(shop));
      return JSON.parse(String((await world.run("checkout_read", { run: RUN, ...(await world.control()) })).text));
    };
    expect(await read({ total: "Total: $8.00", also: "You'll be charged $8.00 / user", card: false })).toMatchObject({
      amount: 800,
      currency: "USD",
      card: "site",
      unsure: "charge",
    });
    const agreeing = await read({ total: "Total: $8.00", also: "You'll be charged $8.00 today", card: false });
    expect(agreeing).toMatchObject({ amount: 800 });
    expect(agreeing).not.toHaveProperty("unsure");
    expect(await read({ total: "Welcome back", card: true })).toEqual({ top: "https://shop.example.com", uncertain: "no_total" });
    expect(await read({ total: "Welcome back", card: false, also: "Step 2 of 3" })).toEqual({ top: "https://shop.example.com", uncertain: "no_total" });
  });

  it("keeps nothing for an uncertain total, so no press can follow", async () => {
    const world = await box(checkout({ total: "Total: calculated at the next step", card: false }));
    const control = await world.control();
    expect(JSON.parse(String((await world.run("checkout_read", { run: RUN, ...control })).text))).toEqual({
      top: "https://shop.example.com",
      uncertain: "no_total",
    });
    expect(await world.run("checkout_submit", { checkout: ID, ...control, amount: 2499, currency: "USD" })).toEqual({ outcome: "refused", code: "not_found" });
  });

  it("refuses a control that doesn't pay, a page with a certificate error, and a connection of an earlier minor", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: false }));
    const note = nodeIn(String((await world.run("observe")).text), "textbox", "Note");
    expect(await world.run("checkout_read", { run: RUN, ...note })).toEqual({ outcome: "refused", code: "wrong_kind" });
    expect(await world.run("checkout_read", { run: RUN, ...(await world.control()) }, 5)).toEqual({ outcome: "refused", code: "unsupported" });
    world.fake.securityState = "insecure";
    world.fake.emit({ method: "Security.visibleSecurityStateChanged", sessionId: "S1", params: { visibleSecurityState: { securityState: "insecure" } } });
    expect(await world.run("checkout_read", { run: RUN, ...(await world.control()) })).toEqual({ outcome: "refused", code: "unsafe_frame" });
  });
});

describe("a checkout's press", () => {
  it("presses the control once when the page read again is what was read and approved", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: false }));
    const control = await world.control();
    await world.run("checkout_read", { run: RUN, ...control });
    const pressed = await world.run("checkout_submit", { checkout: ID, ...control, amount: 2499, currency: "USD" });
    expect(readBoxPressed(String(pressed.text))).toBe(ID);
    expect(world.fake.presses).toEqual([PLACE]);
    // The pointer came to the control in steps, and the button was held before it was let go.
    expect(world.fake.mouse.filter((each) => each === "mouseMoved").length).toBeGreaterThanOrEqual(3);
    expect(world.fake.mouse.slice(-2)).toEqual(["mousePressed", "mouseReleased"]);
    // The pending checkout was used: one approval presses once.
    expect(await world.run("checkout_submit", { checkout: ID, ...control, amount: 2499, currency: "USD" })).toEqual({ outcome: "refused", code: "not_found" });
    expect(world.fake.presses).toEqual([PLACE]);
  });

  it("presses nothing when a hover on the pointer's way covers the control", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: false }));
    const control = await world.control();
    await world.run("checkout_read", { run: RUN, ...control });
    world.fake.onMove = () => world.fake.covered.add(PLACE);
    const answer = await world.run("checkout_submit", { checkout: ID, ...control, amount: 2499, currency: "USD" });
    expect(answer).toMatchObject({ outcome: "refused", code: "obscured" });
    expect(world.fake.presses).toEqual([]);
    expect(world.fake.mouse).not.toContain("mousePressed");
  });

  it("holds, pressing nothing, when the total changed after the read", async () => {
    const shop = { total: "Total: $24.99", card: false };
    const world = await box(checkout(shop));
    const control = await world.control();
    await world.run("checkout_read", { run: RUN, ...control });
    shop.total = "Total: $26.50";
    expect(await world.run("checkout_submit", { checkout: ID, ...control, amount: 2499, currency: "USD" })).toEqual({ outcome: "refused", code: "changed" });
    expect(world.fake.presses).toEqual([]);
  });

  it("holds when the call's total isn't the one read, or the read named a card field, which only pay_start presses", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: false }));
    const control = await world.control();
    await world.run("checkout_read", { run: RUN, ...control });
    expect(await world.run("checkout_submit", { checkout: ID, ...control, amount: 2400, currency: "USD" })).toEqual({ outcome: "refused", code: "changed" });
    const card = await box(checkout({ total: "Total: $24.99", card: true }));
    const pays = await card.control();
    await card.run("checkout_read", { run: RUN, ...pays });
    expect(await card.run("checkout_submit", { checkout: ID, ...pays, amount: 2499, currency: "USD" })).toEqual({ outcome: "refused", code: "wrong_kind" });
    expect([...world.fake.presses, ...card.fake.presses]).toEqual([]);
  });

  it("holds when the page navigated, so its document isn't the one read, and when something covers the control", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: false }));
    const control = await world.control();
    await world.run("checkout_read", { run: RUN, ...control });
    world.fake.frame("T1").loaderId = "L9";
    expect((await world.run("checkout_submit", { checkout: ID, ...control, amount: 2499, currency: "USD" })).outcome).toBe("refused");
    const covered = await box(checkout({ total: "Total: $24.99", card: false }));
    const pays = await covered.control();
    await covered.run("checkout_read", { run: RUN, ...pays });
    covered.fake.covered.add(PLACE);
    expect(await covered.run("checkout_submit", { checkout: ID, ...pays, amount: 2499, currency: "USD" })).toEqual({ outcome: "refused", code: "obscured" });
    expect([...world.fake.presses, ...covered.fake.presses]).toEqual([]);
  });

  it("a newer read for the run drops the one before", async () => {
    const world = await box(checkout({ total: "Total: $24.99", card: false }));
    const control = await world.control();
    await world.run("checkout_read", { run: RUN, ...control });
    await world.run("checkout_read", { run: RUN, ...control });
    // Both reads made the same id here; the second is the one kept, and it presses once.
    expect(readBoxPressed(String((await world.run("checkout_submit", { checkout: ID, ...control, amount: 2499, currency: "USD" })).text))).toBe(ID);
  });
});

describe("a checkout embedded by a processor", () => {
  const Stripe = "https://js.stripe.com";

  it("reads the total its processor's own frame states beside the button that pays, in the merchant's page that states none", async () => {
    const world = await box(embedded({ origin: Stripe, total: () => "$28.80", card: true }));
    const answer = await world.run("checkout_read", { run: RUN, ...(await payControl(world)) });
    expect(readBoxCheckout(String(answer.text))).toMatchObject({
      kind: "certain",
      top: "https://shop.example.com",
      amount: 2880,
      currency: "USD",
      card: { kind: "field", role: "textbox", name: "Card number" },
    });
  });

  it("reads a dollar total at a merchant on a .dev address, as Stripe's demo is", async () => {
    const world = await box(embedded({ origin: Stripe, total: () => "$28.80", card: false, top: "https://checkout.stripe.dev" }));
    const answer = await world.run("checkout_read", { run: RUN, ...(await payControl(world)) });
    expect(readBoxCheckout(String(answer.text))).toMatchObject({ kind: "certain", top: "https://checkout.stripe.dev", amount: 2880, currency: "USD" });
  });

  it("reads a total with its own currency code", async () => {
    const world = await box(embedded({ origin: Stripe, total: () => "PLN 150.27", card: false }));
    const answer = await world.run("checkout_read", { run: RUN, ...(await payControl(world)) });
    expect(readBoxCheckout(String(answer.text))).toMatchObject({ kind: "certain", amount: 15_027, currency: "PLN" });
  });

  it("counts no frame that isn't a recognised processor's, even holding the button that pays", async () => {
    const world = await box(embedded({ origin: "https://pay.example.net", total: () => "$1.00", card: false }));
    expect(JSON.parse(String((await world.run("checkout_read", { run: RUN, ...(await payControl(world)) })).text))).toEqual({
      top: "https://shop.example.com",
      uncertain: "no_total",
    });
  });

  it("presses at the approved amount, and holds with nothing pressed when the frame's total changed after the read", async () => {
    let said = "$28.80";
    const world = await box(embedded({ origin: Stripe, total: () => said, card: false }));
    const control = await payControl(world);
    await world.run("checkout_read", { run: RUN, ...control });
    said = "$31.00";
    expect(await world.run("checkout_submit", { checkout: ID, ...control, amount: 2880, currency: "USD" })).toEqual({ outcome: "refused", code: "changed" });
    expect(world.fake.presses).toEqual([]);
    said = "$28.80";
    await world.run("checkout_read", { run: RUN, ...control });
    expect(readBoxPressed(String((await world.run("checkout_submit", { checkout: ID, ...control, amount: 2880, currency: "USD" })).text))).toBe(ID);
    expect(world.fake.presses).toHaveLength(1);
  });
});
