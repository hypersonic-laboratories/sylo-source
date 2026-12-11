// biome-ignore-all lint/security/noSecrets: public sign-in addresses of the providers, in the shape each documents; they look random.
import { atPersonOnlyPage, consentOpen, SIGN_IN_MARK } from "@sylo/protocol/box/identity-pages";
import { currentTab, type ReadObservation, readObservation } from "@sylo/protocol/box/observation";
import { afterEach, describe, expect, it } from "vitest";
import { mainCurrentTabAddress, mainLook, mainReadObservation, mainTabsText, mainWrittenAddress } from "./frozen-main.test.ts";
import { type Page, RefBook, tabsText, writeObservation, writtenAddress, writtenName } from "./observation.ts";
import { writeRead } from "./read.ts";
import { filledValues } from "./wipe.ts";

// SPEC-3B-REVISED v3.5, rows W. The edge judges an address as the box writes it, and the paired Chrome's addresses reach the edge only through the three producers below (the driver of
// `apps/browser`, which `apps/extension/src/runtime.ts` drives: `look` is `writeObservation`, `tabs_list` is `tabsText`, `read` is `writeRead`; all three write the address with
// `writtenAddress`). Each row goes through the real `filledValues` and the real producers, then through `consentOpen`, so a change to the wipe, the mask, the writer or the
// function turns it red. The wipe replaces whole strings, `&` and `=` among them, so it can delete a key from a Microsoft administrator's consent address.
const TYPED = new Set(["zapier.com"]);
const BACK = "redirect_uri=https%3A%2F%2Fzapier.com%2Fcb";
const MS_BASE = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x&response_type=code";
const MS = `${MS_BASE}&${BACK}`;
const G = `https://accounts.google.com/o/oauth2/v2/auth?client_id=1-abc.apps.googleusercontent.com&response_type=code&${BACK}`;

// The address as the look writes it, the text of its `URL:` line: the mark is part of what is written (the protocol takes it off when the edge reads it, `readObservation`).
function look(url: string): string {
  const page: Page = { title: "Sign in", url, tabs: [{ tab: "t1", current: true, title: "Sign in", url }], root: undefined };
  const line = writeObservation(page, new RefBook())
    .split("\n")
    .find((each) => each.startsWith("URL: "));
  if (line === undefined) {
    throw new Error("the look holds no address");
  }
  return line.slice("URL: ".length);
}

// The current tab's address as the `(this one)` line of `tabs_list` writes it (the edge reads it with `currentTab`).
function tabs(url: string): string {
  const line = tabsText([{ tab: "t1", current: true, title: "Sign in", url }])
    .split("\n")
    .map((each) => each.match(/^ {2}t[1-9][0-9]* \(this one\) "(?:[^"\\]|\\.)*" (\S+)$/u)?.at(1))
    .find((each) => each !== undefined);
  if (line === undefined) {
    throw new Error("the list holds no current tab");
  }
  return line;
}

function read(url: string): string {
  return (JSON.parse(writeRead({ title: "Sign in", url, text: "x" })) as { url: string }).url;
}

/** The address as each producer writes it; they must agree, since each goes through `writtenAddress`. */
function written(url: string): string {
  const first = look(url);
  const all = [first, tabs(url), read(url), writtenAddress(url)];
  expect(new Set(all).size, all.join("\n")).toBe(1);
  return first;
}

describe("an address the box writes, judged by the edge", () => {
  afterEach(() => filledValues.forget());

  it("V8, O3w: a real request whose state and client_id are masked in place stays open", () => {
    const state = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6";
    const address = written(`${G}&state=${state}`);
    expect(address).toBe(`${G}&state=[secret]`);
    expect(consentOpen(address, TYPED)).toBe(true);
    expect(consentOpen(written(G.replace("1-abc", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6")), TYPED)).toBe(true);
  });

  it("V7, C31: closed when the wipe took a key out of it, though the same address untouched opens only without the administrator's prompt", () => {
    expect(consentOpen(MS, TYPED)).toBe(true);
    expect(consentOpen(`${MS}&prompt=admin_consent`, TYPED)).toBe(false);
    filledValues.addLink("https://zapier.com/magic?prompt=admin_consent");
    const address = written(`${MS}&prompt=admin_consent`);
    expect(address).toContain("[secret]");
    expect(address).not.toContain("admin_consent");
    expect(consentOpen(address, TYPED)).toBe(false);
  });

  it("V7, C31: closed when the wipe took the key and its value together, in the middle of the query", () => {
    const address = `${MS_BASE}&prompt=admin_consent&y=2&${BACK}`;
    expect(consentOpen(address, TYPED)).toBe(false);
    filledValues.addLink("https://zapier.com/magic?prompt=admin_consent&y=2");
    const wiped = written(address);
    expect(wiped).toContain("[secret]");
    expect(wiped).not.toContain("admin_consent");
    expect(consentOpen(wiped, TYPED)).toBe(false);
  });

  it("V7, C46: closed when the wipe swallowed the next parameter inside a value", () => {
    filledValues.addLink(`https://zapier.com/magic?token=abc&next=${encodeURIComponent("s1234567&prompt=admin_consent")}`);
    const address = written(`${MS}&state=s1234567&prompt=admin_consent`);
    expect(address).toContain("state=[secret]");
    expect(address).not.toContain("admin_consent");
    expect(consentOpen(address, TYPED)).toBe(false);
  });

  it("V7, C47: closed when a Vault value, or a filled account name, swallowed the next parameter", () => {
    filledValues.add("x1234567&prompt=admin_consent");
    const value = written(`${MS}&state=x1234567&prompt=admin_consent`);
    expect(value).not.toContain("admin_consent");
    expect(consentOpen(value, TYPED)).toBe(false);
    filledValues.forget();
    filledValues.addAccount("me&prompt=admin_consent");
    const account = written(`${MS}&login_hint=me&prompt=admin_consent`);
    expect(account).toContain("your%20account");
    expect(account).not.toContain("admin_consent");
    expect(consentOpen(account, TYPED)).toBe(false);
  });

  it("V7, C58: closed when the address holds the account Sylo filled (a login_hint with the person's email)", () => {
    expect(consentOpen(`${G}&login_hint=bob%40example.com`, TYPED)).toBe(true);
    filledValues.addAccount("bob@example.com");
    const address = written(`${G}&login_hint=bob%40example.com`);
    expect(address).toContain("your%20account");
    expect(consentOpen(address, TYPED)).toBe(false);
  });

  it("closed when a mask took a separator out of it (a key block spanning the query)", () => {
    const address = written(`${MS}&k=-----BEGIN PRIVATE KEY-----&prompt=admin_consent&z=-----END PRIVATE KEY-----&b=1`);
    expect(address).toContain("[secret]");
    expect(consentOpen(address, TYPED)).toBe(false);
  });

  it("V7: a wiped address of a sign-in page ends in the sign-in mark, and the edge reads it as closed in every mode and as unreadable in lab", () => {
    filledValues.addLink("https://zapier.com/magic?prompt=admin_consent");
    const address = written(`${MS}&prompt=admin_consent`);
    expect(address.endsWith(SIGN_IN_MARK)).toBe(true);
    expect(consentOpen(address, TYPED)).toBe(false);
  });

  it("V6, C15: a long request that still shows its names is written cut with one ellipsis, as main writes it, and closed in lab (not readable)", () => {
    const long = `${G}&state=${"&p=1".repeat(600)}&redirect_uri=https%3A%2F%2Fevil.example%2Fcb`;
    const address = written(long);
    expect([...address]).toHaveLength(2048);
    expect(address.endsWith("…")).toBe(true);
    expect(address.endsWith(SIGN_IN_MARK)).toBe(false);
    expect(address).not.toContain("evil.example");
    expect(atPersonOnlyPage(address)).toBe(true);
    expect(consentOpen(address, TYPED)).toBe(false);
    expect(consentOpen(long, TYPED)).toBe(false);
    expect(consentOpen(G, TYPED)).toBe(true);
  });

  it("V4: a request whose names fell past the cut is written with the sign-in mark, and is closed in lab", () => {
    const long = `https://app.example.com/x?pad=${"a/".repeat(1050)}&client_id=EVIL&response_type=code&${BACK}`;
    const address = written(long);
    expect(address).toBe(`${writtenName(long, 2048)}${SIGN_IN_MARK}`);
    expect(consentOpen(address, new Set(["app.example.com"]))).toBe(false);
  });

  it("V1, V2: the addresses of ordinary pages come out as main wrote them after a fill, whichever producer wrote them", () => {
    filledValues.addAccount("jack123");
    filledValues.addAccount("me@example.com");
    for (const url of ["https://github.com/jack123/widgets/settings", "https://docs.google.com/document/d/abc/edit?authuser=me@example.com"]) {
      expect(written(url)).toBe(writtenName(url, 2048).replaceAll(" ", "%20"));
      expect(written(url).endsWith("…")).toBe(false);
    }
    // The literals the edge's rows (apps/edge/src/box/browser-tasks.test.ts, V1) judge, as this writer writes them.
    expect(written("https://github.com/jack123/widgets/settings")).toBe("https://github.com/your%20account/widgets/settings");
    expect(written("https://docs.google.com/document/d/abc/edit?authuser=me@example.com")).toBe(
      "https://docs.google.com/document/d/abc/edit?authuser=your%20account",
    );
    filledValues.add("4821");
    expect(written("https://shop.example.com/orders/1482193")).toBe("https://shop.example.com/orders/1[secret]93");
    filledValues.forget();
    filledValues.addAccount("me@example.com");
    expect(written("https://login.zapier.com/login?email=me@example.com")).toBe(`https://login.zapier.com/login?email=your%20account${SIGN_IN_MARK}`);
  });
});

// SPEC-3B-REVISED v3.10, B2 and B9. An address is the main writer's output, or that output with the mark added and nothing else changed, whatever the fills and the length: the
// classifiers read it without the mark and decide as they always did. `mainWriter` is main's `writtenAddress` frozen at the merge base, and the literals are what it gave.
// The address without the one trailing mark (the protocol reads it off once, `readObservation`).
const unmarked = (address: string): string => (address.endsWith(SIGN_IN_MARK) ? address.slice(0, -SIGN_IN_MARK.length) : address);
const mainWriter = mainWrittenAddress;

const B1_INPUTS = [
  "https://acme-corp.auth0.com/authorize",
  "https://acme-corp.example.com/consent",
  "https://acme-corp.example.com/oauth2",
  "https://acme-corp.example.com/login/oauth",
  "https://shop.example.com/x?u=acme-corp&client_id=1&response_type",
];
const B2_CORPUS = [
  ...B1_INPUTS,
  G,
  MS,
  `${MS}&prompt=admin_consent`,
  `${MS}&state=s1234567&prompt=admin_consent`,
  `${MS}&state=x1234567&prompt=admin_consent`,
  `${MS}&login_hint=me&prompt=admin_consent`,
  `${G}&login_hint=bob%40example.com`,
  `${MS_BASE}&prompt=admin_consent&y=2&${BACK}`,
  "https://github.com/jack123/widgets/settings",
  "https://docs.google.com/document/d/abc/edit?authuser=me@example.com",
  "https://login.zapier.com/login?email=me@example.com",
  "https://login.zapier.com/log\u202ein",
  "https://login.zapier.com/\u00e9",
  "https://www.example.com/\u00e9",
  "https://login.zapier.com/login",
  `https://example.com/search?q=${"a/".repeat(1050)}`,
  `${G}&pad=${"a/".repeat(1100)}`,
  `https://app.example.com/x?pad=${"a/".repeat(1050)}&client_id=EVIL&response_type=code&${BACK}`,
  `https://login.zapier.com/p?${"a/".repeat(1020)}&x=zzzzzzzz`,
  // the reviewers' cases (v3.11): the mark reached `fillsAt` and `signInPath` after a fill replaced `login`, and `oauth2`
  "https://login.chase.com/",
  "https://login.chase.com",
  "https://shop.example.com/oauth2/login",
];
const B2_FILLS: readonly (() => void)[] = [
  () => undefined,
  () => filledValues.addAccount("acme-corp"),
  () => filledValues.addAccount("me&prompt=admin_consent"),
  () => filledValues.add("x1234567&prompt=admin_consent"),
  () => {
    filledValues.addAccount("bob@example.com");
    filledValues.addAccount("jack123");
    filledValues.addAccount("me@example.com");
    filledValues.add("zzzzzzzz");
  },
  () => filledValues.addLink("https://zapier.com/magic?prompt=admin_consent"),
  () => filledValues.addAccount("login"),
  () => filledValues.addAccount("oauth2"),
];

describe("an address the box writes is main's output, or main's output with the mark added (v3.10, B2)", () => {
  afterEach(() => filledValues.forget());

  it("B2: for every address of the corpus and every fill state, the address without the mark is main's, byte for byte, from each producer", () => {
    for (const [at, fill] of B2_FILLS.entries()) {
      filledValues.forget();
      fill();
      for (const url of B2_CORPUS) {
        const address = written(url);
        const main = mainWriter(url);
        expect(unmarked(address), `fill ${at}: ${url.slice(0, 80)}`).toBe(main);
        expect([main, `${main}${SIGN_IN_MARK}`], `fill ${at}: ${url.slice(0, 80)}`).toContain(address);
      }
    }
  });

  it("B2: the literals main's writer gave for the addresses of B1 after a fill replaced acme-corp, and this writer's, with the mark added", () => {
    filledValues.addAccount("acme-corp");
    const literals = [
      "https://your%20account.auth0.com/authorize",
      "https://your%20account.example.com/consent",
      "https://your%20account.example.com/oauth2",
      "https://your%20account.example.com/login/oauth",
      "https://shop.example.com/x?u=your%20account&client_id=1&response_type",
    ];
    for (const [at, url] of B1_INPUTS.entries()) {
      expect(mainWriter(url)).toBe(literals[at]);
      expect(written(url)).toBe(`${literals[at]}${SIGN_IN_MARK}`);
    }
  });

  it("B2: an address cut at the longest is main's cut, one ellipsis, with the mark after it and nothing cut more", () => {
    const url = `https://login.zapier.com/p?${"a/".repeat(1100)}&x=zzzzzzzz`;
    filledValues.add("zzzzzzzz");
    const address = written(url);
    expect(address).toBe(`${mainWriter(url)}${SIGN_IN_MARK}`);
    expect([...address]).toHaveLength(2050);
    expect(address.endsWith(`…${SIGN_IN_MARK}`)).toBe(true);
  });

  it("B9: an address with a character the clean-up takes out is marked, closed in their Chrome by the mark and closed in lab", () => {
    const address = written("https://login.zapier.com/log\u202ein");
    expect(address).toBe(`https://login.zapier.com/login${SIGN_IN_MARK}`);
    expect(consentOpen(address, TYPED)).toBe(false);
    expect(consentOpen("https://login.zapier.com/login", TYPED)).toBe(true);
    // an ordinary page with the same character is written as main writes it, unmarked
    expect(written("https://www.example.com/a\u202eb")).toBe("https://www.example.com/ab");
  });
});

// SPEC-3B-REVISED v3.11, G1. The mark is read once, by `readObservation` and `currentTab`: with the head's writer and the head's reader, a look and a `tabs_list` come out field for field as
// main's frozen writer read by main's frozen parser (`frozen-main.fixture.ts`) gives them, except the one flag `signInMark`. Every caller reads from here, so none can see the mark.
describe("the head's writer read by the head's reader is main's writer read by main's parser, except the mark (v3.11, G1)", () => {
  afterEach(() => filledValues.forget());

  const tabsOf = (url: string) => [
    { tab: "t1", current: true, title: "Sign in", url },
    { tab: "t2", current: false, title: "Other", url },
  ];
  // The mark the reader told, set aside: the one field the two sides may differ in.
  const withoutFlag = (result: ReadObservation) =>
    result.ok
      ? {
          ...result,
          observation: { ...result.observation, signInMark: undefined, tabs: result.observation.tabs.map((tab) => ({ ...tab, signInMark: undefined })) },
        }
      : result;

  it("G1: a look, for every address of the corpus and every fill state", () => {
    let marked = 0;
    for (const [at, fill] of B2_FILLS.entries()) {
      filledValues.forget();
      fill();
      for (const url of B2_CORPUS) {
        const page = { title: "Sign in", url, tabs: tabsOf(url) };
        const text = writeObservation({ ...page, root: undefined }, new RefBook());
        const result = readObservation(text);
        const main = mainReadObservation(mainLook(page));
        const why = `fill ${at}: ${url.slice(0, 80)}`;
        expect(withoutFlag(result), why).toEqual(main);
        // the flag is the mark, the page's and the other tab's each
        const lines = text.split("\n");
        const pageMarked = (lines.find((each) => each.startsWith("URL: ")) ?? "").endsWith(SIGN_IN_MARK);
        const tabMarked = (lines.find((each) => each.startsWith("  t2 ")) ?? "").endsWith(SIGN_IN_MARK);
        if (result.ok) {
          expect(result.observation.signInMark === true, why).toBe(pageMarked);
          expect(result.observation.tabs[1]?.signInMark === true, why).toBe(tabMarked);
        }
        marked += Number(pageMarked) + Number(tabMarked);
      }
    }
    // not vacuous: the corpus does hold marked addresses, among them the reviewers' two
    expect(marked).toBeGreaterThan(20);
  });

  it("G1: a tabs_list, the current tab's address, for every address of the corpus and every fill state", () => {
    for (const [at, fill] of B2_FILLS.entries()) {
      filledValues.forget();
      fill();
      for (const url of B2_CORPUS) {
        const pair = tabsOf(url);
        const head = tabsText(pair);
        const why = `fill ${at}: ${url.slice(0, 80)}`;
        expect(currentTab(head)?.url, why).toBe(mainCurrentTabAddress(mainTabsText(pair)));
        const line = head.split("\n").find((each) => each.includes("(this one)")) ?? "";
        expect(currentTab(head)?.signInMark, why).toBe(line.endsWith(SIGN_IN_MARK));
      }
    }
  });

  it("G1: the reviewers' two cases are marked in the text and read as main's address", () => {
    filledValues.addAccount("login");
    const text = writeObservation(
      { title: "Sign in", url: "https://login.chase.com", tabs: tabsOf("https://login.chase.com"), root: undefined },
      new RefBook(),
    );
    expect(text).toContain(`URL: https://your%20account.chase.com${SIGN_IN_MARK}`);
    const chase = readObservation(text);
    expect(chase.ok && chase.observation.url).toBe("https://your%20account.chase.com");
    expect(chase.ok && chase.observation.signInMark).toBe(true);
    filledValues.forget();
    filledValues.addAccount("oauth2");
    const other = readObservation(
      writeObservation(
        { title: "x", url: "https://shop.example.com/oauth2/login", tabs: tabsOf("https://shop.example.com/oauth2/login"), root: undefined },
        new RefBook(),
      ),
    );
    expect(other.ok && other.observation.url).toBe("https://shop.example.com/your%20account/login");
    expect(other.ok && other.observation.signInMark).toBe(true);
  });
});
