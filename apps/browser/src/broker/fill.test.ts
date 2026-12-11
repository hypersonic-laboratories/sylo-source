// A fill (the browser-box spec, rules 74 to 83) against a scripted Chrome whose frames, elements and focus behave as Chrome's do, with the
// crypto core answering as the crypto objects spec's vectors say it answers those very inputs: the box's fill key and fill id, the field's
// origins and the clock are the vectors', so the seals here are theirs. The offer's checks, the seal's codes, the frame and page checks
// before and after it types, the lockdown, the clearing and the wipe.
import { readFileSync } from "node:fs";
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readObservation } from "@sylo/protocol/box/observation";
import { readBoxFillOffer, readBoxWindowThumb } from "@sylo/protocol/box/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AxNode, AxProperty } from "./ax.ts";
import { LAYS_OUT_NOTHING } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import type { Cdp, CdpEvent, SendOptions } from "./cdp.ts";
import type { ChromeProcess } from "./chrome.ts";
import type { CoreFillKey, FillerCore, OpenRequest } from "./filler.ts";
import { loadFillerCore } from "./filler-core.ts";
import { ADD_SCRIPT, ARM_FUNCTION, OFF_EXPRESSION, printOf, RENEW_EXPRESSION } from "./key-gate.ts";
import type { Neko } from "./neko.ts";
import { EMPTY_SCAN, pageScriptAnswer } from "./page-scripts.world.ts";
import { BoxRuntime } from "./runtime.ts";
import { filledValues } from "./wipe.ts";

type Hex = { readonly hex: string };
interface VectorCase {
  readonly id: string;
  readonly operation: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly expected?: Readonly<Record<string, unknown>>;
  readonly error?: string;
}

// The crypto objects vector file is written in parts; a case is in one of them.
const VECTORS: readonly VectorCase[] = ["v1.vectors.json", "v1.part2.vectors.json", "v1.part3.vectors.json"].flatMap(
  (part) => (JSON.parse(readFileSync(new URL(`../../../../docs/specs/crypto-objects/${part}`, import.meta.url), "utf8")) as { cases: VectorCase[] }).cases,
);
const hexOf = (value: unknown): string => (value as Hex).hex;
const bytesOf = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
const toHex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const vector = (id: string): VectorCase => {
  const found = VECTORS.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`no vector ${id}`);
  }
  return found;
};

const KEY_CASE = vector("derive-fill-key");
const RUN = String(KEY_CASE.inputs.run);
const START = String(KEY_CASE.inputs.start);
const SAVED = vector("open-fill-saved");
const FILL_ID = bytesOf(hexOf(SAVED.inputs.fill));
const NOW = Number(SAVED.inputs.now);
const sealOf = (id: string): string => encodeBase64url(bytesOf(hexOf(vector(id).inputs.sealed)));

/** The core as the vectors say it answers: the key `derive_fill_key` gives for a run and a start, and `open_fill`'s answer for exactly its inputs. */
class VectorCore implements FillerCore {
  readonly made: string[] = [];
  dropped = 0;

  makeKey(run: string, start: string): CoreFillKey {
    const found = VECTORS.find((each) => each.operation === "derive_fill_key" && each.inputs.run === run && each.inputs.start === start && each.expected);
    if (found?.expected === undefined) {
      throw new Error("no vector for that key");
    }
    this.made.push(run);
    const key = bytesOf(hexOf(found.expected.key));
    return {
      key,
      open: (request) => this.#open(key, request),
      drop: () => {
        this.dropped += 1;
      },
    };
  }

  #open(key: Uint8Array, request: OpenRequest): ReturnType<CoreFillKey["open"]> {
    const found = VECTORS.find(
      (each) =>
        each.operation === "open_fill" &&
        hexOf(each.inputs.key) === toHex(key) &&
        hexOf(each.inputs.fill) === toHex(request.fill) &&
        hexOf(each.inputs.sealed) === toHex(request.sealed) &&
        each.inputs.field === request.field &&
        each.inputs.origin === request.origin &&
        each.inputs.top === request.top &&
        each.inputs.now === request.now,
    );
    if (found === undefined) {
      return { ok: false, code: "open_failed" };
    }
    return found.error === undefined ? { ok: true, fill: found.expected as never } : { ok: false, code: found.error };
  }
}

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
  /** With `holds`: Chrome gives no document for the frame (a frame of another process the debugger has no session for). */
  readonly closed?: boolean;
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

/** A Chrome of one tab whose page is the person's bank of fields, each frame a document of its own. */
class FakeChrome {
  open = true;
  readonly frames = new Map<string, Frame>();
  /** The security state each tab's session reports when its domain is enabled. */
  securityState = "secure";
  focus: { frameId: string; element: number } | undefined;
  /** What a page's script does as an element takes the focus: moves it elsewhere, or navigates. */
  onFocus: ((element: number) => void) | undefined;
  /** What a page's script does as text goes into the focused element, or as a key goes there: moves the focus on or back. */
  onInsert: ((element: number) => void) | undefined;
  onKey: ((key: string, element: number) => void) | undefined;
  readonly typed: { readonly element: number | undefined; readonly text: string }[] = [];
  /** The key gate as the page holds it: on while a call types, the element the box armed it on, and what it stopped. A stopped key or text goes nowhere. */
  readonly gate: { on: boolean; armed: number | undefined; blocked: number } = { on: false, armed: undefined, blocked: 0 };
  /** What a page's script does just before the text goes in: the moment a frame can take the focus after the box's last look. */
  beforeInsert: (() => void) | undefined;
  /** A real navigation of a frame: a new document (a new loader) at a new address, its old nodes gone and the focus with them. */
  navigate(frameId: string, url = "https://login.example.com/next"): void {
    const frame = this.frame(frameId);
    Object.assign(frame, { loaderId: `${frame.loaderId}-next`, url });
    for (const element of frame.elements.values()) {
      element.connected = false;
    }
    this.focus = undefined;
  }
  /** Every DevTools method sent, and the parameters of each picture taken of the page (rule 157). */
  readonly sent: string[] = [];
  readonly shots: Record<string, unknown>[] = [];
  /** How many bytes a picture of that quality holds, and what the page does as one is taken. */
  shotSize: (quality: number) => number = () => 6000;
  /** The screen's pixel ratio, which Chrome multiplies a clip's scale by and the layout does not say. */
  pixelRatio = 1;
  onShot: (() => void) | undefined;
  /** What a text field's sign-in step script answers (rule 78): `alone`, `password`, `signup` or `no`. */
  step = "password";
  /** What a lone text field's sign-in cue script answers (rule 78): its scope's dialog, hidden password, shadow root, text and size; undefined is a script that returns nothing. The default is a sign-in's. */
  cue: { dialog: boolean; password: boolean; shadow: boolean; text: string; long: boolean } | undefined = {
    dialog: false,
    password: false,
    shadow: false,
    text: "Sign in",
    long: false,
  };
  viewport = { width: 1280, height: 720 };
  /** Fields laid out somewhere else than the corner every other field is in, for the picture's check (rule 158): their boxes, or `none` when they lay out none. */
  readonly boxes = new Map<number, number[][] | "none">();
  readonly keys: string[] = [];
  /** Elements something else covers, which a click or a fill finds obscured. */
  readonly covered = new Set<number>();
  /** Elements a person cannot use (the usable-field script answers false), and what the page does just as the box asks. */
  readonly unusable = new Set<number>();
  /** Password elements that take a new password (`autocomplete` or a second password field in the form): what the new-password script answers. */
  readonly fresh = new Set<number>();
  onUsable: (() => void) | undefined;
  /** Frames whose element Chrome cannot name: the walk up from a field in one cannot reach the page. */
  noOwner = false as boolean;
  beforeArm: (() => void) | undefined;
  /** Methods that fail when this says so (a node gone, a script throwing, a world not made), tried before anything is done. */
  fails: ((method: string, params: Record<string, unknown>) => boolean) | undefined;
  /** Frames the box can't make a world in (no session to them). */
  readonly unreachable = new Set<string>();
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

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one switch over the DevTools methods the driver sends
  async send(method: string, params: Record<string, unknown> = {}, options: SendOptions = {}): Promise<unknown> {
    const session = options.sessionId ?? "";
    this.sent.push(method);
    if (this.fails?.(method, params) === true) {
      throw new Error(`${method} failed`);
    }
    switch (method) {
      case "Page.getLayoutMetrics":
        return { cssVisualViewport: { pageX: 0, pageY: 40, clientWidth: this.viewport.width, clientHeight: this.viewport.height } };
      case "Page.captureScreenshot": {
        this.shots.push(params);
        this.onShot?.();
        const clip = params.clip as { width: number; height: number; scale: number };
        return {
          data: Buffer.from(
            jpegOf(
              Math.round(clip.width * clip.scale * this.pixelRatio),
              Math.round(clip.height * clip.scale * this.pixelRatio),
              this.shotSize(Number(params.quality)),
            ),
          ).toString("base64"),
        };
      }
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
        // Whether the element lays out no box (the picture's check, rule 158).
        if (params.functionDeclaration === LAYS_OUT_NOTHING) {
          return { result: { type: "boolean", value: this.boxes.get(Number(String(params.objectId).split(":")[1])) === "none" } };
        }
        return this.#call(String(params.objectId), String(params.functionDeclaration), params.arguments as { objectId?: string }[] | undefined);
      case "Runtime.getProperties":
        return { result: params.objectId === EMPTY_SCAN ? [] : this.#properties(String(params.objectId)) };
      case "Page.createIsolatedWorld": {
        if (this.unreachable.has(String(params.frameId))) {
          throw new Error("No frame with given id found");
        }
        const id = this.#contexts.size + 1;
        this.#contexts.set(id, String(params.frameId));
        return { executionContextId: id };
      }
      // The key gate a press of a key that edits puts in the page (key-gate.ts): taken, on in every frame, and off again; this page stops no keys.
      case ADD_SCRIPT:
        return { identifier: "1" };
      case "Runtime.evaluate": {
        if (params.expression === RENEW_EXPRESSION) {
          this.gate.on = true;
          return { result: { type: "boolean", value: true } };
        }
        if (params.expression === OFF_EXPRESSION) {
          const blocked = this.gate.blocked;
          Object.assign(this.gate, { on: false, armed: undefined, blocked: 0 });
          return { result: { type: "number", value: blocked } };
        }
        const root = this.#contexts.get(Number(params.contextId)) ?? this.#rootOf(session);
        const page = this.frame(root);
        // A document is told by its loader, and its changes by what was typed into it, as the probe's counter would count them.
        const answered = pageScriptAnswer(params.expression, { url: page.url, count: this.typed.length, doc: this.#docOf(page.loaderId) });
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
        return { backendNodeId: this.noOwner ? undefined : owner[0]?.[0] };
      }
      case "DOM.getContentQuads": {
        this.#measured = Number(params.backendNodeId);
        const laid = this.boxes.get(this.#measured);
        if (laid === "none") {
          throw new Error("Could not compute content quads.");
        }
        return { quads: laid ?? [[0, 0, 40, 0, 40, 20, 0, 20]] };
      }
      case "DOM.getNodeForLocation":
        return { backendNodeId: this.#measured !== undefined && this.covered.has(this.#measured) ? COVER : this.#measured };
      case "Input.dispatchKeyEvent":
        this.#keyed(params);
        return {};
      case "Input.insertText": {
        this.beforeInsert?.();
        if (this.#stopped()) {
          return {};
        }
        const target = this.focus === undefined ? undefined : this.element(this.focus.element);
        this.typed.push({ element: this.focus?.element, text: String(params.text) });
        if (target !== undefined && this.focus !== undefined) {
          target.value += String(params.text);
          this.onInsert?.(this.focus.element);
        }
        return {};
      }
      default:
        return {};
    }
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
        return { ...base, role: { value: "Iframe" } };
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
    const content =
      element.holds === undefined ? {} : { frameId: element.holds, ...(element.closed === true ? {} : { contentDocument: { frameId: element.holds } }) };
    return { backendNodeId: id, nodeName: element.nodeName, attributes: element.attributes, ...content };
  }

  /** What a lone text field's step script (`STEP_SCRIPT`) and sign-in cue script (`CUE_SCRIPT`) answer: here, what the test says. */
  #stepAnswer(script: string, id: number): { result: { type: string; value: unknown } } | undefined {
    if (script.includes("shown.length")) {
      return { result: { type: "string", value: this.step } };
    }
    // Whether a password field takes a new password (rule 210).
    if (script.includes('tokens.includes("new-password")') && script.includes(".length >= 2")) {
      return { result: { type: "boolean", value: this.fresh.has(id) } };
    }
    return script.includes('"aria-modal"') ? { result: { type: "object", value: this.cue } } : undefined;
  }

  #call(objectId: string, script: string, args: readonly { objectId?: string }[] = []): unknown {
    const id = Number(objectId.split(":")[1]);
    if (script === ARM_FUNCTION) {
      // The page changes the element between the box's read of it and the gate being told of it.
      this.beforeArm?.();
      this.gate.armed = id;
      return { result: { type: "string", value: printOf(this.element(id).attributes) } };
    }
    // Whether the element at a point is this one or inside it: here, only itself.
    if (script.includes("maxlength")) {
      return { result: { type: "object", objectId: `group:${id}` } };
    }
    const stepped = this.#stepAnswer(script, id);
    if (stepped !== undefined) {
      return stepped;
    }
    // The password fields a person can see in a text field's form (rule 78): here, every connected password-typed input of the frame.
    if (script.includes('each.type === "password"')) {
      return { result: { type: "object", objectId: `shown:${id}` } };
    }
    // Whether the element is one a person can use (`USABLE_FIELD`), the broker's script that holds nothing else.
    if (script.includes("const usable") && script.includes("&& usable(this)")) {
      if (script.includes("HTMLInputElement")) {
        this.onUsable?.();
      }
      return { result: { type: "boolean", value: !this.unusable.has(id) } };
    }
    if (script.includes("parentNode")) {
      return { result: { type: "boolean", value: args[0]?.objectId === objectId } };
    }
    if (script.includes("isConnected")) {
      return { result: { type: "boolean", value: this.element(id).connected } };
    }
    if (script.includes("compareDocumentPosition")) {
      return { result: { type: "object", objectId: `list:${id}` } };
    }
    // What a field holds selected by the broker's own script, before the delete: a select-all a Mac's Chrome never takes from ctrl+a.
    if (script.includes("this.select()")) {
      this.keys.push("select");
      return { result: { type: "boolean", value: true } };
    }
    if (script.includes('this.value === ""')) {
      return { result: { type: "boolean", value: this.element(id).value === "" } };
    }
    // How many characters a field holds (an identifier's confirmation after its insert): only the number leaves the page.
    if (script.includes("this.value.length")) {
      return { result: { type: "number", value: this.element(id).value.length } };
    }
    if (script.includes('this.value = ""')) {
      this.element(id).value = "";
      return { result: { type: "undefined" } };
    }
    return { result: { type: "boolean", value: true } };
  }

  // The inputs before a password field in its document, as the broker's script lists them: enabled and shown ones only.
  // A list a broker's script made, as `Runtime.getProperties` gives its items: a code group's, or the fields before a password's.
  readonly #docs = new Map<string, number>();

  // The probe's number for a document, by its loader: a new loader is a new document.
  #docOf(loaderId: string): number {
    const known = this.#docs.get(loaderId) ?? this.#docs.size + 1;
    this.#docs.set(loaderId, known);
    return known;
  }

  #properties(objectId: string): { name: string; value: { objectId: string } }[] {
    let listed: number[];
    if (objectId.startsWith("group:")) {
      listed = this.#group(objectId);
    } else if (objectId.startsWith("shown:")) {
      listed = this.#shown(objectId);
    } else {
      listed = this.#listed(objectId);
    }
    return listed.map((id, index) => ({ name: String(index), value: { objectId: `node:${id}` } }));
  }

  // The connected password fields of an element's frame, as the broker's script lists those a person can see.
  #shown(objectId: string): number[] {
    const id = Number(objectId.split(":")[1]);
    return [...this.#frameOf(id).elements]
      .filter(([, element]) => element.connected && element.attributes[element.attributes.indexOf("type") + 1] === "password")
      .map(([each]) => each);
  }

  // The code group an element is in, as the broker's script finds it: the run of one-character inputs among its document's controls, 2 to 8 long.
  #group(objectId: string): number[] {
    const id = Number(objectId.split(":")[1]);
    const controls = [...this.#frameOf(id).elements].filter(([, element]) => element.nodeName === "INPUT" || element.nodeName === "BUTTON");
    const one = (at: number): boolean => {
      const element = controls[at]?.[1];
      const index = element?.attributes.indexOf("maxlength") ?? -1;
      return element?.connected === true && index !== -1 && element.attributes[index + 1] === "1";
    };
    let first = controls.findIndex(([each]) => each === id);
    if (!one(first)) {
      return [];
    }
    let last = first;
    while (first > 0 && one(first - 1)) {
      first -= 1;
    }
    while (one(last + 1)) {
      last += 1;
    }
    const run = controls.slice(first, last + 1).map(([each]) => each);
    return run.length >= 2 && run.length <= 8 ? run : [];
  }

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

  // Whether the page's gate stops what is sent now: the focus is not on the element the box armed it on.
  #stopped(): boolean {
    if (this.gate.on && this.focus?.element !== this.gate.armed) {
      this.gate.blocked += 1;
      return true;
    }
    return false;
  }

  #keyed(params: Record<string, unknown>): void {
    if (params.type === "keyUp") {
      return;
    }
    if (this.#stopped()) {
      return;
    }
    this.keys.push(`${Number(params.modifiers) === 2 ? "ctrl+" : ""}${String(params.key)}`);
    if (this.focus !== undefined) {
      this.onKey?.(String(params.key), this.focus.element);
    }
    if (params.key === "Backspace" && this.focus !== undefined) {
      this.element(this.focus.element).value = "";
    }
  }
}

/** A JPEG's bytes as far as its size goes: the marker that says how big the picture is, then filling to `length`. */
function jpegOf(w: number, h: number, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff]);
  bytes.set([0xff, 0xd9], length - 2);
  return bytes;
}

const EMAIL = 11;
const PASSWORD = 12;
const CODE = 13;
const CARD = 14;
const PROMO = 15;
const ECHO = 16;
const FRAME = 20;
const COVER = 9999;
const DIGIT = 30;

/**
 * The sign-in with a code's field split over `count` fields of one character after the promo code, the first saying what it's for by its
 * `autocomplete` (a code's, unless `first` says otherwise) and the others nothing but their place.
 */
function codeGroup(count: number, first = "one-time-code"): FakeChrome {
  const fake = signIn();
  const form = fake.frame("F2").elements;
  for (let at = 1; at <= count; at++) {
    const attributes = at === 1 ? ["id", "d1", "autocomplete", first, "maxlength", "1"] : ["id", `d${at}`, "maxlength", "1"];
    form.set(DIGIT + at, { nodeName: "INPUT", attributes, value: "", connected: true, name: () => (at === 1 ? "Verification code" : `Digit ${at}`) });
  }
  return fake;
}

const digits = (world: Box, count: number): string[] => Array.from({ length: count }, (_, at) => world.fake.element(DIGIT + at + 1).value);

/**
 * A page whose code group moves the focus as many do: on to the next digit as each fills (`to` says where instead), off the last one, and back
 * a digit on a delete in an empty one.
 */
function advancing(fake: FakeChrome, count: number, to: (digit: number) => number | undefined = (digit) => DIGIT + digit + 1): void {
  const digit = (element: number): number | undefined => (element > DIGIT && element <= DIGIT + count ? element - DIGIT : undefined);
  fake.onInsert = (element) => {
    const at = digit(element);
    if (at !== undefined) {
      const next = at === count ? undefined : to(at);
      fake.focus = next === undefined ? undefined : { frameId: "F2", element: next };
    }
  };
  fake.onKey = (key, element) => {
    const at = digit(element);
    if (key === "Backspace" && at !== undefined && at > 1 && fake.element(element).value === "") {
      fake.focus = { frameId: "F2", element: element - 1 };
    }
  };
}

/**
 * The person's sign-in at www.example.com, its form in a frame of login.example.com (the vectors' origins): an email, a password, a code,
 * a card's number and a promo code, and a line that echoes what the password holds, as some pages do.
 */
function signIn(options: { readonly crossSite?: boolean } = {}): FakeChrome {
  const fake = new FakeChrome();
  const top = new Map<number, Element>([
    [FRAME, { nodeName: "IFRAME", attributes: ["src", "https://login.example.com/form"], value: "", connected: true, name: () => "Sign in", holds: "F2" }],
    [COVER, { nodeName: "DIV", attributes: [], value: "", connected: true, name: () => "" }],
  ]);
  fake.frames.set("T1", {
    frameId: "T1",
    session: "S1",
    loaderId: "L1",
    url: "https://www.example.com/",
    origin: "https://www.example.com",
    title: () => "Welcome",
    elements: top,
  });
  const field = (attributes: string[], name: string): Element => ({ nodeName: "INPUT", attributes, value: "", connected: true, name: () => name });
  const form = new Map<number, Element>([
    [EMAIL, field(["type", "email", "id", "email", "autocomplete", "username"], "Email")],
    [PASSWORD, field(["type", "password", "id", "pw", "name", "password"], "Password")],
    [CODE, field(["id", "otp", "autocomplete", "one-time-code"], "One-time code")],
    [CARD, field(["id", "card", "autocomplete", "cc-number"], "Card number")],
    [PROMO, field(["id", "promo"], "Promo code")],
  ]);
  form.set(ECHO, { nodeName: "P", attributes: [], value: "", connected: true, name: () => `You typed ${form.get(PASSWORD)?.value ?? ""}` });
  const site = options.crossSite === true ? "login.example.net" : "login.example.com";
  fake.frames.set("F2", {
    frameId: "F2",
    session: options.crossSite === true ? "S2" : "S1",
    loaderId: "L2",
    url: `https://${site}/form`,
    origin: `https://${site}`,
    parentId: "T1",
    title: () => `Signing in as ${form.get(EMAIL)?.value ?? ""}`,
    elements: form,
  });
  return fake;
}

let calls = 0;
function call(op: string, args: Record<string, unknown> = {}, minor = 4): RunningCall {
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
  readonly runtime: BoxRuntime;
  readonly fake: FakeChrome;
  readonly core: VectorCore;
  /** What the runtime answers a call, as `Calls` would put it: its text, or how it ended. */
  run(op: string, args?: Record<string, unknown>, minor?: number): Promise<{ text?: string; outcome?: string; code?: string; detail?: string }>;
}

/** A runtime on the fake Chrome, its filler on the vectors' core, its clock at the vectors' `now` and its fill ids the vectors'. */
/** With `real`, the crypto core's own filler on the runtime's clock and randomness in place of the vectors'. */
async function box(fake = signIn(), now = NOW, real?: FillerCore): Promise<Box> {
  const core = new VectorCore();
  const chrome = { start: async () => fake as unknown as Cdp, stop: async () => undefined, running: true, version: "150.0", sandboxed: async () => true };
  const neko = { start: async () => undefined, stop: async () => undefined };
  const runtime = new BoxRuntime({
    chrome: chrome as unknown as ChromeProcess,
    neko: neko as unknown as Neko,
    profile: "/nowhere",
    start: START,
    filler: real ?? core,
    ...(real === undefined ? { now: () => now, random: () => FILL_ID.slice() } : {}),
  });
  await runtime.start();
  return {
    runtime,
    fake,
    core,
    run: async (op, args = {}, minor = 4) => {
      try {
        return { text: await runtime.run(call(op, args, minor)) };
      } catch (error) {
        const { outcome, code, detail } = error as { outcome: string; code?: string; detail?: string };
        return { outcome, ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) };
      }
    },
  };
}

async function offered(world: Box, args: Record<string, unknown>): Promise<ReturnType<typeof readBoxFillOffer>> {
  const answer = await world.run("fill_offer", { run: RUN, ...args });
  if (answer.text === undefined) {
    throw new Error(`fill_offer ended ${answer.outcome} ${answer.code}`);
  }
  return readBoxFillOffer(answer.text);
}

afterEach(() => {
  filledValues.forget();
});

describe("a fill offer", () => {
  it("offers a password field by its ref: the run's key, a fill id, the field's frame and page origins, and its username field", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    expect(offer).toEqual({
      fill: encodeBase64url(FILL_ID),
      key: encodeBase64url(bytesOf(hexOf(KEY_CASE.expected?.key))),
      origin: "https://login.example.com",
      top: "https://www.example.com",
      field: "password",
      username: true,
    });
    expect(world.core.made).toEqual([RUN]);
    // A second offer for the run takes its key again, and is a fill of its own.
    await offered(world, nodeIn(page, "password", "Password"));
    expect(world.core.made).toEqual([RUN]);
  });

  it("says `new` on the offer of a field that takes a new password, and on no other, and its fill types as any password's", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const plain = await world.run("fill_offer", { run: RUN, ...nodeIn(page, "password", "Password") });
    expect(JSON.parse(plain.text ?? "{}")).not.toHaveProperty("new");
    world.fake.fresh.add(PASSWORD);
    const answer = await world.run("fill_offer", { run: RUN, ...nodeIn(page, "password", "Password") });
    expect(JSON.parse(answer.text ?? "{}")).toMatchObject({ field: "password", username: true, new: true });
    const offer = readBoxFillOffer(answer.text ?? "");
    expect(offer?.new).toBe(true);
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({ text: JSON.stringify({ filled: 2 }) });
    // a code's field is never new
    world.fake.fresh.add(CODE);
    world.fake.focus = { frameId: "F2", element: CODE };
    const code = await world.run("fill_offer", { run: RUN });
    expect(JSON.parse(code.text ?? "{}")).not.toHaveProperty("new");
  });

  it("offers the field the focus is in, a code's with no username field", async () => {
    const world = await box();
    world.fake.focus = { frameId: "F2", element: CODE };
    expect(await offered(world, {})).toMatchObject({ field: "code", username: false, origin: "https://login.example.com" });
  });

  it("refuses a field that isn't secret-class or is a card's, the focus in no field, and a ref no longer on the page", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Promo") })).toMatchObject({ outcome: "refused", code: "wrong_kind" });
    expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Card number") })).toMatchObject({ code: "wrong_kind" });
    expect(await world.run("fill_offer", { run: RUN })).toMatchObject({ outcome: "refused", code: "not_found" });
    world.fake.focus = { frameId: "F2", element: PROMO };
    expect(await world.run("fill_offer", { run: RUN })).toMatchObject({ code: "wrong_kind" });
    world.fake.frame("F2").loaderId = "L9";
    expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "password", "Password") })).toMatchObject({ code: "stale_ref" });
  });

  it("refuses a frame or a page that isn't an https document of an origin of its own, a sandboxed frame, and a certificate error", async () => {
    const cases: [string, (fake: FakeChrome) => void][] = [
      ["an http frame", (fake) => Object.assign(fake.frame("F2"), { url: "http://login.example.com/form", origin: "http://login.example.com" })],
      ["about:blank", (fake) => Object.assign(fake.frame("F2"), { url: "about:blank", origin: "https://www.example.com" })],
      ["about:srcdoc", (fake) => Object.assign(fake.frame("F2"), { url: "about:srcdoc", origin: "https://www.example.com" })],
      ["a data: frame", (fake) => Object.assign(fake.frame("F2"), { url: "data:text/html,<input type=password>", origin: "null" })],
      ["a blob: frame", (fake) => Object.assign(fake.frame("F2"), { url: "blob:https://login.example.com/1f0e", origin: "https://login.example.com" })],
      ["a trailing dot", (fake) => Object.assign(fake.frame("F2"), { url: "https://login.example.com./form", origin: "https://login.example.com." })],
      ["an IP address", (fake) => Object.assign(fake.frame("T1"), { url: "https://192.0.2.10/", origin: "https://192.0.2.10" })],
      ["a sandboxed frame", (fake) => fake.element(FRAME).attributes.push("sandbox", "allow-forms allow-same-origin")],
      ["a certificate error", (fake) => Object.assign(fake, { securityState: "insecure" })],
    ];
    for (const [what, change] of cases) {
      const fake = signIn();
      change(fake);
      const world = await box(fake);
      const page = String((await world.run("observe")).text);
      expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "password", "Password") }), what).toMatchObject({ code: "unsafe_frame" });
    }
  });

  it("reads a cross-site frame by its own process's session, and its frame element's sandbox in the frame the element sits in", async () => {
    for (const sandboxed of [false, true]) {
      const fake = signIn({ crossSite: true });
      if (sandboxed) {
        fake.element(FRAME).attributes.push("sandbox", "allow-forms allow-scripts allow-same-origin");
      }
      const world = await box(fake);
      const targetInfo = { targetId: "F2", type: "iframe", url: "https://login.example.net/form", title: "", attached: true };
      fake.emit({ method: "Target.attachedToTarget", sessionId: "S1", params: { sessionId: "S2", targetInfo, waitingForDebugger: false } });
      const page = String((await world.run("observe")).text);
      const answer = await world.run("fill_offer", { run: RUN, ...nodeIn(page, "password", "Password") });
      if (sandboxed) {
        expect(answer).toMatchObject({ outcome: "refused", code: "unsafe_frame" });
      } else {
        expect(readBoxFillOffer(String(answer.text))).toMatchObject({ origin: "https://login.example.net", top: "https://www.example.com", username: true });
      }
    }
  });

  it("takes no fill op on a connection of an earlier minor, and a box without the core lists none", async () => {
    const world = await box();
    expect(await world.run("fill_offer", { run: RUN }, 3)).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(world.runtime.ops).toEqual(expect.arrayContaining(["fill_offer", "fill", "fill_end"]));
    const bare = new BoxRuntime({ chrome: {} as ChromeProcess, neko: {} as Neko, profile: "/nowhere", start: START });
    expect(bare.ops.filter((op) => op.startsWith("fill"))).toEqual([]);
  });
});

describe("a fill at an email field whose form shows its password field (rule 78)", () => {
  it("is that form's password fill, the username in the email field and the password in the password field", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "textbox", "Email"));
    expect(offer).toMatchObject({ field: "password", username: true, origin: "https://login.example.com" });
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({ text: JSON.stringify({ filled: 2 }) });
    expect(world.fake.typed).toEqual([
      { element: EMAIL, text: "ana@example.com" },
      { element: PASSWORD, text: "correct horse battery staple" },
    ]);
  });

  it("is wrong_kind on a sign-up form, and when the form shows more than one password field", async () => {
    const signup = await box();
    signup.fake.step = "signup";
    const page = String((await signup.run("observe")).text);
    expect(await signup.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Email") })).toMatchObject({ outcome: "refused", code: "wrong_kind" });

    const two = await box();
    const second = 90;
    two.fake
      .frame("F2")
      .elements.set(second, { nodeName: "INPUT", attributes: ["type", "password", "id", "pw2"], value: "", connected: true, name: () => "Again" });
    const both = String((await two.run("observe")).text);
    expect(await two.run("fill_offer", { run: RUN, ...nodeIn(both, "textbox", "Email") })).toMatchObject({ outcome: "refused", code: "wrong_kind" });
  });
});

describe("a fill", () => {
  it("types the saved login's username then its password, one insert each, and every result after holds neither", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    const filled = await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") });
    expect(filled).toEqual({ text: JSON.stringify({ filled: 2 }) });
    expect(world.fake.typed).toEqual([
      { element: EMAIL, text: "ana@example.com" },
      { element: PASSWORD, text: "correct horse battery staple" },
    ]);
    expect(world.fake.keys).toEqual(["select", "Backspace", "select", "Backspace"]);
    expect(world.fake.element(PASSWORD).value).toBe("correct horse battery staple");

    const after = String((await world.run("observe")).text);
    expect(after).not.toContain("correct horse");
    expect(after).not.toContain("ana@example.com");
    // The username field joined the secret-class fields: the model never reads a username a login filled (rule 81).
    expect(after).toMatch(/e\d+ textbox "Email" \[filled\]/);
    expect(after).toMatch(/e\d+ password "Password" \[filled\]/);
    // The page echoes the password into its words: the box wipes it before the result leaves.
    expect(after).toContain('text "You typed [secret]"');
    for (const find of ["correct horse", "ana@example"]) {
      expect(
        String((await world.run("observe", { find })).text)
          .split("\n")
          .at(-1),
        find,
      ).toBe("  (nothing on the page holds that)");
    }
    expect(String((await world.run("wait", { seconds: 1, text: "battery staple" })).text).split("\n")[0]).toMatch(/doesn't hold/);
    // No call types into a field a fill typed into, nor presses a key that edits there.
    expect(await world.run("type", { ...nodeIn(after, "textbox", "Email"), text: "x" })).toMatchObject({ code: "secret_field" });
    world.fake.focus = { frameId: "F2", element: EMAIL };
    expect(await world.run("press", { keys: "a" })).toMatchObject({ code: "secret_field" });
  });

  describe("a sign-in step with a username field and no password field (rule 78)", () => {
    // The page as the step draws it: the email field alone.
    const step = async (): Promise<Box> => {
      const fake = signIn();
      for (const gone of [PASSWORD, CODE, CARD, PROMO]) {
        fake.frame("F2").elements.delete(gone);
      }
      fake.step = "alone";
      return box(fake);
    };

    it("offers the username field as a login's, and types the username of a saved login and nothing else", async () => {
      const world = await step();
      const page = String((await world.run("observe", {}, 29)).text);
      expect(page).toMatch(/e\d+ textbox "Email" \[fills-username\]/);
      const offer = await offered(world, nodeIn(page, "textbox", "Email"));
      expect(offer).toMatchObject({ field: "password", username: true, origin: "https://login.example.com" });
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({ text: JSON.stringify({ filled: 1 }) });
      expect(world.fake.typed).toEqual([{ element: EMAIL, text: "ana@example.com" }]);
      const after = String((await world.run("observe")).text);
      expect(after).not.toContain("ana@example.com");
      expect(after).not.toContain("correct horse");
      expect(await world.run("type", { ...nodeIn(after, "textbox", "Email"), text: "x" })).toMatchObject({ code: "secret_field" });
    });

    it("says the step on its offer from minor 37, and a page that echoes the username reads 'your account' after the fill, in any case and as the address escaped", async () => {
      const world = await step();
      const form = world.fake.frame("F2").elements;
      form.set(ECHO, {
        nodeName: "P",
        attributes: [],
        value: "",
        connected: true,
        name: () =>
          `Signed in as ${form.get(EMAIL)?.value ?? ""} / ${(form.get(EMAIL)?.value ?? "").toUpperCase()} / ${encodeURIComponent(form.get(EMAIL)?.value ?? "")}`,
      });
      const page = String((await world.run("observe", {}, 37)).text);
      const answer = await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Email") }, 37);
      expect(JSON.parse(answer.text ?? "{}")).toMatchObject({ field: "password", username: true, identifier: true });
      // below 37 the offer is today's, with no sixth member for an edge that cannot read one
      const older = await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Email") }, 36);
      expect(JSON.parse(older.text ?? "{}")).not.toHaveProperty("identifier");
      const offer = readBoxFillOffer(answer.text ?? "");
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }, 37)).toEqual({ text: JSON.stringify({ filled: 1 }) });
      const after = String((await world.run("observe", {}, 37)).text);
      expect(after).toContain("Signed in as your account / your account / your account");
      expect(after).not.toMatch(/ana(@|%40)example/iu);
    });

    // A form that shows its password field: without `step` the offer is that form's password fill; with `step` `identifier` (a by-code or named attempt) it is
    // the identifier's place alone, and the password field is never looked for.
    const withPassword = async (): Promise<Box> => {
      const fake = signIn();
      fake.step = "password";
      return box(fake);
    };

    it("offers the identifier's place alone with `step`, even on a form that shows its password field, and types the username and never the password", async () => {
      const world = await withPassword();
      const page = String((await world.run("observe", {}, 37)).text);
      const plainOffer = await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Email") }, 37);
      expect(JSON.parse(plainOffer.text ?? "{}")).toMatchObject({ field: "password", username: true });
      expect(JSON.parse(plainOffer.text ?? "{}")).not.toHaveProperty("identifier");
      const stepped = await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Email"), step: "identifier" }, 37);
      expect(JSON.parse(stepped.text ?? "{}")).toMatchObject({ field: "password", username: true, identifier: true });
      const offer = readBoxFillOffer(stepped.text ?? "");
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }, 37)).toEqual({ text: JSON.stringify({ filled: 1 }) });
      expect(world.fake.typed).toEqual([{ element: EMAIL, text: "ana@example.com" }]);
    });

    it.each([
      ["a password field", "password", "Password"],
      ["a code field", "textbox", "One-time code"],
    ])("refuses `step` identifier at %s", async (_what, role, name) => {
      const world = await withPassword();
      const page = String((await world.run("observe", {}, 37)).text);
      expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, role, name), step: "identifier" }, 37)).toMatchObject({
        outcome: "refused",
        code: "wrong_kind",
      });
    });

    it.each(["signup", "no"])("refuses `step` identifier at a field whose form says %s", async (says) => {
      const world = await withPassword();
      world.fake.step = says;
      const page = String((await world.run("observe", {}, 37)).text);
      expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Email"), step: "identifier" }, 37)).toMatchObject({
        outcome: "refused",
        code: "wrong_kind",
      });
    });

    it("types the username of a login with no password, which is all it holds", async () => {
      const world = await step();
      const offer = await offered(world, nodeIn(String((await world.run("observe")).text), "textbox", "Email"));
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-no-password") })).toEqual({ text: JSON.stringify({ filled: 1 }) });
      expect(world.fake.typed).toEqual([{ element: EMAIL, text: "ana@example.com" }]);
    });

    it("types nothing, and says failed, for a login with no username", async () => {
      const world = await step();
      const offer = await offered(world, nodeIn(String((await world.run("observe")).text), "textbox", "Email"));
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-typed") })).toMatchObject({ outcome: "failed" });
      expect(world.fake.typed).toEqual([]);
    });

    it.each(["password", "signup", "no"])("offers nothing when the field's form says %s", async (says) => {
      const world = await step();
      world.fake.step = says;
      const page = String((await world.run("observe", {}, 29)).text);
      expect(page).not.toContain("fills-username");
      expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Email") })).toMatchObject({ outcome: "refused", code: "wrong_kind" });
    });

    // The first page of a two-page form: one text field the page names by its words alone, with no `autocomplete` and no `email` type.
    const plain = async (attributes: string[], name: string): Promise<Box> => {
      const world = await step();
      world.fake.frame("F2").elements.set(EMAIL, { nodeName: "INPUT", attributes, value: "", connected: true, name: () => name });
      return world;
    };

    it("fills the identifier of a two-page form's first page whose field has no autocomplete and no email type", async () => {
      const world = await plain(["type", "text", "id", "user_id", "name", "login_email"], "Email or username");
      const page = String((await world.run("observe", {}, 29)).text);
      expect(page).toMatch(/e\d+ textbox "Email or username" \[fills-username\]/);
      const offer = await offered(world, nodeIn(page, "textbox", "Email or username"));
      expect(offer).toMatchObject({ field: "password", username: true, origin: "https://login.example.com" });
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({ text: JSON.stringify({ filled: 1 }) });
      expect(world.fake.typed).toEqual([{ element: EMAIL, text: "ana@example.com" }]);
    });

    it("stops an identifier fill at `value` when the field does not hold what was inserted, reading its length alone", async () => {
      const world = await step();
      const offer = await offered(world, nodeIn(String((await world.run("observe")).text), "textbox", "Email"));
      // The page empties the field the moment it takes the text (a controlled input that resets on re-render).
      world.fake.onInsert = (element) => {
        world.fake.element(element).value = "";
      };
      const answer = await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") });
      expect(answer).toEqual({ outcome: "failed", code: "changed", detail: "value" });
      expect(JSON.stringify(answer)).not.toContain("example");
    });

    it("offers a search box as nothing", async () => {
      const world = await plain(["type", "text", "id", "q"], "Search");
      const page = String((await world.run("observe", {}, 29)).text);
      expect(page).not.toContain("fills-username");
      expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Search") })).toMatchObject({ outcome: "refused", code: "wrong_kind" });
    });

    it("keeps a password-typed field named username a password's, never a username step's", async () => {
      const world = await plain(["type", "password", "id", "username", "name", "username"], "Username");
      const page = String((await world.run("observe", {}, 29)).text);
      expect(page).toContain('password "Username" [fills-password]');
      expect(page).not.toContain("fills-username");
    });

    it("marks nothing on a connection that predates the marks, and the offer still works", async () => {
      const world = await step();
      expect(String((await world.run("observe", {}, 28)).text)).not.toContain("fills-");
      expect(String((await world.run("observe", {}, 29)).text)).toContain("fills-username");
    });
  });

  // The sign-in cue (rule 78): a lone email field counts as a sign-in's only where the page says sign-in, so a newsletter's, an invite's or a share's is the model's to type.
  describe("the sign-in cue of a lone email field (rule 78)", () => {
    const dialog = { dialog: true, password: false, shadow: false, text: "Invite user Email Send invite Close", long: false };
    // The invite dialog of a console: one text field named Email at an address that is no sign-in page.
    const invite = async (attributes: string[] | undefined, cue: typeof dialog | undefined, at: string): Promise<Box> => {
      const fake = signIn();
      for (const gone of [PASSWORD, CODE, CARD, PROMO]) {
        fake.frame("F2").elements.delete(gone);
      }
      fake.step = "alone";
      fake.cue = cue;
      for (const frame of ["T1", "F2"]) {
        Object.assign(fake.frame(frame), { url: `https://app.example.com${at}`, origin: "https://app.example.com" });
      }
      fake.frame("F2").elements.set(EMAIL, {
        nodeName: "INPUT",
        attributes: attributes ?? ["type", "text", "aria-label", "Email"],
        value: "",
        connected: true,
        name: () => "Email",
      });
      return box(fake);
    };

    it("marks and offers nothing in an invite dialog, so the model types the address", async () => {
      const world = await invite(undefined, dialog, "/people");
      const page = String((await world.run("observe", {}, 37)).text);
      expect(page).toMatch(/e\d+ textbox "Email"/);
      expect(page).not.toContain("fills-username");
      const email = nodeIn(page, "textbox", "Email");
      expect(await world.run("fill_offer", { run: RUN, ...email }, 37)).toMatchObject({ outcome: "refused", code: "wrong_kind" });
      expect(await world.run("fill_offer", { run: RUN, ...email, step: "identifier" }, 37)).toMatchObject({ outcome: "refused", code: "wrong_kind" });
      expect(await world.run("type", { ...email, text: "ana@example.com" })).not.toMatchObject({ code: "secret_field" });
    });

    it.each([
      ["the field's own autocomplete holds username", ["type", "text", "aria-label", "Email", "autocomplete", "username"], dialog, "/people"],
      ["the address is a sign-in path", undefined, dialog, "/login"],
      ["a password input is in the dialog, hidden or not", undefined, { ...dialog, password: true }, "/people"],
      ["the dialog says sign in", undefined, { ...dialog, text: "Sign in or create an account Continue with email" }, "/people"],
      ["the field sits in a shadow root", undefined, { ...dialog, shadow: true }, "/people"],
      ["the dialog is too long to read", undefined, { ...dialog, long: true }, "/people"],
      ["the script returns nothing", undefined, undefined, "/people"],
    ])("marks and offers the field when %s", async (_what, attributes, cue, at) => {
      const world = await invite(attributes, cue, at);
      const page = String((await world.run("observe", {}, 37)).text);
      expect(page).toMatch(/e\d+ textbox "Email" \[fills-username\]/);
      const email = nodeIn(page, "textbox", "Email");
      expect(JSON.parse((await world.run("fill_offer", { run: RUN, ...email }, 37)).text ?? "{}")).toMatchObject({
        field: "password",
        username: true,
        identifier: true,
      });
      expect(JSON.parse((await world.run("fill_offer", { run: RUN, ...email, step: "identifier" }, 37)).text ?? "{}")).toMatchObject({
        username: true,
        identifier: true,
      });
    });
  });

  it("types nothing into a password field for a login that holds no password, and says failed", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-no-password") })).toMatchObject({ outcome: "failed" });
    expect(world.fake.typed).toEqual([]);
  });

  it("types a code into a code's field, and wipes it, its digits in any grouping, from every result", async () => {
    const world = await box();
    const echo = world.fake.frame("F2").elements.get(ECHO);
    Object.assign(echo ?? {}, { name: () => "Code 482 913 sent, and 4-8-2-9-1-3 again" });
    world.fake.focus = { frameId: "F2", element: CODE };
    const offer = await offered(world, {});
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({ text: JSON.stringify({ filled: 1 }) });
    expect(world.fake.typed).toEqual([{ element: CODE, text: "482913" }]);
    const after = String((await world.run("observe")).text);
    expect(after).not.toMatch(/4\D?8\D?2\D?9\D?1\D?3/);
    expect(after).toContain('text "Code [secret] sent, and [secret] again"');
  });

  it("types a typed login's password alone, the page's username field left as the person left it", async () => {
    const world = await box();
    world.fake.element(EMAIL).value = "ana@example.com";
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-typed") })).toEqual({ text: JSON.stringify({ filled: 1 }) });
    expect(world.fake.typed).toEqual([{ element: PASSWORD, text: "correct horse battery staple" }]);
  });

  it("refuses a seal the core refuses, with its code, and tries each fill once", async () => {
    for (const [id, code] of [
      ["open-fill-code-in-password-field", "wrong_kind"],
      ["open-fill-names-other-fill", "wrong_fill"],
      ["open-fill-payload-changed", "open_failed"],
    ] as const) {
      const world = await box();
      const page = String((await world.run("observe")).text);
      const offer = await offered(world, nodeIn(page, "password", "Password"));
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf(id) }), id).toEqual({ outcome: "refused", code: "bad_seal", detail: code });
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }), id).toMatchObject({ code: "not_found" });
      expect(world.fake.typed, id).toEqual([]);
    }
  });

  it("opens a seal with the box's clock, so one past its time is refused", async () => {
    const world = await box(signIn(), Number(vector("open-fill-expired").inputs.now));
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-expired") })).toEqual({
      outcome: "refused",
      code: "bad_seal",
      detail: "expired",
    });
  });

  it("opens a seal with the frame's origin as the box reads it now, never the offer's", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    // The frame went to another origin in the same document's place: the core's own check refuses it.
    Object.assign(world.fake.frame("F2"), { url: "https://evil.example/form", origin: "https://evil.example" });
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-other-origin") })).toEqual({
      outcome: "refused",
      code: "bad_seal",
      detail: "wrong_origin",
    });
    expect(world.fake.typed).toEqual([]);
  });

  it("finds no pending fill once its field's document went, the run's fills ended, or the person holds the browser", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const first = await offered(world, nodeIn(page, "password", "Password"));
    world.fake.frame("F2").loaderId = "L3";
    expect(await world.run("fill", { fill: first?.fill, sealed: sealOf("open-fill-saved") })).toMatchObject({ code: "not_found" });

    const again = await box();
    const shown = String((await again.run("observe")).text);
    const second = await offered(again, nodeIn(shown, "password", "Password"));
    expect(await again.run("fill_end", { run: RUN })).toEqual({ text: JSON.stringify({ run: RUN, ended: true }) });
    expect(again.core.dropped).toBe(1);
    expect(await again.run("fill", { fill: second?.fill, sealed: sealOf("open-fill-saved") })).toMatchObject({ code: "not_found" });
    expect(await again.run("fill_end", { run: "another-run" })).toEqual({ text: JSON.stringify({ run: "another-run", ended: true }) });
  });

  it("refuses a page that changed since the offer, a field something covers, and the person in control", async () => {
    const changes: [string, (fake: FakeChrome) => void, string][] = [
      ["the top-level page navigated", (fake) => Object.assign(fake.frame("T1"), { loaderId: "L7" }), "changed"],
      ["the username field went", (fake) => Object.assign(fake.element(EMAIL), { connected: false }), "changed"],
      ["the password field is covered", (fake) => fake.covered.add(PASSWORD), "obscured"],
      ["the page lost its certificate", (fake) => fake.emit({ method: "Security.visibleSecurityStateChanged", sessionId: "S1", params: {} }), "unsafe_frame"],
    ];
    for (const [what, change, code] of changes) {
      const world = await box();
      const page = String((await world.run("observe")).text);
      const offer = await offered(world, nodeIn(page, "password", "Password"));
      change(world.fake);
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }), what).toMatchObject({ outcome: "refused", code });
      expect(world.fake.typed, what).toEqual([]);
    }
    const held = await box();
    const page = String((await held.run("observe")).text);
    const offer = await offered(held, nodeIn(page, "password", "Password"));
    Object.defineProperty(held.runtime.views, "control", { get: () => "person" });

    expect(await held.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toMatchObject({ code: "person_active" });
  });

  describe("when Chrome gives an error, not an answer, to the look at what is on top before the first key", () => {
    const stoppedLook = async (
      fails: (fake: FakeChrome, resolves: () => number) => boolean,
    ): Promise<{ world: Box; answer: unknown; resolves: () => number; focuses: () => number }> => {
      const world = await box();
      const page = String((await world.run("observe")).text);
      const offer = await offered(world, nodeIn(page, "password", "Password"));
      let resolved = 0;
      let focused = 0;
      world.fake.covered.add(PASSWORD);
      world.fake.fails = (method, params) => {
        focused += method === "DOM.focus" ? 1 : 0;
        // Only the resolving of the node on top: the page's own nodes resolve as they do.
        if (method !== "DOM.resolveNode" || params.backendNodeId !== COVER) {
          return false;
        }
        resolved += 1;
        return fails(world.fake, () => resolved);
      };
      const answer = await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") });
      return { world, answer, resolves: () => resolved, focuses: () => focused };
    };

    it("looks twice, focuses the field again between, then fails with look_top and types nothing", async () => {
      const { world, answer, resolves, focuses } = await stoppedLook(() => true);
      expect(answer).toEqual({ outcome: "failed", code: "failed", detail: "look_top" });
      expect(resolves()).toBe(2);
      expect(focuses()).toBe(1);
      expect(world.fake.typed).toEqual([]);
      expect(world.fake.sent.filter((method) => method.startsWith("Input."))).toEqual([]);
      expect(JSON.stringify(answer)).not.toMatch(/example|Password|@/u);
    });

    it("types the login when the node on top was only drawn for a moment: the second look passes", async () => {
      const { world, answer } = await stoppedLook((fake, resolves) => {
        fake.covered.delete(PASSWORD);
        return resolves() === 1;
      });
      expect(answer).toEqual({ text: JSON.stringify({ filled: 2 }) });
      expect(world.fake.typed.map((each) => each.element)).toEqual([EMAIL, PASSWORD]);
    });

    it("keeps a refusal for an answer: a field covered, whose cover resolves, is obscured and the field is not focused again", async () => {
      const { world, answer, resolves, focuses } = await stoppedLook(() => false);
      expect(answer).toMatchObject({ outcome: "refused", code: "obscured" });
      // The box's own two looks inside one (in view, then centred), and no third.
      expect(resolves()).toBe(2);
      expect(focuses()).toBe(0);
      expect(world.fake.typed).toEqual([]);
    });
  });

  it("clears what it typed and fails, the focus looked for once more and never an insert without it, when the focus moves or the page navigates as it types", async () => {
    // A navigation at the password's focus comes before its insert, so the box's look at the documents stops it there: nothing of the password went in.
    const moves: [string, string, (fake: FakeChrome) => (element: number) => void][] = [
      [
        "the focus moved to the promo code",
        "focus_ready.page",
        (fake) => (element) => element === PASSWORD && Object.assign(fake, { focus: { frameId: "F2", element: PROMO } }),
      ],
      ["the frame navigated", "document", (fake) => (element) => element === PASSWORD && fake.navigate("F2")],
    ];
    for (const [what, detail, move] of moves) {
      const world = await box();
      const page = String((await world.run("observe")).text);
      const offer = await offered(world, nodeIn(page, "password", "Password"));
      world.fake.onFocus = move(world.fake);
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }), what).toEqual({
        outcome: "failed",
        code: "changed",
        detail,
      });
      expect(
        world.fake.typed.map((each) => each.element),
        what,
      ).toEqual([EMAIL]);
      if (!what.includes("navigated")) {
        expect(world.fake.element(EMAIL).value, what).toBe("");
        expect(world.fake.element(PASSWORD).value, what).toBe("");
        expect(world.fake.element(PROMO).value, what).toBe("");
      }
      // What it typed before the change is wiped from results all the same, and the fields stay shut.
      const after = String((await world.run("observe")).text);
      expect(after, what).not.toContain("ana@example.com");
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }), what).toMatchObject({ code: "not_found" });
    }
  });

  it("says what held the focus when the field could not be made ready, and types nothing and sends no key after it", async () => {
    const active = "document.activeElement";
    const gone = 30_000;
    const cases: [string, string, (fake: FakeChrome) => void][] = [
      [
        "another element of the field's document",
        "focus_ready.page",
        (fake) => {
          fake.onFocus = () => Object.assign(fake, { focus: { frameId: "F2", element: PROMO } });
        },
      ],
      [
        "Chrome refused the focus on the field",
        "focus_ready.refused",
        (fake) => {
          fake.fails = (method) => method === "DOM.focus";
        },
      ],
      [
        "no element has the focus",
        "focus_ready.none",
        (fake) => {
          fake.onFocus = () => Object.assign(fake, { focus: undefined });
        },
      ],
      [
        "the box's select script threw",
        "focus_ready.script",
        (fake) => {
          fake.fails = (method, params) => method === "Runtime.callFunctionOn" && String(params.functionDeclaration).includes("this.select()");
        },
      ],
      [
        "where the focus is could not be read (no world to read it in)",
        "focus_ready.unreadable",
        (fake) => {
          fake.fails = (method, params) => method === "Page.createIsolatedWorld" || (method === "Runtime.evaluate" && params.expression === active);
        },
      ],
      [
        "a frame the box has no session for and can't read holds the focus",
        "focus_ready.frame_unreachable",
        (fake) => {
          fake.frames
            .get("T1")
            ?.elements.set(gone, { nodeName: "IFRAME", attributes: [], value: "", connected: true, name: () => "Menu", holds: "F3", closed: true });
          fake.frames.set("F3", {
            frameId: "F3",
            session: "S9",
            loaderId: "L3",
            url: "https://menu.example.org/",
            origin: "https://menu.example.org",
            parentId: "T1",
            title: () => "Menu",
            elements: new Map([[gone + 1, { nodeName: "BUTTON", attributes: [], value: "", connected: true, name: () => "Fill" }]]),
          });
          fake.unreachable.add("F3");
          fake.onFocus = () => Object.assign(fake, { focus: { frameId: "F3", element: gone + 1 } });
        },
      ],
      [
        "a frame of another origin the box can read holds the focus",
        "focus_ready.frame_cross",
        (fake) => {
          fake.frames.get("T1")?.elements.set(gone, { nodeName: "IFRAME", attributes: [], value: "", connected: true, name: () => "Captcha", holds: "F3" });
          fake.frames.set("F3", {
            frameId: "F3",
            session: "S1",
            loaderId: "L3",
            url: "https://captcha.example.org/",
            origin: "https://captcha.example.org",
            parentId: "T1",
            title: () => "Captcha",
            elements: new Map([[gone + 1, { nodeName: "BUTTON", attributes: [], value: "", connected: true, name: () => "Check" }]]),
          });
          fake.onFocus = () => Object.assign(fake, { focus: { frameId: "F3", element: gone + 1 } });
        },
      ],
    ];
    for (const [what, detail, arrange] of cases) {
      const world = await box();
      const page = String((await world.run("observe")).text);
      const offer = await offered(world, nodeIn(page, "password", "Password"));
      arrange(world.fake);
      world.fake.sent.length = 0;
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }), what).toEqual({ outcome: "failed", code: "changed", detail });
      // Nothing was inserted and no key sent for the field once its focus could not be found on it.
      expect(world.fake.typed, what).toEqual([]);
      expect(world.fake.sent, what).not.toContain("Input.insertText");
      expect(world.fake.keys, what).toEqual([]);
      expect(world.fake.element(EMAIL).value, what).toBe("");
      expect(world.fake.element(PASSWORD).value, what).toBe("");
    }
  });

  it("reads where the focus is without sending any input, only after the last try, and says nothing of the page", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    world.fake.onFocus = () => Object.assign(world.fake, { focus: { frameId: "F2", element: PROMO } });
    let focuses = 0;
    world.fake.fails = (method) => {
      focuses += method === "DOM.focus" ? 1 : 0;
      return false;
    };
    world.fake.sent.length = 0;
    const answer = await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") });
    expect(answer).toEqual({ outcome: "failed", code: "changed", detail: "focus_ready.page" });
    // Two tries of the field, and the read after them sends neither a focus nor a key nor an insert.
    expect(focuses).toBe(2);
    expect(world.fake.sent.filter((method) => method.startsWith("Input."))).toEqual([]);
    expect(JSON.stringify(answer)).not.toMatch(/example|promo|Promo|@/u);
  });

  it("types nothing into a password field the page made unusable after the offer, and clears what it typed when that happens mid-fill", async () => {
    const early = await box();
    const earlyPage = String((await early.run("observe")).text);
    const earlyOffer = await offered(early, nodeIn(earlyPage, "password", "Password"));
    early.fake.unusable.add(PASSWORD);
    expect(await early.run("fill", { fill: earlyOffer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({
      outcome: "refused",
      code: "changed",
      detail: "nodes",
    });
    expect(early.fake.typed).toEqual([]);

    const late = await box();
    const latePage = String((await late.run("observe")).text);
    const lateOffer = await offered(late, nodeIn(latePage, "password", "Password"));
    late.fake.onInsert = (at) => at === EMAIL && late.fake.unusable.add(PASSWORD);
    expect(await late.run("fill", { fill: lateOffer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "nodes",
    });
    expect(late.fake.typed.map((each) => each.element)).toEqual([EMAIL]);
    expect(late.fake.element(EMAIL).value).toBe("");
    expect(late.fake.element(PASSWORD).value).toBe("");
  });

  it("marks and offers nothing for a field in a frame a person cannot use, however usable the field is in its own document", async () => {
    const world = await box();
    expect(String((await world.run("observe", {}, 29)).text)).toMatch(/password "Password"[^\n]*fills-password/);
    world.fake.unusable.add(FRAME);
    const page = String((await world.run("observe", {}, 29)).text);
    expect(page).not.toContain("fills-");
    expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "password", "Password") })).toMatchObject({ outcome: "refused", code: "wrong_kind" });
  });

  it("marks and offers nothing when the walk up from a field cannot reach the page", async () => {
    const world = await box();
    world.fake.noOwner = true;
    const page = String((await world.run("observe", {}, 29)).text);
    expect(page).not.toContain("fills-");
    expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "password", "Password") })).toMatchObject({ outcome: "refused", code: "wrong_kind" });
  });

  it("stops a fill and clears what it typed when the insert itself made the field unusable, and says it filled nothing", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    world.fake.onInsert = (at) => at === PASSWORD && world.fake.unusable.add(PASSWORD);
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({ outcome: "failed", code: "changed", detail: "nodes" });
    expect(world.fake.element(EMAIL).value).toBe("");
    expect(world.fake.element(PASSWORD).value).toBe("");
  });

  it("names where the focus was lost: focus_insert when it moves just before the insert, stale when the element the gate was armed on changed", async () => {
    const words: [string, string, (fake: FakeChrome) => void][] = [
      ["focus_insert", "the focus went to the promo code", (fake) => Object.assign(fake, { focus: { frameId: "F2", element: PROMO } })],
      [
        "stale",
        "the password field changed its id as the gate was armed on it",
        (fake) => {
          fake.beforeArm = () => {
            fake.beforeArm = undefined;
            Object.assign(fake.element(PASSWORD), { attributes: ["type", "password", "id", "other", "name", "password"] });
          };
        },
      ],
    ];
    for (const [detail, what, move] of words) {
      const world = await box();
      const page = String((await world.run("observe")).text);
      const offer = await offered(world, nodeIn(page, "password", "Password"));
      // After the username's insert the box asks whether the username is still usable, then whether the password is, before it makes it ready and again
      // just before its insert: the third question is the moment the page acts.
      let asked = 0;
      world.fake.onUsable = () => {
        if (world.fake.typed.length === 1 && ++asked === 3) {
          world.fake.onUsable = undefined;
          move(world.fake);
        }
      };
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }), what).toEqual({ outcome: "failed", code: "changed", detail });
      expect(world.fake.element(PASSWORD).value, what).toBe("");
    }
  });

  it("types nothing the key gate stops: a text that arrives where the focus went just before the insert goes nowhere", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    // The box found the focus on the password and armed the gate there; the page then moves the focus, as the insert is on its way.
    world.fake.beforeInsert = () => {
      if (world.fake.focus?.element === PASSWORD) {
        Object.assign(world.fake, { focus: { frameId: "F2", element: PROMO } });
      }
    };
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({ outcome: "failed", code: "changed", detail: "gate" });
    expect(world.fake.element(PASSWORD).value).toBe("");
    expect(world.fake.element(PROMO).value).toBe("");
    // The gate is off again, whichever way the fill ended.
    expect(world.fake.gate.on).toBe(false);
  });

  it("says after_insert only when every insert was made and the document the field was in is gone", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    world.fake.onInsert = (at) => at === PASSWORD && world.fake.navigate("F2");
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "after_insert",
    });
    expect(world.fake.typed.map((each) => each.element)).toEqual([EMAIL, PASSWORD]);
    // the top-level page replaced, the frame with it
    const top = await box();
    const topPage = String((await top.run("observe")).text);
    const topOffer = await offered(top, nodeIn(topPage, "password", "Password"));
    top.fake.onInsert = (at) => at === PASSWORD && Object.assign(top.fake.frame("T1"), { loaderId: "L7" });
    expect(await top.run("fill", { fill: topOffer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "after_insert",
    });
  });

  it("says no after_insert when the page's gate stopped the last text and the document went too: it was never typed", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    world.fake.beforeInsert = () => {
      if (world.fake.focus?.element === PASSWORD) {
        world.fake.navigate("F2");
      }
    };
    const filled = await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") });
    expect(filled).toMatchObject({ outcome: "failed", code: "changed" });
    expect(filled.detail).not.toBe("after_insert");
    expect(world.fake.element(PASSWORD).value).toBe("");
  });

  it("names the step, never after_insert, when the box emptied fields still on the page: the focus moved after the last insert", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    world.fake.onInsert = (at) => at === PASSWORD && Object.assign(world.fake, { focus: { frameId: "F2", element: PROMO } });
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "focus_after",
    });
    expect(world.fake.element(EMAIL).value).toBe("");
    expect(world.fake.element(PASSWORD).value).toBe("");
  });

  it("fills a sign-in page whose address changes within its document as it takes the login: the page going on, the same document and origin", async () => {
    const changes: [string, (world: Box) => void][] = [
      [
        "at the password's focus",
        (world) => (world.fake.onFocus = (at) => at === PASSWORD && Object.assign(world.fake.frame("F2"), { url: "https://login.example.com/next" })),
      ],
      [
        "after the password's insert",
        (world) => (world.fake.onInsert = (at) => at === PASSWORD && Object.assign(world.fake.frame("F2"), { url: "https://login.example.com/next" })),
      ],
    ];
    for (const [what, change] of changes) {
      const world = await box();
      const page = String((await world.run("observe")).text);
      const offer = await offered(world, nodeIn(page, "password", "Password"));
      change(world);
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") }), what).toEqual({ text: JSON.stringify({ filled: 2 }) });
      expect(world.fake.element(EMAIL).value, what).toBe("ana@example.com");
    }
  });

  it("names the focus, never after_insert, for a login whose page left after the username's insert: its password never went in", async () => {
    const login = await box();
    const loginPage = String((await login.run("observe")).text);
    const loginOffer = await offered(login, nodeIn(loginPage, "password", "Password"));
    login.fake.onInsert = (at) => at === EMAIL && login.fake.navigate("F2");
    expect(await login.run("fill", { fill: loginOffer?.fill, sealed: sealOf("open-fill-saved") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "focus_after",
    });
    expect(login.fake.typed.map((each) => each.element)).toEqual([EMAIL]);
  });
});

describe("a code group", () => {
  it("shuts every field of the group once one is secret-class, and is offered whole with its parts on a connection of minor 9 alone", async () => {
    const world = await box(codeGroup(6));
    const page = String((await world.run("observe")).text);
    expect(await world.run("type", { ...nodeIn(page, "textbox", "Digit 3"), text: "4" })).toMatchObject({ outcome: "refused", code: "secret_field" });
    const first = nodeIn(page, "textbox", "Verification code");
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...first }, 9)).text));
    expect(offer).toMatchObject({ field: "code", username: false, parts: 6, origin: "https://login.example.com" });
    const older = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...first }, 7)).text));
    expect(older).toMatchObject({ field: "code" });
    expect(older).not.toHaveProperty("parts");
  });

  it("types the code one character a field, each field shut and the code wiped from every result after", async () => {
    const world = await box(codeGroup(6));
    const echo = world.fake.frame("F2").elements.get(ECHO);
    Object.assign(echo ?? {}, { name: () => `Checking ${digits(world, 6).join("")}` });
    const page = String((await world.run("observe")).text);
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Verification code") }, 9)).text));
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({ text: JSON.stringify({ filled: 6 }) });
    expect(world.fake.typed).toEqual([..."482913"].map((text, at) => ({ element: DIGIT + at + 1, text })));
    expect(digits(world, 6)).toEqual([..."482913"]);
    const after = String((await world.run("observe")).text);
    expect(after).not.toMatch(/4\D?8\D?2\D?9\D?1\D?3/);
    expect(after).toContain('text "Checking [secret]"');
    expect(after).toMatch(/e\d+ textbox "Digit 6" \[filled\]/);
  });

  it("refuses a code whose length isn't the group's with code_parts before anything is typed, and tries the fill once", async () => {
    const world = await box(codeGroup(5));
    const page = String((await world.run("observe")).text);
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Verification code") }, 9)).text));
    expect(offer?.parts).toBe(5);
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({ outcome: "refused", code: "code_parts" });
    expect(world.fake.typed).toEqual([]);
    expect(world.fake.keys).toEqual([]);
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toMatchObject({ code: "not_found" });
  });

  it("is no group past 8 fields: the code's field is offered alone and the whole code goes in it", async () => {
    const world = await box(codeGroup(9));
    const page = String((await world.run("observe")).text);
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Verification code") }, 9)).text));
    expect(offer).not.toHaveProperty("parts");
    expect(await world.run("type", { ...nodeIn(page, "textbox", "Digit 3"), text: "4" })).not.toMatchObject({ code: "secret_field" });
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({ text: JSON.stringify({ filled: 1 }) });
    expect(world.fake.typed.at(-1)).toEqual({ element: DIGIT + 1, text: "482913" });
  });

  it("says after_insert when the page navigates to another document once the last digit is in", async () => {
    const world = await box(codeGroup(6));
    const page = String((await world.run("observe")).text);
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Verification code") }, 9)).text));
    world.fake.onInsert = (element) => element === DIGIT + 6 && world.fake.navigate("F2");
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "after_insert",
    });
    expect(world.fake.typed).toHaveLength(6);
  });

  it("names the document step, never after_insert, when the group's address changes in the same document before the last digit's insert", async () => {
    // The change lands at digit 6's focus, which the box's focus check lets through; every insert is made, and the document is the same one.
    const world = await box(codeGroup(6));
    const page = String((await world.run("observe")).text);
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Verification code") }, 9)).text));
    world.fake.onFocus = (element) => element === DIGIT + 6 && Object.assign(world.fake.frame("F2"), { url: "https://login.example.com/next" });
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "document",
    });
    expect(digits(world, 6)).toEqual(["", "", "", "", "", ""]);
  });

  it("fills a code's one field whose page moved the focus off it after the insert: the code went in and the page is going on", async () => {
    const world = await box(codeGroup(9));
    const page = String((await world.run("observe")).text);
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Verification code") }, 9)).text));
    expect(offer).not.toHaveProperty("parts");
    world.fake.onInsert = () => Object.assign(world.fake, { focus: { frameId: "F2", element: EMAIL } });
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({ text: JSON.stringify({ filled: 1 }) });
    expect(world.fake.element(DIGIT + 1).value).not.toBe("");
  });

  it("clears every field it typed and fails changed when the frame navigates between two of them", async () => {
    const world = await box(codeGroup(6));
    const page = String((await world.run("observe")).text);
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Verification code") }, 9)).text));
    world.fake.onFocus = (element) => {
      if (element === DIGIT + 3) {
        Object.assign(world.fake.frame("F2"), { url: "https://login.example.com/next" });
      }
    };
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "document",
    });
    expect(digits(world, 6)).toEqual(["", "", "", "", "", ""]);
    expect(world.fake.typed.map((each) => each.element)).toEqual([DIGIT + 1, DIGIT + 2, DIGIT + 3]);
  });
});

// Change `typed-one-time-code`: a lab call (`code: true`, minor 40) types into a field that is a one-time code's and into no other secret-class field.
describe("typing a one-time code", () => {
  const Lab = 40;
  const named = async (fake: FakeChrome, element: number, attributes: string[], name: string): Promise<Box> => {
    fake.frame("F2").elements.set(element, { nodeName: "INPUT", attributes, value: "", connected: true, name: () => name });
    return box(fake);
  };

  it("types text and keys into an autocomplete one-time-code field, and into it alone of the code's fields, where the default call is refused", async () => {
    const world = await box();
    const page = String((await world.run("observe", {}, Lab)).text);
    const code = nodeIn(page, "textbox", "One-time code");
    expect(await world.run("type", { ...code, text: "482913" }, Lab)).toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(await world.run("press", { keys: "4", ...code }, Lab)).toMatchObject({ outcome: "refused", code: "secret_field" });
    // The argument counts only on a connection that offers it.
    expect(await world.run("type", { ...code, text: "482913", code: true }, Lab - 1)).toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(world.fake.typed).toEqual([]);
    expect(await world.run("type", { ...code, text: "482913", code: true }, Lab)).toMatchObject({ text: expect.stringContaining("Typed 6 characters") });
    expect(world.fake.keys).toEqual([..."482913"]);
    const pressed = await world.run("press", { keys: "7", ...code, code: true }, Lab);
    expect(pressed.text).toContain("Pressed a key on");
    expect(pressed.text).not.toContain("Pressed 7");
    expect(String(pressed.text).split("\n")[0]).not.toContain("7");
    expect(world.fake.keys.at(-1)).toBe("7");
    // A key that only moves is named as ever, and a press without the argument is as it was.
    expect((await world.run("press", { keys: "tab", ...code, code: true }, Lab)).text).toContain("Pressed tab on");
  });

  it("never types into a password's or a card's field, by text or by key, and a field the page made a password after the box saw a code is shut", async () => {
    const world = await box();
    const page = String((await world.run("observe", {}, Lab)).text);
    for (const [role, name] of [
      ["password", "Password"],
      ["textbox", "Card number"],
    ] as const) {
      const node = nodeIn(page, role, name);
      expect(await world.run("type", { ...node, text: "482913", code: true }, Lab)).toMatchObject({ outcome: "refused", code: "secret_field" });
      expect(await world.run("press", { keys: "4", ...node, code: true }, Lab)).toMatchObject({ outcome: "refused", code: "secret_field" });
    }
    expect(world.fake.keys).toEqual([]);
    expect(world.fake.typed).toEqual([]);
    // The code's field once typed into, turned into a password by the page: the same ref is shut.
    const code = nodeIn(page, "textbox", "One-time code");
    expect(await world.run("type", { ...code, text: "1", code: true }, Lab)).toMatchObject({ text: expect.stringContaining("Typed 1 characters") });
    world.fake.element(CODE).attributes = ["type", "password", "id", "otp", "autocomplete", "one-time-code"];
    expect(await world.run("type", { ...code, text: "2", code: true }, Lab)).toMatchObject({ outcome: expect.stringMatching(/refused|failed/) });
    expect(world.fake.keys).toEqual(["1"]);
  });

  it.each([
    ["a PIN", ["id", "pin"], "PIN"],
    ["a token", ["id", "tok"], "API token"],
    ["a card's verification code", ["id", "cv", "autocomplete", "one-time-code"], "Card verification code"],
    ["a card's security code", ["id", "cvc", "autocomplete", "cc-csc"], "Security code"],
  ])("keeps %s shut to a call that may type a code", async (_name, attributes, label) => {
    const world = await named(signIn(), 40, attributes, label);
    const page = String((await world.run("observe", {}, Lab)).text);
    expect(await world.run("type", { ...nodeIn(page, "textbox", label), text: "1234", code: true }, Lab)).toMatchObject({
      outcome: "refused",
      code: "secret_field",
    });
    expect(world.fake.typed).toEqual([]);
  });

  it("types into every field of a split code group, and the group is shut again to a call without the argument", async () => {
    const world = await box(codeGroup(6));
    const page = String((await world.run("observe", {}, Lab)).text);
    const third = nodeIn(page, "textbox", "Digit 3");
    expect(await world.run("type", { ...third, text: "4" }, Lab)).toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(await world.run("type", { ...third, text: "4", code: true }, Lab)).toMatchObject({ text: expect.stringContaining("Typed 1 characters") });
    expect(world.fake.keys).toEqual(["4"]);
    const first = nodeIn(page, "textbox", "Verification code");
    expect(await world.run("type", { ...first, text: "9", code: true }, Lab)).toMatchObject({ text: expect.stringContaining("Typed 1 characters") });
  });

  it("keeps the other boxes of a group that holds a password's field shut", async () => {
    const fake = codeGroup(4);
    fake.frame("F2").elements.set(DIGIT + 3, {
      nodeName: "INPUT",
      attributes: ["id", "d3", "type", "password", "maxlength", "1"],
      value: "",
      connected: true,
      name: () => "Digit 3",
    });
    const world = await box(fake);
    const page = String((await world.run("observe", {}, Lab)).text);
    for (const [role, name] of [
      ["textbox", "Digit 2"],
      ["password", "Digit 3"],
      ["textbox", "Digit 4"],
    ] as const) {
      expect(await world.run("type", { ...nodeIn(page, role, name), text: "4", code: true }, Lab)).toMatchObject({ outcome: "refused", code: "secret_field" });
    }
    expect(world.fake.keys).toEqual([]);
  });
});

describe("a code group on a page that moves the focus on as each field fills", () => {
  const offerAt = async (world: Box, name: string, minor: number): Promise<ReturnType<typeof readBoxFillOffer>> => {
    const page = String((await world.run("observe")).text);
    return readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", name) }, minor)).text));
  };

  it("fills on a connection of minor 10, an empty field getting no delete, which would move the focus back", async () => {
    const world = await box(codeGroup(6));
    advancing(world.fake, 6);
    const offer = await offerAt(world, "Verification code", 10);
    expect(offer).toMatchObject({ field: "code", parts: 6 });
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({ text: JSON.stringify({ filled: 6 }) });
    expect(digits(world, 6)).toEqual([..."482913"]);
    expect(world.fake.typed.map((each) => each.element)).toEqual([1, 2, 3, 4, 5, 6].map((at) => DIGIT + at));
    expect(world.fake.keys).toEqual([]);
    expect(String((await world.run("observe")).text)).toMatch(/e\d+ textbox "Digit 4" \[filled\]/);
  });

  it("still selects and deletes what a field holds before its insert", async () => {
    const world = await box(codeGroup(6));
    advancing(world.fake, 6);
    world.fake.element(DIGIT + 4).value = "7";
    const offer = await offerAt(world, "Verification code", 10);
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({ text: JSON.stringify({ filled: 6 }) });
    expect(digits(world, 6)).toEqual([..."482913"]);
    expect(world.fake.keys).toEqual(["select", "Backspace"]);
  });

  it("fails changed as before on a connection of minor 9", async () => {
    const world = await box(codeGroup(6));
    advancing(world.fake, 6);
    const offer = await offerAt(world, "Verification code", 9);
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({
      outcome: "failed",
      code: "changed",
      detail: "focus_after",
    });
    expect(digits(world, 6)).toEqual(["", "", "", "", "", ""]);
  });

  it("clears what it typed and fails changed when the focus jumps anywhere but the group's next field", async () => {
    for (const [what, to] of [
      ["another field", () => EMAIL],
      ["a field past the next", (digit: number) => DIGIT + digit + 2],
      ["the field before", (digit: number) => DIGIT + digit - 1],
    ] as const) {
      const world = await box(codeGroup(6));
      advancing(world.fake, 6, (digit) => (digit === 2 ? to(digit) : DIGIT + digit + 1));
      const offer = await offerAt(world, "Verification code", 10);
      expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") }), what).toEqual({
        outcome: "failed",
        code: "changed",
        detail: "focus_after",
      });
      expect(digits(world, 6), what).toEqual(["", "", "", "", "", ""]);
      expect(
        world.fake.typed.map((each) => each.element),
        what,
      ).toEqual([DIGIT + 1, DIGIT + 2]);
    }
  });

  it("offers the whole group for a field of no kind of its own, as the model's typing into it opens a code's request, on minor 10 alone", async () => {
    const world = await box(codeGroup(6));
    advancing(world.fake, 6);
    const page = String((await world.run("observe")).text);
    const third = nodeIn(page, "textbox", "Digit 3");
    expect(await world.run("type", { ...third, text: "4" })).toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(await world.run("fill_offer", { run: RUN, ...third }, 9)).toEqual({ outcome: "refused", code: "wrong_kind" });
    const offer = readBoxFillOffer(String((await world.run("fill_offer", { run: RUN, ...third }, 10)).text));
    expect(offer).toMatchObject({ field: "code", username: false, parts: 6, origin: "https://login.example.com" });
    expect(await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-code") })).toEqual({ text: JSON.stringify({ filled: 6 }) });
    expect(digits(world, 6)).toEqual([..."482913"]);

    // The field the focus is in, without a ref, the same.
    world.fake.focus = { frameId: "F2", element: DIGIT + 5 };
    expect(readBoxFillOffer(String((await world.run("fill_offer", { run: RUN }, 10)).text))).toMatchObject({ field: "code", parts: 6 });
  });

  it("gives no kind to a field of a group whose fields say nothing of a code", async () => {
    const world = await box(codeGroup(6, "cc-csc"));
    const page = String((await world.run("observe")).text);
    const third = nodeIn(page, "textbox", "Digit 3");
    expect(await world.run("type", { ...third, text: "4" })).toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(await world.run("fill_offer", { run: RUN, ...third }, 10)).toEqual({ outcome: "refused", code: "wrong_kind" });
    expect(await world.run("fill_offer", { run: RUN, ...nodeIn(page, "textbox", "Promo code") }, 10)).toEqual({ outcome: "refused", code: "wrong_kind" });
  });
});

describe("a fill through the crypto core", () => {
  it("opens what a device sealed to the fill key the core made for the box, and types it; once its task's fills end, the key is gone", async () => {
    const world = await box(signIn(), NOW, await loadFillerCore());
    const device = SyloCrypto.instantiate(await loadModule(), { environment: "production" });
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    const key = decodeBase64url(String(offer?.key)) ?? new Uint8Array();
    const fill = decodeBase64url(String(offer?.fill)) ?? new Uint8Array();
    expect(device.checkFillKey({ key, run: RUN })).toMatchObject({ ok: true, run: RUN, start: START });
    const now = Date.now();
    const contents = { kind: "login", origins: [String(offer?.origin)], top: String(offer?.top), exp: now + 5 * 60_000 } as const;
    const sealed = device.sealFill({ key, run: RUN, fill, contents: { ...contents, username: "ana@example.com", password: "Tr0ub4dor&3" }, now });
    if (!sealed.ok) {
      throw new Error(`the device sealed nothing: ${sealed.code}`);
    }
    expect(await world.run("fill", { fill: offer?.fill, sealed: encodeBase64url(sealed.sealed) })).toEqual({ text: JSON.stringify({ filled: 2 }) });
    expect(world.fake.typed.map((each) => each.text)).toEqual(["ana@example.com", "Tr0ub4dor&3"]);

    // The same seal for a newer offer of the run's is for another fill: the core refuses it.
    const again = await offered(world, nodeIn(page, "password", "Password"));
    expect(await world.run("fill", { fill: again?.fill, sealed: encodeBase64url(sealed.sealed) })).toEqual({
      outcome: "refused",
      code: "bad_seal",
      detail: "wrong_context",
    });
    // A key the run's end dropped opens nothing: the next offer is to a new key.
    await world.run("fill_end", { run: RUN });
    const after = await offered(world, nodeIn(page, "password", "Password"));
    expect(after?.key).not.toBe(offer?.key);
  });

  it("keeps a pending fill for as long as its request lives: a seal made 25 minutes after the offer still types, and the seal's own time still rules", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const world = await box(signIn(), NOW, await loadFillerCore());
      const device = SyloCrypto.instantiate(await loadModule(), { environment: "production" });
      const page = String((await world.run("observe")).text);
      const offer = await offered(world, nodeIn(page, "password", "Password"));
      const key = decodeBase64url(String(offer?.key)) ?? new Uint8Array();
      const fill = decodeBase64url(String(offer?.fill)) ?? new Uint8Array();
      // the person was away for 25 minutes: the device seals again, to the same fill, with a time of its own
      vi.setSystemTime(Date.now() + 25 * 60_000);
      const now = Date.now();
      const contents = { kind: "login", origins: [String(offer?.origin)], top: String(offer?.top), exp: now + 5 * 60_000 } as const;
      const sealed = device.sealFill({ key, run: RUN, fill, contents: { ...contents, username: "ana@example.com", password: "Tr0ub4dor&3" }, now });
      if (!sealed.ok) {
        throw new Error(`the device sealed nothing: ${sealed.code}`);
      }
      expect(await world.run("fill", { fill: offer?.fill, sealed: encodeBase64url(sealed.sealed) })).toEqual({ text: JSON.stringify({ filled: 2 }) });

      // a seal made before the wait is refused for its own time (it is found, so not `not_found`), and tried once
      const second = await offered(world, nodeIn(page, "password", "Password"));
      const secondFill = decodeBase64url(String(second?.fill)) ?? new Uint8Array();
      const old = device.sealFill({
        key,
        run: RUN,
        fill: secondFill,
        contents: { ...contents, exp: now - 20 * 60_000 + 5 * 60_000, username: "ana@example.com", password: "Tr0ub4dor&3" },
        now: now - 20 * 60_000,
      });
      if (!old.ok) {
        throw new Error(`the device sealed nothing: ${old.code}`);
      }
      expect(await world.run("fill", { fill: second?.fill, sealed: encodeBase64url(old.sealed) })).toMatchObject({ code: "bad_seal", detail: "expired" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a code, a login without a username or a record without them, and nothing once its key is dropped", async () => {
    const core = await loadFillerCore();
    const key = core.makeKey(RUN, START);
    const device = SyloCrypto.instantiate(await loadModule(), { environment: "production" });
    const fill = new Uint8Array(16).fill(7);
    const now = Date.now();
    const place = { origin: "https://login.example.com", top: "https://www.example.com", now } as const;
    const base = { origins: [place.origin], top: place.top, exp: now + 60_000 } as const;
    const seal = (contents: Parameters<SyloCrypto["sealFill"]>[0]["contents"]): Uint8Array => {
      const sealed = device.sealFill({ key: key.key, run: RUN, fill, contents, now });
      if (!sealed.ok) {
        throw new Error(`the device sealed nothing: ${sealed.code}`);
      }
      return sealed.sealed;
    };
    const code = seal({ kind: "code", ...base, code: "482913" });
    expect(key.open({ ...place, fill, field: "code", sealed: code })).toEqual({ ok: true, fill: { kind: "code", code: "482913" } });
    const typed = seal({ kind: "login", ...base, password: "pw-48291" });
    expect(key.open({ ...place, fill, field: "password", sealed: typed })).toEqual({ ok: true, fill: { kind: "login", password: "pw-48291" } });
    expect(key.open({ ...place, fill, field: "password", sealed: code })).toEqual({ ok: false, code: "wrong_kind" });
    key.drop();
    expect(() => key.open({ ...place, fill, field: "password", sealed: typed })).toThrow();
    expect(() => core.makeKey(RUN, "short")).toThrow();
  });
});

describe("the wipe", () => {
  it("takes a password or code of 4 code points or more, never a shorter one", () => {
    filledValues.add("abc");
    filledValues.add("hunter2");
    expect(filledValues.wipe("abc hunter2 hunter")).toBe("abc [secret] hunter");
  });

  it("takes a value of digits in its digits' other groupings, with one separator of any kind between two", () => {
    filledValues.add("4829 13");
    expect(filledValues.wipe("482913, 48-29-13, 4 8 2 9 1 3 and 48  2913")).toBe("[secret], [secret], [secret] and 48  2913");
  });

  it("is gone once the box forgets, as it does when it stops", () => {
    filledValues.add("hunter2");
    filledValues.forget();
    expect(filledValues.wipe("hunter2")).toBe("hunter2");
    expect(decodeBase64url(encodeBase64url(FILL_ID))).toEqual(FILL_ID);
  });
});

describe("a window's still", () => {
  const Thumb = 18;
  const thumb = async (world: Box, args: Record<string, unknown> = {}): ReturnType<Box["run"]> => world.run("window_thumb", args, Thumb);

  it("pictures the window's page at the width asked, scrolled as it is, in the box's memory, and touches nothing of Chrome's", async () => {
    const world = await box();
    const before = world.fake.sent.length;
    const answer = await thumb(world);
    const still = readBoxWindowThumb(String(answer.text));
    expect(still).toMatchObject({ window: "w1", tab: "t1", w: 128, h: 72 });
    expect(still?.data.length).toBe(6000);
    expect(world.fake.shots).toEqual([
      {
        format: "jpeg",
        quality: 40,
        clip: { x: 0, y: 40, width: 1280, height: 720, scale: 0.1 },
        captureBeyondViewport: false,
        fromSurface: true,
      },
    ]);
    // The frame trees read before and after, the viewport and the picture: nothing brings a window or a tab to the front, moves the focus or touches the page.
    expect(world.fake.sent.slice(before)).toEqual(["Page.getFrameTree", "Page.getLayoutMetrics", "Page.captureScreenshot", "Page.getFrameTree"]);
    expect(readBoxWindowThumb(String((await thumb(world, { width: 256 })).text))).toMatchObject({ w: 256, h: 144 });
    expect(world.fake.shots.at(-1)).toMatchObject({ clip: { scale: 0.2 } });
  });

  it("takes the picture again at the scale that gives the width asked when the screen's pixel ratio made it wider", async () => {
    const world = await box();
    world.fake.pixelRatio = 1.5;
    const still = readBoxWindowThumb(String((await thumb(world, { width: 256 })).text));
    expect(still).toMatchObject({ w: 256 });
    expect(world.fake.shots).toHaveLength(2);
    expect(world.fake.shots[1]).toMatchObject({ clip: { scale: expect.closeTo(0.2 / 1.5, 3) } });
    // The ratio is learned: the next picture, of any width, is taken once.
    expect(readBoxWindowThumb(String((await thumb(world, { width: 128 })).text))).toMatchObject({ w: 128 });
    expect(world.fake.shots).toHaveLength(3);
  });

  it("keeps a tall page within 1024 pixels by taking the top of it, and a picture within 12288 bytes by lowering the quality", async () => {
    const world = await box();
    const sizes = new Map([
      [40, 20_000],
      [30, 13_000],
      [22, 9000],
    ]);
    world.fake.shotSize = (quality) => sizes.get(quality) ?? 1;
    const still = readBoxWindowThumb(String((await thumb(world)).text));
    expect(still?.data.length).toBe(9000);
    expect(world.fake.shots.map((shot) => shot.quality)).toEqual([40, 30, 22]);
    world.fake.shotSize = () => 12_289;
    expect(await thumb(world)).toMatchObject({ outcome: "failed", code: "too_large" });
    // A page taller than the picture may be takes its top: 1024 pixels at the scale the width gives.
    world.fake.shotSize = () => 6000;
    world.fake.viewport = { width: 400, height: 8000 };
    expect(readBoxWindowThumb(String((await thumb(world, { width: 100 })).text))).toMatchObject({ w: 100, h: 1024 });
    expect(world.fake.shots.at(-1)).toMatchObject({ clip: { width: 400, height: 4096, scale: 0.25 } });
  });

  it("is an op of minor 18 and later, and a box lists it", async () => {
    const world = await box();
    expect(await world.run("window_thumb", {}, 17)).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(world.runtime.ops).toContain("window_thumb");
    expect(world.fake.shots).toEqual([]);
  });

  it("starts no Chrome for a still: with none running there is no window to picture", async () => {
    const world = await box();
    world.fake.open = false;
    const before = world.fake.sent.length;
    expect(await thumb(world)).toEqual({ outcome: "refused", code: "not_found" });
    expect(world.fake.sent.length).toBe(before);
    expect(world.fake.shots).toEqual([]);
  });

  it("refuses a window that isn't there", async () => {
    const world = await box();
    expect(await thumb(world, { window: "w2" })).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(world.fake.shots).toEqual([]);
  });

  it("refuses a page that holds a secret-class field it found, whether the field holds something or not, and takes one again once the document is gone", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    nodeIn(page, "password", "Password");
    expect(await thumb(world)).toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(world.fake.shots).toEqual([]);
    // The page moves on to another document: nothing of the old one counts.
    world.fake.frame("F2").loaderId = "L9";
    world.fake.frame("T1").loaderId = "L8";
    expect(await thumb(world)).toHaveProperty("text");
    expect(world.fake.shots).toHaveLength(1);
  });

  it("pictures a page whose found secret-class fields are not on show, and refuses it once one is, whatever paints over it", async () => {
    const world = await box();
    nodeIn(String((await world.run("observe")).text), "password", "Password");
    // The page's password, code and card fields all lay out no box (a menu not open), sit left of the page or below the visible area: none is in a picture.
    const lay = (laid: number[][] | "none"): void => {
      for (const field of [PASSWORD, CODE, CARD]) {
        world.fake.boxes.set(field, laid === "none" ? laid : laid.map((quad) => [...quad]));
      }
    };
    for (const laid of ["none", [[-900, 0, -860, 0, -860, 20, -900, 20]], [[0, 760, 40, 760, 40, 780, 0, 780]]] as const) {
      lay(laid === "none" ? laid : laid.map((quad) => [...quad]));
      expect(await thumb(world), JSON.stringify(laid)).toHaveProperty("text");
    }
    // Any part of one inside the visible area is on show, and so is a field whose boxes can't be read.
    lay("none");
    world.fake.boxes.set(PASSWORD, [[-30, 700, 10, 700, 10, 730, -30, 730]]);
    expect(await thumb(world)).toMatchObject({ outcome: "refused", code: "secret_field" });
    lay("none");
    world.fake.fails = (method) => method === "Page.createIsolatedWorld";
    expect(await thumb(world)).toMatchObject({ outcome: "refused", code: "secret_field" });
    world.fake.fails = undefined;
    // Each of the page's code and card fields counts by itself.
    for (const field of [CODE, CARD]) {
      lay("none");
      world.fake.boxes.delete(field);
      expect(await thumb(world), String(field)).toMatchObject({ outcome: "refused", code: "secret_field" });
    }
    // One opens while the picture is taken: the picture is dropped.
    lay("none");
    world.fake.onShot = () => world.fake.boxes.delete(CODE);
    expect(await thumb(world)).toMatchObject({ outcome: "refused", code: "changed" });
  });

  it("takes a cross-site frame's field that lays out a box as on show while its frame element is, wherever the frame's own pixels put it", async () => {
    const fake = signIn({ crossSite: true });
    const world = await box(fake);
    const targetInfo = { targetId: "F2", type: "iframe", url: "https://login.example.net/form", title: "", attached: true };
    fake.emit({ method: "Target.attachedToTarget", sessionId: "S1", params: { sessionId: "S2", targetInfo, waitingForDebugger: false } });
    nodeIn(String((await world.run("observe")).text), "password", "Password");
    // Far down in the frame's own pixels, as a frame scaled down on the page would put a field that is painted: the frame element is in view, so it is on show.
    for (const field of [PASSWORD, CODE, CARD]) {
      fake.boxes.set(field, [[0, 5000, 40, 5000, 40, 5020, 0, 5020]]);
    }
    expect(await thumb(world)).toMatchObject({ outcome: "refused", code: "secret_field" });
    // The frame element is below the visible area: nothing of the frame is in a picture.
    fake.boxes.set(FRAME, [[0, 900, 400, 900, 400, 1300, 0, 1300]]);
    expect(await thumb(world)).toHaveProperty("text");
    // The frame is in view, and its fields lay out no box: none is on show.
    fake.boxes.delete(FRAME);
    for (const field of [PASSWORD, CODE, CARD]) {
      fake.boxes.set(field, "none");
    }
    expect(await thumb(world)).toHaveProperty("text");
  });

  it("refuses a page with a fill pending, and one a fill typed into, until the document goes", async () => {
    const world = await box();
    const page = String((await world.run("observe")).text);
    const offer = await offered(world, nodeIn(page, "password", "Password"));
    expect(await thumb(world)).toMatchObject({ code: "secret_field" });
    expect((await world.run("fill", { fill: offer?.fill, sealed: sealOf("open-fill-saved") })).text).toBe(JSON.stringify({ filled: 2 }));
    expect(await thumb(world)).toMatchObject({ code: "secret_field" });
    // The frame holding the form goes to another document: its fields are gone with it.
    world.fake.frame("F2").loaderId = "L9";
    expect(await thumb(world)).toHaveProperty("text");
    expect(world.fake.shots).toHaveLength(1);
  });

  it("refuses a page whose secret-class field is in a cross-site frame, read by the frame's own session", async () => {
    const fake = signIn({ crossSite: true });
    const world = await box(fake);
    const targetInfo = { targetId: "F2", type: "iframe", url: "https://login.example.net/form", title: "", attached: true };
    fake.emit({ method: "Target.attachedToTarget", sessionId: "S1", params: { sessionId: "S2", targetInfo, waitingForDebugger: false } });
    expect(await thumb(world)).toHaveProperty("text");
    fake.shots.length = 0;
    nodeIn(String((await world.run("observe")).text), "password", "Password");
    expect(await thumb(world)).toMatchObject({ code: "secret_field" });
    expect(fake.shots).toEqual([]);
  });

  it("drops a picture taken as the page moved to another document, or as a secret came to it", async () => {
    const world = await box();
    world.fake.onShot = () => {
      world.fake.frame("T1").loaderId = "L7";
    };
    expect(await thumb(world)).toMatchObject({ outcome: "refused", code: "changed" });
    world.fake.onShot = undefined;
    expect(await thumb(world)).toHaveProperty("text");
  });
});
