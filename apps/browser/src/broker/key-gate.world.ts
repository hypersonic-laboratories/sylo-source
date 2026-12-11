// A page for tests of the key gate (key-gate.ts): the gate's own scripts, run unchanged in a `node:vm` context whose `window`, elements, shadow
// roots and events are minimal stand-ins for the page's. What is faked is the page the gate stands in; what it is tested with is the gate's
// real code (INSTALL_SCRIPT, ARM_FUNCTION, RENEW_EXPRESSION, OFF_EXPRESSION, onScript), so a change to the gate shows in a test.
import { createContext, runInContext } from "node:vm";

/** An element, or a shadow root or document that holds elements. */
export interface FakeRoot {
  readonly nodeType: 9 | 11;
  readonly activeElement: FakeNode | null;
  readonly host?: FakeNode | null;
}

/** An element as the gate reads one: its attributes (read live, so a test can change them), and the root it is in. */
export class FakeNode {
  readonly nodeType = 1;
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly #root: () => FakeRoot;
  readonly #read: ((name: string) => string | null) | undefined;

  /** `read` answers an attribute from somewhere else than `attributes`, as a test's own model of the page keeps them. */
  constructor(name: string, attributes: Record<string, string>, root: () => FakeRoot, read?: (name: string) => string | null) {
    this.name = name;
    this.attributes = attributes;
    this.#root = root;
    this.#read = read;
  }

  getAttribute(name: string): string | null {
    if (this.#read !== undefined) {
      return this.#read(name);
    }
    return Object.hasOwn(this.attributes, name) ? (this.attributes[name] ?? null) : null;
  }

  getRootNode(): FakeRoot {
    return this.#root();
  }
}

/** What a listener gets of an event, and what it can do to it. */
export interface FakeEvent {
  readonly type: string;
  readonly isTrusted: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

/** What became of an event sent to the window: whether a listener stopped it, and the listeners of the page that saw it. */
export interface Dispatched {
  readonly stopped: boolean;
  readonly prevented: boolean;
}

interface Registered {
  readonly type: string;
  readonly listener: (event: FakeEvent) => void;
  readonly capture: boolean;
}

/** One frame's window and gate world: listeners in the order they were added, as a page keeps them. */
export class PageWorld {
  #now = Date.now();
  readonly #live: boolean;
  #skew = 0;
  readonly #listeners: Registered[] = [];
  readonly #context;

  /** A page whose clock stands still unless a test moves it, or, with `live`, keeps time and can be moved ahead. */
  constructor(live = false) {
    this.#live = live;
    const window = {
      addEventListener: (type: string, listener: (event: FakeEvent) => void, capture: boolean | undefined) => {
        const same = this.#listeners.some((each) => each.type === type && each.listener === listener && each.capture === (capture === true));
        if (!same) {
          this.#listeners.push({ type, listener, capture: capture === true });
        }
      },
    };
    // biome-ignore lint/style/useNamingConvention: the page's own global.
    this.#context = createContext({ window, Date: { now: () => this.now } });
  }

  /** The page's clock in milliseconds, which the gate reads as `Date.now()`. */
  get now(): number {
    return this.#live ? Date.now() + this.#skew : this.#now;
  }

  set now(value: number) {
    this.#now = value;
    this.#skew = value - Date.now();
  }

  /** Runs a script in the gate's world. */
  run(script: string): unknown {
    return runInContext(script, this.#context);
  }

  /** Calls a function declaration in the gate's world, with `target` as `this`. */
  call(declaration: string, target: unknown): unknown {
    const made = runInContext(`(${declaration})`, this.#context) as (this: unknown) => unknown;
    return made.call(target);
  }

  /** The gate's own state, for a test to read. */
  get gate(): Record<string, unknown> | undefined {
    return runInContext("globalThis.__syloGate", this.#context) as Record<string, unknown> | undefined;
  }

  /** A listener of the page's own on the window, in the capture phase, after those added so far. Returns the types it saw. */
  listen(types: readonly string[], each?: (event: FakeEvent) => void): string[] {
    const seen: string[] = [];
    for (const type of types) {
      const listener = (event: FakeEvent): void => {
        seen.push(event.type);
        each?.(event);
      };
      this.#listeners.push({ type, listener, capture: true });
    }
    return seen;
  }

  /** The page rewrites its document with `document.open()`: every listener of the document's window is erased, the gate's too. */
  documentOpen(): void {
    this.#listeners.length = 0;
  }

  /** How many listeners the window has. */
  get listeners(): number {
    return this.#listeners.length;
  }

  /** An event reaches the window: the listeners run in the order added, until one stops it. */
  dispatch(type: string, trusted = true): Dispatched {
    let stopped = false;
    let prevented = false;
    const event: FakeEvent = {
      type,
      isTrusted: trusted,
      defaultPrevented: false,
      preventDefault: () => {
        prevented = true;
        event.defaultPrevented = true;
      },
      stopImmediatePropagation: () => {
        stopped = true;
      },
    };
    for (const each of [...this.#listeners]) {
      if (each.type === type && each.capture) {
        each.listener(event);
        if (stopped) {
          break;
        }
      }
    }
    return { stopped, prevented };
  }
}

/** A document of elements and shadow roots, with the focus. */
export class FakeDom {
  readonly document: FakeRoot;
  #active: FakeNode | null = null;

  constructor() {
    const read = (): FakeNode | null => this.activeIn(this.document);
    this.document = {
      nodeType: 9,
      get activeElement(): FakeNode | null {
        return read();
      },
    };
  }

  /** An element of the document, or of a shadow root. */
  element(name: string, attributes: Record<string, string> = {}, inside?: FakeShadow): FakeNode {
    return new FakeNode(name, attributes, () => inside ?? this.document);
  }

  /** A shadow root on a host; the elements made inside it are given it. */
  shadow(host: FakeNode): FakeShadow {
    return new FakeShadow(host, this);
  }

  /** The focus goes to an element (anywhere, in a shadow root too), or to none. */
  focus(node: FakeNode | null): void {
    this.#active = node;
  }

  /** The element of a root that holds the focus: the focus itself, or the host of a shadow root that holds it, when it is in this root's tree. */
  activeIn(root: FakeRoot): FakeNode | null {
    for (let at = this.#active; at !== null; at = at.getRootNode().host ?? null) {
      if (at.getRootNode() === root) {
        return at;
      }
    }
    return null;
  }
}

/** A shadow root, open or closed: the gate follows both through `getRootNode`. */
export class FakeShadow implements FakeRoot {
  readonly nodeType = 11;
  readonly host: FakeNode;
  readonly #dom: FakeDom;

  constructor(host: FakeNode, dom: FakeDom) {
    this.host = host;
    this.#dom = dom;
  }

  get activeElement(): FakeNode | null {
    return this.#dom.activeIn(this);
  }
}
