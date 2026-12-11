import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DomSheet } from "./sheet.ts";
import { drawSigninCard, offerText, type SigninPick, type SigninView, signinLines } from "./signin-sheet.ts";
import { type VisibilityEntry, VisibilityGate } from "./visible.ts";

/** Just enough of a document for the card: elements that keep what was set on them and the listeners added. */
class Element {
  readonly children: Element[] = [];
  readonly listeners = new Map<string, ((event: { isTrusted: boolean; timeStamp: number }) => void)[]>();
  className = "";
  textContent = "";
  type = "";
  disabled = false;
  removed = false;
  readonly tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
  append(...more: Element[]): void {
    this.children.push(...more);
  }
  remove(): void {
    this.removed = true;
  }
  addEventListener(type: string, listener: (event: { isTrusted: boolean; timeStamp: number }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  click(event: { isTrusted: boolean; timeStamp: number }): void {
    for (const listener of this.listeners.get("click") ?? []) {
      listener(event);
    }
  }
  /** Every element below this one, in order. */
  all(): Element[] {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
  buttons(): Element[] {
    return this.all().filter((each) => each.tag === "button");
  }
  texts(): string[] {
    return this.all()
      .map((each) => each.textContent)
      .filter((text) => text !== "");
  }
}

function dom() {
  const body = new Element("body");
  const document = { createElement: (tag: string) => new Element(tag), body } as unknown as Document;
  return { document, body };
}

/** A gate whose observer the test drives: it reports the watched element visible or not when the test says. */
function gateOf() {
  const watched: unknown[] = [];
  let report: (entry: VisibilityEntry) => void = () => undefined;
  const gate = new VisibilityGate((element, listener) => {
    watched.push(element);
    report = listener;
    return () => undefined;
  });
  return {
    gate,
    watched,
    see: (time: number) => report({ time, intersectionRatio: 1, isVisible: true }),
    cover: () => report({ time: 0, intersectionRatio: 1, isVisible: false }),
  };
}

const view = (more: Partial<SigninView> = {}): SigninView => ({
  host: "login.example.com",
  where: { kind: "cloud" },
  field: "password",
  offers: [
    { id: "a", kind: "login", username: "ana@example.com", title: null },
    { id: "b", kind: "login", username: null, title: "Work" },
  ],
  empty: "saved",
  ...more,
});

const trusted = (timeStamp: number) => ({ isTrusted: true, timeStamp });

describe("the sign-in card's words", () => {
  it("names the site and where it goes, from the request alone", () => {
    expect(signinLines(view())).toEqual({ title: "Sign in to login.example.com", where: "In Sylo's browser in the cloud" });
    expect(signinLines(view({ top: "www.example.com", where: { kind: "chrome", label: "Work laptop" } }))).toEqual({
      title: "Sign in to login.example.com on www.example.com",
      where: "In your Chrome on Work laptop",
    });
    expect(signinLines(view({ where: { kind: "chrome", label: null } })).where).toBe("In your Chrome");
  });

  it("asks as the app's devices do when every offer is kept for another page of the site (change signin-site-asks-once)", () => {
    const far = { id: "a", kind: "login" as const, username: "ana", title: null, site: "example.com", asks: true as const };
    expect(signinLines(view({ offers: [far] }))).toEqual({
      title: "Use your example.com login on login.example.com?",
      where: "In Sylo's browser in the cloud",
    });
    expect(signinLines(view({ field: "code", offers: [{ ...far, kind: "seed" }] })).title).toBe("Use your example.com code on login.example.com?");
    // one of the page's own beside it: the card is the usual one, and the farther one says where it was saved
    expect(signinLines(view({ offers: [{ ...far, id: "b", site: undefined } as never, far] })).title).toBe("Sign in to login.example.com");
    // a www. twin names where it was saved but is not asked once: the card is the usual one
    expect(signinLines(view({ offers: [{ ...far, site: "www.login.example.com", asks: undefined } as never] })).title).toBe("Sign in to login.example.com");
  });

  it("says plainly when there is nothing to offer, and names no other device", () => {
    const none = (empty: "saved" | "never" | "frame", field: "password" | "code" = "password") => signinLines(view({ offers: [], empty, field })).empty;
    expect(none("saved")).toBe("Your Vault has no saved login for exactly login.example.com.");
    expect(none("saved", "code")).toBe("Your Vault has no authenticator code for exactly login.example.com.");
    expect(none("never")).toBe("Sylo doesn't sign in on login.example.com.");
    const everything = JSON.stringify([signinLines(view()), none("saved"), none("never"), none("frame"), offerText(view().offers[0] as never)]);
    expect(everything).not.toMatch(/phone|mac\b|computer|agent|assistant|bot|worker|—/i);
  });

  it("shows a login by its username, else its title, a seed as a code", () => {
    expect(offerText({ id: "a", kind: "login", username: "ana", title: "Work" })).toBe("ana");
    expect(offerText({ id: "a", kind: "login", username: null, title: "Work" })).toBe("Work");
    expect(offerText({ id: "a", kind: "login", username: null, title: null })).toBe("Saved login");
    expect(offerText({ id: "a", kind: "seed", username: "ana", title: null })).toBe("Code for ana");
    expect(offerText({ id: "a", kind: "login", username: "ana", title: null, site: "example.com" })).toBe("ana (saved for example.com)");
    expect(offerText({ id: "a", kind: "seed", username: null, title: null })).toBe("Authenticator code");
    expect(offerText({ id: "a", kind: "login", username: "x".repeat(200), title: null }).length).toBeLessThanOrEqual(64);
  });
});

describe("drawing the card", () => {
  function draw(more: Partial<SigninView> = {}) {
    const { document, body } = dom();
    const root = new Element("main");
    body.append(root);
    const gate = gateOf();
    const picks: SigninPick[] = [];
    drawSigninCard(document, root as unknown as HTMLElement, view(more), gate.gate, (pick) => picks.push(pick));
    return { root, gate, picks };
  }

  it("draws the site, where it goes, one button per login and Not now, with text content alone", () => {
    const { root, gate } = draw();
    expect(root.texts()).toEqual(["Sign in to login.example.com", "In Sylo's browser in the cloud", "ana@example.com", "Work", "Not now"]);
    expect(root.buttons().map((button) => button.className)).toEqual(["offer", "offer", "later"]);
    expect(root.buttons().every((button) => button.type === "button")).toBe(true);
    // the visibility gate watches the one container the offers sit in
    expect(gate.watched).toHaveLength(1);
    expect((gate.watched[0] as Element).className).toBe("offers");
  });

  it("a trusted click on a login chooses it once, with whether the frame was seen unobscured for 500 ms", () => {
    const { root, gate, picks } = draw();
    gate.gate.watch(gate.watched[0]);
    gate.see(100);
    const [ana, work] = root.buttons();
    ana?.click(trusted(700));
    expect(picks).toEqual([{ kind: "item", id: "a", click: { timeStamp: 700, isTrusted: true }, seen: true }]);
    // a second click, on another, is nothing: the choice was made
    work?.click(trusted(800));
    expect(picks).toHaveLength(1);
    expect(root.buttons().every((button) => button.disabled)).toBe(true);
  });

  it("a click before 500 ms of being seen, or while the frame is covered, is chosen but not seen", () => {
    const early = draw();
    early.gate.see(100);
    early.root.buttons()[0]?.click(trusted(400));
    expect(early.picks).toMatchObject([{ kind: "item", id: "a", seen: false }]);

    const covered = draw();
    covered.gate.see(100);
    covered.gate.cover();
    covered.root.buttons()[0]?.click(trusted(900));
    expect(covered.picks).toMatchObject([{ kind: "item", id: "a", seen: false }]);
  });

  it("an untrusted click is nothing: it chooses nothing and leaves the card as it was", () => {
    const { root, picks } = draw();
    for (const button of root.buttons()) {
      button.click({ isTrusted: false, timeStamp: 900 });
    }
    expect(picks).toEqual([]);
    expect(root.buttons().some((button) => button.disabled)).toBe(false);
  });

  it("Not now is one decline, and a card with nothing to offer has Not now alone", () => {
    const { root, picks } = draw();
    root.buttons().at(-1)?.click(trusted(10));
    root.buttons().at(-1)?.click(trusted(11));
    expect(picks).toEqual([{ kind: "decline" }]);

    const empty = draw({ offers: [] });
    expect(empty.root.texts()).toEqual([
      "Sign in to login.example.com",
      "In Sylo's browser in the cloud",
      "Your Vault has no saved login for exactly login.example.com.",
      "Not now",
    ]);
    expect(empty.root.buttons()).toHaveLength(1);
    expect(empty.gate.watched).toEqual([]);
  });
});

describe("the page's sheet", () => {
  it("shows the card and resolves with the choice; clearing it first rejects as cancelled and removes it", async () => {
    const { document, body } = dom();
    const gate = gateOf();
    const sheet = new DomSheet(document, gate.gate, "MacIntel");
    const asked = sheet.askSignin(view());
    const shown = body.children[0] as Element;
    expect(shown.className).toBe("sheet");
    shown.buttons().at(-1)?.click(trusted(5));
    await expect(asked).resolves.toEqual({ kind: "decline" });

    const second = sheet.askSignin(view());
    sheet.clear();
    await expect(second).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(body.children[1]?.removed).toBe(true);
  });

  it("a second card replaces the first, which is cancelled", async () => {
    const { document } = dom();
    const sheet = new DomSheet(document, gateOf().gate, "MacIntel");
    const first = sheet.askSignin(view());
    void sheet.askSignin(view());
    await expect(first).rejects.toMatchObject({ name: "NotAllowedError" });
  });
});

describe("no HTML sink", () => {
  it("the card and the sheet use createElement and textContent alone", () => {
    for (const file of ["./signin-sheet.ts", "./sheet.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source, file).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write|DOMParser|createContextualFragment|setHTMLUnsafe|srcdoc/);
    }
  });
});
