// A scripted Chrome of several windows for the tests of windows and holds (the browser-box spec, rules 51 and 120 to 125): the broker's own and the
// extension's, which drive the same `BrowserDriver`.
import type { CdpEvent, SendOptions } from "./cdp.ts";
import { pageScriptAnswer } from "./page-scripts.world.ts";

export interface Target {
  readonly id: string;
  readonly window: number;
  readonly session: string;
  title: string;
  url: string;
}

export interface Sent {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly sessionId: string | undefined;
}

/** The page around a node for a click's row check: see `FakeChrome.row`. */
export interface Row {
  readonly pointerEvents: "none" | "auto";
  readonly cover: { readonly tagName: string; readonly attributes?: Readonly<Record<string, string>> };
  readonly within: "parent" | "elsewhere";
  /** A wrapper between the cover and the node's parent, with these attributes. */
  readonly wrapper?: Readonly<Record<string, string>>;
}

interface FakeElement {
  readonly nodeType: 1;
  readonly tagName: string;
  readonly parentNode: FakeElement | null;
  readonly parentElement: FakeElement | null;
  readonly isContentEditable: boolean;
  readonly tabIndex: number;
  readonly type: string;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
}

function fakeElement(tagName: string, attributes: Readonly<Record<string, string>> = {}, parent: FakeElement | null = null): FakeElement {
  const values = new Map(Object.entries(attributes));
  const tabindex = values.get("tabindex");
  return {
    nodeType: 1,
    tagName,
    parentNode: parent,
    parentElement: parent,
    isContentEditable: values.get("contenteditable") === "true" || parent?.isContentEditable === true,
    tabIndex: tabindex === undefined ? -1 : Number(tabindex),
    type: values.get("type") ?? "",
    hasAttribute: (name) => values.has(name),
    getAttribute: (name) => values.get(name) ?? null,
  };
}

/** A Chrome of several windows whose tabs are blank pages: it activates the window of a tab that is pressed, opened in or activated, as Chrome does. */
export class FakeChrome {
  open = true;
  readonly sent: Sent[] = [];
  /** Called with each method as it is sent, before it is answered. */
  onSend: ((method: string) => void) | undefined;
  readonly targets = new Map<string, Target>();
  /** The window Chrome has active: where a tab made without a window goes, and what the display shows. */
  active = 1;
  /** The tab each window shows, by the target activated last in it: what the window manager names the window after. */
  readonly front = new Map<number, string>();
  /** What else happens when a page opens a tab, such as another window's page opening one at the same moment. */
  duringOpen: (() => void) | undefined;
  /** Holds the load of a page at this address's path, until the promise it names settles: Chrome says it started at once, and stopped when it has. */
  slowLoad: { readonly path: string; readonly until: Promise<void> } | undefined;
  /** The title Chrome reports for a page at an address; unset, the address's last segment. */
  titleOf: ((url: string) => string) | undefined;
  /** Holds the answer to which Chrome window a tab is in until the promise settles: a tab Chrome has announced and the driver has not yet taken in. */
  windowLookup: Promise<void> | undefined;
  /** The screen's pixels to a page's points, which a picture's width is multiplied by, and the page's width in points. */
  pixelRatio = 1;
  viewWidth = 1000;
  /** The box of every node on the page, as the four corners of a quad, and the node the page shows on top at any point. */
  quad = [10, 10, 110, 10, 110, 60, 10, 60];
  topmost = 10;
  /** Called with each mouse event as it is sent: a hover that opens a menu changes what is on top. */
  onMouse: ((type: string) => void) | undefined;
  /**
   * What is around the node (10) for a click's row check: its pointer-events, and the element on top at its middle, by its tag and attributes, in
   * the node's own parent (under a plain wrapper, or under a wrapper with these attributes) or elsewhere on the page. None: no row beside it.
   */
  row: Row | undefined;
  /** How many bytes a picture of this width at this quality is: the page's fine print costs more the wider and the better it is taken. */
  shotBytes: ((width: number, quality: number | undefined) => number) | undefined;
  // Each listener the driver and the runtime's downloads registered, as a real connection keeps them all.
  readonly #listeners = new Set<(event: CdpEvent) => void>();
  #sessions = 0;
  #frames = 0;
  #targets = 0;
  #windows = 1;

  constructor() {
    this.make(1, false);
  }

  on(listener: (event: CdpEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event: CdpEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }

  close(): void {
    this.open = false;
  }

  sentOf(method: string): Sent[] {
    return this.sent.filter((each) => each.method === method);
  }

  /** A new tab in a window, announced as Chrome announces one. */
  make(window: number, announce = true, openerId?: string): Target {
    const id = `T${++this.#targets}`;
    const target: Target = { id, window, session: "", title: "", url: "about:blank" };
    this.targets.set(id, target);
    if (announce) {
      this.#emit({
        method: "Target.targetCreated",
        params: { targetInfo: { targetId: id, type: "page", url: "about:blank", title: "", attached: false, ...(openerId === undefined ? {} : { openerId }) } },
      });
    }
    return target;
  }

  /** A page opens a tab, as a link that opens a new tab does: in its own window, which Chrome then makes the active one. */
  popup(from: string): Target {
    const opener = this.targets.get(from);
    if (opener === undefined) {
      throw new Error("no such tab");
    }
    this.active = opener.window;
    return this.make(opener.window, true, from);
  }

  /** A page opens a pop-up as a window of its own (`window.open` with a size), which Chrome makes the active one; `opener` says whether it knows its opener. */
  popupWindow(from: string, opener = true): Target {
    this.#windows += 1;
    this.active = this.#windows;
    return this.make(this.#windows, true, opener ? from : undefined);
  }

  /** A page of a pop-up window opens a link, which Chrome puts in the tabbed window it last had active: the opener is still `from`. */
  linkInto(from: string, window: number): Target {
    this.active = window;
    return this.make(window, true, from);
  }

  /** A tab goes, as it does when its page closes itself or the person closes it. */
  destroy(id: string): void {
    this.targets.delete(id);
    this.#emit({ method: "Target.targetDestroyed", params: { targetId: id } });
  }

  // A page with the title of its address's last segment, and a button when the address ends in /button.
  #nodes(target: Target | undefined): Record<string, unknown>[] {
    const root = {
      nodeId: "1",
      ignored: false,
      role: { type: "role", value: "RootWebArea" },
      name: { type: "computedString", value: target?.title ?? "" },
      childIds: ["2"],
    };
    const button = {
      nodeId: "2",
      parentId: "1",
      ignored: false,
      role: { type: "role", value: "button" },
      name: { type: "computedString", value: "Go" },
      // biome-ignore lint/style/useNamingConvention: a DevTools field name
      backendDOMNodeId: 10,
      childIds: [],
    };
    // A custom list: a combobox whose options are nodes of the page, which a person clicks.
    // biome-ignore lint/style/useNamingConvention: a DevTools field name
    const list = { ...button, role: { type: "role", value: "combobox" }, name: { type: "computedString", value: "Colour" }, backendDOMNodeId: 11 };
    if (target?.url.endsWith("/select") === true) {
      return [root, list];
    }
    return target?.url.endsWith("/button") === true ? [root, button] : [{ ...root, childIds: [] }];
  }

  // The broker's own row script, run on a page made of plain objects: the node in its parent, and the cover where `row` puts it.
  #rowBeside(script: string): boolean {
    const row = this.row;
    if (row === undefined) {
      return false;
    }
    const page = fakeElement("BODY");
    const parent = fakeElement("DIV", {}, page);
    const node = fakeElement("DIV", { role: "link" }, parent);
    const holder = row.within === "parent" ? parent : fakeElement("DIV", {}, page);
    const cover = fakeElement(row.cover.tagName, row.cover.attributes, row.wrapper === undefined ? holder : fakeElement("DIV", row.wrapper, holder));
    const styleOf = (element: FakeElement) => ({ pointerEvents: element === node ? row.pointerEvents : "auto" });
    const run = new Function("getComputedStyle", `return (${script});`)(styleOf) as (this: FakeElement, other: FakeElement) => unknown;
    return run.call(node, cover) === true;
  }

  /** The pictures a screencast sent, as Chrome sends one frame of a tab's page to the session that started it: the frame's JPEG and its acknowledgement number. */
  screencastFrame(tab: string, jpeg: Uint8Array, css: { width: number; height: number } = { width: this.viewWidth, height: 500 }): number {
    const target = this.targets.get(tab);
    if (target === undefined) {
      throw new Error("no such tab");
    }
    this.#frames += 1;
    this.#emit({
      method: "Page.screencastFrame",
      sessionId: target.session,
      params: {
        data: Buffer.from(jpeg).toString("base64"),
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: css.width,
          deviceHeight: css.height,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: Date.now(),
        },
        sessionId: this.#frames,
      },
    });
    return this.#frames;
  }

  windowOfSession(session: string | undefined): Target | undefined {
    return [...this.targets.values()].find((each) => each.session === session);
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one switch over the DevTools methods the driver sends
  async send(method: string, params: Record<string, unknown> = {}, options: SendOptions = {}): Promise<unknown> {
    this.sent.push({ method, params, sessionId: options.sessionId });
    this.onSend?.(method);
    const target = this.windowOfSession(options.sessionId);
    switch (method) {
      case "Target.getTargets":
        return {
          targetInfos: [...this.targets.values()].map((each) => ({ targetId: each.id, type: "page", url: each.url, title: each.title, attached: false })),
        };
      case "Browser.getWindowForTarget": {
        await this.windowLookup;
        const found = this.targets.get(String(params.targetId));
        if (found === undefined) {
          throw new Error("Browser window not found");
        }
        return { windowId: found.window };
      }
      case "Target.attachToTarget": {
        const found = this.targets.get(String(params.targetId));
        if (found === undefined) {
          throw new Error("No target with given id");
        }
        this.#sessions += 1;
        this.targets.set(found.id, { ...found, session: `S${this.#sessions}` });
        return { sessionId: `S${this.#sessions}` };
      }
      case "Target.createTarget": {
        if (params.newWindow === true) {
          this.#windows += 1;
          const made = this.make(this.#windows);
          if (params.background !== true) {
            this.active = this.#windows;
          }
          return { targetId: made.id };
        }
        return { targetId: this.make(this.active).id };
      }
      case "Target.closeTarget": {
        this.targets.delete(String(params.targetId));
        this.#emit({ method: "Target.targetDestroyed", params: { targetId: params.targetId } });
        return { success: true };
      }
      case "Target.activateTarget":
        this.active = this.targets.get(String(params.targetId))?.window ?? this.active;
        this.front.set(this.active, String(params.targetId));
        return {};
      case "Target.getTargetInfo": {
        const info = this.targets.get(String(params.targetId));
        return { targetInfo: { targetId: params.targetId, type: "page", url: info?.url ?? "", title: info?.title ?? "", attached: true } };
      }
      case "Page.navigate": {
        if (target !== undefined) {
          target.url = String(params.url);
          target.title = this.titleOf?.(target.url) ?? new URL(target.url).pathname.slice(1);
          this.#emit({
            method: "Target.targetInfoChanged",
            params: { targetInfo: { targetId: target.id, type: "page", url: target.url, title: target.title } },
          });
          // Chrome says a page stopped loading some time after it started; a slow page's document is asked for, and answered only when it comes.
          const stopped = (): void => this.#emit({ method: "Page.frameStoppedLoading", params: { frameId: target.id }, sessionId: target.session });
          if (this.slowLoad !== undefined && new URL(target.url).pathname === this.slowLoad.path) {
            const requestId = `doc-${target.id}-${this.sent.length}`;
            this.#emit({ method: "Page.frameStartedLoading", params: { frameId: target.id }, sessionId: target.session });
            this.#emit({ method: "Network.requestWillBeSent", params: { requestId, type: "Document", frameId: target.id }, sessionId: target.session });
            void this.slowLoad.until.then(() => {
              this.#emit({ method: "Network.responseReceived", params: { requestId, type: "Document", frameId: target.id }, sessionId: target.session });
              this.#emit({ method: "Network.loadingFinished", params: { requestId }, sessionId: target.session });
              stopped();
            });
          } else {
            setTimeout(stopped, 20);
          }
        }
        return {};
      }
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: target?.id ?? "", loaderId: `L${target?.id ?? ""}` } } };
      case "Page.getLayoutMetrics":
        return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: this.viewWidth, clientHeight: 500 } };
      case "Page.captureScreenshot": {
        // (no clip: the visible part of the page, as a window view's capture takes it)
        const clip = (params.clip as { width: number; height: number; scale: number } | undefined) ?? { width: this.viewWidth, height: 500, scale: 1 };
        const [w, h] = [Math.round(clip.width * clip.scale * this.pixelRatio), Math.round(clip.height * clip.scale * this.pixelRatio)];
        const bytes = new Uint8Array(Math.max(900, this.shotBytes?.(w, params.quality as number | undefined) ?? 900));
        bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff]);
        bytes.set([0xff, 0xd9], bytes.length - 2);
        return { data: Buffer.from(bytes).toString("base64") };
      }
      case "Accessibility.getFullAXTree":
        return { nodes: this.#nodes(target) };
      case "Accessibility.queryAXTree":
        // biome-ignore lint/style/useNamingConvention: a DevTools field name
        return { nodes: [{ role: { value: "option" }, name: { value: "Green" }, backendDOMNodeId: 10 }] };
      case "Accessibility.getPartialAXTree":
        return { nodes: this.#nodes(target).filter((node) => node.backendDOMNodeId === params.backendNodeId) };
      case "DOM.describeNode":
        return { node: { backendNodeId: params.backendNodeId, nodeName: "BUTTON", attributes: [] } };
      case "DOM.resolveNode":
        return { object: { objectId: "node" } };
      case "Runtime.callFunctionOn":
        // A select's options: none, as a custom list's are nodes of the page. Otherwise whether the node on top is the target or inside it: it is, unless
        // the page has shown something else over it.
        if (String(params.functionDeclaration).includes("HTMLSelectElement")) {
          return { result: { type: "object", subtype: "null", value: null } };
        }
        if (String(params.functionDeclaration).includes("pointerEvents")) {
          return { result: { type: "boolean", value: this.#rowBeside(String(params.functionDeclaration)) } };
        }
        return { result: { type: "boolean", value: !(String(params.functionDeclaration).includes("node === this") && this.topmost !== 10) } };
      case "DOM.getContentQuads":
        return { quads: [this.quad] };
      case "DOM.getNodeForLocation":
        return { backendNodeId: this.topmost };
      case "Page.createIsolatedWorld":
        return { executionContextId: 1 };
      case "Runtime.getProperties":
        return { result: [] };
      case "Runtime.evaluate": {
        const answered = pageScriptAnswer(params.expression, { url: target?.url ?? "about:blank" });
        if (answered !== undefined) {
          return answered;
        }
        if (String(params.expression).includes("window.open") && target !== undefined) {
          this.duringOpen?.();
          this.popup(target.id);
          return { result: { type: "undefined" } };
        }
        return { result: { type: "string", value: "visible" } };
      }
      case "Input.dispatchMouseEvent":
        if (params.type === "mousePressed" && target !== undefined) {
          this.active = target.window;
        }
        this.onMouse?.(String(params.type));
        return {};
      default:
        return {};
    }
  }
}
