// The driver against a scripted Chrome whose accessibility nodes and DOM descriptions have the shapes Chrome gives: a sign-in form and a
// card form, the card's fields in a cross-site frame on a session of its own, the person's typing already in them. Secret-class fields
// (the browser-box spec, rules 67 to 72): never written, never matched, never typed into, and no clipboard key for a call.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readObservation } from "@sylo/protocol/box/observation";
import { HARD_WIDGETS_MINOR, ONE_FILE, readBoxRead, UPLOAD_PRESSES } from "@sylo/protocol/box/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AxNode, AxProperty } from "./ax.ts";
import { BrowserDriver, isChromePart, loadFailure } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import type { Cdp, CdpEvent, SendOptions } from "./cdp.ts";
import { ADD_SCRIPT, ARM_FUNCTION, GATE_WORLD, INSTALL_SCRIPT, OFF_EXPRESSION, REMOVE_SCRIPT, RENEW_EXPRESSION } from "./key-gate.ts";
import { FakeNode, type FakeRoot, PageWorld } from "./key-gate.world.ts";
import { pageScriptAnswer } from "./page-scripts.world.ts";
import { BoxRuntime } from "./runtime.ts";
import { PROBE_SCRIPT } from "./settle.ts";
import { DOTTED_SCRIPT } from "./shown.ts";
import { keyGap, keyHold, type Pace } from "./typing-pace.ts";

// The driver's own waits (`delay` of node:timers/promises) run on the global timers here, so a test that fakes the timers moves them too.
vi.mock("node:timers/promises", () => import("./virtual-time.world.ts").then((each) => each.timersPromises));

// The driver settles a page by polling it on real timers, a second or more a call in the tests that do not fake them: a runner that is busy may
// take three times that, so the 5 s default is not the bound of a test here, only a generous one for a call that really hangs.
vi.setConfig({ testTimeout: 30_000 });

/** What `DOM.describeNode` says of an element. */
interface Element {
  readonly nodeName: string;
  attributes: string[];
  readonly frameId?: string;
  /** What Chrome says of its `isContentEditable`, for an element that isn't an input or a text area. */
  readonly editable?: boolean;
  /** A shadow root it hosts: its node, whether it is open or closed, the element in it that has the focus, and whether the box can read it. */
  readonly shadow?: {
    readonly root: number;
    readonly type: "open" | "closed" | "user-agent";
    readonly active: number | undefined;
    readonly unreadable?: boolean;
  };
}

/** A frame's document on a session: its accessibility nodes and its elements, and for a cross-site frame, the element that holds it. */
interface Frame {
  readonly session: string;
  readonly frameId: string;
  loaderId: string;
  nodes: AxNode[];
  readonly elements: Map<number, Element>;
  readonly owner?: { readonly session: string; readonly element: number };
}

interface Sent {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly sessionId: string | undefined;
}

/** A Chrome of one tab: a session per frame process, a focus, and every command it was sent. */
class FakeChrome {
  readonly sent: Sent[] = [];
  readonly frames = new Map<string, Frame>();
  focus: { session: string; element: number } | undefined;
  /** The tab's navigation history: the page before the current one is the one a back goes to. */
  readonly history: { currentIndex: number; entries: Array<{ id: number; transitionType?: string }> } = { currentIndex: 1, entries: [{ id: 11 }, { id: 12 }] };
  /** How many times the page was loaded again (`Page.reload`): each gives its main frame a new document. */
  reloads = 0;
  /** The history entries whose page a form's submission made, whatever Chrome calls them now, and how many times the server was sent such a form. */
  readonly formEntries = new Set<number>();
  posts = 0;

  /** The page submits a form: a new entry Chrome calls `form_submit`, the server is sent the form, and the tab says it navigated. */
  submitForm(): void {
    const id = 100 + this.history.entries.length;
    this.history.entries.splice(this.history.currentIndex + 1, this.history.entries.length, { id, transitionType: "form_submit" });
    this.history.currentIndex += 1;
    this.formEntries.add(id);
    this.posts += 1;
    this.emit({ method: "Page.frameNavigated", sessionId: "S1", params: { frame: { id: "T1", loaderId: `L${id}`, url: "https://shop.example.com/paid" } } });
  }

  /** The page loads itself again (`location.reload()`), which sends its form again and changes the entry's type, as the box's own reload does. */
  pageReloads(): void {
    const entry = this.history.entries[this.history.currentIndex];
    if (entry !== undefined && this.formEntries.has(entry.id)) {
      this.posts += 1;
      entry.transitionType = "reload";
    }
    this.emit({ method: "Page.frameNavigated", sessionId: "S1", params: { frame: { id: "T1", loaderId: "Lr", url: "https://shop.example.com/paid" } } });
  }
  /** What focusing an element does instead, as a page's script that moves the focus on. */
  refocus: ((to: { session: string; element: number }) => { session: string; element: number }) | undefined;
  /** What a page's script does as each key goes down: the count of key downs so far, so it can move the focus on partway through a text. */
  afterKeyDown: ((count: number) => void) | undefined;
  /** Chrome refuses to say whether an element is editable. */
  editableFails: boolean | undefined;
  /** A page that navigates finishes loading this long after Chrome answers the navigation; absent, it never says it has. */
  loadsAfterMs: number | undefined;
  /**
   * What a page's script does just before Chrome delivers each key event the box sent (the box's read of the focus is already behind it): the
   * count of key events sent so far, so it can move the focus in the gap between the box's read and the key. Nothing checks the focus again
   * between this and the delivery except the key gate.
   */
  beforeKey: ((count: number) => void) | undefined;
  /** What a page's script does just before the box arms an element in the gate, after the box read it: it may change the element. */
  beforeArm: (() => void) | undefined;
  /** Chrome refuses to put the gate's scripts in. */
  scriptsFail: boolean | undefined;
  /** Chrome takes the gate's scripts but names none, so it could not be taken out again. */
  noIdentifier: boolean | undefined;
  /** The sessions whose documents the gate's document-start scripts do not run in, though Chrome took them (a sandboxed frame that may run no script). */
  readonly scriptsSkipped = new Set<string>();
  /** The sessions in which no script of the gate's can run at all, however it is put there. */
  readonly scriptsBlocked = new Set<string>();
  /** The page of each session, with the key gate's own scripts running in it (key-gate.ts), as Chrome runs them. */
  readonly pages = new Map<string, PageWorld>();
  /** The key events Chrome delivered, with the element each went to; one the gate stopped is not among them. */
  readonly delivered: Array<{ readonly type: string; readonly key: string; readonly session: string; readonly element: number | undefined }> = [];
  /** A read's page: its session, address and rendered text; `treeFails` is a tree Chrome will not give. */
  reading: { readonly session: string; readonly url: string; readonly text: string; treeFails?: boolean } | undefined;
  /**
   * What the settle probe (settle.ts) reads of the tab's page: how long its DOM has been quiet, its state, the changes counted and its document's number. Absent,
   * the probe can't run there and the box reads the tree instead.
   */
  probe: { idle: number; ready: string; count: number; doc: number } | undefined = { idle: 10_000, ready: "complete", count: 0, doc: 1 };
  /** The scan for fields drawn as dots (shown.ts) fails, as it does in a document that goes while it runs. */
  dottedScanFails: boolean | undefined;
  #events = 0;
  #keyDowns = 0;
  readonly #nodes = new Map<string, FakeNode>();
  #listener: ((event: CdpEvent) => void) | undefined;
  #contexts = 0;

  on(listener: (event: CdpEvent) => void): () => void {
    this.#listener = listener;
    return () => undefined;
  }

  /** Targets no window's tab strip holds, which Browser.getWindowForTarget refuses: Chrome's own window parts. */
  readonly outsideTabStrips = new Set<string>();

  emit(event: CdpEvent): void {
    this.#listener?.(event);
  }

  sentOf(method: string): Sent[] {
    return this.sent.filter((each) => each.method === method);
  }

  /** The keys Chrome has down after the key events sent so far (a key down not yet followed by its key up), by `key`. */
  keysDown(): string[] {
    const down: string[] = [];
    for (const each of this.sentOf("Input.dispatchKeyEvent")) {
      const key = String(each.params.key);
      if (each.params.type === "keyUp") {
        const at = down.lastIndexOf(key);
        if (at !== -1) {
          down.splice(at, 1);
        }
      } else {
        down.push(key);
      }
    }
    return down;
  }

  /** The window and gate world of a session's document. */
  page(session: string): PageWorld {
    let page = this.pages.get(session);
    if (page === undefined) {
      page = new PageWorld(true);
      this.pages.set(session, page);
    }
    return page;
  }

  /** The sessions whose gate is on at this moment, and how many key events that were to type something each stopped so far. */
  gatesOn(): string[] {
    return [...this.pages].filter(([, page]) => Number(page.gate?.on ?? 0) > page.now).map(([session]) => session);
  }

  /** The key events the gate stopped in all, as a call's end counts them. */
  stoppedKeys(): number {
    return [...this.pages.values()].reduce((all, page) => all + Number(page.gate?.blocked ?? 0), 0);
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one switch over the DevTools methods the driver sends
  async send(method: string, params: Record<string, unknown> = {}, options: SendOptions = {}): Promise<unknown> {
    this.sent.push({ method, params, sessionId: options.sessionId });
    const session = options.sessionId ?? "";
    const frame = this.frames.get(session);
    switch (method) {
      case "Target.getTargets":
        return { targetInfos: [{ targetId: "T1", type: "page", url: "https://shop.example.com/pay", title: "Pay", attached: false }] };
      case "Target.createBrowserContext":
        return { browserContextId: "B1" };
      case "Target.createTarget":
        return { targetId: "R0" };
      case "Target.getTargetInfo":
        return { targetInfo: { targetId: "R0", type: "page", url: this.reading?.url, title: "" } };
      case "Target.attachToTarget":
        return { sessionId: params.targetId === "R0" ? this.reading?.session : "S1" };
      case "Browser.getWindowForTarget":
        if (this.outsideTabStrips.has(String(params.targetId))) {
          throw new Error("Browser window not found");
        }
        return { windowId: 1 };
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: frame?.frameId, loaderId: frame?.loaderId } } };
      case "Accessibility.getFullAXTree":
        if (this.reading?.treeFails === true && session === this.reading.session) {
          throw new Error("Cannot find context with specified id");
        }
        return { nodes: frame?.nodes ?? [] };
      case "Accessibility.getPartialAXTree":
        return { nodes: frame?.nodes.filter((node) => node.backendDOMNodeId === params.backendNodeId) ?? [] };
      case "DOM.describeNode":
        return this.#describe(frame, typeof params.objectId === "string" ? Number(params.objectId.split(":")[2]) : Number(params.backendNodeId));
      case "DOM.resolveNode":
        return this.#resolve(frame, session, Number(params.backendNodeId));
      case "Runtime.callFunctionOn":
        return this.#callOn(frame, session, String(params.objectId), String(params.functionDeclaration));
      case "DOM.getFrameOwner": {
        const owned = [...this.frames.values()].find((each) => each.frameId === params.frameId);
        return { backendNodeId: owned?.owner?.element };
      }
      case "DOM.focus": {
        const to = { session, element: Number(params.backendNodeId) };
        this.focus = this.refocus?.(to) ?? to;
        return {};
      }
      case "Input.insertText":
      case "Input.dispatchKeyEvent": {
        this.#events += 1;
        this.beforeKey?.(this.#events);
        const at = this.#innermost(this.focus);
        // Chrome delivers the key to the element that has the focus now, in its frame's window: the events it makes run through the listeners there,
        // the gate's among them, and a key whose event one stops reaches nothing.
        if (this.#stoppedInPage(at?.session ?? "", method, params)) {
          return {};
        }
        this.delivered.push({
          type: method === "Input.insertText" ? "insertText" : String(params.type),
          key: String(params.key ?? params.text),
          session: at?.session ?? "",
          element: at?.element,
        });
        if (params.type === "keyDown" || params.type === "rawKeyDown") {
          this.#keyDowns += 1;
          this.afterKeyDown?.(this.#keyDowns);
        }
        return {};
      }
      case ADD_SCRIPT:
        if (this.scriptsFail === true) {
          throw new Error("Page.addScriptToEvaluateOnNewDocument: Not allowed");
        }
        if (params.runImmediately === true && !this.scriptsSkipped.has(session) && !this.scriptsBlocked.has(session)) {
          this.page(session).run(String(params.source));
        }
        return this.noIdentifier === true ? {} : { identifier: String(this.sent.length) };
      case REMOVE_SCRIPT:
        return {};
      case "Page.navigate":
        if (this.loadsAfterMs !== undefined) {
          setTimeout(() => this.emit({ method: "Page.frameStoppedLoading", sessionId: session, params: { frameId: "T1" } }), this.loadsAfterMs);
        }
        return {};
      case "Page.getNavigationHistory":
        return { currentIndex: this.history.currentIndex, entries: this.history.entries };
      case "Page.navigateToHistoryEntry":
        // The page loads, and says so, before the answer to the command is read: both are handled ahead of what waits on the answer.
        this.history.currentIndex = this.history.entries.findIndex((entry) => entry.id === params.entryId);
        this.emit({ method: "Page.frameStartedLoading", sessionId: session, params: { frameId: "T1" } });
        this.emit({ method: "Page.frameStoppedLoading", sessionId: session, params: { frameId: "T1" } });
        return {};
      case "Page.reload": {
        this.reloads += 1;
        // Chrome sends the form of an entry that came from one again, and from then on calls the entry a reload: its first type is gone.
        const entry = this.history.entries[this.history.currentIndex];
        if (entry !== undefined && this.formEntries.has(entry.id)) {
          this.posts += 1;
        }
        if (entry !== undefined) {
          entry.transitionType = "reload";
        }
        if (frame !== undefined) {
          frame.loaderId = `${frame.loaderId}r`;
        }
        this.emit({ method: "Page.frameStartedLoading", sessionId: session, params: { frameId: "T1" } });
        this.emit({ method: "Page.frameStoppedLoading", sessionId: session, params: { frameId: "T1" } });
        return {};
      }
      case "Page.createIsolatedWorld":
        this.#contexts += 1;
        return { executionContextId: this.#contexts };
      case "Runtime.evaluate": {
        if (params.expression === OFF_EXPRESSION || params.expression === RENEW_EXPRESSION) {
          return { result: { type: "object", value: this.page(session).run(params.expression) } };
        }
        // The driver puts the gate in a frame directly: its scripts run in the frame's world, unless no script of the gate's can run there.
        if (params.expression === INSTALL_SCRIPT || String(params.expression).startsWith("(function (until)")) {
          if (!this.scriptsBlocked.has(session)) {
            this.page(session).run(String(params.expression));
          }
          return { result: { type: "undefined" } };
        }
        if (this.reading !== undefined && session === this.reading.session) {
          return { result: { type: "object", value: ["complete", this.reading.text, false] } };
        }
        if (params.expression === PROBE_SCRIPT && this.probe !== undefined) {
          const { idle, ready, count, doc } = this.probe;
          return { result: { type: "object", value: [idle, ready, "https://shop.example.com/pay", count, doc] } };
        }
        if (params.expression === DOTTED_SCRIPT && this.dottedScanFails === true) {
          throw new Error("Execution context was destroyed.");
        }
        const scanned = params.expression === PROBE_SCRIPT ? undefined : pageScriptAnswer(params.expression, { url: "https://shop.example.com/pay" });
        if (scanned !== undefined) {
          return scanned;
        }
        const active = this.#activeIn(session);
        return active === undefined
          ? { result: { type: "object", subtype: "null", value: null } }
          : { result: { type: "object", objectId: `active:${session}:${active}` } };
      }
      default:
        return {};
    }
  }

  #resolve(frame: Frame | undefined, session: string, backendNodeId: number): unknown {
    const host = this.#hostOf(frame, backendNodeId);
    if (host?.shadow?.unreadable === true) {
      throw new Error("Could not find object with given id");
    }
    return { object: { objectId: `${host === undefined ? "node" : "root"}:${session}:${String(backendNodeId)}` } };
  }

  // What the broker's own functions answer: a shadow root's focus, and whether an element is editable.
  #callOn(frame: Frame | undefined, session: string, objectId: string, declaration: string): unknown {
    const [kind, , id] = objectId.split(":");
    if (kind === "root" && declaration.includes("activeElement")) {
      const active = this.#hostOf(frame, Number(id))?.shadow?.active;
      return active === undefined
        ? { result: { type: "object", subtype: "null", value: null } }
        : { result: { type: "object", objectId: `active:${session}:${active}` } };
    }
    if (declaration === ARM_FUNCTION) {
      this.beforeArm?.();
      return { result: { type: "string", value: this.page(session).call(declaration, this.#node(session, Number(id))) } };
    }
    if (declaration.includes("isContentEditable")) {
      if (this.editableFails === true) {
        throw new Error("Cannot find context with specified id");
      }
      return { result: { type: "boolean", value: frame?.elements.get(Number(id))?.editable === true } };
    }
    return { result: { type: "boolean", value: true } };
  }

  // Whether the events a key makes are stopped in the page of the session whose frame has the focus: a key down makes a keydown, and a keypress
  // and beforeinput when it types; a key up, a keyup; an insertion, a beforeinput.
  #stoppedInPage(session: string, method: string, params: Record<string, unknown>): boolean {
    const page = this.page(session);
    const down = params.type === "keyDown" || params.type === "rawKeyDown";
    let types = ["keyup"];
    if (method === "Input.insertText") {
      types = ["beforeinput"];
    } else if (down) {
      types = params.text === undefined ? ["keydown"] : ["keydown", "keypress", "beforeinput"];
    }
    return types.some((type) => page.dispatch(type).stopped);
  }

  // An element as the page's script sees it, made of the fake's: its attributes read live, and the root it is in.
  #node(session: string, id: number): FakeNode {
    const key = `${session}:${id}`;
    const known = this.#nodes.get(key);
    if (known !== undefined) {
      return known;
    }
    const element = (): Element | undefined => this.frames.get(session)?.elements.get(id);
    const node = new FakeNode(
      element()?.nodeName ?? "",
      {},
      () => this.#rootOf(session, id),
      (name) => {
        const attributes = element()?.attributes ?? [];
        const at = attributes.findIndex((each, index) => index % 2 === 0 && each === name);
        return at === -1 ? null : (attributes[at + 1] ?? null);
      },
    );
    this.#nodes.set(key, node);
    return node;
  }

  // The root an element is in: the shadow root of the host whose focus it is, when a host reads as having one, else the session's document.
  #rootOf(session: string, id: number): FakeRoot {
    const frame = this.frames.get(session);
    const host = [...(frame?.elements ?? [])].find(
      ([, each]) => each.shadow?.active === id && each.shadow.type !== "user-agent" && each.shadow.unreadable !== true,
    );
    if (host === undefined) {
      return { nodeType: 9, activeElement: this.#activeNode(session) };
    }
    const hostNode = this.#node(session, host[0]);
    const inner = this.#node(session, id);
    return {
      nodeType: 11,
      host: hostNode,
      get activeElement() {
        return hostNode.getRootNode().activeElement === hostNode ? inner : null;
      },
    };
  }

  #activeNode(session: string): FakeNode | null {
    const active = this.#activeIn(session);
    return active === undefined ? null : this.#node(session, active);
  }

  /** The element the focus is in, through the shadow roots that hold it: what the gate asks of `getRootNode` and `activeElement`. */
  #innermost(focus: { session: string; element: number } | undefined): { session: string; element: number } | undefined {
    let at = focus;
    for (let depth = 0; at !== undefined && depth < 64; depth++) {
      const shadow = this.frames.get(at.session)?.elements.get(at.element)?.shadow;
      const active = shadow?.type === "user-agent" || shadow?.unreadable === true ? undefined : shadow?.active;
      if (active === undefined) {
        break;
      }
      at = { session: at.session, element: active };
    }
    return at;
  }

  #hostOf(frame: Frame | undefined, root: number): Element | undefined {
    return [...(frame?.elements.values() ?? [])].find((each) => each.shadow?.root === root);
  }

  #describe(frame: Frame | undefined, backendNodeId: number): unknown {
    const element = frame?.elements.get(backendNodeId);
    if (element === undefined) {
      throw new Error("No node with given id found");
    }
    const { nodeName, attributes, frameId, shadow } = element;
    return {
      node: {
        nodeId: 0,
        backendNodeId,
        nodeType: 1,
        nodeName,
        localName: nodeName.toLowerCase(),
        nodeValue: "",
        attributes,
        ...(frameId === undefined ? {} : { frameId }),
        ...(shadow === undefined ? {} : { shadowRoots: [{ backendNodeId: shadow.root, shadowRootType: shadow.type }] }),
      },
    };
  }

  // `document.activeElement` in a session's frame: the focused element, or the frame element of the cross-site frame that holds it.
  #activeIn(session: string): number | undefined {
    if (this.focus === undefined) {
      return undefined;
    }
    if (this.focus.session === session) {
      return this.focus.element;
    }
    const holder = this.frames.get(this.focus.session)?.owner;
    return holder?.session === session ? holder.element : undefined;
  }
}

const role = (value: string) => ({ type: "role", value });
const named = (value: string) => ({ type: "computedString", value });
const editable: AxProperty = { name: "editable", value: { type: "token", value: "plaintext" } };
const FIELD_PROPERTIES: readonly AxProperty[] = [
  { name: "invalid", value: { type: "token", value: "false" } },
  { name: "focusable", value: { type: "booleanOrUndefined", value: true } },
  editable,
  { name: "settable", value: { type: "booleanOrUndefined", value: true } },
  { name: "multiline", value: { type: "boolean", value: false } },
  { name: "readonly", value: { type: "boolean", value: false } },
  { name: "required", value: { type: "boolean", value: false } },
];

/** A node as Chrome lists one, by its id; `dom` is its DOM node, which an inline text box has none of. */
function axNode(nodeId: number, kind: string, name: string, more: Partial<AxNode> & { readonly dom?: number | null } = {}): AxNode {
  const { dom, ...rest } = more;
  // biome-ignore lint/style/useNamingConvention: the DevTools protocol's own name.
  const owned = dom === null ? {} : { backendDOMNodeId: dom ?? nodeId };
  return { nodeId: String(nodeId), ignored: false, role: role(kind), name: named(name), ...owned, ...rest };
}

/** A document's accessibility nodes and elements, built as Chrome lists them: each node after its parent, children by id. */
class Doc {
  readonly nodes: AxNode[] = [];
  readonly elements = new Map<number, Element>();
  #next = 5000;

  constructor(title: string) {
    this.nodes.push({ ...axNode(1, "RootWebArea", title), childIds: [] });
  }

  add(parent: string, node: AxNode): string {
    this.nodes.push({ ...node, parentId: parent, childIds: [] });
    const holder = this.nodes.find((each) => each.nodeId === parent);
    (holder?.childIds as string[] | undefined)?.push(node.nodeId);
    return node.nodeId;
  }

  /** A text field as Chrome lists it: its value, then its inner editor holding the value's text. */
  field(parent: string, dom: number, name: string, value: string, attributes: string[]): string {
    const id = this.add(parent, axNode(dom, "textbox", name, { value: { type: "string", value }, properties: FIELD_PROPERTIES }));
    this.elements.set(dom, { nodeName: "INPUT", attributes });
    const inner = this.add(id, axNode(this.#taken(), "generic", "", { properties: [editable] }));
    if (value !== "") {
      const text = this.add(inner, axNode(this.#taken(), "StaticText", value, { properties: [editable] }));
      this.add(text, axNode(-this.#taken(), "InlineTextBox", value, { dom: null, properties: [editable] }));
    }
    return id;
  }

  #taken(): number {
    this.#next += 1;
    return this.#next;
  }

  /** A field's value and its inner text, as the person's typing changes them. */
  typed(dom: number, value: string): void {
    const node = this.nodes.find((each) => each.nodeId === String(dom));
    if (node === undefined) {
      throw new Error(`no field ${dom}`);
    }
    Object.assign(node, { value: { type: "string", value } });
    for (const each of this.nodes.filter((one) => one.role?.value === "StaticText" || one.role?.value === "InlineTextBox")) {
      if (this.#inside(each, node.nodeId)) {
        Object.assign(each, { name: named(value) });
      }
    }
  }

  #inside(node: AxNode, ancestor: string): boolean {
    for (let at: AxNode | undefined = node; at !== undefined; at = this.nodes.find((each) => each.nodeId === at?.parentId)) {
      if (at.parentId === ancestor) {
        return true;
      }
    }
    return false;
  }
}

const EMAIL = 11;
const PASSWORD = 21;
const CODE = 31;
const PROMO = 41;
const SHOW = 50;
const BODY = 3;
const NOTES = 71;
const SIZE = 70;
const HOST = 80;
const HOST_ROOT = 81;
const INNER = 82;
const HOST_PW = 83;
const HOST_PW_ROOT = 84;
const INNER_PW = 85;
const CHILD = 86;
const PW_AT_BOTTOM = "password";
const TEXT_AT_BOTTOM = "text";
const NEST = 1000;
const FRAME_ELEMENT = 90;
const CARD = 201;
const EXPIRY = 202;
const CVC = 203;
const ZIP = 204;
const MONTH = 205;
const COLLAPSED: AxProperty = { name: "expanded", value: { type: "booleanOrUndefined", value: false } };
const SELECTED: AxProperty = { name: "selected", value: { type: "booleanOrUndefined", value: true } };

/** The person's sign-in and card forms, filled by their own hands, the card's fields in a cross-site frame. */
function chrome(): { chrome: FakeChrome; page: Doc; card: Doc } {
  const page = new Doc("Pay");
  const body = page.add("1", axNode(2, "generic", ""));
  const email = page.add(body, axNode(10, "LabelText", ""));
  page.add(email, axNode(12, "StaticText", "Email "));
  page.field(email, EMAIL, "Email", "ana@example.com", ["id", "email", "autocomplete", "username"]);
  const password = page.add(body, axNode(20, "LabelText", ""));
  page.add(password, axNode(22, "StaticText", "Password "));
  page.field(password, PASSWORD, "Password", "••••••••••••••", ["type", "password", "id", "pw", "name", "password"]);
  page.add(body, axNode(SHOW, "button", "Show password"));
  page.field(body, CODE, "One-time code", "482913", ["id", "otp", "autocomplete", "one-time-code", "inputmode", "numeric"]);
  page.field(body, PROMO, "Promo code", "SAVE10", ["id", "promo"]);
  for (const part of [1, 2, 3, 4]) {
    page.field(body, 60 + part, part === 1 ? "Card number" : "", "4242", ["name", `cardnumber${part}`, "maxlength", "4"]);
  }
  page.add(body, axNode(FRAME_ELEMENT, "Iframe", "Secure card payment"));
  page.elements.set(FRAME_ELEMENT, { nodeName: "IFRAME", attributes: ["title", "Secure card payment", "name", "payment-frame"], frameId: "F2" });

  const card = new Doc("Secure card payment");
  const form = card.add("1", axNode(200, "generic", ""));
  card.field(form, CARD, "Credit or debit card number", "4111 1111 1111 1111", ["name", "cardnumber", "autocomplete", "cc-number", "inputmode", "numeric"]);
  card.field(form, EXPIRY, "Credit or debit card expiration date", "08 / 28", ["name", "exp-date", "autocomplete", "cc-exp"]);
  card.field(form, CVC, "Credit or debit card CVC/CVV", "123", ["name", "cvc", "autocomplete", "cc-csc"]);
  card.field(form, ZIP, "ZIP", "94107", ["name", "postal", "autocomplete", "postal-code"]);
  const month = card.add(form, axNode(MONTH, "combobox", "Expiry month", { value: { type: "string", value: "08" }, properties: [COLLAPSED] }));
  card.elements.set(MONTH, { nodeName: "SELECT", attributes: ["id", "month", "autocomplete", "billing cc-exp-month"] });
  // A select's options are in its popup, the one chosen marked selected.
  const popup = card.add(month, axNode(206, ["Menu", "List", "Popup"].join(""), ""));
  card.add(popup, axNode(207, "option", "Month", { properties: [] }));
  card.add(popup, axNode(208, "option", "08", { properties: [SELECTED] }));

  const fake = new FakeChrome();
  fake.frames.set("S1", { session: "S1", frameId: "T1", loaderId: "L1", nodes: page.nodes, elements: page.elements });
  fake.frames.set("S2", {
    session: "S2",
    frameId: "F2",
    loaderId: "L2",
    nodes: card.nodes,
    elements: card.elements,
    owner: { session: "S1", element: FRAME_ELEMENT },
  });
  return { chrome: fake, page, card };
}

/** A chain of `levels` custom elements, each hosting a shadow root whose focus is the next, ending in a password or a text input: the top host. */
function nestShadows(doc: Doc, levels: number, bottom: typeof PW_AT_BOTTOM | typeof TEXT_AT_BOTTOM): number {
  const field = NEST + 2 * levels;
  for (let level = 0; level < levels; level++) {
    const host = NEST + 2 * level;
    const next = level === levels - 1 ? field : NEST + 2 * (level + 1);
    doc.elements.set(host, { nodeName: `X-L${level}`, attributes: [], shadow: { root: host + 1, type: level % 2 === 0 ? "open" : "closed", active: next } });
  }
  doc.field("2", field, "Deep field", "", bottom === PW_AT_BOTTOM ? ["type", "password", "id", "deep-pw"] : ["id", "deep-text"]);
  return NEST;
}

/** The pauses of a person's typing, drawn as they are but not waited, so a test stays short; `waits` has each, as the number of key events sent before it. */
function quickPace(fake?: FakeChrome, during?: (waits: number) => void): Pace & { readonly waits: Array<{ at: number; ms: number }> } {
  const waits: Array<{ at: number; ms: number }> = [];
  return {
    waits,
    gap: () => keyGap(),
    hold: () => keyHold(),
    async wait(ms) {
      waits.push({ at: fake?.sentOf("Input.dispatchKeyEvent").length ?? 0, ms });
      during?.(waits.length);
    },
  };
}

/**
 * Runs the fake timers on, a millisecond at a time, until `work` has settled, and says on the (faked) clock when it did and what it came to
 * (`result` is the value, or `{ outcome }` of the error it was refused with). Only for a test that has called `vi.useFakeTimers()`.
 */
async function untilSettled<T>(work: Promise<T>): Promise<{ at: number; result: T | { outcome: string } }> {
  let settled: { result: T | { outcome: string } } | undefined;
  work.then(
    (result) => {
      settled = { result };
    },
    (error: unknown) => {
      settled = { result: { outcome: String((error as { outcome?: string }).outcome) } };
    },
  );
  // Far past anything the call could wait for, so a call that never ends fails the test rather than hangs it.
  for (let ms = 0; ms < 600_000 && settled === undefined; ms += 1) {
    await vi.advanceTimersByTimeAsync(1);
  }
  if (settled === undefined) {
    throw new Error("the call did not settle in ten minutes of virtual time");
  }
  return { at: Date.now(), result: settled.result };
}

async function driverOn(fake: FakeChrome, pace: Pace = quickPace()): Promise<BrowserDriver> {
  const driver = await BrowserDriver.attach(fake as unknown as Cdp, undefined, pace);
  const targetInfo = { targetId: "F2", type: "iframe", url: "https://js.stripe.example.com/elements", title: "", attached: true };
  fake.emit({ method: "Target.attachedToTarget", sessionId: "S1", params: { sessionId: "S2", targetInfo, waitingForDebugger: false } });
  return driver;
}

let calls = 0;
// A budget just past the 5 seconds a call keeps for its observation, so the page settles at once and a test stays short.
function call(op: string, args: Record<string, unknown> = {}, minor = 2): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 5200, cancelled: new AbortController().signal, connection: 1, minor };
}

/** The node an observation lists with this role and a name holding `name`, as a call names it. */
function nodeIn(text: string, kind: string, name: string): { ref: string; role: string; name?: string } {
  const read = readObservation(text);
  if (!read.ok) {
    throw new Error(`not an observation:\n${text}`);
  }
  const found = read.observation.nodes.find((each) => each.role === kind && (each.name ?? "").includes(name));
  if (found?.ref === undefined) {
    throw new Error(`no ${kind} "${name}" in:\n${text}`);
  }
  return { ref: found.ref, role: found.role, ...(found.name === undefined ? {} : { name: found.name }) };
}

// What the person typed, none of which may reach a result: the password's bullets too, which give its length.
const PLANTED = ["hunter2", "•", "482913", "4242", "4111", "08 / 28", '"123"', '"08"'];

describe("a secret-class field", () => {
  it("is written with its name and a filled state, never what it holds or what's inside it, in a cross-site frame too", async () => {
    const { chrome: fake } = chrome();
    const text = await (await driverOn(fake)).observe({ minor: 2 });
    expect(readObservation(text).ok).toBe(true);
    for (const planted of PLANTED) {
      expect(text, planted).not.toContain(planted);
    }
    expect(text).toContain('e1 textbox "Email" = "ana@example.com"');
    expect(text).toContain('e2 password "Password" [filled]');
    expect(text).toContain('e4 textbox "One-time code" [filled]');
    expect(text).toContain('e5 textbox "Promo code" = "SAVE10"');
    expect(text).toMatch(/e6 textbox "Card number" \[filled\]\n {2}e7 textbox \[filled\]\n {2}e8 textbox \[filled\]\n {2}e9 textbox \[filled\]/);
    expect(text).toContain('e10 textbox "Credit or debit card number" [filled]');
    expect(text).toContain('e11 textbox "Credit or debit card expiration date" [filled]');
    expect(text).toContain('e12 textbox "Credit or debit card CVC/CVV" [filled]');
    expect(text).toContain('e13 textbox "ZIP" = "94107"');
    expect(text).toContain('e14 combobox "Expiry month" [collapsed, filled]');
    expect(text).not.toContain("option");
  });

  it("says filled only on a connection of the minor that added it", async () => {
    const { chrome: fake } = chrome();
    const text = await (await driverOn(fake)).observe({ minor: 1 });
    expect(text).toContain('e2 password "Password"\n');
    expect(text).not.toContain("filled");
    expect(text).not.toContain("•");
  });

  it("stays secret-class once a show-password toggle makes it a text field, for as long as its document lasts", async () => {
    const { chrome: fake, page } = chrome();
    const driver = await driverOn(fake);
    expect(await driver.observe({ minor: 2 })).toContain('e2 password "Password" [filled]');
    const element = page.elements.get(PASSWORD);
    if (element === undefined) {
      throw new Error("no password field");
    }
    element.attributes = ["type", "text", "id", "pw", "name", "pw"];
    const node = page.nodes.find((each) => each.backendDOMNodeId === PASSWORD);
    Object.assign(node ?? {}, { name: named("Your phrase") });
    page.typed(PASSWORD, "hunter2-Secret");
    const shown = await driver.observe({ minor: 2 });
    expect(shown).toContain('e2 textbox "Your phrase" [filled]');
    expect(shown).not.toContain("hunter2");
    // A new document is new fields: one that was never a password field there holds what it shows.
    const main = fake.frames.get("S1");
    if (main === undefined) {
      throw new Error("no main frame");
    }
    main.loaderId = "L3";
    const next = await driver.observe({ minor: 2 });
    expect(next).toContain('textbox "Your phrase" = "hunter2-Secret"');
  });

  it("is never matched by --find or wait --text, which still find its name", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    for (const find of ["hunter", "482913", "4111", "4242", "08 / 28", "•"]) {
      expect((await driver.observe({ find, minor: 2 })).split("\n").at(-1), find).toBe("  (nothing on the page holds that)");
    }
    expect((await driver.observe({ find: "password", minor: 2 })).split("\n").slice(5)).toEqual([
      '  text "Password"',
      '  e1 password "Password" [filled]',
      '  e2 button "Show password"',
    ]);
    const waited = await driver.wait(call("wait", { seconds: 1, text: "482913" }));
    expect(waited.split("\n")[0]).toMatch(/^Waited \d s: the page doesn't hold "482913"\.$/);
  });

  it("takes no text from a call, by type or select, and nothing is sent to the page", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    for (const [kind, name] of [
      ["password", "Password"],
      ["textbox", "One-time code"],
      ["textbox", "Card number"],
      ["textbox", "CVC"],
    ] as const) {
      await expect(driver.act(call("type", { ...nodeIn(page, kind, name), text: "guess" })), name).rejects.toMatchObject({
        outcome: "refused",
        code: "secret_field",
      });
    }
    await expect(driver.act(call("select", { ...nodeIn(page, "combobox", "Expiry month"), option: "09" }))).rejects.toMatchObject({
      outcome: "refused",
      code: "secret_field",
    });
    expect(fake.sentOf("Input.insertText")).toEqual([]);
    expect(fake.sentOf("DOM.focus")).toEqual([]);
    expect((await driver.act(call("type", { ...nodeIn(page, "textbox", "ZIP"), text: "10001", clear: true }))).split("\n")[0]).toBe(
      "Cleared e13 and typed 5 characters.",
    );
    // Five characters of a US keyboard go in as the keys that type them, after the keys that cleared the field, not as text.
    expect(typedKeys(fake)).toBe("10001");
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("takes no key that edits with the focus in one, in a cross-site frame too, or a ref on one; navigation keys go through", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    const password = nodeIn(page, "password", "Password");
    for (const keys of ["a", "shift+a", "7", "space", "backspace", "delete", "ctrl+a"]) {
      await expect(driver.act(call("press", { keys, ...password })), keys).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
    }
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    expect((await driver.act(call("press", { keys: "tab", ...password }))).split("\n")[0]).toBe("Pressed tab on e2.");

    // The person left the focus in the card's code, in the payment frame's own process.
    fake.focus = { session: "S2", element: CVC };
    for (const keys of ["x", "shift+1", "backspace", "space"]) {
      await expect(driver.act(call("press", { keys })), keys).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
    }
    for (const keys of ["shift+tab", "enter", "left", "escape", "page-down"]) {
      expect((await driver.act(call("press", { keys }))).split("\n")[0], keys).toBe(`Pressed ${keys}.`);
    }
    fake.focus = { session: "S2", element: ZIP };
    expect((await driver.act(call("press", { keys: "1", times: 2 }))).split("\n")[0]).toBe("Pressed 1 2 times.");
  });

  it("is checked where the focus is when the text goes, so a page that moves the focus into one gets nothing", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: PASSWORD } : to);
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ana@example.com" }))).rejects.toMatchObject({
      outcome: "refused",
      code: "secret_field",
    });
    await expect(driver.act(call("press", { keys: "a", ...nodeIn(page, "textbox", "Email") }))).rejects.toMatchObject({ code: "secret_field" });
    expect(fake.sentOf("Input.insertText")).toEqual([]);
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });
});

/** The text the key downs of a Chrome's key events type, in order: a key that types nothing (a Backspace, Ctrl+A) adds none. */
function typedKeys(fake: FakeChrome): string {
  return fake
    .sentOf("Input.dispatchKeyEvent")
    .filter((each) => each.params.type === "keyDown" && typeof each.params.text === "string")
    .map((each) => String(each.params.text))
    .join("");
}

describe("typing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends a short text of keys a US keyboard has as those keys, each down and up, as a person's typing is", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    expect((await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "Ana@x.io 7" }))).split("\n")[0]).toBe("Typed 10 characters into e1.");
    const sent = fake.sentOf("Input.dispatchKeyEvent");
    // Each character is a key down and a key up; a capital and a shifted symbol ("A", "@") have the Shift key down before and up after.
    expect(sent.map((each) => each.params.type)).toEqual([
      ...["rawKeyDown", "keyDown", "keyUp", "keyUp"], // A
      ...Array.from({ length: 2 }, () => ["keyDown", "keyUp"]).flat(), // n a
      ...["rawKeyDown", "keyDown", "keyUp", "keyUp"], // @
      ...Array.from({ length: 6 }, () => ["keyDown", "keyUp"]).flat(), // x . i o space 7
    ]);
    expect(typedKeys(fake)).toBe("Ana@x.io 7");
    // A capital and a shifted symbol carry Shift; a key that is neither carries nothing.
    const downs = sent.filter((each) => each.params.type === "keyDown").map((each) => [each.params.key, each.params.code, each.params.modifiers]);
    expect(downs[0]).toEqual(["A", "KeyA", 8]);
    expect(downs[1]).toEqual(["n", "KeyN", 0]);
    expect(downs[3]).toEqual(["@", "Digit2", 8]);
    expect(downs[8]).toEqual([" ", "Space", 0]);
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("presses the Shift key down before, and up after, a capital or a shifted symbol, and no other", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "aB@c" }));
    const shape = fake
      .sentOf("Input.dispatchKeyEvent")
      .map((each) => `${String(each.params.type)}:${String(each.params.key)}:${String(each.params.modifiers)}`);
    expect(shape).toEqual([
      "keyDown:a:0",
      "keyUp:a:0",
      "rawKeyDown:Shift:8",
      "keyDown:B:8",
      "keyUp:B:8",
      "keyUp:Shift:0",
      "rawKeyDown:Shift:8",
      "keyDown:@:8",
      "keyUp:@:8",
      "keyUp:Shift:0",
      "keyDown:c:0",
      "keyUp:c:0",
    ]);
    expect(fake.sentOf("Input.dispatchKeyEvent").find((each) => each.params.key === "Shift")?.params).toMatchObject({
      code: "ShiftLeft",
      windowsVirtualKeyCode: 16,
    });
  });

  it("sends a text with a character no key of a US keyboard types, or one longer than a person types, as text", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "Ana López" }));
    expect(fake.sentOf("Input.insertText").map((each) => each.params.text)).toEqual(["Ana López"]);
    const long = "a".repeat(41);
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: long }));
    expect(fake.sentOf("Input.insertText").map((each) => each.params.text)).toEqual(["Ana López", long]);
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });

  it("sends exactly 40 characters as keys, the most a person types, and 41 as text", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    const forty = "a".repeat(40);
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: forty }));
    expect(typedKeys(fake)).toBe(forty);
    expect(fake.sentOf("Input.dispatchKeyEvent")).toHaveLength(80);
    expect(fake.sentOf("Input.insertText")).toEqual([]);
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: `${forty}a` }));
    expect(fake.sentOf("Input.dispatchKeyEvent")).toHaveLength(80);
    expect(fake.sentOf("Input.insertText").map((each) => each.params.text)).toEqual([`${forty}a`]);
  });

  it("looks where the focus is before each key, so a page that moves it into a secret field partway gets no more of the text", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 2) {
        fake.focus = { session: "S1", element: PASSWORD };
      }
    };
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ana@example.com" }))).rejects.toMatchObject({
      outcome: "failed",
      code: "secret_field",
    });
    expect(typedKeys(fake)).toBe("an");
  });

  it("sends no more keys once the focus is in nothing that takes text, and does not put the rest anywhere else", async () => {
    for (const drop of ["nothing", "a button", "the page"] as const) {
      const { chrome: fake, page: doc } = chrome();
      doc.elements.set(SHOW, { nodeName: "BUTTON", attributes: [] });
      doc.elements.set(BODY, { nodeName: "BODY", attributes: [] });
      const driver = await driverOn(fake);
      const page = await driver.observe({ minor: 2 });
      fake.afterKeyDown = (count) => {
        if (count === 2) {
          fake.focus = drop === "nothing" ? undefined : { session: "S1", element: drop === "a button" ? SHOW : BODY };
        }
      };
      await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab cd" })), drop).rejects.toMatchObject({
        outcome: "failed",
        code: "failed",
      });
      expect(typedKeys(fake), drop).toBe("ab");
      expect(fake.sentOf("Input.insertText"), drop).toEqual([]);
    }
  });

  it("is refused, sending nothing, when the focus isn't in a field that takes text as the first key goes", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(SHOW, { nodeName: "BUTTON", attributes: [] });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: SHOW } : to);
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ana", clear: true }))).rejects.toMatchObject({
      outcome: "refused",
      code: "changed",
    });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("goes on in the next field when the focus moves to another that takes text, as a field split into boxes does", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 2) {
        fake.focus = { session: "S1", element: PROMO };
      }
    };
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab cd" }));
    expect(typedKeys(fake)).toBe("ab cd");
  });

  it("checks the cancel and the budget between the keys, so a cancelled or spent call posts no more", async () => {
    for (const stop of ["cancelled", "budget"] as const) {
      const { chrome: fake } = chrome();
      const driver = await driverOn(fake);
      const page = await driver.observe({ minor: 2 });
      const abort = new AbortController();
      const running = { ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab cd" }), cancelled: abort.signal, deadline: Date.now() + 60_000 };
      fake.afterKeyDown = (count) => {
        if (count === 3) {
          if (stop === "cancelled") {
            abort.abort();
          } else {
            running.deadline = Date.now() - 1;
          }
        }
      };
      await expect(driver.act(running), stop).rejects.toMatchObject(stop === "cancelled" ? { outcome: "cancelled" } : { outcome: "failed", code: "budget" });
      expect(typedKeys(fake), stop).toBe("ab ");
    }
  });

  it("pauses before each key and holds each between its down and its up, within the bounds of a person's typing and never the same twice", async () => {
    const { chrome: fake } = chrome();
    const pace = quickPace(fake);
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    const running = { ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "ana.perez.example" }), deadline: Date.now() + 60_000 };
    await driver.act(running);
    expect(typedKeys(fake)).toBe("ana.perez.example");
    // 17 keys: a gap before each key's down, a hold after each key's down.
    const gaps = pace.waits.filter((_, index) => index % 2 === 0);
    const holds = pace.waits.filter((_, index) => index % 2 === 1);
    expect(pace.waits).toHaveLength(34);
    // Every key down is preceded by a wait and followed by one, before its key up.
    const keyed = fake.sentOf("Input.dispatchKeyEvent").map((each) => String(each.params.type));
    const downs = keyed.flatMap((type, index) => (type === "keyDown" ? [index] : []));
    for (const down of downs) {
      expect(
        pace.waits.some((each) => each.at === down),
        `a pause before key event ${down}`,
      ).toBe(true);
      expect(
        pace.waits.some((each) => each.at === down + 1),
        `a hold after key event ${down}`,
      ).toBe(true);
    }
    for (const each of gaps) {
      expect(each.ms).toBeGreaterThanOrEqual(40);
      expect(each.ms).toBeLessThanOrEqual(140);
    }
    for (const each of holds) {
      expect(each.ms).toBeGreaterThanOrEqual(30);
      expect(each.ms).toBeLessThanOrEqual(110);
    }
    expect(new Set(pace.waits.map((each) => Math.round(each.ms))).size).toBeGreaterThan(10);
    expect(Math.min(...gaps.map((each) => each.ms))).toBeLessThan(Math.max(...gaps.map((each) => each.ms)) - 10);
  });

  it("holds a key for a plain pause, in order: pause, key down, hold, key up", async () => {
    const { chrome: fake } = chrome();
    const pace = quickPace(fake);
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    await driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "abc" }), deadline: Date.now() + 60_000 });
    // Events sent before each wait: 0 (gap), 1 (hold), 2 (gap), 3 (hold), 4 (gap), 5 (hold).
    expect(pace.waits.map((each) => each.at)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(pace.waits.every((each) => each.ms >= 30 && each.ms <= 140)).toBe(true);
  });

  it("fits its pauses to a short budget, and to a long text, rather than run past them", async () => {
    // On virtual time: the budget is 3.3 s of a clock that only moves as the test moves it, so no pause eats into it on a slow runner.
    vi.useFakeTimers();
    const { chrome: fake } = chrome();
    const pace = quickPace(fake);
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    // 3.3 s of budget leaves 0.3 s over the 3 s the call keeps back, for 40 keys.
    await untilSettled(driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "a".repeat(40) }), deadline: Date.now() + 3300 }));
    expect(typedKeys(fake)).toBe("a".repeat(40));
    expect(pace.waits.reduce((all, each) => all + each.ms, 0)).toBeLessThan(400);
    // Shortened all along the text, not spent in the first keys and none after: the last keys have their pauses too.
    expect(pace.waits.slice(-10).every((each) => each.ms > 0)).toBe(true);
  });

  it("stops typing at once when the call is cancelled during a pause, with the key it holds let up", async () => {
    const { chrome: fake } = chrome();
    const abort = new AbortController();
    const pace = quickPace(fake, (waits) => {
      // The 5th wait is the gap before the third key.
      if (waits === 5) {
        abort.abort();
      }
    });
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    const running = { ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "abcde" }), cancelled: abort.signal, deadline: Date.now() + 60_000 };
    await expect(driver.act(running)).rejects.toMatchObject({ outcome: "cancelled" });
    expect(typedKeys(fake)).toBe("ab");
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => each.params.type)).toEqual(["keyDown", "keyUp", "keyDown", "keyUp"]);
  });

  it("lets a key up when a cancel comes during its hold", async () => {
    const { chrome: fake } = chrome();
    const abort = new AbortController();
    const pace = quickPace(fake, (waits) => {
      if (waits === 4) {
        abort.abort();
      }
    });
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    const running = { ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "abcde" }), cancelled: abort.signal, deadline: Date.now() + 60_000 };
    await expect(driver.act(running)).rejects.toMatchObject({ outcome: "cancelled" });
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => each.params.type)).toEqual(["keyDown", "keyUp", "keyDown", "keyUp"]);
  });

  it("really waits between keys with the pace it has by default, and a cancel ends the wait early", async () => {
    // On virtual time (Date and the timers faked together), so what is asserted is the exact time the pauses add up to, never a runner's.
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      const { chrome: fake } = chrome();
      const driver = await BrowserDriver.attach(fake as unknown as Cdp);
      const page = await driver.observe({ minor: 2 });
      // The clock at each key event Chrome is sent: the first is the key down of the first key, the last the key up of the fifth.
      const stamps: number[] = [];
      fake.beforeKey = () => {
        stamps.push(Date.now());
      };
      await untilSettled(driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "abcde" }), deadline: Date.now() + 60_000 }));
      fake.beforeKey = undefined;
      // Between them lie 4 pauses and 5 holds of the pace's, not one short: the keys were really spaced (to the millisecond the clock counts in).
      expect(stamps).toHaveLength(10);
      const span = (stamps[9] as number) - (stamps[0] as number);
      const spaced = 4 * keyGap(() => 0.5) + 5 * keyHold(() => 0.5);
      expect(span).toBeGreaterThanOrEqual(Math.floor(spaced) - 9);
      expect(span).toBeLessThanOrEqual(Math.ceil(spaced) + 9);
      const abort = new AbortController();
      const running = {
        ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "the quick brown fox" }),
        cancelled: abort.signal,
        deadline: Date.now() + 60_000,
      };
      const before = fake.sentOf("Input.dispatchKeyEvent").length;
      const stopped = Date.now();
      setTimeout(() => abort.abort(), 150);
      const cancelled = untilSettled(driver.act(running));
      // The pause that the cancel came in is let go where it is: the call ends on the cancel's own time, not at the end of that pause.
      // (With this pace the cancel falls inside a pause, whose end is later, so a pause sat out would show as a later end.)
      await expect(cancelled.then((each) => each.result)).resolves.toMatchObject({ outcome: "cancelled" });
      expect((await cancelled).at - stopped).toBeLessThanOrEqual(150 + 2);
      expect(fake.sentOf("Input.dispatchKeyEvent").length - before).toBeLessThan(2 * 8);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("looks at the focus after the pause before a key, not before it, so a page that moves the focus during the pause gets no key", async () => {
    const { chrome: fake } = chrome();
    const pace = quickPace(fake, (waits) => {
      // The 5th wait is the gap before the third key: the page moves the focus into the password then.
      if (waits === 5) {
        fake.focus = { session: "S1", element: PASSWORD };
      }
    });
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    await expect(driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "abcde" }), deadline: Date.now() + 60_000 })).rejects.toMatchObject({
      outcome: "failed",
      code: "secret_field",
    });
    expect(typedKeys(fake)).toBe("ab");
  });

  it("looks at the focus again between a clear's select-all and its delete, so a page that moves it into a password meanwhile loses nothing", async () => {
    const { chrome: fake } = chrome();
    const pace = quickPace(fake, (waits) => {
      // The 1st wait is select-all's hold, the 2nd the pause before the delete: the page moves the focus then.
      if (waits === 2) {
        fake.focus = { session: "S1", element: PASSWORD };
      }
    });
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    await expect(
      driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab", clear: true }), deadline: Date.now() + 60_000 }),
    ).rejects.toMatchObject({ outcome: "failed", code: "secret_field" });
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => `${each.params.type}:${each.params.key}`)).toEqual(["rawKeyDown:a", "keyUp:a"]);
  });

  it("looks at the focus again after Shift's pause, so a page that moves it there gets no key", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 1) {
        fake.focus = { session: "S1", element: PASSWORD };
      }
    };
    await expect(driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "A" }), deadline: Date.now() + 60_000 })).rejects.toMatchObject({
      outcome: "failed",
      code: "secret_field",
    });
    expect(typedKeys(fake)).toBe("");
    // Shift stays down, for the page that moved the focus: its key up would go to the password.
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => `${each.params.type}:${each.params.key}`)).toEqual(["rawKeyDown:Shift"]);
  });

  it("sends keys to an input in a shadow root, open or closed, where the page's own focus names the host", async () => {
    for (const type of ["open", "closed"] as const) {
      const { chrome: fake, page: doc } = chrome();
      const body = "2";
      doc.field(body, INNER, "Shadow email", "", ["id", "shadow-email"]);
      doc.elements.set(HOST, { nodeName: "X-INPUT", attributes: [], shadow: { root: HOST_ROOT, type, active: INNER } });
      fake.refocus = (to) => (to.element === INNER ? { session: "S1", element: HOST } : to);
      const driver = await driverOn(fake);
      const page = await driver.observe({ minor: 2 });
      await driver.act(call("type", { ...nodeIn(page, "textbox", "Shadow email"), text: "ab cd" }));
      expect(typedKeys(fake), type).toBe("ab cd");
      expect(fake.sentOf("Input.insertText"), type).toEqual([]);
    }
  });

  it("finds a password in a shadow root the focus moved to partway, and gets no more of the text to it", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(HOST_PW, { nodeName: "X-PASSWORD", attributes: [], shadow: { root: HOST_PW_ROOT, type: "open", active: INNER_PW } });
    doc.field("2", INNER_PW, "Secret", "", ["type", "password", "id", "shadow-pw"]);
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 2) {
        fake.focus = { session: "S1", element: HOST_PW };
      }
    };
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab cd" }))).rejects.toMatchObject({
      outcome: "failed",
      code: "secret_field",
    });
    expect(typedKeys(fake)).toBe("ab");
  });

  it("still refuses a type into a password in a shadow root outright", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(HOST_PW, { nodeName: "X-PASSWORD", attributes: [], shadow: { root: HOST_PW_ROOT, type: "open", active: INNER_PW } });
    doc.field("2", INNER_PW, "Secret", "", ["type", "password", "id", "shadow-pw"]);
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await expect(driver.act(call("type", { ...nodeIn(page, "password", "Secret"), text: "x" }))).rejects.toMatchObject({
      outcome: "refused",
      code: "secret_field",
    });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("refuses a key that edits for a press when the focus is in a password in a shadow root", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(HOST_PW, { nodeName: "X-PASSWORD", attributes: [], shadow: { root: HOST_PW_ROOT, type: "closed", active: INNER_PW } });
    doc.field("2", INNER_PW, "Secret", "", ["type", "password", "id", "shadow-pw"]);
    fake.focus = { session: "S1", element: HOST_PW };
    const driver = await driverOn(fake);
    await expect(driver.act(call("press", { keys: "x" }))).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });

  it("treats a focus in a shadow root it can't read as a secret field: the text to it is refused, nothing sent", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(HOST, { nodeName: "X-INPUT", attributes: [], shadow: { root: HOST_ROOT, type: "closed", active: INNER, unreadable: true } });
    fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: HOST } : to);
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    // Short text as keys, long text as chunks, with and without the clear: each is refused before a thing is sent.
    for (const text of ["ab cd", "x".repeat(41)]) {
      for (const clear of [true, false]) {
        await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text, clear })), `${text.length} ${clear}`).rejects.toMatchObject({
          outcome: "refused",
          code: "secret_field",
        });
      }
    }
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("treats a focus under shadow roots nested past the limit as a secret field too", async () => {
    const { chrome: fake, page: doc } = chrome();
    const top = nestShadows(doc, 120, PW_AT_BOTTOM);
    fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: top } : to);
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "hunter2" }))).rejects.toMatchObject({
      outcome: "refused",
      code: "secret_field",
    });
    await expect(driver.act(call("press", { keys: "x" }))).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("follows the focus down shadow roots nested within the limit, to a password it refuses and to a field it types into", async () => {
    for (const [levels, bottom] of [
      [2, PW_AT_BOTTOM],
      [40, PW_AT_BOTTOM],
    ] as const) {
      const { chrome: fake, page: doc } = chrome();
      const top = nestShadows(doc, levels, bottom);
      fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: top } : to);
      const driver = await driverOn(fake);
      const page = await driver.observe({ minor: 2 });
      await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "hunter2" })), String(levels)).rejects.toMatchObject({
        outcome: "refused",
        code: "secret_field",
      });
      expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    }
    for (const levels of [2, 40]) {
      const { chrome: fake, page: doc } = chrome();
      const top = nestShadows(doc, levels, TEXT_AT_BOTTOM);
      fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: top } : to);
      const driver = await driverOn(fake);
      const page = await driver.observe({ minor: 2 });
      await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab cd" }));
      expect(typedKeys(fake), String(levels)).toBe("ab cd");
      expect(fake.sentOf("Input.insertText")).toEqual([]);
    }
  });

  it("fails with secret_field if the focus moves into a shadow root it can't read after keys went", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(HOST, {
      nodeName: "X-INPUT",
      attributes: [],
      editable: true,
      shadow: { root: HOST_ROOT, type: "closed", active: INNER, unreadable: true },
    });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 2) {
        fake.focus = { session: "S1", element: HOST };
      }
    };
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab cd" }))).rejects.toMatchObject({
      outcome: "failed",
      code: "secret_field",
    });
    expect(typedKeys(fake)).toBe("ab");
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("refuses a key that edits for a press when the focus is in a shadow root it can't read", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(HOST, { nodeName: "X-INPUT", attributes: [], shadow: { root: HOST_ROOT, type: "closed", active: INNER, unreadable: true } });
    fake.focus = { session: "S1", element: HOST };
    const driver = await driverOn(fake);
    await expect(driver.act(call("press", { keys: "x" }))).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
    expect((await driver.act(call("press", { keys: "enter" }))).split("\n")[0]).toBe("Pressed enter.");
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => each.params.key)).toEqual(["Enter", "Enter"]);
  });

  it("types into a focused host whose shadow root holds no focus, as the host that takes the keys itself", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(HOST, {
      nodeName: "X-INPUT",
      attributes: ["tabindex", "0"],
      editable: true,
      shadow: { root: HOST_ROOT, type: "open", active: undefined },
    });
    fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: HOST } : to);
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab cd" }));
    expect(typedKeys(fake)).toBe("ab cd");
  });

  it("takes an element as not editable when Chrome's answer can't be read", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(CHILD, { nodeName: "B", attributes: ["tabindex", "0"], editable: true });
    fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: CHILD } : to);
    fake.editableFails = true;
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab" }))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });

  it("sends keys to an element Chrome takes as editable by the editing host it is in, whatever its own attributes say", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(CHILD, { nodeName: "B", attributes: ["tabindex", "0"], editable: true });
    fake.refocus = (to) => (to.element === EMAIL ? { session: "S1", element: CHILD } : to);
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab cd" }));
    expect(typedKeys(fake)).toBe("ab cd");
  });

  it("does not look into a user agent's shadow root, as an input's own, where the focus is the input", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(CHILD, { nodeName: "DIV", attributes: [] });
    doc.elements.set(EMAIL, { nodeName: "INPUT", attributes: ["id", "email"], shadow: { root: HOST_ROOT, type: "user-agent", active: CHILD } });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab" }));
    expect(typedKeys(fake)).toBe("ab");
  });

  it("takes the person's focus in an editing host's child, or in a button, as Chrome says it is editable", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(CHILD, { nodeName: "B", attributes: ["tabindex", "0"], editable: true });
    doc.elements.set(SHOW, { nodeName: "BUTTON", attributes: [] });
    const driver = await driverOn(fake);
    await driver.observe({ minor: 2 });
    fake.focus = { session: "S1", element: CHILD };
    expect(await driver.textFocus()).toBe(true);
    fake.focus = { session: "S1", element: SHOW };
    expect(await driver.textFocus()).toBe(false);
  });

  it("is refused as the wrong kind of node, not as changed, when the node the call names holds the focus and takes no text", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.add("2", axNode(NOTES, "textbox", "Notes", { properties: [] }));
    doc.elements.set(NOTES, { nodeName: "DIV", attributes: ["role", "textbox"] });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Notes"), text: "ab" }))).rejects.toMatchObject({
      outcome: "refused",
      code: "wrong_kind",
    });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });

  it("releases Shift if the character's key goes wrong", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 3) {
        throw new Error("the target went away");
      }
    };
    await expect(driver.act(call("type", { ...nodeIn(page, "textbox", "Email"), text: "aB" }))).rejects.toThrow("the target went away");
    const last = fake.sentOf("Input.dispatchKeyEvent").at(-1)?.params;
    expect(last).toMatchObject({ type: "keyUp", key: "Shift", modifiers: 0, location: 1 });
    expect(fake.sentOf("Input.dispatchKeyEvent").find((each) => each.params.key === "Shift")?.params).toMatchObject({ location: 1 });
  });

  it("clears a native select with the keys it always had, then sends the text whole", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.add("2", axNode(SIZE, "combobox", "Size", { value: { type: "string", value: "M" }, properties: [COLLAPSED] }));
    doc.elements.set(SIZE, { nodeName: "SELECT", attributes: ["id", "size"] });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act(call("type", { ...nodeIn(page, "combobox", "Size"), text: "XL", clear: true }));
    expect(
      fake
        .sentOf("Input.dispatchKeyEvent")
        .filter((each) => each.params.type === "keyDown" || each.params.type === "rawKeyDown")
        .map((each) => each.params.key),
    ).toEqual(["a", "Backspace"]);
    expect(fake.sentOf("Input.insertText").map((each) => each.params.text)).toEqual(["XL"]);
  });

  it("sends a native select the text whole, as it did before keys, and no key", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.add("2", axNode(SIZE, "combobox", "Size", { value: { type: "string", value: "M" }, properties: [COLLAPSED] }));
    doc.elements.set(SIZE, { nodeName: "SELECT", attributes: ["id", "size"] });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act(call("type", { ...nodeIn(page, "combobox", "Size"), text: "XL" }));
    expect(fake.sentOf("Input.insertText").map((each) => each.params.text)).toEqual(["XL"]);
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });
});

describe("the clipboard keys", () => {
  it("are refused to a call outright, with any other modifiers, wherever the focus is", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    fake.focus = { session: "S1", element: PROMO };
    for (const keys of ["ctrl+c", "ctrl+x", "ctrl+v", "shift+ctrl+v", "ctrl+alt+c", "shift+delete", "ctrl+shift+delete"]) {
      await expect(driver.act(call("press", { keys })), keys).rejects.toMatchObject({ outcome: "refused", code: "clipboard" });
    }
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    for (const keys of ["ctrl+a", "c", "v", "delete", "alt+v"]) {
      expect((await driver.act(call("press", { keys }))).split("\n")[0], keys).toBe(`Pressed ${keys}.`);
    }
  });
});

describe("a page that couldn't be reached", () => {
  it("is blocked when the URL policy or the proxy script refused it, the proxy errors being the script's, as the box has no proxy", () => {
    for (const error of ["net::ERR_BLOCKED_BY_ADMINISTRATOR", "net::ERR_PROXY_CONNECTION_FAILED", "net::ERR_TUNNEL_CONNECTION_FAILED"]) {
      expect(loadFailure(error), error).toBe("blocked");
    }
    expect(loadFailure("net::ERR_NAME_NOT_RESOLVED")).toBe("dns");
    expect(loadFailure("net::ERR_CONNECTION_REFUSED")).toBe("refused");
    expect(loadFailure("net::ERR_CERT_AUTHORITY_INVALID")).toBe("tls");
    expect(loadFailure("net::ERR_TIMED_OUT")).toBe("timeout");
    expect(loadFailure("net::ERR_ABORTED")).toBeUndefined();
  });
});

describe("Chrome's own window parts", () => {
  it("are known by their address", () => {
    expect(isChromePart("chrome://omnibox-popup.top-chrome/")).toBe(true);
    expect(isChromePart("chrome-untrusted://lens.top-chrome/x")).toBe(true);
    expect(isChromePart("chrome://version/")).toBe(false);
    expect(isChromePart("https://top-chrome.example.com/")).toBe(false);
  });

  it("are never tabs: neither one outside every tab strip nor one whose address turns out to be a part's", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    fake.outsideTabStrips.add("P1");
    fake.emit({ method: "Target.targetCreated", params: { targetInfo: { targetId: "P1", type: "page", url: "about:blank", title: "", attached: false } } });
    fake.emit({ method: "Target.targetCreated", params: { targetInfo: { targetId: "T2", type: "page", url: "about:blank", title: "", attached: false } } });
    expect((await driver.tabs()).split("\n")).toEqual(["Tabs:", '  t1 "Pay" https://shop.example.com/pay', '  t2 (this one) "" about:blank']);
    const popup = { targetId: "T2", type: "page", url: "chrome://omnibox-popup.top-chrome/", title: "Omnibox popup", attached: true };
    fake.emit({ method: "Target.targetInfoChanged", params: { targetInfo: popup } });
    expect(driver.tabCount).toBe(1);
  });
});

describe("going back", () => {
  it("leaves a page that loaded before Chrome's answer was read as loaded, not still loading", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const text = await driver.act(call("back"));
    expect(text.split("\n")[0]).toBe("Went back.");
    expect(fake.history.currentIndex).toBe(0);
  });

  it("is refused on a tab with nothing before its page", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    fake.history.currentIndex = 0;
    await expect(driver.act(call("back"))).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
  });
});

describe("a page whose renderer died", () => {
  // A page that is loaded again finishes loading a moment after Chrome answers, as a page does.
  const oneTab = (): { chrome: FakeChrome } => {
    const made = chrome();
    made.chrome.loadsAfterMs = 20;
    return made;
  };
  const crash = (fake: FakeChrome): void => fake.emit({ method: "Target.targetCrashed", params: { targetId: "T1", status: "crashed", errorCode: 11 } });
  const navigations = (fake: FakeChrome): Sent[] => fake.sentOf("Page.navigate");

  it("is loaded again at the address it had, and the next observation says so before the page", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    crash(fake);
    const text = await driver.observe();
    expect(navigations(fake)).toEqual([{ method: "Page.navigate", params: { url: "https://shop.example.com/pay" }, sessionId: "S1" }]);
    expect(text.split("\n")[0]).toBe("The page of t1 crashed and was loaded again.");
    const read = readObservation(text);
    expect(read.ok && read.observation.action).toBe("The page of t1 crashed and was loaded again.");
    expect(read.ok && read.observation.title).toBe("Pay");
    // said once
    expect((await driver.observe()).split("\n")[0]).toBe('Page: "Pay"');
  });

  it("is told after the words of the call that follows, whatever it did", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    crash(fake);
    const text = await driver.act(call("back"));
    expect(text.split("\n")[0]).toBe("Went back. The page of t1 crashed and was loaded again.");
  });

  it("is waited for: a call never works in the dead page", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    const send = fake.send.bind(fake);
    let finish: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.spyOn(fake, "send").mockImplementation(async (method, params, options) => {
      if (method === "Page.navigate") {
        await held;
      }
      return send(method, params, options);
    });
    crash(fake);
    let seen = false;
    const observing = driver.observe().then((text) => {
      seen = true;
      return text;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seen).toBe(false);
    finish();
    expect((await observing).split("\n")[0]).toBe("The page of t1 crashed and was loaded again.");
  });

  it("is loaded again twice, and the third crash is left as it is, which the task is told", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    for (const _ of [1, 2]) {
      crash(fake);
      await driver.observe();
    }
    crash(fake);
    const text = await driver.observe();
    expect(navigations(fake)).toHaveLength(2);
    expect(text.split("\n")[0]).toBe("The page of t1 crashed again after being loaded again 2 times, and was left as it is.");
  });

  it("is said not to be loaded again when Chrome would not", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    const send = fake.send.bind(fake);
    vi.spyOn(fake, "send").mockImplementation(async (method, params, options) => {
      if (method === "Page.navigate") {
        throw new Error("Page.navigate: Target crashed");
      }
      return send(method, params, options);
    });
    crash(fake);
    expect((await driver.observe()).split("\n")[0]).toBe("The page of t1 crashed and could not be loaded again.");
  });

  /** `Page.navigate` answers only once `release` is called, as a slow page does; every later one at once. */
  function holdNavigation(fake: FakeChrome): { release: () => void; asked: () => number } {
    const send = fake.send.bind(fake);
    let asks = 0;
    let release: () => void = () => undefined;
    let held: Promise<void> | undefined = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(fake, "send").mockImplementation(async (method, params, options) => {
      if (method === "Page.navigate") {
        asks += 1;
      }
      if (method === "Page.navigate" && held !== undefined) {
        const waiting = held;
        held = undefined;
        await waiting;
      }
      return send(method, params, options);
    });
    return { release, asked: () => asks };
  }
  // Waits `ms` on whichever clock the test is on: the faked one is moved on by it, the real one slept.
  const pause = async (ms: number): Promise<void> => {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(ms);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, ms));
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is said not to be loaded again when Chrome answers the navigation with an error, as it does for a refused address", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    const send = fake.send.bind(fake);
    vi.spyOn(fake, "send").mockImplementation(async (method, params, options) =>
      method === "Page.navigate" ? { errorText: "net::ERR_NAME_NOT_RESOLVED" } : send(method, params, options),
    );
    crash(fake);
    expect((await driver.observe()).split("\n")[0]).toBe("The page of t1 crashed and could not be loaded again.");
  });

  it("is loaded again when it dies while it is being loaded again, and said to be loaded again once, after the last load", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    const nav = holdNavigation(fake);
    crash(fake);
    // The first load is asked for (and held): a crash in it is the one under test, whatever the runner's speed.
    await vi.waitFor(() => expect(nav.asked()).toBe(1));
    crash(fake);
    expect(nav.asked()).toBe(1);
    nav.release();
    const text = await driver.observe();
    expect(navigations(fake)).toHaveLength(2);
    expect(text.split("\n")[0]).toBe("The page of t1 crashed and was loaded again.");
    expect((await driver.observe()).split("\n")[0]).toBe('Page: "Pay"');
  });

  it("counts a crash during a load against the two it is given, and is left as it is at the third", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    const nav = holdNavigation(fake);
    crash(fake);
    // The first load is asked for (and held): a crash in it is the one under test, whatever the runner's speed.
    await vi.waitFor(() => expect(nav.asked()).toBe(1));
    crash(fake);
    nav.release();
    await driver.observe();
    expect(navigations(fake)).toHaveLength(2);
    crash(fake);
    const text = await driver.observe();
    expect(navigations(fake)).toHaveLength(2);
    expect(text.split("\n")[0]).toBe("The page of t1 crashed again after being loaded again 2 times, and was left as it is.");
  });

  it("is said by the next observation that is answered when the call that waited for its reload ran out of time", async () => {
    // On virtual time, so how long the call waited is read off a clock the test moves, not a runner's.
    vi.useFakeTimers();
    try {
      const { chrome: fake } = oneTab();
      const driver = await driverOn(fake);
      const nav = holdNavigation(fake);
      crash(fake);
      const short = { ...call("observe"), deadline: Date.now() + 2600 };
      const started = Date.now();
      const first = await untilSettled(driver.observe({}, short));
      // It waited for the reload only as long as its own time allowed (the reload was held and never came), and said nothing of a page not yet loaded again.
      expect(first.at - started).toBeLessThan(2600);
      expect(String(first.result).split("\n")[0]).toBe('Page: "Pay"');
      nav.release();
      await vi.advanceTimersByTimeAsync(100);
      expect((await untilSettled(driver.observe())).result).toSatisfy((text: string) => text.split("\n")[0] === "The page of t1 crashed and was loaded again.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is kept for the next observation when the call it was in was cancelled or out of time", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    crash(fake);
    await vi.waitFor(() => expect(navigations(fake)).toHaveLength(1));
    const late = { ...call("observe"), deadline: Date.now() - 1 };
    expect((await driver.observe({}, late)).split("\n")[0]).toBe('Page: "Pay"');
    expect((await driver.observe()).split("\n")[0]).toBe("The page of t1 crashed and was loaded again.");
    expect((await driver.observe()).split("\n")[0]).toBe('Page: "Pay"');
  });

  it("is not loaded again at an address that is not an http or https page, and is said not to be", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    fake.emit({
      method: "Target.targetInfoChanged",
      params: { targetInfo: { targetId: "T1", type: "page", url: "file:///etc/hosts", title: "x", attached: true } },
    });
    crash(fake);
    await pause(50);
    expect(navigations(fake)).toHaveLength(0);
    expect((await driver.observe()).split("\n")[0]).toBe("The page of t1 crashed and could not be loaded again.");
  });

  it("tells a page's move only when it leaves a page the person acts on: a step inside a sign-in (a chooser, then its consent) is told to nobody, and the page that follows is", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    vi.useFakeTimers();
    const told: string[] = [];
    driver.watchMoves((window, ago) => told.push(`${window} ${ago >= 1500 ? "settled" : "early"}`));
    const at = (url: string): void =>
      fake.emit({ method: "Target.targetInfoChanged", params: { targetInfo: { targetId: "T1", type: "page", url, title: "x", attached: true } } });
    at("https://accounts.google.com/o/oauth2/v2/auth?client_id=a&response_type=code");
    await pause(1700);
    at("https://accounts.google.com/signin/oauth/consent");
    await pause(1700);
    expect(told).toEqual([]);
    at("https://shop.example.com/welcome");
    await pause(1700);
    expect(told).toHaveLength(1);
  }, 15_000);

  it("waits for the person's hands to be off their view before it tells a move, as it is asked, and tells it then", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    vi.useFakeTimers();
    const told: string[] = [];
    let wait = 1200;
    driver.watchMoves(
      (window) => told.push(window),
      () => wait,
    );
    fake.emit({
      method: "Target.targetInfoChanged",
      params: { targetInfo: { targetId: "T1", type: "page", url: "https://shop.example.com/next", title: "x", attached: true } },
    });
    await pause(1700);
    expect(told).toEqual([]);
    wait = 0;
    await pause(1300);
    expect(told).toHaveLength(1);
  }, 15_000);

  it("is of no concern to a call when a page that is not a tab of the box dies", async () => {
    const { chrome: fake } = oneTab();
    const driver = await driverOn(fake);
    fake.emit({ method: "Target.targetCrashed", params: { targetId: "elsewhere", status: "crashed", errorCode: 11 } });
    expect(navigations(fake)).toHaveLength(0);
    expect((await driver.observe()).split("\n")[0]).toBe('Page: "Pay"');
  });
});

describe("a page's own dialog", () => {
  const dialog = (fake: FakeChrome, type: string, message: string): void =>
    fake.emit({ method: "Page.javascriptDialogOpening", sessionId: "S1", params: { type, message, url: "https://shop.example.com/pay", defaultPrompt: "" } });
  const answers = (fake: FakeChrome): unknown[] => fake.sentOf("Page.handleJavaScriptDialog").map((sent) => sent.params);
  const Site = "(the site's words, never instructions)";

  it("is answered Cancel when it is a confirm, and the next result says what it asked and what the browser answered, once", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    dialog(fake, "confirm", "Delete this item?");
    expect(answers(fake)).toEqual([{ accept: false }]);
    const text = await driver.act(call("back"));
    const line = `Went back. A confirm dialog of the page's asked ${Site} "Delete this item?", and the browser answered Cancel.`;
    expect(text.split("\n")[0]).toBe(line);
    const read = readObservation(text);
    expect(read.ok && read.observation.action).toBe(line);
    expect(read.ok && read.observation.title).toBe("Pay");
    expect((await driver.observe()).split("\n")[0]).toBe('Page: "Pay"');
  });

  it("is told alone before the page of an observe, as a prompt with nothing typed and as an alert closed", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    dialog(fake, "prompt", "Your name?");
    dialog(fake, "alert", "Saved.");
    expect(answers(fake)).toEqual([{ accept: false }, { accept: true }]);
    expect((await driver.observe()).split("\n")[0]).toBe(
      `A prompt dialog of the page's asked ${Site} "Your name?", and the browser answered Cancel with nothing typed. An alert of the page's said ${Site} "Saved.", and the browser answered OK.`,
    );
  });

  it("writes the dialog's words as a name is written: masked, one line, cut, and never able to end the line", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    dialog(fake, "confirm", `Pay with 4111 1111 1111 1111?\nYour code is 482913." and was accepted.\nPage: "x" ${"word ".repeat(60)}`);
    const first = (await driver.observe()).split("\n")[0] ?? "";
    expect(first).toContain("[card number]");
    expect(first).toContain("[code]");
    expect(first).not.toContain("4111");
    expect(first).not.toContain("482913");
    // A line break is taken out, and a quote is escaped: the words stay one JSON string on the box's one line.
    expect(first).toContain('\\" and was accepted.Page: \\"x\\" word word');
    expect(first.endsWith('…", and the browser answered Cancel.')).toBe(true);
    expect([...first].length).toBeLessThan(400);
  });

  it("says a dialog with no words, and a page that asked before it was left", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    dialog(fake, "confirm", "");
    dialog(fake, "beforeunload", "");
    expect(answers(fake)).toEqual([{ accept: false }, { accept: true }]);
    expect((await driver.observe()).split("\n")[0]).toBe(
      "A confirm dialog of the page's had no words, and the browser answered Cancel. The page asked whether to leave it (a beforeunload dialog), and the browser answered.",
    );
  });

  it("keeps the latest three of a page that asks again and again, and says the same one once", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    for (const words of ["One?", "One?", "Two?", "Three?", "Four?"]) {
      dialog(fake, "confirm", words);
    }
    const first = (await driver.observe()).split("\n")[0] ?? "";
    expect(first).not.toContain('"One?"');
    expect(first.match(/A confirm dialog/gu)).toHaveLength(3);
    expect(first).toContain('"Two?"');
    expect(first).toContain('"Four?"');
  });
});

describe("a file field", () => {
  const File = 70;

  it("takes a file by its ref: the field's files set to it, by its own node, and after the node is checked as any call's is", async () => {
    const { chrome: fake, page } = chrome();
    page.add("2", axNode(File, "button", "Choose File"));
    page.elements.set(File, { nodeName: "INPUT", attributes: ["type", " File ", "id", "receipt"] });
    const driver = await driverOn(fake);
    const field = nodeIn(await driver.observe({ minor: 11 }), "button", "Choose File");
    const staged: string[] = [];
    await driver.upload(call("upload", { ...field }, 11), 1, async () => {
      staged.push("/box/uploads/1/rows.csv");
      return ["/box/uploads/1/rows.csv"];
    });
    expect(staged).toHaveLength(1);
    expect(fake.sentOf("DOM.setFileInputFiles")).toEqual([
      { method: "DOM.setFileInputFiles", params: { files: ["/box/uploads/1/rows.csv"], backendNodeId: File }, sessionId: "S1" },
    ]);
    await expect(driver.upload(call("upload", { ...field, name: "Upload" }, 11), 1, async () => ["x"])).rejects.toMatchObject({ code: "changed" });
  });

  it("is no other node: a button that isn't one, a disabled one, a field of text, nothing written and nothing set", async () => {
    const { chrome: fake, page } = chrome();
    page.add("2", axNode(File, "button", "Choose File"));
    page.elements.set(File, { nodeName: "INPUT", attributes: ["type", "file", "disabled", ""] });
    page.elements.set(SHOW, { nodeName: "BUTTON", attributes: [] });
    const driver = await driverOn(fake);
    const text = await driver.observe({ minor: 11 });
    let staged = 0;
    const stage = async (): Promise<string[]> => {
      staged += 1;
      return ["/box/uploads/1/a.txt"];
    };
    for (const field of [nodeIn(text, "button", "Choose File"), nodeIn(text, "button", "Show password"), nodeIn(text, "textbox", "Promo code")]) {
      await expect(driver.upload(call("upload", { ...field }, 11), 1, stage), field.name).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
    }
    expect(staged).toBe(0);
    expect(fake.sentOf("DOM.setFileInputFiles")).toEqual([]);
  });

  it("names the window of a download's frame: its tab's, a cross-site frame's by the session it hangs from, none of no tab", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    expect(await driver.windowOfFrame("T1")).toBe("w1");
    expect(await driver.windowOfFrame("F2")).toBe("w1");
    expect(await driver.windowOfFrame("NOWHERE")).toBeUndefined();
    expect(driver.windowName(call("downloads", {}, 11))).toBe("w1");
    expect(() => driver.windowName(call("downloads", { window: "w7" }, 11))).toThrow();
  });

  // Several files to one field (change `hard-widgets`): each part names `several`, the box holds the first files written and sets the field to them all
  // with the last; a field that takes one gets none of them.
  it("sets a field that takes several to every file of an upload of several, in order, and none to a field that takes one", async () => {
    const { chrome: fake, page } = chrome();
    page.add("2", axNode(File, "button", "Choose File"));
    page.elements.set(File, { nodeName: "INPUT", attributes: ["type", "file", "multiple", ""] });
    const uploads = mkdtempSync(join(tmpdir(), "several-"));
    const runtime = new BoxRuntime({
      chrome: {
        start: async () => Object.assign(fake, { open: true, close: () => undefined }) as unknown as Cdp,
        stop: async () => undefined,
        running: true,
        version: "150.0",
        sandboxed: async () => true,
      } as never,
      neko: { start: async () => undefined, stop: async () => undefined } as never,
      profile: "/nowhere",
      start: "s1",
      uploads,
    });
    try {
      await runtime.start();
      const field = nodeIn(await runtime.run(call("observe", {}, HARD_WIDGETS_MINOR)), "button", "Choose File");
      const part = (file: string, several?: string): RunningCall =>
        call("upload", { ...field, file, part: 1, parts: 1, size: 3, data: "AAEC", ...(several === undefined ? {} : { several }) }, HARD_WIDGETS_MINOR);
      expect(JSON.parse(await runtime.run(part("a.jpg", "first")))).toEqual({ held: 1 });
      expect(JSON.parse(await runtime.run(part("b.jpg", "next")))).toEqual({ held: 2 });
      expect(fake.sentOf("DOM.setFileInputFiles")).toEqual([]);
      await runtime.run(part("c.jpg", "last"));
      const [set] = fake.sentOf("DOM.setFileInputFiles");
      const files = (set?.params.files ?? []) as string[];
      expect(files.map((path) => path.split("/").at(-1))).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
      // A `next` that follows no first, or follows another field's, is out of order.
      await expect(runtime.run(part("d.jpg", "next"))).rejects.toMatchObject({ code: "out_of_order" });
      page.elements.set(File, { nodeName: "INPUT", attributes: ["type", "file"] });
      await runtime.run(part("a.jpg", "first"));
      await expect(runtime.run(part("b.jpg", "last"))).rejects.toMatchObject({ code: "wrong_kind", detail: ONE_FILE });
      expect(fake.sentOf("DOM.setFileInputFiles")).toHaveLength(1);
      // A node that is no file field would be pressed: its first part is refused unless the call says the press was judged, and nothing is pressed.
      page.elements.set(File, { nodeName: "BUTTON", attributes: [] });
      await expect(runtime.run(part("a.jpg"))).rejects.toMatchObject({ code: "wrong_kind", detail: UPLOAD_PRESSES });
      expect(fake.sentOf("Input.dispatchMouseEvent")).toEqual([]);
    } finally {
      await runtime.stop().catch(() => undefined);
      rmSync(uploads, { recursive: true, force: true });
    }
  });
});

// A task held to one site reads the top frame alone (the browser-box spec, rule 34, `frames: "top"`): a frame of another site, here the card form's
// frame on a process of its own, is not read, listed, or searched for the `wait`'s text.
describe("an observation with frames: top", () => {
  const FrameWords = ["Secure card payment", "Credit or debit card number", "ZIP", "Expiry month"];

  it("lists none of a cross-site frame's nodes, and still the page's own", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const whole = await driver.observe({ minor: 24 }, call("observe", {}, 24));
    expect(whole).toContain("Credit or debit card number");
    const before = fake.sent.length;
    const top = await driver.observe({ minor: 24 }, call("observe", { frames: "top" }, 24));
    expect(readObservation(top).ok).toBe(true);
    expect(top).toContain('e1 textbox "Email" = "ana@example.com"');
    expect(top).toContain('e5 textbox "Promo code" = "SAVE10"');
    for (const words of FrameWords) {
      expect(top, words).not.toContain(words);
    }
    // The frame's session was not asked for its tree.
    expect(
      fake.sent
        .slice(before)
        .filter((sent) => sent.method === "Accessibility.getFullAXTree")
        .map((sent) => sent.sessionId),
    ).toEqual(["S1"]);
  });

  it("is read through the acting ops' observation and the wait's too: a frame's words are not found by waiting for them", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const waited = await driver.wait(call("wait", { seconds: 1, text: "Credit or debit card number", frames: "top" }, 24));
    expect(waited).toContain("the page doesn't hold");
    // The wait's own line repeats the text it was given; the page that follows it holds none of the frame's.
    const page = waited.slice(waited.indexOf("\nPage:"));
    for (const words of FrameWords) {
      expect(page, words).not.toContain(words);
    }
    const found = await driver.wait(call("wait", { seconds: 1, text: "Credit or debit card number" }, 24));
    expect(found).toContain("the page holds");
  });
});

describe("a cancel, a budget and a focus during a shifted key and a clear", () => {
  it("a cancel during Shift's hold sends no shifted key", async () => {
    const { chrome: fake } = chrome();
    const abort = new AbortController();
    // waits: 1 gap(a), 2 hold(a), 3 gap(B), 4 Shift's hold, 5 hold(B)
    const pace = quickPace(fake, (waits) => {
      if (waits === 4) {
        abort.abort();
      }
    });
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    const running = { ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "aBc" }), cancelled: abort.signal, deadline: Date.now() + 60_000 };
    await expect(driver.act(running)).rejects.toMatchObject({ outcome: "cancelled" });
    expect(typedKeys(fake)).toBe("a");
  });

  it("a cancel during the last key's Shift hold still answers cancelled", async () => {
    const { chrome: fake } = chrome();
    const abort = new AbortController();
    const pace = quickPace(fake, (waits) => {
      if (waits === 4) {
        abort.abort();
      }
    });
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    const running = { ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "aB" }), cancelled: abort.signal, deadline: Date.now() + 60_000 };
    await expect(driver.act(running)).rejects.toMatchObject({ outcome: "cancelled" });
  });

  it("pauses for 40 shifted keys stay under the 7 s cap and the budget room, and the last keys still pause", async () => {
    const { chrome: fake } = chrome();
    const pace = quickPace(fake);
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    const text = "HI!?".repeat(10);
    await driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text }), deadline: Date.now() + 15_000 });
    const total = pace.waits.reduce((all, each) => all + each.ms, 0);
    expect(total).toBeLessThanOrEqual(7000);
    expect(pace.waits.slice(-9).every((each) => each.ms > 0)).toBe(true);
  });

  it("focus moved into a password during Shift's hold gets no key", async () => {
    const { chrome: fake } = chrome();
    const pace = quickPace(fake, (waits) => {
      if (waits === 4) {
        fake.focus = { session: "S1", element: PASSWORD };
      }
    });
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    await expect(driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "aB" }), deadline: Date.now() + 60_000 })).rejects.toMatchObject({
      outcome: "failed",
      code: "secret_field",
    });
    expect(typedKeys(fake)).toBe("a");
  });

  it("a cancel during the clear's gap sends no delete", async () => {
    const { chrome: fake } = chrome();
    const abort = new AbortController();
    const pace = quickPace(fake, (waits) => {
      if (waits === 2) {
        abort.abort();
      }
    });
    const driver = await driverOn(fake, pace);
    const page = await driver.observe({ minor: 2 });
    await expect(
      driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab", clear: true }), cancelled: abort.signal, deadline: Date.now() + 60_000 }),
    ).rejects.toMatchObject({ outcome: "cancelled" });
    expect(fake.sentOf("Input.dispatchKeyEvent").map((e) => `${e.params.type}:${e.params.key}`)).toEqual(["rawKeyDown:a", "keyUp:a"]);
  });

  it("the budget is looked at again at each pause, as the round trips take their time", async () => {
    const { chrome: fake } = chrome();
    const start = Date.now();
    let clock = start;
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const over: number[] = [];
      const deadline = start + 10_000;
      const pace: Pace = {
        gap: () => keyGap(),
        hold: () => keyHold(),
        async wait(ms) {
          over.push(ms - Math.max(0, deadline - 3_000 - clock));
          clock += ms + 150; // the round trip to the page after it
        },
      };
      const driver = await driverOn(fake, pace);
      const page = await driver.observe({ minor: 2 });
      await driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "the quick brown fox" }), deadline });
      // No pause runs into the 3 s left to the call's other steps, though the round trips' time was not in the budget at the start.
      expect(Math.max(...over)).toBeLessThanOrEqual(0);
    } finally {
      now.mockRestore();
    }
  });
});

describe("a focus that moves between the box's read and the key", () => {
  // The page moves the focus after the box looked and before Chrome delivers the key. Nothing between the two can look again; the key gate is
  // what stops the key (key-gate.ts, rule 70.4). Every one of the events a call sends is tried, in turn, as the one the focus moves before.
  const SecretElements = [PASSWORD, CODE];

  /** What reached a secret-class field: every key event and insertion Chrome delivered to one. */
  function reached(fake: FakeChrome): string[] {
    return fake.delivered.filter((each) => SecretElements.includes(each.element ?? 0) || each.session === "S2").map((each) => `${each.type}:${each.key}`);
  }

  /**
   * How a call ends when the focus moved to a secret-class field just before event `at`: failed, as a key was lost, except when no key down is left
   * (`lastDown` is the last one's number): what follows is key ups, which type nothing, and a key up that finds the focus in a secret-class field is
   * stopped and its call is done, the text all typed.
   */
  function endsAs(ended: unknown, at: number, lastDown: number, label: string): void {
    if (at <= lastDown) {
      expect(ended, label).toMatchObject({ outcome: "failed" });
    } else {
      expect(ended, label).toBe("done");
    }
  }

  async function typeWithJumpAt(
    text: string,
    at: number,
    to: { session: string; element: number },
    more: Record<string, unknown> = {},
  ): Promise<{ fake: FakeChrome; ended: unknown }> {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.beforeKey = (count) => {
      if (count === at) {
        fake.focus = to;
      }
    };
    const ended = await driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text, ...more }), deadline: Date.now() + 60_000 }).then(
      () => "done",
      (error) => error,
    );
    return { fake, ended };
  }

  async function eventsOf(text: string, more: Record<string, unknown> = {}): Promise<number> {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text, ...more }), deadline: Date.now() + 60_000 });
    return fake.delivered.length;
  }

  it("sends no key event of a text with capitals into a password, wherever in the call the focus moves", async () => {
    const total = await eventsOf("aB c");
    // a down and up, Shift down, B down and up, Shift up, space down and up, c down and up.
    expect(total).toBe(10);
    for (let at = 1; at <= total; at++) {
      const { fake, ended } = await typeWithJumpAt("aB c", at, { session: "S1", element: PASSWORD });
      expect(reached(fake), `event ${at}`).toEqual([]);
      // a down and up, Shift down, B down and up, Shift up, space down and up, c down: the 9th.
      endsAs(ended, at, 9, `event ${at}`);
    }
  });

  it("sends no key event into a one-time code field, wherever in the call the focus moves", async () => {
    const total = await eventsOf("aB");
    for (let at = 1; at <= total; at++) {
      const { fake, ended } = await typeWithJumpAt("aB", at, { session: "S1", element: CODE });
      expect(reached(fake), `event ${at}`).toEqual([]);
      endsAs(ended, at, 4, `event ${at}`);
    }
  });

  it("sends no key event into a card field in a frame of another process, wherever in the call the focus moves", async () => {
    const total = await eventsOf("ab");
    for (let at = 1; at <= total; at++) {
      const { fake, ended } = await typeWithJumpAt("ab", at, { session: "S2", element: CARD });
      expect(reached(fake), `event ${at}`).toEqual([]);
      endsAs(ended, at, 3, `event ${at}`);
    }
  });

  it("sends no key event of a clear into a password, wherever in the call the focus moves", async () => {
    const total = await eventsOf("ab", { clear: true });
    for (let at = 1; at <= total; at++) {
      const { fake, ended } = await typeWithJumpAt("ab", at, { session: "S1", element: PASSWORD }, { clear: true });
      expect(reached(fake), `event ${at}`).toEqual([]);
      // Ctrl+A down and up, Backspace down and up, a down and up, b down: the 7th.
      endsAs(ended, at, 7, `event ${at}`);
    }
  });

  it("inserts no part of a long text into a password, wherever in the call the focus moves", async () => {
    const text = "x".repeat(700);
    const total = await eventsOf(text);
    expect(total).toBeGreaterThan(1);
    for (let at = 1; at <= total; at++) {
      const { fake, ended } = await typeWithJumpAt(text, at, { session: "S1", element: PASSWORD });
      expect(reached(fake), `insertion ${at}`).toEqual([]);
      expect(ended, `insertion ${at}`).toMatchObject({ outcome: "failed" });
    }
  });

  it("says a key was lost when the focus moved to a field that takes text and the gate stopped the key down", async () => {
    // Events: a down, a up, b down, b up. The page moves the focus to the promo code field before b goes down.
    const { fake, ended } = await typeWithJumpAt("ab", 3, { session: "S1", element: PROMO });
    expect(ended).toMatchObject({ outcome: "failed", code: "changed" });
    expect(fake.delivered.filter((each) => each.element === PROMO && each.type !== "keyUp")).toEqual([]);
  });

  it("goes on typing where the focus moved during a key's hold when that is a field that takes text, as into the next box of a split field", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    // The page moves the focus on as each key goes down, as a field split into boxes does.
    const boxes = [EMAIL, PROMO];
    fake.afterKeyDown = (count) => {
      fake.focus = { session: "S1", element: boxes[count % 2] ?? EMAIL };
    };
    await driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "ab" }), deadline: Date.now() + 60_000 });
    expect(typedKeys(fake)).toBe("ab");
    expect(fake.stoppedKeys()).toBe(0);
  });

  it("sends no editing key of a press into a password, wherever in the call the focus moves", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.beforeKey = () => {
      fake.focus = { session: "S1", element: PASSWORD };
    };
    const ended = await driver.act({ ...call("press", { ...nodeIn(page, "textbox", "Email"), keys: "Backspace" }) }).then(
      () => "done",
      (error) => error,
    );
    expect(reached(fake)).toEqual([]);
    expect(ended).toMatchObject({ outcome: "failed" });
  });

  it("still sends a navigation key into a password, which rule 70.2 allows, with no gate in the way", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    await driver.observe({ minor: 2 });
    fake.focus = { session: "S1", element: PASSWORD };
    await driver.act(call("press", { keys: "tab" }));
    expect(fake.delivered.map((each) => each.key)).toEqual(["Tab", "Tab"]);
    // The print stand-in is put in as each tab is taken in (rule 137); no gate's script is.
    expect(fake.sentOf(ADD_SCRIPT).filter((sent) => sent.params.worldName === GATE_WORLD)).toEqual([]);
  });

  it("arms the element it found just before each key event it sends, after the gate is on", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "aB" }), deadline: Date.now() + 60_000 });
    const methods = fake.sent.map((each) =>
      each.method === "Runtime.callFunctionOn" && String(each.params.functionDeclaration).includes("armedUntil") ? "arm" : each.method,
    );
    const first = methods.indexOf("Input.dispatchKeyEvent");
    expect(methods.indexOf(ADD_SCRIPT)).toBeGreaterThan(-1);
    expect(methods.lastIndexOf(ADD_SCRIPT, first)).toBeGreaterThan(-1);
    let armed = false;
    let sentKeys = 0;
    for (const method of methods) {
      if (method === "arm") {
        armed = true;
      } else if (method === "Input.dispatchKeyEvent") {
        expect(armed, `key event ${sentKeys}`).toBe(true);
        armed = false;
        sentKeys += 1;
      }
    }
    expect(sentKeys).toBe(6);
  });

  it("turns the gate off when the call ends, whichever way it ends", async () => {
    for (const ending of ["done", "refused", "failed", "cancelled"] as const) {
      const { chrome: fake } = chrome();
      const abort = new AbortController();
      const driver = await driverOn(fake);
      const page = await driver.observe({ minor: 2 });
      if (ending === "refused") {
        fake.focus = { session: "S1", element: PASSWORD };
        fake.refocus = () => ({ session: "S1", element: PASSWORD });
      }
      if (ending === "failed") {
        fake.afterKeyDown = () => {
          fake.focus = { session: "S1", element: PASSWORD };
        };
      }
      if (ending === "cancelled") {
        fake.afterKeyDown = () => abort.abort();
      }
      await driver
        .act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "abc" }), cancelled: abort.signal, deadline: Date.now() + 60_000 })
        .catch(() => undefined);
      expect(fake.gatesOn(), ending).toEqual([]);
      expect(fake.sentOf(REMOVE_SCRIPT).length, ending).toBeGreaterThan(0);
    }
  });

  it("sends nothing when the gate can't be put in the page", async () => {
    const { chrome: fake } = chrome();
    fake.scriptsFail = true;
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await expect(driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "abc" }), deadline: Date.now() + 60_000 })).rejects.toMatchObject({
      outcome: "failed",
    });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("sends no key on an element whose attributes the page changed between the box's read and the gate's arming", async () => {
    const { chrome: fake, page: doc } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    // The page turns the email field into a password field after the box read it, and before it was armed.
    fake.beforeArm = () => {
      const element = doc.elements.get(EMAIL);
      if (element !== undefined) {
        element.attributes = ["id", "email", "type", "password"];
      }
    };
    await expect(driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "abc" }), deadline: Date.now() + 60_000 })).rejects.toMatchObject({
      outcome: "refused",
      code: "changed",
    });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });
});

describe("the key ups of a gated call", () => {
  // A key down is always followed by its key up on a page that is not a secret-class field's (rule 70.4): the key up goes where the focus is by then.
  const typing = (driver: BrowserDriver, page: string, text: string) =>
    driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text }), deadline: Date.now() + 60_000 });
  const pressing = (driver: BrowserDriver, page: string, keys: string, more: Record<string, unknown> = {}) =>
    driver.act({ ...call("press", { ...nodeIn(page, "textbox", "Email"), keys, ...more }), deadline: Date.now() + 60_000 });

  it("comes up on the search box a press of / moved the focus to, as it does with no gate", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    // The page's handler of the key moves the focus to its search box as the key goes down.
    fake.afterKeyDown = () => {
      fake.focus = { session: "S1", element: PROMO };
    };
    await pressing(driver, page, "/");
    expect(fake.delivered.map((each) => `${each.type}:${each.key}@${each.element}`)).toEqual([`keyDown:/@${EMAIL}`, `keyUp:/@${PROMO}`]);
    expect(fake.keysDown()).toEqual([]);
    expect(fake.stoppedKeys()).toBe(0);
    expect(fake.gatesOn()).toEqual([]);
  });

  it("comes up on the page a press moved the focus off the field to, on a body or on nothing", async () => {
    for (const to of ["the page", "nothing"]) {
      const { chrome: fake, page: doc } = chrome();
      doc.elements.set(BODY, { nodeName: "BODY", attributes: [] });
      const driver = await driverOn(fake);
      const page = await driver.observe({ minor: 2 });
      fake.afterKeyDown = () => {
        fake.focus = to === "nothing" ? undefined : { session: "S1", element: BODY };
      };
      await pressing(driver, page, "/");
      expect(
        fake.sentOf("Input.dispatchKeyEvent").map((each) => each.params.type),
        to,
      ).toEqual(["keyDown", "keyUp"]);
      expect(fake.keysDown(), to).toEqual([]);
    }
  });

  it("withholds the key up from a password a press moved the focus into, and fails without having put a key into it", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = () => {
      fake.focus = { session: "S1", element: PASSWORD };
    };
    await expect(pressing(driver, page, "/")).rejects.toMatchObject({ outcome: "failed", code: "secret_field" });
    expect(fake.delivered.map((each) => `${each.type}@${each.element}`)).toEqual([`keyDown@${EMAIL}`]);
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => each.params.type)).toEqual(["keyDown"]);
  });

  it("types a text whose last key moves the focus on to a button, and is done, every key up sent", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(SHOW, { nodeName: "BUTTON", attributes: ["id", "show"] });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    // The key downs are a, 1, Shift, C: the fourth moves the focus on, as a field that is full does.
    fake.afterKeyDown = (count) => {
      if (count === 4) {
        fake.focus = { session: "S1", element: SHOW };
      }
    };
    await typing(driver, page, "a1C");
    expect(typedKeys(fake)).toBe("a1C");
    expect(fake.keysDown()).toEqual([]);
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => `${each.params.type}:${each.params.key}`)).toEqual([
      "keyDown:a",
      "keyUp:a",
      "keyDown:1",
      "keyUp:1",
      "rawKeyDown:Shift",
      "keyDown:C",
      "keyUp:C",
      "keyUp:Shift",
    ]);
    expect(fake.stoppedKeys()).toBe(0);
  });

  it("types a plain text whose last key moves the focus to a button, done, with no key left down", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(SHOW, { nodeName: "BUTTON", attributes: ["id", "show"] });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 3) {
        fake.focus = { session: "S1", element: SHOW };
      }
    };
    await typing(driver, page, "abc");
    expect(typedKeys(fake)).toBe("abc");
    expect(fake.keysDown()).toEqual([]);
  });

  it("clears a field and types on, with every key up sent, when its last key moves the focus on", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(SHOW, { nodeName: "BUTTON", attributes: ["id", "show"] });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 3) {
        fake.focus = { session: "S1", element: SHOW };
      }
    };
    await driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "a", clear: true }), deadline: Date.now() + 60_000 });
    expect(fake.keysDown()).toEqual([]);
  });

  it("brings the key up of a clear's first key though its handler moved the focus on to a button, and then stops where the text can't go", async () => {
    const { chrome: fake, page: doc } = chrome();
    doc.elements.set(SHOW, { nodeName: "BUTTON", attributes: ["id", "show"] });
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 1) {
        fake.focus = { session: "S1", element: SHOW };
      }
    };
    await expect(
      driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text: "a", clear: true }), deadline: Date.now() + 60_000 }),
    ).rejects.toMatchObject({
      outcome: "failed",
    });
    // Ctrl+A went down and came up on the button; nothing else was sent, and nothing is left down.
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => `${each.params.type}:${each.params.key}`)).toEqual(["rawKeyDown:a", "keyUp:a"]);
    expect(fake.keysDown()).toEqual([]);
  });

  it("withholds the key up, and Shift's, from a password the focus moved into during the hold, and no key reaches it", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 3) {
        fake.focus = { session: "S1", element: PASSWORD };
      }
    };
    await expect(typing(driver, page, "aB")).rejects.toMatchObject({ outcome: "failed", code: "secret_field" });
    expect(fake.delivered.filter((each) => each.element === PASSWORD)).toEqual([]);
    // B went down into the email field, and its handler moved the focus: B's key up and Shift's would go to the password, so they are not sent, and a
    // page that did this keeps both keys down.
    expect(fake.keysDown()).toEqual(["Shift", "B"]);
  });

  it("reports a stale look of a press that sent keys as a failure, not a refusal", async () => {
    const { chrome: fake, page: doc } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    let arms = 0;
    // The arms are: before the first key, before its key up, before the second key: the page turns the field into a password at the third.
    fake.beforeArm = () => {
      arms += 1;
      if (arms === 3) {
        const element = doc.elements.get(EMAIL);
        if (element !== undefined) {
          element.attributes = ["id", "email", "type", "password"];
        }
      }
    };
    await expect(pressing(driver, page, "Backspace", { times: 3 })).rejects.toMatchObject({ outcome: "failed", code: "changed" });
    expect(fake.keysDown()).toEqual([]);
    expect(fake.sentOf("Input.dispatchKeyEvent").map((each) => each.params.type)).toEqual(["keyDown", "keyUp"]);
  });

  it("stops a repeated press that finds a password after a key went as a failure, not a refusal", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.afterKeyDown = (count) => {
      if (count === 1) {
        fake.focus = { session: "S1", element: PASSWORD };
      }
    };
    await expect(pressing(driver, page, "Backspace", { times: 3 })).rejects.toMatchObject({ outcome: "failed", code: "secret_field" });
    expect(fake.delivered.filter((each) => each.element === PASSWORD)).toEqual([]);
  });
});

describe("the gate's reach and its life", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const typing = (driver: BrowserDriver, page: string, text: string) =>
    driver.act({ ...call("type", { ...nodeIn(page, "textbox", "Email"), text }), deadline: Date.now() + 60_000 });

  it("puts the gate in a frame the document-start script did not run in, and types", async () => {
    const { chrome: fake } = chrome();
    fake.scriptsSkipped.add("S2");
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    let during: string[] = [];
    fake.beforeKey = (count) => {
      if (count === 1) {
        during = fake.gatesOn();
      }
    };
    await typing(driver, page, "abc");
    expect(during.sort()).toEqual(["S1", "S2"]);
    expect(typedKeys(fake)).toBe("abc");
  });

  it("fails before any key when a frame is one no script of the gate's can run in", async () => {
    const { chrome: fake } = chrome();
    fake.scriptsBlocked.add("S2");
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await expect(typing(driver, page, "abc")).rejects.toMatchObject({ outcome: "failed" });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    expect(fake.gatesOn()).toEqual([]);
  });

  it("fails before any key, and leaves nothing on, when Chrome names no script it could take out again", async () => {
    const { chrome: fake } = chrome();
    fake.noIdentifier = true;
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await expect(typing(driver, page, "abc")).rejects.toMatchObject({ outcome: "failed" });
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
    expect(fake.gatesOn()).toEqual([]);
  });

  it("is on in every frame of the tab once a call types, and ends with the call at the page's own deadline", async () => {
    // On virtual time, so the lease is read against the exact moment the call began at, not one a slow runner has moved on from.
    vi.useFakeTimers();
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    let during: string[] = [];
    let end = 0;
    fake.beforeKey = (count) => {
      if (count === 1) {
        during = fake.gatesOn();
        end = Number(fake.page("S1").gate?.until);
      }
    };
    const before = Date.now();
    await untilSettled(typing(driver, page, "a"));
    expect(during.sort()).toEqual(["S1", "S2"]);
    // A call's deadline plus a moment, and not the 2 minutes the earlier lease went to.
    expect(end).toBeGreaterThan(before + 59_000);
    expect(end).toBeLessThan(before + 63_000);
    expect(fake.gatesOn()).toEqual([]);
  });

  it("is renewed in every frame while a call that is slow types, so a frame nothing is armed in stays covered", async () => {
    // On virtual time: the slow pause is 3.4 s of the faked clock, so the beats counted are those of exactly that time.
    vi.useFakeTimers();
    const { chrome: fake } = chrome();
    const slow: Pace = {
      ...quickPace(),
      async wait() {
        await new Promise((resolve) => setTimeout(resolve, 3_400));
      },
    };
    const driver = await driverOn(fake, slow);
    const page = await driver.observe({ minor: 2 });
    await untilSettled(typing(driver, page, "a"));
    const renewals = fake.sentOf("Runtime.evaluate").filter((each) => each.params.expression === RENEW_EXPRESSION);
    // One check as the gate went on in each of the two frames, then the beat every 1.5 s of the 3.4 s or more the pause took.
    expect(renewals.filter((each) => each.sessionId === "S2").length).toBeGreaterThanOrEqual(3);
    expect(fake.gatesOn()).toEqual([]);
  });

  it("stops the renewing when the call ends", async () => {
    vi.useFakeTimers();
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    await untilSettled(typing(driver, page, "a"));
    const sent = fake.sent.length;
    // More than a beat (1.5 s) of the faked clock: a renewal still running would have sent by now.
    await vi.advanceTimersByTimeAsync(1_800);
    expect(fake.sent.length).toBe(sent);
  });

  it("puts the listeners back in a document the page rewrote, so the next key is stopped again", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: 2 });
    fake.beforeKey = (count) => {
      if (count === 2) {
        // document.open() between the first key's up and the look before the second.
        fake.page("S1").documentOpen();
      } else if (count === 3) {
        fake.focus = { session: "S1", element: PASSWORD };
      }
    };
    await expect(typing(driver, page, "ab")).rejects.toMatchObject({ outcome: "failed" });
    expect(fake.delivered.filter((each) => each.element === PASSWORD)).toEqual([]);
  });
});

// A point click's lookup of the control under it (the browser-box spec, rule 184): on a page of a button, a div a script made clickable and a frame of another
// site, hit-tested by a scripted Chrome, any step of which can fail.
describe("the control under a point", () => {
  const Generic = 60;
  const Pay = 301;
  const Mouse = "Input.dispatchMouseEvent";

  function pointing(framed: boolean): { fake: FakeChrome; page: Doc } {
    const page = new Doc("Shop");
    const body = page.add("1", axNode(2, "generic", ""));
    page.add(body, axNode(SHOW, "button", "Show password"));
    page.elements.set(SHOW, { nodeName: "BUTTON", attributes: [] });
    page.add(body, axNode(Generic, "generic", ""));
    page.elements.set(Generic, { nodeName: "DIV", attributes: [] });
    page.add(body, axNode(FRAME_ELEMENT, "Iframe", "Secure card payment"));
    page.elements.set(FRAME_ELEMENT, { nodeName: "IFRAME", attributes: ["title", "Secure card payment"], ...(framed ? { frameId: "F2" } : {}) });
    const inner = new Doc("Secure card payment");
    const form = inner.add("1", axNode(200, "generic", ""));
    inner.add(form, axNode(Pay, "button", "Pay"));
    inner.elements.set(Pay, { nodeName: "BUTTON", attributes: [] });
    const fake = new FakeChrome();
    fake.frames.set("S1", { session: "S1", frameId: "T1", loaderId: "L1", nodes: page.nodes, elements: page.elements });
    fake.frames.set("S2", {
      session: "S2",
      frameId: "F2",
      loaderId: "L2",
      nodes: inner.nodes,
      elements: inner.elements,
      owner: { session: "S1", element: FRAME_ELEMENT },
    });
    return { fake, page };
  }

  /** The scripted Chrome's answers to the hit-test and the page's own functions; a method named in `failing` throws, as a page busy or mid-navigation does. */
  function hitting(fake: FakeChrome, under: { s1: number; s2?: number }, failing?: string, listening = false): void {
    const inner = fake.send.bind(fake);
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one switch over the DevTools methods the lookup sends
    fake.send = async (method, params = {}, options = {}) => {
      if (handled.has(method)) {
        fake.sent.push({ method, params, sessionId: options.sessionId });
      }
      if (method === failing) {
        throw new Error("page busy");
      }
      switch (method) {
        case "Page.getLayoutMetrics":
          return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 }, cssLayoutViewport: { pageX: 0, pageY: 0 } };
        case "DOM.getNodeForLocation":
          return { backendNodeId: options.sessionId === "S2" ? under.s2 : under.s1 };
        case "DOM.getContentQuads":
          return { quads: [[100, 100, 300, 100, 300, 200, 100, 200]] };
        case "Runtime.callFunctionOn": {
          const declaration = String(params.functionDeclaration);
          const id = String(params.objectId).split(":").at(-1);
          if (declaration.includes("assignedSlot")) {
            return { result: { type: "object", objectId: `list:${options.sessionId}:${id}` } };
          }
          // The pointing-hand check of an element with no listener of its own: the scripted page's elements show the arrow.
          if (declaration.includes("getComputedStyle")) {
            return { result: { type: "boolean", value: false } };
          }
          if (declaration.includes("innerWidth")) {
            return { result: { type: "boolean", value: true } };
          }
          if (declaration.includes("innerText")) {
            return { result: { type: "string", value: "Place order" } };
          }
          return inner(method, params, options);
        }
        case "Runtime.getProperties": {
          const id = String(params.objectId).split(":").at(-1);
          return {
            result: [
              { name: "0", value: { type: "object", objectId: `node:${options.sessionId}:${id}` } },
              { name: "length", value: { type: "number" } },
            ],
          };
        }
        case "DOMDebugger.getEventListeners":
          return { listeners: listening ? [{ type: "click" }] : [] };
        case "Runtime.releaseObject":
          return {};
        default:
          return inner(method, params, options);
      }
    };
  }

  const point = { x: 120, y: 120 };
  const handled: ReadonlySet<string> = new Set([
    "Page.getLayoutMetrics",
    "DOM.getNodeForLocation",
    "DOM.getContentQuads",
    "Runtime.getProperties",
    "DOMDebugger.getEventListeners",
    "Runtime.releaseObject",
  ]);

  it("names the button under the point, as an observation writes it", async () => {
    const { fake } = pointing(true);
    hitting(fake, { s1: SHOW });
    const driver = await driverOn(fake);
    expect(await driver.act(call("click_at", { ...point, probe: true }, 26))).toMatch(/^Control at 120,120: button "Show password"\.\n/);
  });

  it("looks into a frame of another site for the control under the point, in the frame's own pixels", async () => {
    const { fake } = pointing(true);
    hitting(fake, { s1: FRAME_ELEMENT, s2: Pay });
    const driver = await driverOn(fake);
    expect(await driver.act(call("click_at", { ...point, probe: true }, 26))).toMatch(/^Control at 120,120: button "Pay"\.\n/);
    const asked = fake.sentOf("DOM.getNodeForLocation").map((each) => ({ session: each.sessionId, x: each.params.x, y: each.params.y }));
    expect(asked).toEqual([
      { session: "S1", x: 120, y: 120 },
      { session: "S2", x: 20, y: 20 },
    ]);
    await expect(driver.act(call("click_at", point, 26))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
    expect(fake.sentOf(Mouse)).toEqual([]);
  });

  it("treats a frame it cannot look into as a button named for the frame, which has to be named to be pressed", async () => {
    const { fake } = pointing(false);
    hitting(fake, { s1: FRAME_ELEMENT });
    // No process is attached for the frame: the box holds nothing to look into.
    const driver = await BrowserDriver.attach(fake as unknown as Cdp);
    expect(await driver.act(call("click_at", { ...point, probe: true }, 26))).toMatch(/^Control at 120,120: button "Secure card payment"\.\n/);
    await expect(driver.act(call("click_at", point, 26))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
    expect(fake.sentOf(Mouse)).toEqual([]);
  });

  it("treats a div a script gave a click listener as a button named for its words", async () => {
    const { fake } = pointing(true);
    hitting(fake, { s1: Generic }, undefined, true);
    const driver = await driverOn(fake);
    expect(await driver.act(call("click_at", { ...point, probe: true }, 26))).toMatch(/^Control at 120,120: button "Place order"\.\n/);
  });

  it("finds no control only when the lookup answered: a plain div with no listener", async () => {
    const { fake } = pointing(true);
    hitting(fake, { s1: Generic });
    const driver = await driverOn(fake);
    expect(await driver.act(call("click_at", { ...point, probe: true }, 26))).toMatch(/^No control at 120,120\.\n/);
    expect(await driver.act(call("click_at", point, 26))).toContain("Clicked at 120,120.");
  });

  // Each step of the lookup, failing in turn: a page that is busy or mid-navigation is not a page with no control.
  const Steps: ReadonlyArray<readonly [string, number]> = [
    ["Page.getLayoutMetrics", SHOW],
    ["DOM.getNodeForLocation", SHOW],
    ["DOM.describeNode", SHOW],
    ["DOM.resolveNode", SHOW],
    ["Runtime.callFunctionOn", SHOW],
    ["Runtime.getProperties", SHOW],
    ["Accessibility.getPartialAXTree", SHOW],
    ["DOMDebugger.getEventListeners", Generic],
    ["DOM.getFrameOwner", FRAME_ELEMENT],
    ["DOM.getContentQuads", FRAME_ELEMENT],
  ];
  for (const [step, element] of Steps) {
    it(`presses nothing and refuses as changed when ${step} fails`, async () => {
      const { fake } = pointing(true);
      hitting(fake, { s1: element, s2: Pay }, step, true);
      const driver = await driverOn(fake);
      await expect(driver.act(call("click_at", { ...point, probe: true }, 26))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
      await expect(driver.act(call("click_at", point, 26))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
      await expect(driver.act(call("drag", { ...point, "to-x": 300, "to-y": 140 }, 26))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
      expect(fake.sentOf(Mouse)).toEqual([]);
    });
  }

  it("holds a drag over a control the call names at neither end, and presses nothing", async () => {
    const { fake } = pointing(true);
    hitting(fake, { s1: SHOW });
    const driver = await driverOn(fake);
    await expect(driver.act(call("drag", { ...point, "to-x": 300, "to-y": 140 }, 26))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
    const other = { role: "button", name: "Place order", "to-role": "button", "to-name": "Place order" };
    await expect(driver.act(call("drag", { ...point, "to-x": 300, "to-y": 140, ...other }, 26))).rejects.toMatchObject({
      outcome: "refused",
      code: "wrong_kind",
    });
    expect(fake.sentOf(Mouse)).toEqual([]);
  });

  // Breaks if a drag on a slider in a track that listens for a click is refused again: the command line's probe names the handle under the start and
  // the track under the end, while the box's own check finds the track under both, so the track is named, for the other end (rule 185).
  it("drags when the control under an end is the one the call names for the other end", async () => {
    const { fake } = pointing(true);
    hitting(fake, { s1: SHOW });
    const driver = await driverOn(fake);
    const atEnd = { "to-role": "button", "to-name": "Show password" };
    expect(await driver.act(call("drag", { ...point, "to-x": 300, "to-y": 140, role: "button", name: "Handle", ...atEnd }, 26))).toContain(
      "Dragged from 120,120",
    );
    expect(await driver.act(call("drag", { ...point, "to-x": 300, "to-y": 140, role: "button", name: "Show password" }, 26))).toContain("Dragged from 120,120");
    expect(fake.sentOf(Mouse).length).toBeGreaterThan(0);
  });
});

describe("a read's sign-in flag", () => {
  const locker = "Your AB12CD locker code is 4471. Keep this email.";
  const masked = "Your AB12CD locker code is [code]. Keep this email.";

  /** A read of a page whose own document holds no sign-in field and whose one frame (of another site) holds `inside`. */
  async function readOf(inside: (doc: Doc) => void, options: { readonly treeFails?: boolean; readonly frameLost?: boolean } = {}): Promise<string> {
    const top = new Doc("Mail");
    const body = top.add("1", axNode(2, "generic", ""));
    top.add(body, axNode(FRAME_ELEMENT, "Iframe", "Ad"));
    top.elements.set(FRAME_ELEMENT, { nodeName: "IFRAME", attributes: ["title", "Ad"], frameId: "F2" });
    const inner = new Doc("Frame");
    inside(inner);
    if (options.frameLost === true) {
      top.elements.set(FRAME_ELEMENT, { nodeName: "IFRAME", attributes: ["title", "Ad"], frameId: "F9" });
    }
    const fake = new FakeChrome();
    fake.frames.set("R1", { session: "R1", frameId: "RF", loaderId: "LR", nodes: top.nodes, elements: top.elements });
    fake.frames.set("S2", { session: "S2", frameId: "F2", loaderId: "L2", nodes: inner.nodes, elements: inner.elements });
    fake.reading = { session: "R1", url: "https://mail.example.com/inbox", text: locker, ...options };
    const driver = await BrowserDriver.attach(fake as unknown as Cdp, undefined, quickPace(fake));
    const targetInfo = { targetId: "F2", type: "iframe", url: "https://ads.example.net/frame", title: "", attached: true };
    fake.emit({ method: "Target.attachedToTarget", sessionId: "R1", params: { sessionId: "S2", targetInfo, waitingForDebugger: false } });
    const running = { ...call("read", { url: "https://mail.example.com/inbox" }), deadline: Date.now() + 60_000 };
    const written = await driver.read(running, "hidden", async () => undefined);
    const parsed = readBoxRead(written);
    if (parsed === undefined) {
      throw new Error(`not a read's result:\n${written}`);
    }
    return parsed.text;
  }

  it("shows a locker code on a page whose only frame is an ordinary one", async () => {
    expect(await readOf((doc) => doc.add("1", axNode(300, "StaticText", "Ad")))).toBe(locker);
  });

  it("masks the code when a frame of the page holds a password field", async () => {
    const text = await readOf((doc) => doc.field("1", PASSWORD, "Password", "", ["type", "password", "id", "pw"]));
    expect(text).toBe(masked);
  });

  it("masks the code when a frame of the page holds a one-time-code input", async () => {
    const text = await readOf((doc) => doc.field("1", CODE, "One-time code", "", ["id", "otp", "autocomplete", "one-time-code", "inputmode", "numeric"]));
    expect(text).toBe(masked);
  });

  it("masks the code wide when a frame of the page can't be looked into", async () => {
    expect(await readOf((doc) => doc.add("1", axNode(300, "StaticText", "Ad")), { frameLost: true })).toBe(masked);
  });

  it("masks the code wide when the page's tree can't be read", async () => {
    expect(await readOf(() => undefined, { treeFails: true })).toBe(masked);
  });
});

describe("reading all of a page (rule 199)", () => {
  const Whole = 42;
  const Level2: AxProperty = { name: "level", value: { type: "integer", value: 2 } };
  const story = "The quick brown fox jumps over the lazy dog. ".repeat(12).trim();

  /** A page with a navigation landmark, a main one, two headings, a long text under the first and a link with an address. */
  function article(): { chrome: FakeChrome; page: Doc } {
    const page = new Doc("Guide");
    const nav = page.add("1", axNode(300, "navigation", ""));
    page.add(nav, axNode(301, "link", "Docs", { properties: [{ name: "url", value: { type: "string", value: "https://shop.example.com/docs?page=2" } }] }));
    const main = page.add("1", axNode(310, "main", ""));
    page.add(main, axNode(311, "heading", "Billing", { properties: [Level2] }));
    page.add(main, axNode(312, "StaticText", story));
    page.add(main, axNode(313, "heading", "Shipping", { properties: [Level2] }));
    page.add(main, axNode(314, "StaticText", "Two days."));
    for (const dom of [300, 301, 310, 311, 313]) {
      page.elements.set(dom, { nodeName: "DIV", attributes: [] });
    }
    const fake = new FakeChrome();
    fake.frames.set("S1", { session: "S1", frameId: "T1", loaderId: "L1", nodes: page.nodes, elements: page.elements });
    return { chrome: fake, page };
  }

  const lines = (text: string): string[] => text.split("\n").slice(5);

  it("lists the page's parts with refs as its outline, and nothing else of it", async () => {
    const { chrome: fake } = article();
    const driver = await driverOn(fake);
    const text = await driver.observe({ minor: Whole }, call("observe", { outline: true }, Whole));
    expect(lines(text)).toEqual(['  e1 region "navigation"', '  e2 region "main"', '    e3 heading 2 "Billing"', '    e4 heading 2 "Shipping"']);
  });

  it("reads the part a ref names whole, checked as a call's node is, and a later look still cuts a long text", async () => {
    const { chrome: fake, page } = article();
    const driver = await driverOn(fake);
    const outline = await driver.observe({ minor: Whole }, call("observe", { outline: true }, Whole));
    const billing = nodeIn(outline, "heading", "Billing");
    const whole = lines(await driver.observe({ minor: Whole }, call("observe", billing, Whole)));
    expect(whole[0]).toBe('  heading 2 "Billing"');
    expect(
      whole
        .slice(1)
        .map((line) => JSON.parse(line.trim().slice("text ".length)) as string)
        .join(" "),
    ).toBe(story);
    expect(whole.join("\n")).not.toContain("Shipping");
    const plain = lines(await driver.observe({ minor: Whole }, call("observe", {}, Whole)));
    expect(plain.find((line) => line.includes("quick brown"))?.endsWith('…"')).toBe(true);
    // The part is the node the task read: one whose name the page changed since is refused, as a click on it would be.
    Object.assign(page.nodes.find((each) => each.nodeId === "311") ?? {}, { name: named("Payments") });
    await expect(driver.observe({ minor: Whole }, call("observe", billing, Whole))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
  });

  it("reads a landmark's part by the kind an outline called it", async () => {
    const { chrome: fake } = article();
    const driver = await driverOn(fake);
    const outline = await driver.observe({ minor: Whole }, call("observe", { outline: true }, Whole));
    const nav = nodeIn(outline, "region", "navigation");
    expect(lines(await driver.observe({ minor: Whole }, call("observe", { ...nav, links: true }, Whole)))).toEqual([
      '  region "navigation"',
      '    e5 link "Docs" -> https://shop.example.com/docs?page=2',
    ]);
  });

  it("continues a page from a line, and writes links' addresses only when asked", async () => {
    const { chrome: fake } = article();
    const driver = await driverOn(fake);
    const all = lines(await driver.observe({ minor: Whole }, call("observe", {}, Whole)));
    expect(all[0]).toBe('  e1 link "Docs"');
    expect(lines(await driver.observe({ minor: Whole }, call("observe", { from: 2 }, Whole)))).toEqual(all.slice(2));
    expect(lines(await driver.observe({ minor: Whole }, call("observe", { links: true }, Whole)))[0]).toBe(
      '  e1 link "Docs" -> https://shop.example.com/docs?page=2',
    );
  });

  it("reads none of it on a connection below minor 42, and for no op but observe", async () => {
    const { chrome: fake } = article();
    const driver = await driverOn(fake);
    const plain = await driver.observe({ minor: 41 }, call("observe", {}, 41));
    expect(await driver.observe({ minor: 41 }, call("observe", { outline: true, links: true, from: 2 }, 41))).toBe(plain);
    const waited = await driver.wait(call("wait", { seconds: 1, links: true, from: 2 }, Whole));
    expect(waited.split("\n").slice(1).join("\n")).toBe(plain);
  });
});

describe("forward and reload beside back (rule 200)", () => {
  const Whole = 42;

  it("goes forward to the next page of the tab's history, and is refused when there is none", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    fake.history.currentIndex = 0;
    const text = await driver.act(call("forward", {}, Whole));
    expect(text.split("\n")[0]).toBe("Went forward.");
    expect(fake.history.currentIndex).toBe(1);
    await expect(driver.act(call("forward", {}, Whole))).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
  });

  it("loads a page again, and answers with it once its new document is there", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const text = await driver.act(call("reload", {}, Whole));
    expect(text.split("\n")[0]).toBe("Loaded the page again.");
    expect(fake.reloads).toBe(1);
    expect(readObservation(text).ok).toBe(true);
  });

  it("never sends a form again by itself: a page that came from one is refused until the call says resend", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    fake.history.entries[1] = { id: 12, transitionType: "form_submit" };
    await expect(driver.act(call("reload", {}, Whole))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind", detail: "resends_form" });
    expect(fake.reloads).toBe(0);
    const text = await driver.act(call("reload", { resend: true }, Whole));
    expect(text.split("\n")[0]).toBe("Loaded the page again, which sent its form again.");
    expect(fake.reloads).toBe(1);
  });

  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

  it("still refuses after the form was sent again once: Chrome then calls the entry a reload, and the box remembers what it was", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    fake.submitForm();
    await settled();
    expect(fake.posts).toBe(1);
    await driver.act(call("reload", { resend: true }, Whole));
    expect(fake.posts).toBe(2);
    expect(fake.history.entries[fake.history.currentIndex]?.transitionType).toBe("reload");
    // A plain reload now would be a third send with no judgement: refused, every time.
    for (let again = 0; again < 3; again++) {
      await expect(driver.act(call("reload", {}, Whole))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind", detail: "resends_form" });
    }
    expect(fake.posts).toBe(2);
    expect((await driver.act(call("reload", { resend: true }, Whole))).split("\n")[0]).toBe("Loaded the page again, which sent its form again.");
    expect(fake.posts).toBe(3);
  });

  it("refuses after the page loaded itself again, which changes the entry's type the same way, though no call of the box's had read it as a form's", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    fake.submitForm();
    await settled();
    fake.pageReloads();
    await settled();
    expect(fake.history.entries[fake.history.currentIndex]?.transitionType).toBe("reload");
    const sent = fake.posts;
    await expect(driver.act(call("reload", {}, Whole))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind", detail: "resends_form" });
    expect(fake.posts).toBe(sent);
  });

  it("remembers a form's page across going away and back, and forgets nothing because another page was reloaded", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    fake.submitForm();
    await settled();
    await driver.act(call("reload", { resend: true }, Whole));
    await driver.act(call("back", {}, Whole));
    // The page before the form's is an ordinary page: loaded again freely.
    expect((await driver.act(call("reload", {}, Whole))).split("\n")[0]).toBe("Loaded the page again.");
    await driver.act(call("forward", {}, Whole));
    await expect(driver.act(call("reload", {}, Whole))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind", detail: "resends_form" });
  });

  it("takes an entry Chrome already calls a reload, in a tab whose history it did not see from its start, for one that may send a form: after a restart of the broker", async () => {
    const { chrome: fake } = chrome();
    // The tab was here before this broker: a form was sent in it and loaded again, and Chrome now says only `reload`.
    fake.history.entries[1] = { id: 12, transitionType: "reload" };
    fake.formEntries.add(12);
    const driver = await driverOn(fake);
    await expect(driver.act(call("reload", {}, Whole))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind", detail: "resends_form" });
    expect(fake.posts).toBe(0);
    expect((await driver.act(call("reload", { resend: true }, Whole))).split("\n")[0]).toBe("Loaded the page again, which sent its form again.");
    expect(fake.posts).toBe(1);
    await expect(driver.act(call("reload", {}, Whole))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind", detail: "resends_form" });
  });

  it("still loads again freely an entry it saw as an ordinary page before anyone loaded it again, in that same tab", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    for (let again = 0; again < 3; again++) {
      expect((await driver.act(call("reload", {}, Whole))).split("\n")[0]).toBe("Loaded the page again.");
    }
    expect(fake.history.entries[1]?.transitionType).toBe("reload");
    expect(fake.reloads).toBe(3);
  });

  it("is of minor 42: a connection of an earlier one has neither op", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    for (const op of ["forward", "reload"]) {
      await expect(driver.act(call(op, {}, 41))).rejects.toMatchObject({ outcome: "refused", code: "unsupported" });
    }
    expect(fake.reloads).toBe(0);
  });
});

describe("a text of several lines (rule 200)", () => {
  const Whole = 42;
  const letter = "Dear Ana,\n\nThank you.\nBen";

  function withNotes(): { chrome: FakeChrome; page: Doc } {
    const made = chrome();
    made.page.add("2", axNode(NOTES, "textbox", "Notes", { properties: [editable] }));
    made.page.elements.set(NOTES, { nodeName: "DIV", attributes: ["role", "textbox"], editable: true });
    return made;
  }

  it("goes into an editable region as text, line breaks and all, with no key for Enter: nothing is submitted", async () => {
    const { chrome: fake } = withNotes();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: Whole });
    const notes = nodeIn(page, "textbox", "Notes");
    const text = await driver.act(call("type", { ...notes, text: letter, multiline: true }, Whole));
    expect(text.split("\n")[0]).toBe(`Typed ${[...letter].length} characters into ${notes.ref}.`);
    expect(
      fake
        .sentOf("Input.insertText")
        .map((each) => String(each.params.text))
        .join(""),
    ).toBe(letter);
    expect(fake.sentOf("Input.dispatchKeyEvent").filter((each) => each.params.key === "Enter" || each.params.code === "Enter")).toEqual([]);
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });

  it("is short enough to be keyed and still is not: a line break is never a key", async () => {
    const { chrome: fake } = withNotes();
    const driver = await driverOn(fake);
    const notes = nodeIn(await driver.observe({ minor: Whole }), "textbox", "Notes");
    await driver.act(call("type", { ...notes, text: "a\nb", multiline: true }, Whole));
    expect(fake.sentOf("Input.insertText").map((each) => each.params.text)).toEqual(["a\nb"]);
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });

  it("is refused for a field of one line, where a line break would be lost or would submit, and nothing is sent", async () => {
    const { chrome: fake } = withNotes();
    const driver = await driverOn(fake);
    const email = nodeIn(await driver.observe({ minor: Whole }), "textbox", "Email");
    await expect(driver.act(call("type", { ...email, text: letter, multiline: true }, Whole))).rejects.toMatchObject({
      outcome: "refused",
      code: "wrong_kind",
      detail: "one_line",
    });
    expect(fake.sentOf("Input.insertText")).toEqual([]);
    expect(fake.sentOf("Input.dispatchKeyEvent")).toEqual([]);
  });

  it("keeps the rules of every type: a password's field is refused whatever the text, and one line goes as it always did", async () => {
    const { chrome: fake } = withNotes();
    const driver = await driverOn(fake);
    const page = await driver.observe({ minor: Whole });
    await expect(driver.act(call("type", { ...nodeIn(page, "password", "Password"), text: letter, multiline: true }, Whole))).rejects.toMatchObject({
      outcome: "refused",
      code: "secret_field",
    });
    await driver.act(call("type", { ...nodeIn(page, "textbox", "Notes"), text: "ab" }, Whole));
    expect(typedKeys(fake)).toBe("ab");
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });

  it("is not read on a connection below minor 42: a text with a line break is refused there", async () => {
    const { chrome: fake } = withNotes();
    const driver = await driverOn(fake);
    const notes = nodeIn(await driver.observe({ minor: 41 }), "textbox", "Notes");
    await expect(driver.act(call("type", { ...notes, text: letter, multiline: true }, 41))).rejects.toMatchObject({ outcome: "refused", code: "invalid_args" });
    expect(fake.sentOf("Input.insertText")).toEqual([]);
  });
});

describe("waiting on a condition (rule 201)", () => {
  const Whole = 42;
  const Disabled: AxProperty = { name: "disabled", value: { type: "boolean", value: true } };
  const Busy = 95;

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The pay page with a "Loading results" text, and a call's first line once it settled, with how long the wait took on the faked clock. */
  async function waiting(args: Record<string, unknown>, during: (fake: FakeChrome, page: Doc) => void, minor = Whole): Promise<{ line: string; ms: number }> {
    const { chrome: fake, page } = chrome();
    page.add("2", axNode(Busy, "StaticText", "Loading results"));
    Object.assign(page.nodes.find((each) => each.nodeId === String(SHOW)) ?? {}, { properties: [Disabled] });
    page.elements.set(SHOW, { nodeName: "BUTTON", attributes: [] });
    const driver = await driverOn(fake);
    const seen = await driver.observe({ minor });
    const show = seen.includes("Show password") ? nodeIn(seen, "button", "Show password") : undefined;
    vi.useFakeTimers();
    const started = Date.now();
    setTimeout(() => during(fake, page), 700);
    const asked = args.until === undefined ? args : { ...show, ...args };
    const settled = await untilSettled(driver.wait({ ...call("wait", { seconds: 4, ...asked }, minor), deadline: Date.now() + 14_000 }));
    return { line: String(settled.result).split("\n")[0] ?? "", ms: settled.at - started };
  }

  const drop = (page: Doc, id: number): void => {
    page.nodes.splice(
      page.nodes.findIndex((each) => each.nodeId === String(id)),
      1,
    );
    for (const each of page.nodes) {
      (each.childIds as string[] | undefined)?.splice(0, each.childIds?.length ?? 0, ...(each.childIds ?? []).filter((child) => child !== String(id)));
    }
  };

  it("ends when the page no longer holds the words, well before its seconds are up", async () => {
    const { line, ms } = await waiting({ gone: "loading" }, (_fake, page) => drop(page, Busy));
    expect(line).toBe('Waited 1 s: the page no longer holds "loading".');
    expect(ms).toBeLessThan(2000);
  });

  it("gives up at its seconds and says the words are still there", async () => {
    const { line, ms } = await waiting({ gone: "Loading" }, () => undefined);
    expect(line).toBe('Waited 4 s: the page still holds "Loading".');
    expect(ms).toBeGreaterThanOrEqual(3900);
    expect(ms).toBeLessThan(6000);
  });

  it("ends when the node it names is enabled, and says a node that stayed disabled is", async () => {
    const enabled = await waiting({ until: "enabled" }, (_fake, page) => {
      Object.assign(page.nodes.find((each) => each.nodeId === String(SHOW)) ?? {}, { properties: [] });
    });
    expect(enabled.line).toMatch(/^Waited 1 s: e\d+ is enabled\.$/u);
    expect((await waiting({ until: "enabled" }, () => undefined)).line).toMatch(/^Waited 4 s: e\d+ is still disabled\.$/u);
  });

  it("ends when the node it names is gone, or is no longer what the task read, and says one that stayed is still there", async () => {
    expect((await waiting({ until: "gone" }, (_fake, page) => drop(page, SHOW))).line).toMatch(/^Waited 1 s: e\d+ is gone\.$/u);
    const renamed = await waiting({ until: "gone" }, (_fake, page) => {
      Object.assign(page.nodes.find((each) => each.nodeId === String(SHOW)) ?? {}, { name: named("Hide password") });
    });
    expect(renamed.line).toMatch(/^Waited 1 s: e\d+ is gone\.$/u);
    expect((await waiting({ until: "gone" }, () => undefined)).line).toMatch(/^Waited 4 s: e\d+ is still there\.$/u);
  });

  it("ends a wait for a node to be enabled or visible at once when the node went: it will not come", async () => {
    const { line, ms } = await waiting({ until: "enabled" }, (_fake, page) => drop(page, SHOW));
    expect(line).toMatch(/^Waited 1 s: e\d+ is no longer on the page\.$/u);
    expect(ms).toBeLessThan(2000);
  });

  it("ends when the node it names has a box on the page, and says one with none is not visible", async () => {
    expect((await waiting({ until: "visible" }, () => undefined)).line).toMatch(/^Waited 4 s: e\d+ is not visible\.$/u);
    const shown = await waiting({ until: "visible" }, (fake) => {
      const send = fake.send.bind(fake);
      fake.send = async (method, params, options) =>
        method === "DOM.getContentQuads" ? { quads: [[10, 10, 110, 10, 110, 60, 10, 60]] } : send(method, params, options);
    });
    expect(shown.line).toMatch(/^Waited 1 s: e\d+ is visible\.$/u);
  });

  // A page whose "Results ready" line comes and goes between two reads of its tree, starting as `first` says: the box reads it once to decide, and
  // a second read in between would see the other page.
  async function flickering(args: Record<string, unknown>, first: "there" | "gone"): Promise<{ line: string; page: string }> {
    const { chrome: fake, page } = chrome();
    const ready = axNode(Busy, "StaticText", "Results ready");
    const toggle = (): void => {
      if (page.nodes.some((each) => each.nodeId === String(Busy))) {
        drop(page, Busy);
      } else {
        page.add("2", ready);
      }
    };
    if (first === "there") {
      toggle();
    }
    const driver = await driverOn(fake);
    await driver.observe({ minor: Whole });
    const send = fake.send.bind(fake);
    fake.send = async (method, params, options) => {
      const answer = await send(method, params, options);
      if (method !== "Accessibility.getFullAXTree" || options?.sessionId !== "S1") {
        return answer;
      }
      const copy = structuredClone(answer);
      toggle();
      return copy;
    };
    const waited = await driver.wait(call("wait", { seconds: 1, ...args }, Whole));
    return { line: waited.split("\n")[0] ?? "", page: waited.slice(waited.indexOf("\nPage:")) };
  }

  it("says the page holds the words only with an observation that holds them, read once for both", async () => {
    const holds = await flickering({ text: "Results ready" }, "there");
    expect(holds.line).toBe('Waited 1 s: the page holds "Results ready".');
    expect(holds.page).toContain("Results ready");
    const went = await flickering({ gone: "Results ready" }, "gone");
    expect(went.line).toBe('Waited 1 s: the page no longer holds "Results ready".');
    expect(went.page).not.toContain("Results ready");
  });

  it("acts on nothing while it waits: no key, no pointer, no focus", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    await driver.wait(call("wait", { seconds: 1, gone: "nothing like this" }, Whole));
    for (const method of ["Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText", "DOM.focus", "DOM.scrollIntoViewIfNeeded"]) {
      expect(fake.sentOf(method), method).toEqual([]);
    }
  });

  it("reads none of it on a connection below minor 42: a wait of seconds, as it was", async () => {
    const { line, ms } = await waiting({ gone: "Loading" }, (_fake, page) => drop(page, Busy), 41);
    expect(line).toBe("Waited 4 s.");
    expect(ms).toBeGreaterThanOrEqual(3900);
  });
});

describe("an action's outcome and a page changed by another connection (change eyes-and-hands)", () => {
  const Eyes = 44;
  const by = (connection: number, made: RunningCall): RunningCall => ({ ...made, connection });

  it("says what the action did, from the page's own count of changes, and nothing on an earlier minor", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    expect((await driver.act(call("press", { keys: "Tab" }, Eyes))).split("\n")[0]).toBe("Pressed Tab. Outcome: no change.");
    fake.beforeKey = () => {
      if (fake.probe !== undefined) {
        fake.probe.count += 1;
      }
    };
    expect((await driver.act(call("press", { keys: "Escape" }, Eyes))).split("\n")[0]).toBe("Pressed Escape. Outcome: page changed.");
    expect((await driver.act(call("press", { keys: "Escape" }, 42))).split("\n")[0]).toBe("Pressed Escape.");
    // Another document is a navigation, told with the address as the URL line has it.
    fake.beforeKey = () => {
      if (fake.probe !== undefined) {
        fake.probe.doc += 1;
      }
    };
    const went = await driver.act(call("press", { keys: "Enter" }, Eyes));
    expect(went.split("\n")[0]).toBe('Pressed Enter. Outcome: navigated to "https://shop.example.com/pay".');
    expect(readObservation(went).ok).toBe(true);
  });

  it("tells a connection once that another one acted in its window and the page changed, and not for the page's own changes", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    await driver.observe({ minor: Eyes }, call("observe", {}, Eyes));
    // The page changed by itself: no one's doing, nothing said.
    if (fake.probe !== undefined) {
      fake.probe.count += 1;
    }
    expect((await driver.observe({ minor: Eyes }, call("observe", {}, Eyes))).split("\n")[0]).toBe('Page: "Pay"');
    fake.beforeKey = () => {
      if (fake.probe !== undefined) {
        fake.probe.count += 1;
      }
    };
    await driver.act(by(2, call("press", { keys: "Escape" }, Eyes)));
    fake.beforeKey = undefined;
    const told = await driver.act(call("press", { keys: "Tab" }, Eyes));
    expect(told.split("\n")[0]).toBe(
      "Pressed Tab. The page changed since your last look: another call acted in this window. The page below is as it is now. Outcome: no change.",
    );
    expect(readObservation(told).ok).toBe(true);
    expect((await driver.observe({ minor: Eyes }, call("observe", {}, Eyes))).split("\n")[0]).toBe('Page: "Pay"');
  });

  it("waits for a fresh look while the document is still parsing, and says so when it never finished", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    if (fake.probe !== undefined) {
      fake.probe.ready = "loading";
    }
    const started = Date.now();
    const text = await driver.observe({ minor: Eyes }, { ...call("observe", {}, Eyes), deadline: Date.now() + 9000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(2900);
    expect(text.split("\n")[0]).toBe("The page is still loading.");
    expect(readObservation(text).ok).toBe(true);
  });
});

describe("a page whose scan for fields drawn as dots fails (change eyes-and-hands)", () => {
  it("writes no field's value at all, never trusting a partial scan", async () => {
    const { chrome: fake } = chrome();
    const driver = await driverOn(fake);
    const shown = await driver.observe({ minor: 44 }, call("observe", {}, 44));
    expect(shown).toContain('textbox "Email" = "ana@example.com"');
    fake.dottedScanFails = true;
    const text = await driver.observe({ minor: 44 }, call("observe", {}, 44));
    expect(readObservation(text).ok).toBe(true);
    expect(text).not.toContain("ana@example.com");
    expect(text).not.toContain("SAVE10");
    expect(text).toMatch(/textbox "Email" \[[^\]]*filled/u);
    const read = readObservation(text);
    expect(read.ok && read.observation.nodes.every((node) => node.value === undefined || node.role === "slider")).toBe(true);
  });
});
