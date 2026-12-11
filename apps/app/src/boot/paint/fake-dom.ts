/**
 * Just enough of a page's DOM for the paint tests: elements with attributes, children, text, a textarea's value, scroll fields and listeners, one document that
 * makes them. The same element is what the capture reads (`LiveNode`) and what the stage builds, so a test can capture a page and draw it back.
 */
import type { StageDoc, StageElement, StageEvent } from "./stage.ts";
import type { LiveNode } from "./whitelist.ts";

export class FakeText {
  readonly nodeType = 3;
  readonly childNodes: FakeNode[] = [];
  parent: FakeEl | undefined;
  nodeValue: string;
  constructor(nodeValue: string) {
    this.nodeValue = nodeValue;
  }
}

export type FakeNode = FakeEl | FakeText;

export class FakeEl implements LiveNode, StageElement {
  readonly nodeType = 1;
  readonly nodeValue = null;
  readonly childNodes: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, ((event: StageEvent) => void)[]>();
  parent: FakeEl | undefined;
  value: string | undefined;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  rect = { width: 100, height: 20 };
  visible = true;
  focused = false;
  readonly tagName: string;
  readonly namespace: string | undefined;
  constructor(tagName: string, namespace?: string) {
    this.tagName = tagName;
    this.namespace = namespace;
  }

  get attributes(): { name: string; value: string }[] {
    return [...this.attrs].map(([name, value]) => ({ name, value }));
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  getBoundingClientRect() {
    return this.rect;
  }
  checkVisibility(): boolean {
    return this.visible;
  }
  appendChild(child: FakeNode): FakeNode {
    child.parent = this;
    this.childNodes.push(child);
    return child;
  }
  remove(): void {
    const siblings = this.parent?.childNodes;
    if (siblings !== undefined) {
      siblings.splice(siblings.indexOf(this), 1);
    }
    this.parent = undefined;
  }
  set textContent(text: string | null) {
    this.childNodes.length = 0;
    if (text) {
      this.appendChild(new FakeText(text));
    }
  }
  get textContent(): string {
    return this.childNodes.map((child) => (child instanceof FakeText ? child.nodeValue : child.textContent)).join("");
  }
  addEventListener(type: string, listener: (event: StageEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  focus(): void {
    this.focused = true;
  }
  /** Fires `type` at this element; returns whether a listener prevented the default. */
  fire(type: string, event: Partial<StageEvent> = {}): boolean {
    let prevented = false;
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ preventDefault: () => (prevented = true), ...event });
    }
    return prevented;
  }
  /** Every element below this one, depth first. */
  descendants(): FakeEl[] {
    return this.childNodes.flatMap((child) => (child instanceof FakeEl ? [child, ...child.descendants()] : []));
  }
  find(predicate: (el: FakeEl) => boolean): FakeEl | undefined {
    return this.descendants().find(predicate);
  }
}

export function el(tag: string, attrs: Record<string, string> = {}, ...children: (FakeNode | string)[]): FakeEl {
  const made = new FakeEl(tag);
  for (const [name, value] of Object.entries(attrs)) {
    made.setAttribute(name, value);
  }
  for (const child of children) {
    made.appendChild(typeof child === "string" ? new FakeText(child) : child);
  }
  return made;
}

export class FakeDoc implements StageDoc {
  readonly body = new FakeEl("body");
  readonly head = new FakeEl("head");
  active: unknown;
  createElement(tag: string): FakeEl {
    return new FakeEl(tag);
  }
  createElementNS(namespace: string, tag: string): FakeEl {
    return new FakeEl(tag, namespace);
  }
  createTextNode(text: string): FakeText {
    return new FakeText(text);
  }
  activeElement(): unknown {
    return this.active;
  }
}

/** Every text under `node`, joined. */
export function textOf(node: FakeNode): string {
  return node instanceof FakeText ? node.nodeValue : node.textContent;
}
