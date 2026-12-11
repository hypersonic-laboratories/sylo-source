// The key gate's page side (key-gate.ts), run for real: its own scripts in a page whose window, elements, shadow roots and events are stand-ins
// (key-gate.world.ts). Each test is aimed at one thing the gate must do; a change that stops the gate doing it fails the test that names it.
import { beforeEach, describe, expect, it } from "vitest";
import {
  ARM_FUNCTION,
  ARM_LEASE_MS,
  GATE_LEASE_MS,
  GATE_MAX_MS,
  GATE_SLACK_MS,
  gateEnd,
  INSTALL_SCRIPT,
  OFF_EXPRESSION,
  onScript,
  printOf,
  RENEW_EXPRESSION,
} from "./key-gate.ts";
import { FakeDom, FakeNode, type FakeRoot, PageWorld } from "./key-gate.world.ts";

/** Every event the gate stops: the keys and the text and composition they make. */
const STOPPED = ["keydown", "keypress", "keyup", "beforeinput", "textInput", "compositionstart", "compositionupdate", "compositionend"];
/** The ones a page's listener sees that the gate doesn't stop. */
const OTHER = ["input", "focus", "click"];

let world: PageWorld;
let dom: FakeDom;

beforeEach(() => {
  world = new PageWorld();
  dom = new FakeDom();
  world.run(INSTALL_SCRIPT);
});

const arm = (node: FakeNode): unknown => world.call(ARM_FUNCTION, node);
const on = (ms = 60_000): unknown => world.run(onScript(world.now + ms));
const stops = (type: string): boolean => world.dispatch(type).stopped;
const field = (attributes: Record<string, string> = { id: "email" }): FakeNode => dom.element("INPUT", attributes);

describe("the gate before a call turns it on", () => {
  it("lets every key through, with its listeners in the page", () => {
    const search = field();
    dom.focus(search);
    for (const type of STOPPED) {
      expect(stops(type), type).toBe(false);
    }
    expect(world.listeners).toBe(STOPPED.length);
  });

  it("is put in a document once: a second install changes nothing", () => {
    world.run(INSTALL_SCRIPT);
    world.run(INSTALL_SCRIPT);
    expect(world.listeners).toBe(STOPPED.length);
  });
});

describe("the gate while a call types", () => {
  it("stops every key event of a frame in which no element is armed", () => {
    on();
    dom.focus(field());
    for (const type of STOPPED) {
      expect(stops(type), type).toBe(true);
    }
  });

  it("stops the event for the page's listeners that come after it, and prevents its default", () => {
    on();
    const seen = world.listen(STOPPED);
    const result = world.dispatch("keydown");
    expect(result).toEqual({ stopped: true, prevented: true });
    expect(seen).toEqual([]);
  });

  it("leaves the events it doesn't name alone", () => {
    on();
    for (const type of OTHER) {
      expect(stops(type), type).toBe(false);
    }
  });

  it("lets an untrusted event through: a script's own events are not Sylo's keys", () => {
    on();
    for (const type of STOPPED) {
      expect(world.dispatch(type, false).stopped, type).toBe(false);
    }
  });

  it("lets every key event through on the armed element while it has the focus", () => {
    on();
    const email = field();
    dom.focus(email);
    arm(email);
    for (const type of STOPPED) {
      expect(stops(type), type).toBe(false);
    }
  });

  it("stops the keys once the focus has moved to another element, the armed one's neighbour, a password, or nothing", () => {
    on();
    const email = field();
    const password = field({ type: "password", id: "pw" });
    const next = field({ id: "next" });
    dom.focus(email);
    arm(email);
    for (const to of [password, next, null]) {
      dom.focus(to);
      for (const type of STOPPED) {
        expect(stops(type), type).toBe(true);
      }
    }
    dom.focus(email);
    expect(stops("keydown")).toBe(false);
  });

  it("stops the keys when the armed element has become a password since the box read it", () => {
    on();
    const email = field({ id: "email" });
    dom.focus(email);
    arm(email);
    email.attributes.type = "password";
    expect(stops("keydown")).toBe(true);
  });

  it.each([
    ["type", "password"],
    ["autocomplete", "cc-number"],
    ["id", "card"],
    ["name", "pw"],
  ])("stops the keys when the armed element's %s changed", (attribute, value) => {
    on();
    const email = field({ id: "email", type: "text", autocomplete: "email", name: "e" });
    dom.focus(email);
    arm(email);
    expect(stops("keydown")).toBe(false);
    email.attributes[attribute] = value;
    expect(stops("keydown")).toBe(true);
  });

  it("prints the four attributes the box's rules read, as the box prints them", () => {
    on();
    const attributes = { type: "password", autocomplete: "new-password", id: "pw", name: "secret" };
    const print = arm(field(attributes));
    expect(print).toBe(printOf(["type", "password", "autocomplete", "new-password", "id", "pw", "name", "secret"]));
    expect(arm(field({}))).toBe(printOf([]));
    expect(arm(field({ id: "only" }))).toBe(printOf(["id", "only"]));
    expect(arm(field({ type: "text" }))).toBe(printOf(["type", "text"]));
  });

  it("lets the keys on for a limited time: an arm that nobody renews goes stale", () => {
    on();
    const email = field();
    dom.focus(email);
    arm(email);
    world.now += ARM_LEASE_MS - 1;
    expect(stops("keydown")).toBe(false);
    world.now += 2;
    expect(stops("keydown")).toBe(true);
  });

  it("follows the focus into a shadow root, open or closed: the armed element inside has it when its host does", () => {
    on();
    const host = field({ id: "host" });
    const root = dom.shadow(host);
    const inner = dom.element("INPUT", { id: "inner" }, root);
    dom.focus(inner);
    arm(inner);
    expect(stops("keydown")).toBe(false);
    dom.focus(field());
    expect(stops("keydown")).toBe(true);
  });

  it("follows the focus through shadow roots inside shadow roots", () => {
    on();
    const outerHost = dom.element("DIV");
    const outer = dom.shadow(outerHost);
    const innerHost = dom.element("DIV", {}, outer);
    const inner = dom.shadow(innerHost);
    const leaf = dom.element("INPUT", { id: "leaf" }, inner);
    dom.focus(leaf);
    arm(leaf);
    expect(stops("keydown")).toBe(false);
    dom.focus(innerHost);
    expect(stops("keydown")).toBe(true);
  });

  it("stops the keys when the shadow root reports the armed element but its host is not what the document has the focus in", () => {
    on();
    const other = field({ id: "other" });
    const documentRoot: FakeRoot = { nodeType: 9, activeElement: other };
    const host = new FakeNode("DIV", {}, () => documentRoot);
    const shadowRoot = { nodeType: 11, host, activeElement: null as FakeNode | null } satisfies FakeRoot;
    const inner = new FakeNode("INPUT", { id: "inner" }, () => shadowRoot);
    shadowRoot.activeElement = inner;
    arm(inner);
    expect(stops("keydown")).toBe(true);
    (documentRoot as { activeElement: FakeNode | null }).activeElement = host;
    expect(stops("keydown")).toBe(false);
  });

  it("stops the keys of an element that left its tree", () => {
    on();
    const email = new FakeNode("INPUT", { id: "email" }, () => ({ nodeType: 9, activeElement: null }));
    const detached = new FakeNode("INPUT", { id: "email" }, () => detachedRoot);
    const detachedRoot = { nodeType: 9, activeElement: undefined } as unknown as FakeRoot;
    arm(detached);
    expect(stops("keydown")).toBe(true);
    expect(email.getRootNode().activeElement).toBeNull();
  });
});

describe("what the gate counts and answers", () => {
  it("counts the events it stopped that were to type something, and says how many when it is turned off", () => {
    on();
    dom.focus(field());
    world.dispatch("keydown");
    world.dispatch("keypress");
    world.dispatch("beforeinput");
    expect(world.run(OFF_EXPRESSION)).toBe(3);
    expect(world.run(OFF_EXPRESSION)).toBe(0);
  });

  it("does not count a key up it stopped: a key up types nothing", () => {
    on();
    dom.focus(field());
    expect(stops("keyup")).toBe(true);
    expect(world.run(OFF_EXPRESSION)).toBe(0);
  });

  it("counts again from nothing each time a call turns it on", () => {
    on();
    dom.focus(field());
    world.dispatch("keydown");
    on();
    world.dispatch("keydown");
    expect(world.run(OFF_EXPRESSION)).toBe(1);
  });

  it("is off after OFF: every key passes, and an arm after it turns nothing on", () => {
    on();
    const email = field();
    dom.focus(email);
    arm(email);
    world.run(OFF_EXPRESSION);
    dom.focus(field({ type: "password" }));
    for (const type of STOPPED) {
      expect(stops(type), type).toBe(false);
    }
    arm(email);
    expect(stops("keydown")).toBe(false);
  });

  it("answers null to an arm in a document that has no gate", () => {
    const bare = new PageWorld();
    expect(bare.call(ARM_FUNCTION, field())).toBeNull();
    expect(bare.run(RENEW_EXPRESSION)).toBe(false);
    expect(bare.run(OFF_EXPRESSION)).toBe(0);
  });
});

describe("the gate's lifetime", () => {
  it("is on for one lease from the box's last word, and then drops itself: a box that is gone doesn't leave the person unable to type", () => {
    on();
    dom.focus(field());
    world.now += GATE_LEASE_MS - 1;
    expect(stops("keydown")).toBe(true);
    world.now += 2;
    expect(stops("keydown")).toBe(false);
  });

  it("is renewed by each arm, for another lease", () => {
    on();
    const email = field();
    dom.focus(email);
    world.now += GATE_LEASE_MS - 500;
    arm(email);
    world.now += GATE_LEASE_MS - 500;
    // Armed 4.5 s ago, a lease is 5 s, but an arm itself is good for 2 s: the element is stale, and the gate is still on.
    expect(stops("keydown")).toBe(true);
    arm(email);
    expect(stops("keydown")).toBe(false);
    world.now += GATE_LEASE_MS - 1;
    dom.focus(field({ id: "other" }));
    expect(stops("keydown")).toBe(true);
  });

  it("is renewed in a frame nothing is armed in by the box's beat, which says whether it is on", () => {
    on();
    dom.focus(field());
    world.now += GATE_LEASE_MS - 1;
    expect(world.run(RENEW_EXPRESSION)).toBe(true);
    world.now += GATE_LEASE_MS - 1;
    expect(stops("keydown")).toBe(true);
    world.now += 2;
    // No beat came in a lease: the box is gone, and the gate has dropped itself.
    expect(stops("keydown")).toBe(false);
  });

  it("never goes past the end of the call, whoever renews it", () => {
    world.run(onScript(world.now + 3_000));
    dom.focus(field());
    world.now += 2_000;
    expect(world.run(RENEW_EXPRESSION)).toBe(true);
    world.now += 1_001;
    expect(stops("keydown")).toBe(false);
    expect(world.run(RENEW_EXPRESSION)).toBe(false);
    const email = field();
    dom.focus(email);
    arm(email);
    expect(stops("keydown")).toBe(false);
  });

  it("is on for less than a lease when the call is to end sooner", () => {
    world.run(onScript(world.now + 1_000));
    dom.focus(field());
    world.now += 999;
    expect(stops("keydown")).toBe(true);
    world.now += 2;
    expect(stops("keydown")).toBe(false);
  });

  it("starts at the time the box's end says for a call, a little past its deadline", () => {
    expect(gateEnd(1_000, 4_000)).toBe(1_000 + 4_000 + GATE_SLACK_MS);
    expect(gateEnd(1_000, -5)).toBe(1_000 + GATE_SLACK_MS);
    expect(gateEnd(1_000, 10 * GATE_MAX_MS)).toBe(1_000 + GATE_MAX_MS + GATE_SLACK_MS);
  });
});

describe("a document the page rewrites", () => {
  it("has its listeners back at the next arm or beat, which document.open() erased", () => {
    on();
    const email = field();
    dom.focus(email);
    arm(email);
    world.documentOpen();
    expect(world.listeners).toBe(0);
    dom.focus(field({ type: "password", id: "pw" }));
    expect(stops("keydown")).toBe(false);
    arm(email);
    expect(world.listeners).toBe(STOPPED.length);
    expect(stops("keydown")).toBe(true);
    world.documentOpen();
    world.run(RENEW_EXPRESSION);
    expect(world.listeners).toBe(STOPPED.length);
    expect(stops("keydown")).toBe(true);
  });

  it("has them back when a call turns the gate on", () => {
    world.documentOpen();
    on();
    expect(world.listeners).toBe(STOPPED.length);
  });

  it("doesn't add a listener twice", () => {
    on();
    const email = field();
    arm(email);
    arm(email);
    world.run(RENEW_EXPRESSION);
    on();
    expect(world.listeners).toBe(STOPPED.length);
  });
});
