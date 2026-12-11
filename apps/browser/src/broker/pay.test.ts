// Paying at a recognised processor in the box (the browser-box spec, rules 92 to 102) against a scripted Chrome whose frames, elements, focus and
// network pausing behave as Chrome's do: the offer names the recogniser whose frames hold the card field, or the host of a frame none knows,
// or the merchant's own; the start types the test card into the processor's fields, pauses only the request to the recogniser's exact host and
// path, holds back the first of its method and never sends it; the answer fulfils it; and every end takes the pattern away.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readObservation } from "@sylo/protocol/box/observation";
import { readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import type { Recogniser } from "@sylo/protocol/box/recognisers";
import { describe, expect, it, vi } from "vitest";
import type { AxNode, AxProperty } from "./ax.ts";
import { BrowserDriver } from "./browser.ts";
import { type RunningCall, refused } from "./calls.ts";
import type { Cdp, CdpEvent, SendOptions } from "./cdp.ts";
import type { ChromeProcess } from "./chrome.ts";
import type { Neko } from "./neko.ts";
import { EMPTY_SCAN, pageScriptAnswer } from "./page-scripts.world.ts";
import { PayOps, type PayOpsOptions, PENDING_PAY_MS, readAnswer, sameSite } from "./pay-ops.ts";
import { BoxRuntime } from "./runtime.ts";

const RUN = "run-7";
const PAY_ID = Uint8Array.from({ length: 16 }, (_, index) => index);
const ID = "AAECAwQFBgcICQoLDA0ODw";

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
  /** Whether the page hides it now, which the accessibility tree then ignores. */
  hidden?: () => boolean;
}

/** A frame's document: on a session, of an origin, with its elements in tree order. */
interface Frame {
  readonly frameId: string;
  session: string;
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
  /** Every `Fetch` command, in order: what the box paused, let go, failed or fulfilled. */
  readonly fetches: { readonly method: string; readonly session: string; readonly params: Record<string, unknown> }[] = [];
  /** What the page does once the control that pays is pressed: sends its requests. */
  onPress: ((element: number | undefined) => void) | undefined;
  readonly keys: string[] = [];
  /** A Backspace in an empty field moves the focus to the field before it, as Stripe.js's card element does. */
  backspaceBack: boolean = false;
  /** How far the page is scrolled down: Chrome hit-tests a point of the document, the quads' point that much lower. */
  scrollY = 0;
  /** The element each mouse press landed on, as last measured. */
  readonly presses: (number | undefined)[] = [];
  /** Every mouse event's type, in order, and what the page does as the pointer moves (a hover that opens a menu over a control). */
  readonly mouse: string[] = [];
  onMove: (() => void) | undefined;
  /** The press fails, as when the tab goes or the extension's floor refuses it. */
  failPress = false;
  /** Elements something else covers, which a click or a fill finds obscured. */
  readonly covered = new Set<number>();
  /** The click lands on nothing (the control is disabled, or something takes it first): the page sees no click at all. */
  dropClick: boolean = false;
  /** How many times the broker took its click listener off the page. */
  watchStops: number = 0;
  /** Sessions Chrome ended when the debugger let go of the tab: a command to one is refused as Chrome refuses it. */
  readonly dead = new Set<string>();
  /** Every command sent to a session after it ended. */
  readonly afterDeath: string[] = [];
  /** The debugger is away: the first command to the tab's own session brings it back, and Chrome attaches the cross-site frames again a moment later. */
  #away: { readonly sessions: Map<string, string>; readonly returns: boolean } | undefined;
  readonly #contexts = new Map<number, string>();
  readonly #listeners = new Set<(event: CdpEvent) => void>();
  #measured: number | undefined;
  #watching: number | undefined;
  #pressed: number | undefined;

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

  /** Chrome attaches a cross-site frame's process to its parent's session, as `Target.attachedToTarget` says. */
  attach(frameId: string, session: string = this.frame(frameId).session): void {
    const frame = this.frame(frameId);
    frame.session = session;
    const targetInfo = { targetId: frameId, type: "iframe", url: frame.url, title: "", attached: true, parentFrameId: frame.parentId };
    this.emit({
      method: "Target.attachedToTarget",
      sessionId: this.frame(frame.parentId as string).session,
      params: { sessionId: session, targetInfo, waitingForDebugger: false },
    });
  }

  /**
   * The extension's debugger lets go of the tab while the person is on their device: every cross-site frame's session ends. The first command to the tab's
   * own session after that puts the debugger back, and the frames come back 200 ms later, each with a session of a new name (`returns` false: they never do).
   */
  letGo(returns: boolean = true): void {
    const sessions = new Map<string, string>();
    let count = 0;
    for (const frame of this.frames.values()) {
      if (frame.session !== "S1") {
        count += 1;
        this.dead.add(frame.session);
        sessions.set(frame.frameId, `${frame.session}-back${count}`);
        this.emit({ method: "Target.detachedFromTarget", sessionId: "S1", params: { sessionId: frame.session } });
      }
    }
    this.#away = { sessions, returns };
  }

  // A command to a session Chrome ended is refused; the first one to the tab's own session after the debugger let go brings it back.
  #live(method: string, session: string): void {
    if (this.dead.has(session)) {
      this.afterDeath.push(`${method} ${session}`);
      throw new Error("Session with given id not found.");
    }
    if (this.#away === undefined || session !== "S1") {
      return;
    }
    const { sessions, returns } = this.#away;
    this.#away = undefined;
    if (returns) {
      setTimeout(() => {
        for (const [frameId, again] of sessions) {
          this.attach(frameId, again);
        }
      }, 200);
    }
  }

  async send(method: string, params: Record<string, unknown> = {}, options: SendOptions = {}): Promise<unknown> {
    const session = options.sessionId ?? "";
    this.#live(method, session);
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
        if (params.objectId === EMPTY_SCAN) {
          return { result: [] };
        }
        return { result: this.#listed(String(params.objectId)).map((id, index) => ({ name: String(index), value: { objectId: `node:${id}` } })) };
      case "Page.createIsolatedWorld": {
        const id = this.#contexts.size + 1;
        this.#contexts.set(id, String(params.frameId));
        return { executionContextId: id };
      }
      case "Runtime.evaluate": {
        const root = this.#contexts.get(Number(params.contextId)) ?? this.#rootOf(session);
        const answered = pageScriptAnswer(params.expression, { url: this.frame(root).url });
        if (answered !== undefined) {
          return answered;
        }
        const active = this.#activeIn(root);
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
      case "Page.getLayoutMetrics":
        return { cssLayoutViewport: { pageX: 0, pageY: this.scrollY } };
      case "DOM.getNodeForLocation":
        return { backendNodeId: this.#hit(Number(params.y)) };
      case "Input.dispatchMouseEvent":
        return this.#moused(params);
      case "Fetch.enable":
      case "Fetch.disable":
      case "Fetch.continueRequest":
      case "Fetch.failRequest":
      case "Fetch.fulfillRequest":
        this.fetches.push({ method, session, params });
        return {};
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

  // What is on top at a point of the document: the element last measured, at its middle once the page's scroll is added, unless covered.
  #hit(y: number): number | undefined {
    if (y !== 10 + this.scrollY) {
      return COVER;
    }
    return this.#measured !== undefined && this.covered.has(this.#measured) ? COVER : this.#measured;
  }

  #moused(params: Record<string, unknown>): unknown {
    this.mouse.push(String(params.type));
    if (params.type === "mousePressed" && this.failPress) {
      throw new Error("the tab was closed");
    }
    if (params.type === "mouseMoved") {
      this.onMove?.();
    }
    if (params.type === "mousePressed") {
      this.presses.push(this.#measured);
      const pressed = this.#measured;
      if (!this.dropClick) {
        this.#pressed = pressed;
        queueMicrotask(() => this.onPress?.(pressed));
      }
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
      if (element.hidden?.() === true) {
        return { ...base, ignored: true, role: { value: "none" }, name: { value: "" } };
      }
      if (element.nodeName === "INPUT") {
        return { ...base, role: { value: "textbox" }, value: { value: element.value }, properties: EDITABLE };
      }
      if (element.nodeName === "IFRAME") {
        return { ...base, role: { value: "Iframe" } };
      }
      if (element.nodeName === "ALERT") {
        return { ...base, role: { value: "alert" } };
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
    // The broker's note of whether a trusted click reached the control, and the read of it.
    if (script.includes("isTrusted")) {
      this.#watching = id;
      return { result: { type: "object", objectId: `watch:${id}` } };
    }
    if (objectId.startsWith("watch:") && script.includes("stop()")) {
      this.watchStops += 1;
      return { result: { type: "undefined" } };
    }
    if (objectId.startsWith("watch:")) {
      return { result: { type: "boolean", value: this.#watching !== undefined && this.#pressed === this.#watching } };
    }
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
    // What a field holds selected by the broker's own script before the delete (a select-all a Mac's Chrome never takes from ctrl+a).
    if (script.includes("this.select()")) {
      this.keys.push("select");
      return { result: { type: "boolean", value: true } };
    }
    if (script.includes('this.value === ""')) {
      return { result: { type: "boolean", value: this.element(id).value === "" } };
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
    const focus = this.focus;
    if (params.key !== "Backspace" || focus === undefined) {
      return;
    }
    const before = [...this.frame(focus.frameId).elements.keys()].filter((id) => this.element(id).nodeName === "INPUT" && id < focus.element).at(-1);
    if (this.backspaceBack && this.element(focus.element).value === "" && before !== undefined) {
      this.focus = { frameId: focus.frameId, element: before };
    } else {
      this.element(focus.element).value = "";
    }
  }
}
const TOTAL = 11;
const PLACE = 12;
const FRAME = 20;
const CARD = 21;
const EXP = 22;
const CVC = 23;
const POSTAL = 24;
const ALERT = 13;
const COVER = 9999;
const ADDRESS = "https://api.pay.example/v1/intents/pi_1/confirm";

/** A processor the test knows: its frames on js.pay.example, its payment request to api.pay.example. */
const RECOGNISER: Recogniser = {
  v: 1,
  type: "card-recogniser",
  id: "pay-example",
  frames: ["https://js.pay.example"],
  host: "api.pay.example",
  method: "POST",
  path: "/v1/intents/*/confirm",
  body: "form",
  test: { number: "4242424242424242", month: 12, year: 2034, code: "123" },
  fields: [
    { at: "card[number]", is: "number" },
    { at: "card[exp]", is: "exp", form: "mmyy" },
    { at: "card[cvc]", is: "code" },
  ],
  amount: { from: "request", amount: "amount", currency: "currency", form: "minor" },
  headers: ["content-type", "origin"],
  answer: { headers: ["content-type"], rewrite: [] },
};

/** A checkout at shop.example.com whose card fields are in a frame of `frame`: a number, an expiry, a code and a postal code. */
function checkout(frame: string, options: { readonly crossSite?: boolean } = {}): FakeChrome {
  const fake = new FakeChrome();
  const element = (nodeName: string, attributes: string[], name: string, holds?: string): Element => ({
    nodeName,
    attributes,
    value: "",
    connected: true,
    name: () => name,
    ...(holds === undefined ? {} : { holds }),
  });
  fake.frames.set("T1", {
    frameId: "T1",
    session: "S1",
    loaderId: "L1",
    url: "https://shop.example.com/checkout",
    origin: "https://shop.example.com",
    title: () => "Checkout",
    elements: new Map([
      [TOTAL, element("P", [], "Total: $24.99")],
      [FRAME, element("IFRAME", ["src", `${frame}/card`], "Card", "F2")],
      [PLACE, element("BUTTON", [], "Place order")],
      [COVER, element("DIV", [], "")],
    ]),
  });
  fake.frames.set("F2", {
    frameId: "F2",
    session: options.crossSite === true ? "S2" : "S1",
    loaderId: "L2",
    url: `${frame}/card`,
    origin: frame,
    parentId: "T1",
    title: () => "Card",
    elements: new Map([
      [CARD, element("INPUT", ["name", "cardnumber", "autocomplete", "cc-number"], "Card number")],
      [EXP, element("INPUT", ["name", "exp-date", "autocomplete", "cc-exp"], "Expiration date")],
      [CVC, element("INPUT", ["name", "cvc", "autocomplete", "cc-csc"], "Security code")],
      [POSTAL, element("INPUT", ["name", "postal", "autocomplete", "postal-code"], "ZIP")],
    ]),
  });
  return fake;
}

/** What the processor's script sends once the control is pressed: a preflight, the payment request from what its fields hold, and a retry. */
function sends(fake: FakeChrome): void {
  const paused = (requestId: string, request: Record<string, unknown>) =>
    fake.emit({ method: "Fetch.requestPaused", sessionId: "S1", params: { requestId, request } });
  fake.onPress = () => {
    const held = (id: number) => fake.element(id).value;
    const body = `card[number]=${held(CARD)}&card[exp]=${held(EXP)}&card[cvc]=${held(CVC)}&amount=2499&currency=usd`;
    paused("r1", { url: ADDRESS, method: "OPTIONS", headers: {} });
    paused("r2", { url: "https://api.pay.example/v1/intents/pi_1/confirm?retry=1", method: "POST", headers: {} });
    paused("r3", {
      url: ADDRESS,
      method: "POST",
      headers: Object.fromEntries([
        ["Content-Type", "application/x-www-form-urlencoded"],
        ["Cookie", "sid=planted"],
        ["Origin", "https://js.pay.example"],
        ["X-Other", "1"],
      ]),
      postDataEntries: [{ bytes: Buffer.from(body).toString("base64") }],
    });
    paused("r4", { url: ADDRESS, method: "POST", headers: {}, postData: "card[number]=4242424242424242" });
  };
}

let calls = 0;
function call(op: string, args: Record<string, unknown>, options: { readonly minor?: number; readonly budgetMs?: number } = {}): RunningCall {
  calls += 1;
  const deadline = Date.now() + (options.budgetMs ?? 45_000);
  return { callId: `c${calls}`, op, args, deadline, cancelled: new AbortController().signal, connection: 1, minor: options.minor ?? 6 };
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

type Answer = { text?: string; outcome?: string; code?: string; detail?: string };

interface Box {
  readonly fake: FakeChrome;
  readonly clock: { now: number };
  run(op: string, args?: Record<string, unknown>, options?: { readonly minor?: number; readonly budgetMs?: number }): Promise<Answer>;
  node(role: string, name: string): Promise<{ ref: string; role: string; name?: string }>;
  /** The offer and the start of a payment at the card number field and the button that pays. */
  started(): Promise<Answer>;
  /** The box ends: every pending payment with it, and a request still held fails. */
  stop(): Promise<void>;
}

async function box(fake: FakeChrome, recognisers: readonly Recogniser[] = [RECOGNISER]): Promise<Box> {
  const chrome = { start: async () => fake as unknown as Cdp, stop: async () => undefined, running: true, version: "150.0", sandboxed: async () => true };
  const neko = { start: async () => undefined, stop: async () => undefined };
  const clock = { now: 1_790_000_000_000 };
  const runtime = new BoxRuntime({
    chrome: chrome as unknown as ChromeProcess,
    neko: neko as unknown as Neko,
    profile: "/nowhere",
    start: "AAECAwQFBgcICQoLDA0ODw",
    now: () => clock.now,
    random: () => PAY_ID.slice(),
    recognisers,
  });
  await runtime.start();
  // A cross-site frame is in a process of its own, which Chrome attached to its parent's session as the page loaded.
  for (const frame of fake.frames.values()) {
    if (frame.session !== "S1") {
      fake.attach(frame.frameId);
    }
  }
  const run: Box["run"] = async (op, args = {}, options = {}) => {
    try {
      return { text: await runtime.run(call(op, args, options)) };
    } catch (error) {
      const { outcome, code, detail } = error as { outcome: string; code?: string; detail?: string };
      return { outcome, ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) };
    }
  };
  const node: Box["node"] = async (role, name) => nodeIn(String((await run("observe")).text), role, name);
  const started = async () => {
    await run("pay_offer", { run: RUN, ...(await node("textbox", "Card number")) });
    return run("pay_start", { pay: ID, ...(await node("button", "Place order")) });
  };
  return { fake, clock, run, node, started, stop: () => runtime.stop() };
}

const fetchesOf = (fake: FakeChrome, method: string) => fake.fetches.filter((each) => each.method === method);
const idsOf = (fake: FakeChrome, method: string) => fetchesOf(fake, method).map((each) => each.params.requestId);

describe("a payment's offer", () => {
  it("names the recogniser whose frames hold the card field's frame, and keeps a pending payment", async () => {
    const world = await box(checkout("https://js.pay.example"));
    const answer = await world.run("pay_offer", { run: RUN, ...(await world.node("textbox", "Card number")) });
    expect(readBoxPayOffer(String(answer.text))).toEqual({
      kind: "recognised",
      pay: ID,
      recogniser: "pay-example",
      host: "api.pay.example",
      frame: "https://js.pay.example",
      top: "https://shop.example.com",
    });
    expect(world.fake.fetches).toEqual([]);
  });

  it("names the host of another site's frame no recogniser knows, and says when the card field is the merchant's own", async () => {
    const other = await box(checkout("https://checkout.processor.example"));
    const offered = await other.run("pay_offer", { run: RUN, ...(await other.node("textbox", "Card number")) });
    expect(JSON.parse(String(offered.text))).toEqual({ unrecognised: "checkout.processor.example" });
    const own = await box(checkout("https://pay.shop.example.com"));
    expect(JSON.parse(String((await own.run("pay_offer", { run: RUN, ...(await own.node("textbox", "Card number")) })).text))).toEqual({ own: true });
    // Nothing is pending for either: a start names no payment.
    expect(await other.run("pay_start", { pay: ID, ...(await other.node("button", "Place order")) })).toEqual({ outcome: "refused", code: "not_found" });
  });

  it("refuses a field that isn't a card's, and a connection of an earlier minor", async () => {
    const world = await box(checkout("https://js.pay.example"));
    expect(await world.run("pay_offer", { run: RUN, ...(await world.node("textbox", "ZIP")) })).toEqual({ outcome: "refused", code: "wrong_kind" });
    const card = await world.node("textbox", "Card number");
    expect(await world.run("pay_offer", { run: RUN, ...card }, { minor: 4 })).toEqual({ outcome: "refused", code: "unsupported" });
  });
});

describe("a payment's start", () => {
  it("types the test card into the processor's fields, pauses only its exact address and holds back the first payment request", async () => {
    const world = await box(checkout("https://js.pay.example"));
    sends(world.fake);
    const held = readBoxPayHeld(String((await world.started()).text));
    expect(held).toMatchObject({ pay: ID, parts: 1 });
    expect(world.fake.element(CARD).value).toBe("4242424242424242");
    expect(world.fake.element(EXP).value).toBe("1234");
    expect(world.fake.element(CVC).value).toBe("123");
    expect(world.fake.element(POSTAL).value).toBe("");
    expect(world.fake.presses).toEqual([PLACE]);
    // The pointer came to the control in steps, and the button was held before it was let go.
    expect(world.fake.mouse.filter((each) => each === "mouseMoved").length).toBeGreaterThanOrEqual(3);
    expect(world.fake.mouse.slice(-2)).toEqual(["mousePressed", "mouseReleased"]);
    expect(fetchesOf(world.fake, "Fetch.enable")).toEqual([
      {
        method: "Fetch.enable",
        session: "S1",
        params: { patterns: [{ urlPattern: "https://api.pay.example/v1/intents/*/confirm", requestStage: "Request" }], handleAuthRequests: false },
      },
    ]);
    // The preflight and an address with a query go on unchanged; the held one goes nowhere; a second payment request fails at once.
    expect(idsOf(world.fake, "Fetch.continueRequest")).toEqual(["r1", "r2"]);
    expect(idsOf(world.fake, "Fetch.failRequest")).toEqual(["r4"]);
  });

  it("hands the held request out in parts, with only the headers the recogniser keeps and never a cookie", async () => {
    const world = await box(checkout("https://js.pay.example"));
    sends(world.fake);
    await world.started();
    const part = await world.run("pay_part", { pay: ID, part: 1 });
    const request = JSON.parse(Buffer.from(decodeBase64url(String(part.text)) ?? new Uint8Array()).toString("utf8")) as Record<string, unknown>;
    expect(request).toEqual({
      method: "POST",
      url: ADDRESS,
      headers: [
        ["content-type", "application/x-www-form-urlencoded"],
        ["origin", "https://js.pay.example"],
      ],
      body: expect.any(String),
    });
    const body = Buffer.from(decodeBase64url(String(request.body)) ?? new Uint8Array()).toString("utf8");
    expect(new URLSearchParams(body).get("card[number]")).toBe("4242424242424242");
    expect(new URLSearchParams(body).get("card[exp]")).toBe("1234");
    expect(new URLSearchParams(body).get("card[cvc]")).toBe("123");
    expect(JSON.stringify(request)).not.toContain("planted");
    expect(await world.run("pay_part", { pay: ID, part: 2 })).toEqual({ outcome: "refused", code: "not_found" });
  });

  it("gives no still of the tab while a payment is pending in it, and none after the payment's start either", async () => {
    const world = await box(checkout("https://js.pay.example"));
    expect(await world.run("window_thumb", {}, { minor: 18 })).not.toMatchObject({ code: "secret_field" });
    await world.run("pay_offer", { run: RUN, ...(await world.node("textbox", "Card number")) });
    expect(await world.run("window_thumb", {}, { minor: 18 })).toEqual({ outcome: "refused", code: "secret_field" });
    await world.run("pay_start", { pay: ID, ...(await world.node("button", "Place order")) }, { budgetMs: 2500 });
    // The page the payment was pending in is the page still: a card number could be on it.
    expect(await world.run("window_thumb", {}, { minor: 18 })).toEqual({ outcome: "refused", code: "secret_field" });
  });

  it("ends with no_request when the page sends nothing, taking the pattern away", async () => {
    const world = await box(checkout("https://js.pay.example"));
    await world.run("pay_offer", { run: RUN, ...(await world.node("textbox", "Card number")) });
    const answer = await world.run("pay_start", { pay: ID, ...(await world.node("button", "Place order")) }, { budgetMs: 2500 });
    expect(answer).toEqual({ outcome: "failed", code: "no_request" });
    expect(fetchesOf(world.fake, "Fetch.disable").map((each) => each.session)).toEqual(["S1"]);
  });

  it("refuses a second start, a start once the field's document changed, and one after the offer lapsed, typing nothing", async () => {
    const world = await box(checkout("https://js.pay.example"));
    sends(world.fake);
    await world.started();
    expect(await world.run("pay_start", { pay: ID, ...(await world.node("button", "Place order")) })).toEqual({ outcome: "refused", code: "not_found" });

    const changed = await box(checkout("https://js.pay.example"));
    await changed.run("pay_offer", { run: RUN, ...(await changed.node("textbox", "Card number")) });
    const place = await changed.node("button", "Place order");
    changed.fake.frame("F2").loaderId = "L9";
    expect(await changed.run("pay_start", { pay: ID, ...place })).toEqual({ outcome: "refused", code: "changed" });
    expect(changed.fake.typed).toEqual([]);

    const late = await box(checkout("https://js.pay.example"));
    await late.run("pay_offer", { run: RUN, ...(await late.node("textbox", "Card number")) });
    late.clock.now += PENDING_PAY_MS;
    expect(await late.run("pay_start", { pay: ID, ...(await late.node("button", "Place order")) })).toEqual({ outcome: "refused", code: "not_found" });
    expect([...changed.fake.presses, ...late.fake.presses]).toEqual([]);
  });

  it("deletes nothing in a field that holds nothing, which Stripe.js's card element takes to move the focus back a field", async () => {
    const fake = checkout("https://js.pay.example");
    fake.backspaceBack = true;
    fake.element(CVC).value = "999";
    const world = await box(fake);
    sends(world.fake);
    expect(readBoxPayHeld(String((await world.started()).text))).toMatchObject({ pay: ID, parts: 1 });
    expect([CARD, EXP, CVC].map((id) => world.fake.element(id).value)).toEqual(["4242424242424242", "1234", "123"]);
    expect(world.fake.keys).toEqual(["select", "Backspace"]);
    expect(world.fake.presses).toEqual([PLACE]);
  });

  it("types the number first, then finds the expiry and code a processor shows only once a number is typed, as Stripe.js does with Link", async () => {
    const fake = checkout("https://js.pay.example");
    for (const id of [EXP, CVC]) {
      fake.element(id).hidden = () => fake.element(CARD).value === "";
    }
    const world = await box(fake);
    sends(world.fake);
    expect(readBoxPayHeld(String((await world.started()).text))).toMatchObject({ pay: ID, parts: 1 });
    expect(world.fake.typed.map((each) => each.element)).toEqual([CARD, EXP, CVC]);
    expect([CARD, EXP, CVC].map((id) => world.fake.element(id).value)).toEqual(["4242424242424242", "1234", "123"]);
    expect(world.fake.presses).toEqual([PLACE]);
  });

  it("presses nothing when a hover on the pointer's way covers the control", async () => {
    const world = await box(checkout("https://js.pay.example"));
    world.fake.onMove = () => world.fake.covered.add(PLACE);
    expect(await world.started()).toMatchObject({ outcome: "failed", code: "failed" });
    expect(world.fake.presses).toEqual([]);
    expect(world.fake.mouse).not.toContain("mousePressed");
    // The hold made for the start is ended: the processor's address is not left paused.
    expect(fetchesOf(world.fake, "Fetch.enable")).toHaveLength(1);
    expect(fetchesOf(world.fake, "Fetch.disable").map((each) => each.session)).toEqual(["S1"]);
  });

  it("ends the hold, and answers failed, when the press itself fails", async () => {
    const world = await box(checkout("https://js.pay.example"));
    world.fake.failPress = true;
    expect(await world.started()).toMatchObject({ outcome: "failed", code: "failed" });
    expect(world.fake.presses).toEqual([]);
    expect(fetchesOf(world.fake, "Fetch.enable")).toHaveLength(1);
    expect(fetchesOf(world.fake, "Fetch.disable").map((each) => each.session)).toEqual(["S1"]);
  });

  it("presses the control on a page scrolled down, where Chrome hit-tests a point of the document rather than of the viewport", async () => {
    const fake = checkout("https://js.pay.example");
    fake.scrollY = 1200;
    const world = await box(fake);
    sends(world.fake);
    expect(readBoxPayHeld(String((await world.started()).text))).toMatchObject({ pay: ID, parts: 1 });
    expect(world.fake.presses).toEqual([PLACE]);
  });

  it("presses nothing when the processor's frame lacks a part of the card, even once the number is typed", async () => {
    const fake = checkout("https://js.pay.example");
    fake.frame("F2").elements.delete(CVC);
    const world = await box(fake);
    expect(await world.started()).toEqual({ outcome: "failed", code: "wrong_kind" });
    expect(world.fake.presses).toEqual([]);
    expect(world.fake.typed.map((each) => each.element)).toEqual([CARD]);
  }, 10_000);
});

describe("a payment started after the person was away", () => {
  // The person takes minutes on their device between the offer and the start; the extension's debugger lets go of the tab meanwhile (and every cross-site
  // frame's session ends with it) and comes back with the first command, when Chrome gives the frame's process a session of a new name.
  const offered = async (fake: FakeChrome) => {
    const world = await box(fake);
    sends(world.fake);
    await world.run("pay_offer", { run: RUN, ...(await world.node("textbox", "Card number")) });
    return { world, place: await world.node("button", "Place order") };
  };

  it("finds the card field's frame again by what it is, not by the session it was reached through, and holds the request", async () => {
    const { world, place } = await offered(checkout("https://js.pay.example", { crossSite: true }));
    world.fake.letGo();
    const held = await world.run("pay_start", { pay: ID, ...place });
    expect(readBoxPayHeld(String(held.text))).toMatchObject({ pay: ID, parts: 1 });
    expect([CARD, EXP, CVC].map((id) => world.fake.element(id).value)).toEqual(["4242424242424242", "1234", "123"]);
    expect(world.fake.presses).toEqual([PLACE]);
    // Nothing was said to a session Chrome had ended, and the hold went on the frame's new session as well as the tab's.
    expect(world.fake.afterDeath).toEqual([]);
    expect(fetchesOf(world.fake, "Fetch.enable").map((each) => each.session)).toEqual(["S1", "S2-back1"]);
  });

  it("keeps the same answer for a card frame in the page's own process, which the debugger's let-go does not touch", async () => {
    const { world, place } = await offered(checkout("https://js.pay.example"));
    world.fake.letGo();
    expect(readBoxPayHeld(String((await world.run("pay_start", { pay: ID, ...place })).text))).toMatchObject({ pay: ID, parts: 1 });
  });

  it("refuses as changed when the frame did not come back, typing and pressing nothing", async () => {
    const { world, place } = await offered(checkout("https://js.pay.example", { crossSite: true }));
    world.fake.letGo(false);
    expect(await world.run("pay_start", { pay: ID, ...place }, { budgetMs: 2500 })).toEqual({ outcome: "refused", code: "changed" });
    expect(world.fake.typed).toEqual([]);
    expect(world.fake.presses).toEqual([]);
  });

  it("refuses as changed when the frame came back as another document, typing and pressing nothing", async () => {
    const { world, place } = await offered(checkout("https://js.pay.example", { crossSite: true }));
    world.fake.letGo();
    world.fake.frame("F2").loaderId = "L9";
    expect(await world.run("pay_start", { pay: ID, ...place })).toEqual({ outcome: "refused", code: "changed" });
    expect(world.fake.typed).toEqual([]);
    expect(world.fake.presses).toEqual([]);
  });

  it("puts the hold on a frame that attaches after the hold was armed, because the tab's session it joins is covered", async () => {
    const { world, place } = await offered(checkout("https://js.pay.example", { crossSite: true }));
    expect(readBoxPayHeld(String((await world.run("pay_start", { pay: ID, ...place })).text))).toMatchObject({ pay: ID });
    // The debugger lets go with the request held and comes back: the frame is attached again under a new session.
    world.fake.letGo();
    await world.fake.send("Page.getFrameTree", {}, { sessionId: "S1" });
    await vi.waitFor(() => expect(fetchesOf(world.fake, "Fetch.enable").map((each) => each.session)).toContain("S2-back1"));
  });
});

describe("a payment that sends no request", () => {
  const started = async (change: (fake: FakeChrome) => void) => {
    const fake = checkout("https://js.pay.example");
    change(fake);
    const world = await box(fake);
    await world.run("pay_offer", { run: RUN, ...(await world.node("textbox", "Card number")) });
    return world.run("pay_start", { pay: ID, ...(await world.node("button", "Place order")) }, { budgetMs: 2500 });
  };
  const alert = (fake: FakeChrome, says: string) =>
    fake.frame("T1").elements.set(ALERT, { nodeName: "ALERT", attributes: [], value: "", connected: true, name: () => says });

  it("says not_pressed when the click never reached the control", async () => {
    expect(await started((fake) => Object.assign(fake, { dropClick: true }))).toEqual({ outcome: "failed", code: "no_request", detail: "not_pressed" });
  });

  it("says page_error when the click reached the control and the page then shows an alert, and never what it says", async () => {
    const answer = await started((fake) => alert(fake, "Your card number is incomplete."));
    expect(answer).toEqual({ outcome: "failed", code: "no_request", detail: "page_error" });
    expect(JSON.stringify(answer)).not.toContain("incomplete");
  });

  it("says nothing more when the click reached the control and the page shows nothing, and an empty alert is nothing", async () => {
    expect(await started(() => undefined)).toEqual({ outcome: "failed", code: "no_request" });
    expect(await started((fake) => alert(fake, ""))).toEqual({ outcome: "failed", code: "no_request" });
  });
});

describe("the broker's click listener", () => {
  it("comes off the page whichever way the start ends: a request held, none sent, or a press that fails", async () => {
    const held = await box(checkout("https://js.pay.example"));
    sends(held.fake);
    await held.started();
    expect(held.fake.watchStops).toBe(1);

    const silent = await box(checkout("https://js.pay.example"));
    await silent.run("pay_offer", { run: RUN, ...(await silent.node("textbox", "Card number")) });
    await silent.run("pay_start", { pay: ID, ...(await silent.node("button", "Place order")) }, { budgetMs: 2500 });
    expect(silent.fake.watchStops).toBe(1);

    const broken = await box(checkout("https://js.pay.example"));
    broken.fake.failPress = true;
    expect(await broken.started()).toMatchObject({ outcome: "failed", code: "failed" });
    expect(broken.fake.watchStops).toBe(1);
  });
});

describe("a box that ends with payments pending", () => {
  it("drops a payment that holds nothing yet and fails a request that is held, taking the pattern away", async () => {
    const pending = await box(checkout("https://js.pay.example"));
    await pending.run("pay_offer", { run: RUN, ...(await pending.node("textbox", "Card number")) });
    await pending.stop();
    expect(await pending.run("pay_start", { pay: ID, ...(await pending.node("button", "Place order")) })).toEqual({ outcome: "refused", code: "not_found" });

    const held = await box(checkout("https://js.pay.example"));
    sends(held.fake);
    await held.started();
    await held.stop();
    expect(idsOf(held.fake, "Fetch.failRequest")).toContain("r3");
    expect(fetchesOf(held.fake, "Fetch.disable").length).toBeGreaterThan(0);
  });
});

describe("a payment's answer and end", () => {
  const answer = (status: number, body: string) =>
    Buffer.from(JSON.stringify({ status, headers: [["content-type", "application/json"]], body: encodeBase64url(Buffer.from(body)) }));

  it("gives the processor's answer to the held request as its response, then takes the pattern away", async () => {
    const world = await box(checkout("https://js.pay.example"));
    sends(world.fake);
    await world.started();
    const bytes = answer(200, '{"status":"succeeded"}');
    const data = encodeBase64url(bytes);
    expect(JSON.parse(String((await world.run("pay_fulfill", { pay: ID, part: 1, parts: 1, size: bytes.length, data })).text))).toEqual({ fulfilled: 200 });
    expect(fetchesOf(world.fake, "Fetch.fulfillRequest")).toEqual([
      {
        method: "Fetch.fulfillRequest",
        session: "S1",
        params: {
          requestId: "r3",
          responseCode: 200,
          responseHeaders: [{ name: "content-type", value: "application/json" }],
          body: Buffer.from('{"status":"succeeded"}').toString("base64"),
        },
      },
    ]);
    expect(fetchesOf(world.fake, "Fetch.disable").map((each) => each.session)).toEqual(["S1"]);
    expect((await world.run("pay_fulfill", { pay: ID, part: 1, parts: 1, size: bytes.length, data })).code).toBe("not_found");
  });

  it("takes an answer in parts in order, and refuses one that doesn't read, keeping the request held", async () => {
    const world = await box(checkout("https://js.pay.example"));
    sends(world.fake);
    await world.started();
    const bytes = Buffer.from('{"status":200,"headers":[],"extra":1}');
    const data = encodeBase64url(bytes);
    expect(await world.run("pay_fulfill", { pay: ID, part: 2, parts: 2, size: 15_001, data: encodeBase64url(Buffer.from("x")) })).toEqual({
      outcome: "refused",
      code: "out_of_order",
    });
    expect(await world.run("pay_fulfill", { pay: ID, part: 1, parts: 1, size: bytes.length, data })).toEqual({ outcome: "refused", code: "bad_answer" });
    expect(fetchesOf(world.fake, "Fetch.fulfillRequest")).toEqual([]);
  });

  it("fails the held request and takes the pattern away at its end, and ends a payment it holds nothing for", async () => {
    const world = await box(checkout("https://js.pay.example"));
    sends(world.fake);
    await world.started();
    expect(JSON.parse(String((await world.run("pay_end", { pay: ID })).text))).toEqual({ pay: ID, ended: true });
    expect(idsOf(world.fake, "Fetch.failRequest")).toEqual(["r4", "r3"]);
    expect(fetchesOf(world.fake, "Fetch.disable")).toHaveLength(1);
    expect(await world.run("pay_part", { pay: ID, part: 1 })).toEqual({ outcome: "refused", code: "not_found" });
    expect(JSON.parse(String((await world.run("pay_end", { pay: "BBBBBBBBBBBBBBBBBBBBBB" })).text))).toEqual({ pay: "BBBBBBBBBBBBBBBBBBBBBB", ended: true });
  });

  it("lets a request paused with no hold go on, as one paused as a hold ended", async () => {
    const world = await box(checkout("https://js.pay.example"));
    world.fake.emit({ method: "Fetch.requestPaused", sessionId: "S1", params: { requestId: "r9", request: { url: ADDRESS, method: "POST", headers: {} } } });
    expect(idsOf(world.fake, "Fetch.continueRequest")).toEqual(["r9"]);
  });
});

const NAME = 25;
const TOKEN_ADDRESS = "https://api.pay.example/v1/card_tokens?public_key=pk_1";

/** A token processor the test knows (the browser-box spec, rules 143 to 145): its card made a token at an address with the merchant's key. */
const { amount: _amount, ...PAYING } = RECOGNISER;
const TOKEN: Recogniser = {
  ...PAYING,
  id: "pay-example-token",
  kind: "token",
  token: "/id",
  path: "/v1/card_tokens",
  query: ["public_key"],
  body: "json",
  fields: [
    { at: "/number", is: "number" },
    { at: "/exp", is: "exp", form: "mmyy" },
    { at: "/cvc", is: "code" },
    { at: "/name", is: "name" },
  ],
};

/** The checkout with a cardholder name field in the processor's frame too. */
function tokenCheckout(): FakeChrome {
  const fake = checkout("https://js.pay.example");
  fake
    .frame("F2")
    .elements.set(NAME, { nodeName: "INPUT", attributes: ["name", "name", "autocomplete", "cc-name"], value: "", connected: true, name: () => "Name on card" });
  return fake;
}

// What the processor's script sends once the control is pressed: the card for a token, at an address with a query.
function tokenSends(fake: FakeChrome): void {
  fake.onPress = () => {
    const held = (id: number) => fake.element(id).value;
    const body = JSON.stringify({ number: held(CARD), exp: held(EXP), cvc: held(CVC), name: held(NAME) });
    fake.emit({
      method: "Fetch.requestPaused",
      sessionId: "S1",
      params: { requestId: "t1", request: { url: TOKEN_ADDRESS, method: "POST", headers: { "Content-Type": "application/json" }, postData: body } },
    });
  };
}

const again = (fake: FakeChrome, requestId: string) =>
  fake.emit({
    method: "Fetch.requestPaused",
    sessionId: "S1",
    params: { requestId, request: { url: TOKEN_ADDRESS, method: "POST", headers: {}, postData: "{}" } },
  });

describe("a payment at a token recogniser", () => {
  const answer = Buffer.from(
    JSON.stringify({ status: 200, headers: [["content-type", "application/json"]], body: encodeBase64url(Buffer.from('{"id":"tok_1"}')) }),
  );
  const fulfil = (world: Box) => world.run("pay_fulfill", { pay: ID, part: 1, parts: 1, size: answer.length, data: encodeBase64url(answer) });

  it("types a placeholder name, pauses the address with its query, and holds the request for a token", async () => {
    const world = await box(tokenCheckout(), [TOKEN]);
    tokenSends(world.fake);
    expect(readBoxPayHeld(String((await world.started()).text))).toMatchObject({ pay: ID, parts: 1 });
    expect(world.fake.element(NAME).value).toBe("A Card Holder");
    expect(fetchesOf(world.fake, "Fetch.enable")[0]?.params).toEqual({
      patterns: [{ urlPattern: "https://api.pay.example/v1/card_tokens?*", requestStage: "Request" }],
      handleAuthRequests: false,
    });
    const part = JSON.parse(
      Buffer.from(decodeBase64url(String((await world.run("pay_part", { pay: ID, part: 1 })).text)) ?? new Uint8Array()).toString("utf8"),
    );
    expect(part.url).toBe(TOKEN_ADDRESS);
  });

  it("watches past the first answer for the processor's second request, hands it out with pay_again, and fails any after it", async () => {
    const world = await box(tokenCheckout(), [TOKEN]);
    tokenSends(world.fake);
    await world.started();
    expect(JSON.parse(String((await fulfil(world)).text))).toEqual({ fulfilled: 200 });
    // The pattern stays for the second request alone.
    expect(fetchesOf(world.fake, "Fetch.disable")).toEqual([]);
    const asked = world.run("pay_again", { pay: ID }, { minor: 12 });
    again(world.fake, "t2");
    expect(readBoxPayHeld(String((await asked).text))).toMatchObject({ pay: ID, parts: 1 });
    again(world.fake, "t3");
    expect(idsOf(world.fake, "Fetch.failRequest")).toEqual(["t3"]);
    expect(await world.run("pay_again", { pay: ID }, { minor: 12 })).toEqual({ outcome: "refused", code: "not_found" });
    expect(JSON.parse(String((await fulfil(world)).text))).toEqual({ fulfilled: 200 });
    expect(idsOf(world.fake, "Fetch.fulfillRequest")).toEqual(["t1", "t2"]);
    expect(fetchesOf(world.fake, "Fetch.disable")).toHaveLength(1);
  });

  it("ends the watch with no_request when no second request comes, and holds none past it", async () => {
    const world = await box(tokenCheckout(), [TOKEN]);
    tokenSends(world.fake);
    await world.started();
    await fulfil(world);
    expect(await world.run("pay_again", { pay: ID }, { minor: 12, budgetMs: 2500 })).toEqual({ outcome: "failed", code: "no_request" });
    expect(fetchesOf(world.fake, "Fetch.disable")).toHaveLength(1);
    again(world.fake, "t4");
    expect(idsOf(world.fake, "Fetch.continueRequest")).toEqual(["t4"]);
  });

  it("asks no second request of a payment that isn't a token recogniser's, nor on a connection of minor 11", async () => {
    const world = await box(checkout("https://js.pay.example"));
    sends(world.fake);
    await world.started();
    const bytes = Buffer.from(JSON.stringify({ status: 200, headers: [], body: encodeBase64url(Buffer.from("{}")) }));
    await world.run("pay_fulfill", { pay: ID, part: 1, parts: 1, size: bytes.length, data: encodeBase64url(bytes) });
    expect(await world.run("pay_again", { pay: ID }, { minor: 12 })).toEqual({ outcome: "refused", code: "not_found" });
    expect(await world.run("pay_again", { pay: ID }, { minor: 11 })).toEqual({ outcome: "refused", code: "unsupported" });
  });
});

describe("what the box reads of an answer and a site", () => {
  it("reads an answer of exactly a status, headers and a body", () => {
    const read = (value: unknown) => readAnswer(Buffer.from(JSON.stringify(value)));
    expect(read({ status: 402, headers: [["content-type", "application/json"]], body: encodeBase64url(Buffer.from("{}")) })).toEqual({
      status: 402,
      headers: [["content-type", "application/json"]],
      body: Uint8Array.from(Buffer.from("{}")),
    });
    expect(read({ status: 204, headers: [] })).toEqual({ status: 204, headers: [], body: new Uint8Array() });
    for (const broken of [
      { status: 99, headers: [] },
      { status: 200, headers: [["content-type"]] },
      { status: 200, headers: [["content type", "x"]] },
      { status: 200, headers: [], body: "" },
      { status: 200, headers: [], body: "%%" },
      { status: 200, headers: [], more: true },
      [200],
    ]) {
      expect(read(broken), JSON.stringify(broken)).toBeUndefined();
    }
    expect(readAnswer(Buffer.from("not json"))).toBeUndefined();
  });

  it("takes a frame of the merchant's own registrable domain for the merchant's own site", () => {
    expect(sameSite("pay.shop.example.com", "www.shop.example.com")).toBe(true);
    expect(sameSite("pay.example.net", "www.example.com")).toBe(false);
    expect(sameSite("checkout.shop.co.uk", "shop.co.uk")).toBe(true);
    expect(sameSite("js.stripe.com", "shop.example.com")).toBe(false);
  });
});

/** The payment ops over the same scripted Chrome, as the extension builds them: its check of the approval runs between the offer and the typing. */
async function checked(fake: FakeChrome, approve: PayOpsOptions["approve"], strictAnswer = false) {
  const driver = await BrowserDriver.attach(fake as unknown as Cdp);
  const ops = new PayOps({
    driver: async () => driver,
    personHas: async () => false,
    recognisers: [RECOGNISER],
    random: () => PAY_ID.slice(),
    ...(approve === undefined ? {} : { approve }),
    strictAnswer,
  });
  const run = async (op: string, args: Record<string, unknown> = {}): Promise<Answer> => {
    try {
      return { text: await ops.run(call(op, args)) };
    } catch (error) {
      const { outcome, code, detail } = error as { outcome: string; code?: string; detail?: string };
      return { outcome, ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) } as Answer;
    }
  };
  const node = async (role: string, name: string) => nodeIn(String(await driver.observe({ minor: 6 }, call("observe", {}))), role, name);
  return { run, node, ops };
}

describe("a payment's start in a browser that checks the phone's approval first", () => {
  it("runs the check after the offer and before anything is typed, and goes on only when the check lets it", async () => {
    const fake = checkout("https://js.pay.example");
    sends(fake);
    const seen: { pay: string; recogniser: string; read: unknown }[] = [];
    const world = await checked(fake, async (_call, { pay, read }) => {
      expect(fake.typed).toEqual([]);
      seen.push({ pay: pay.id, recogniser: pay.recogniser.id, read });
    });
    await world.run("pay_offer", { run: RUN, ...(await world.node("textbox", "Card number")) });
    const held = readBoxPayHeld(String((await world.run("pay_start", { pay: ID, ...(await world.node("button", "Place order")) })).text));
    expect(held).toMatchObject({ pay: ID, parts: 1 });
    expect(seen).toEqual([{ pay: ID, recogniser: "pay-example", read: undefined }]);
    expect(fake.element(CARD).value).toBe("4242424242424242");
  });

  it("types nothing, presses nothing and holds nothing when the check refuses, and the payment cannot be started again", async () => {
    const fake = checkout("https://js.pay.example");
    sends(fake);
    const world = await checked(fake, async () => {
      throw refused("bad_seal", "wrong_chain");
    });
    await world.run("pay_offer", { run: RUN, ...(await world.node("textbox", "Card number")) });
    const place = await world.node("button", "Place order");
    expect(await world.run("pay_start", { pay: ID, ...place })).toMatchObject({ outcome: "refused", code: "bad_seal", detail: "wrong_chain" });
    expect(fake.typed).toEqual([]);
    expect(fake.presses).toEqual([]);
    expect(fake.fetches).toEqual([]);
    expect(fake.element(CARD).value).toBe("");
    expect(await world.run("pay_start", { pay: ID, ...place })).toEqual({ outcome: "refused", code: "not_found" });
  });
});

describe("what a browser of the person's takes of the processor's answer", () => {
  const answer = (value: Record<string, unknown>) => Buffer.from(JSON.stringify({ status: 200, body: encodeBase64url(Buffer.from("{}")), ...value }));

  it("takes only the headers the recogniser lets an answer carry, and no redirect, where the box's own profile takes any", () => {
    const cookie = answer({ headers: [["set-cookie", "a=b"]] });
    expect(readAnswer(cookie)).toBeDefined();
    expect(readAnswer(cookie, RECOGNISER)).toBeUndefined();
    expect(readAnswer(answer({ headers: [["content-type", "application/json"]] }), RECOGNISER)).toBeDefined();
    expect(readAnswer(answer({ status: 302, headers: [["content-type", "application/json"]] }), RECOGNISER)).toBeUndefined();
  });
});
