import type { Observation, ObservedNode } from "@sylo/protocol/box/observation";
import { describe, expect, test } from "vitest";
import type { BackgroundRuns, TaskPages } from "../context.ts";
import { session } from "./session.fixture.ts";
import { lookLines } from "./task-look.ts";

const AWS = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
const CARD = "4111 1111 1111 1111";
// Stands in for the loop's `cutSecretShapes`, which the host passes in.
const cut = (text: string): string => text.replace(/AKIA[0-9A-Z]{16}/gu, "");

function node(role: ObservedNode["role"], name: string, extra: Partial<ObservedNode> = {}): ObservedNode {
  return { depth: 1, role, name, states: [], ...extra };
}

function page(nodes: ObservedNode[], extra: Partial<Observation> = {}): Observation {
  return { title: "Checkout", url: `https://shop.example.com/pay/step?${"q=1"}&x=1#${"frag"}`, tabs: [], nodes, more: 0, ...extra };
}

const NOW_AGE = { cut, ageMs: 12_000 } as const;

describe("lookLines", () => {
  test("never emits a value, the query or the fragment, and lists role and name", () => {
    const text = lookLines(page([node("heading", "Your order"), node("textbox", "Nickname", { value: "hunter-two" })]), NOW_AGE).join("\n");
    expect(text).toContain("heading: Your order");
    expect(text).toContain("textbox: Nickname");
    expect(text).toContain("Site: shop.example.com/pay/step");
    expect(text).not.toMatch(/hunter-two|q=1|frag/u);
  });

  test("a page with a card field and a password field leaks neither", () => {
    const observation = page([
      node("heading", "Pay"),
      node("textbox", "Card number", { value: CARD }),
      node("textbox", "Security code (CVV)", { value: "737" }),
      node("textbox", "Expiry date", { value: "11/29" }),
      node("password", "Password", { value: "s3cretpass" }),
      node("text", `Card on file ${CARD}`),
    ]);
    const text = lookLines(observation, NOW_AGE).join("\n");
    expect(text).not.toMatch(/4111|1111|737|11\/29|s3cretpass/u);
    expect(text).not.toMatch(/Card number|CVV|Expiry|Password/u);
    // A password on it makes it a sign-in page: title and site only.
    expect(text).toContain("Page: Checkout");
    expect(text).not.toContain("heading: Pay");
  });

  test("a card field and a card number in a name are dropped on a page without a password", () => {
    const text = lookLines(page([node("heading", "Pay"), node("textbox", "Card number", { value: CARD }), node("text", `Last used ${CARD}.`)]), NOW_AGE).join(
      "\n",
    );
    expect(text).toContain("heading: Pay");
    expect(text).not.toMatch(/4111|1111|Card number/u);
  });

  test("a fills-password or fills-code node makes it a title and site only", () => {
    const text = lookLines(page([node("heading", "Welcome"), node("textbox", "Account", { states: ["fills-code"] })]), NOW_AGE).join("\n");
    expect(text).not.toContain("Welcome");
    expect(text).toContain("Site: shop.example.com");
  });

  test("a code on a verification page is cut, an AWS key in a name is cut", () => {
    const text = lookLines(
      page([node("heading", "Enter the verification code"), node("text", "We sent 482913 to you"), node("text", `key ${AWS}`)], {
        url: "https://shop.example.com/help",
      }),
      NOW_AGE,
    ).join("\n");
    expect(text).not.toMatch(/482913|AKIA/u);
    expect(text).toContain("We sent");
  });

  test("a card number hidden by zero-width or fullwidth characters, or on a generic node, or in the title or a step, is cut", () => {
    const zero = ["4111", "1111", "1111", "1111"].join("\u200B");
    const wide = "４１１１ １１１１ １１１１ １１１１";
    const text = lookLines(page([node("cell", `Card ${zero}`), node("cell", wide), node("heading", `Saved ${CARD}`)], { title: `Pay ${wide}` }), {
      ...NOW_AGE,
      steps: [`typed ${zero}`],
    }).join("\n");
    expect(text).not.toMatch(/4111|4１１１|１１１１|1111/u);
  });

  test("a code on a page that names it in other words is cut", () => {
    const text = lookLines(
      page([node("heading", "Your login code 482913"), node("text", "Use 771204 to continue")], { url: "https://shop.example.com/help" }),
      NOW_AGE,
    ).join("\n");
    expect(text).not.toMatch(/482913|771204/u);
  });

  test("a sign-in page is told by title and site only", () => {
    const email = node("textbox", "Email", { states: ["fills-username"] });
    const text = lookLines(page([node("heading", "Welcome back"), email, node("button", "Sign in")], { title: "Sign in to Shop" }), NOW_AGE).join("\n");
    expect(text).toContain("Page: Sign in to Shop");
    expect(text).not.toMatch(/Welcome back|button:/u);
    const marked = lookLines(page([node("heading", "Inbox")], { signInMark: true }), NOW_AGE).join("\n");
    expect(marked).not.toContain("Inbox");
  });

  test("lists at most 40 nodes and 5 steps, each step cut", () => {
    const nodes = Array.from({ length: 60 }, (_, index) => node("link", `Item ${index}`));
    const steps = Array.from({ length: 9 }, (_, index) => `step ${index} ${AWS}`);
    const text = lookLines(page(nodes, { url: "https://shop.example.com/" }), { ...NOW_AGE, steps }).join("\n");
    expect(text).toContain("Item 39");
    expect(text).not.toContain("Item 40");
    expect(text).toContain("step 8");
    expect(text).not.toContain("step 3");
    expect(text).not.toContain("AKIA");
  });
});

describe("sylo task look", () => {
  const runs = {
    read: async () => ({ text: `opened the page\nread the page ${AWS}` }),
  } as unknown as BackgroundRuns;
  const seen = { observation: page([node("heading", "Cart")], { url: "https://shop.example.com/cart" }), at: 0 };

  test("reads the page the task last read and cuts through the host's cut", async () => {
    const taskPages: TaskPages = { cut, latest: async () => ({ ...seen, at: Date.now() - 5000 }) };
    const answer = await session({ runs, taskPages }).run("sylo task look --id t1");
    expect(answer).toContain("heading: Cart");
    expect(answer).toContain("read the page");
    expect(answer).not.toContain("AKIA");
  });

  test("says so with no page memory, and when the task has read no page", async () => {
    expect(await session({ runs }).run("sylo task look --id t1")).toMatch(/not available/u);
    expect(await session({ runs, taskPages: { cut, latest: async () => undefined } }).run("sylo task look --id t1")).toContain("not read a page yet");
  });

  test("a task of another chat is not found", async () => {
    const taskPages: TaskPages = {
      cut,
      latest: async () => {
        throw new (await import("../command.ts")).CommandError({ code: "not_found", message: "No task t9 is going in this chat." });
      },
    };
    expect(await session({ runs, taskPages }).run("sylo task look --id t9")).toContain("not_found");
  });
});
