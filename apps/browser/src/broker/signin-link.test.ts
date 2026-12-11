// biome-ignore-all lint/security/noSecrets: made-up link tokens, followed through the box to show they go nowhere.
// The link a site emailed the person, opened in the task's tab (the browser-box spec, rule 190): refused for a page that isn't https or is of another
// site, the load that ends on another site put on a blank page, and the address nowhere in what the box answers afterwards.
import { readObservation } from "@sylo/protocol/box/observation";
import { boxOps, checkBoxArgs, LINK_APEX_MINOR, readBoxLanded, readBoxOpened } from "@sylo/protocol/box/ops";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import { FakeChrome } from "./windows.fixtures.ts";
import { filledValues } from "./wipe.ts";

const PAGE = "https://www.example.com/check-your-email";
const MAGIC = "Zx81QkLm20abCdEf";
const LINK = `https://www.example.com/auth/magic/${MAGIC}?next=%2Faccount&session=Qq77Ww88#frag-77`;

let calls = 0;
function call(op: string, args: Record<string, unknown> = {}, minor = 31): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor };
}

/** A Chrome whose load of the link ends at `redirect`, as a site's redirect does. */
class Redirecting extends FakeChrome {
  redirect: string | undefined;
  /** The address whose load is redirected, when it is not the one of `LINK`. */
  from = LINK;
  override async send(method: string, params: Record<string, unknown> = {}, options = {}): Promise<unknown> {
    const moved = method === "Page.navigate" && this.redirect !== undefined && String(params.url) === this.from ? { ...params, url: this.redirect } : params;
    return super.send(method, moved, options);
  }
}

async function world(): Promise<{ chrome: Redirecting; driver: BrowserDriver }> {
  const chrome = new Redirecting();
  const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
  await driver.act(call("open", { url: PAGE }));
  return { chrome, driver };
}

const opened = (chrome: FakeChrome): string[] => chrome.sentOf("Page.navigate").map((each) => String(each.params.url));

afterEach(() => filledValues.forget());

describe("the box's op for an emailed sign-in link", () => {
  it("is an op of box minor 31 and no earlier", () => {
    expect(boxOps).toContain("open_signin_link");
  });

  it("opens the link in the task's tab and answers with the page it ended on, its origin alone", async () => {
    const { chrome, driver } = await world();
    const answer = await driver.openSigninLink(call("open_signin_link", { run: "run-1", url: LINK }));
    expect(opened(chrome).at(-1)).toBe(LINK);
    expect(JSON.parse(answer)).toEqual({ opened: true, url: "https://www.example.com" });
    expect(readBoxOpened(answer)).toBe(true);
    expect(answer).not.toContain(MAGIC);
  });

  it("shows the tab's address as its origin alone in every observation after it, with no query, fragment or token, until the tab goes on", async () => {
    const { chrome, driver } = await world();
    await driver.openSigninLink(call("open_signin_link", { run: "run-1", url: LINK }));
    const looked = await driver.observe({}, call("observe"));
    const seen = [looked, await driver.tabs(call("tabs_list"))];
    for (const text of seen) {
      expect(text).toContain("https://www.example.com");
      for (const part of [MAGIC, "?", "#", "frag-77", "session=", "/auth/magic"]) {
        expect(text, part).not.toContain(part);
      }
    }
    const read = readObservation(looked);
    expect(read.ok && read.observation.url).toBe("https://www.example.com");
    // The page's own words that echo the address are wiped, as a typed value is.
    const target = [...chrome.targets.values()][0];
    if (target === undefined) {
      throw new Error("no tab");
    }
    target.title = `Signing in at ${LINK}`;
    expect(await driver.tabs(call("tabs_list"))).not.toContain(MAGIC);
    // Once the tab goes on, its address is shown as it is.
    await driver.act(call("open", { url: "https://www.example.com/account" }));
    expect(await driver.tabs(call("tabs_list"))).toContain("https://www.example.com/account");
  });

  it("wipes the address in the other spellings a page may write it in: as the browser reads it, with its escapes read, and its parts", async () => {
    const { driver } = await world();
    await driver.openSigninLink(
      call("open_signin_link", { run: "run-1", url: "HTTPS://WWW.EXAMPLE.COM:443/auth/magic/Zx81QkLm20abCdEf?next=%2Faccount&session=Qq77Ww88#frag-77" }),
    );
    for (const spelling of [
      LINK,
      "https://www.example.com/auth/magic/Zx81QkLm20abCdEf?next=/account&session=Qq77Ww88#frag-77",
      "/auth/magic/Zx81QkLm20abCdEf?next=%2Faccount&session=Qq77Ww88#frag-77",
    ]) {
      expect(filledValues.wipe(`Back at ${spelling} again`), spelling).not.toContain(MAGIC);
    }
  });

  it("wipes a secret that stands only in the query, written the way a page writes it unescaped", async () => {
    const { driver } = await world();
    await driver.openSigninLink(call("open_signin_link", { run: "run-1", url: "https://www.example.com/sign-in?next=%2Faccount&grant=Kp5Jh7Rt3Wq9#done" }));
    for (const spelling of ["next=/account&grant=Kp5Jh7Rt3Wq9", "grant=Kp5Jh7Rt3Wq9", "Kp5Jh7Rt3Wq9"]) {
      expect(filledValues.wipe(`Back at ${spelling} again`), spelling).not.toContain("Kp5Jh7Rt3Wq9");
    }
  });

  it("wipes a token in any segment of the path: before a trailing slash, or in the middle of it", async () => {
    const [trailing, middle, letters] = ["Mn4Pq8Rs2Tv6", "Xw3Yz7Ab1Cd5", "qrstuvwxyzabcdefgh"];
    const { driver } = await world();
    await driver.openSigninLink(call("open_signin_link", { run: "run-1", url: `https://www.example.com/verify/${trailing}/` }));
    await driver.openSigninLink(call("open_signin_link", { run: "run-1", url: `https://www.example.com/magic/${middle}/confirm?code2=${letters}` }));
    for (const token of [trailing, middle, letters]) {
      expect(filledValues.wipe(`Back at /x/${token}/y`), token).not.toContain(token);
    }
  });

  it("refuses an address that isn't https, or of another registrable domain than the page the tab shows, and loads nothing", async () => {
    const { chrome, driver } = await world();
    const loads = opened(chrome).length;
    for (const url of [
      "http://www.example.com/auth/magic/Zx81QkLm20abCdEf",
      "https://www.example.net/auth/magic/Zx81QkLm20abCdEf",
      "https://example.com.evil.net/auth/magic/Zx81QkLm20abCdEf",
      "https://click.mailer-esp.net/auth/magic/Zx81QkLm20abCdEf",
      "javascript:alert(1)",
      "not an address",
    ]) {
      await expect(driver.openSigninLink(call("open_signin_link", { run: "run-1", url })), url).rejects.toMatchObject({
        outcome: "refused",
        code: "unsafe_frame",
      });
    }
    expect(opened(chrome)).toHaveLength(loads);
  });

  it("refuses a tab that is on no page of a site: a blank tab has no site the link could belong to", async () => {
    const chrome = new Redirecting();
    const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
    await expect(driver.openSigninLink(call("open_signin_link", { run: "run-1", url: LINK }))).rejects.toMatchObject({ code: "unsafe_frame" });
  });

  it("answers not_found for a window that isn't there", async () => {
    const { driver } = await world();
    await expect(driver.openSigninLink(call("open_signin_link", { run: "run-1", window: "w9", url: LINK }))).rejects.toMatchObject({
      outcome: "refused",
      code: "not_found",
    });
  });

  it("loads about:blank and refuses when the load ends on another site, and shows that blank page as it is", async () => {
    const { chrome, driver } = await world();
    chrome.redirect = "https://accounts.other-site.net/landing?token=Aa11Bb22Cc33";
    await expect(driver.openSigninLink(call("open_signin_link", { run: "run-1", url: LINK }))).rejects.toMatchObject({
      outcome: "refused",
      code: "unsafe_frame",
    });
    expect(opened(chrome).at(-1)).toBe("about:blank");
    const text = await driver.tabs(call("tabs_list"));
    expect(text).toContain("about:blank");
    expect(text).not.toContain("other-site");
  });

  it("keeps the address out of an error: a page that cannot be reached is load_failed with no address", async () => {
    const { chrome, driver } = await world();
    const send = chrome.send.bind(chrome);
    chrome.send = async (method, params = {}, options = {}) =>
      method === "Page.navigate" && String(params.url) === LINK ? { errorText: "net::ERR_NAME_NOT_RESOLVED" } : send(method, params, options);
    const failure = await driver.openSigninLink(call("open_signin_link", { run: "run-1", url: LINK })).catch((error: unknown) => error);
    expect(failure).toMatchObject({ outcome: "failed", code: "load_failed" });
    expect(JSON.stringify(failure)).not.toContain(MAGIC);
  });
});

// A shared host's own address is a site and a tenant of it another (box minor 41's `apex`).
describe("the emailed link on a shared host, with apex", () => {
  const ApexPage = "https://substack.com/sign-in";
  const ApexLink = "https://substack.com/account/login/Zx81QkLm20abCdEf";
  const TenantLink = "https://someone.substack.com/account/login/Zx81QkLm20abCdEf";
  const apexCall = (url: string, apex: boolean | "absent" = true) =>
    call("open_signin_link", { run: "run-1", url, ...(apex === "absent" ? {} : { apex }) }, LINK_APEX_MINOR);

  async function at(page: string): Promise<{ chrome: Redirecting; driver: BrowserDriver }> {
    const chrome = new Redirecting();
    const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
    await driver.act(call("open", { url: page }));
    return { chrome, driver };
  }

  it("opens a link on the shared host's own address in a tab on it, and says it landed on the site", async () => {
    const { chrome, driver } = await at(ApexPage);
    const answer = await driver.openSigninLink(apexCall(ApexLink));
    expect(opened(chrome).at(-1)).toBe(ApexLink);
    expect(JSON.parse(answer)).toEqual({ opened: true, url: "https://substack.com", landed: "site" });
    expect(readBoxOpened(answer)).toBe(true);
    expect(readBoxLanded(answer)).toBe("site");
    expect(answer).not.toContain("Zx81QkLm20abCdEf");
  });

  it("refuses a tenant's address from the shared host's own tab, naming where it stood, and loads nothing", async () => {
    const { chrome, driver } = await at(ApexPage);
    const loads = opened(chrome).length;
    await expect(driver.openSigninLink(apexCall(TenantLink))).rejects.toMatchObject({ outcome: "refused", code: "unsafe_frame", detail: "link_under_site" });
    await expect(driver.openSigninLink(apexCall("https://evil.example.net/x"))).rejects.toMatchObject({ code: "unsafe_frame", detail: "link_other" });
    await expect(driver.openSigninLink(apexCall("http://substack.com/x"))).rejects.toMatchObject({ code: "unsafe_frame", detail: "link_not_https" });
    expect(opened(chrome)).toHaveLength(loads);
  });

  it("refuses the shared host's own address from a tenant's tab, and a tenant's from the same tenant's tab opens", async () => {
    const { chrome, driver } = await at("https://someone.substack.com/sign-in");
    await expect(driver.openSigninLink(apexCall(ApexLink))).rejects.toMatchObject({ code: "unsafe_frame", detail: "link_other" });
    await expect(driver.openSigninLink(apexCall("https://other.substack.com/x"))).rejects.toMatchObject({ code: "unsafe_frame" });
    await driver.openSigninLink(apexCall(TenantLink));
    expect(opened(chrome).at(-1)).toBe(TenantLink);
  });

  it("puts the tab on about:blank when the load ends on a tenant, and says it landed elsewhere", async () => {
    const { chrome, driver } = await at(ApexPage);
    chrome.from = ApexLink;
    chrome.redirect = "https://someone.substack.com/landing?token=Aa11Bb22Cc33";
    await expect(driver.openSigninLink(apexCall(ApexLink))).rejects.toMatchObject({
      outcome: "refused",
      code: "unsafe_frame",
      detail: "link_site_landed_other",
    });
    expect(opened(chrome).at(-1)).toBe("about:blank");
  });

  it("is today's rule without apex: the shared host's own address has no registrable domain, and the refusal says nothing more (the twin)", async () => {
    for (const say of ["absent", false] as const) {
      const { chrome, driver } = await at(ApexPage);
      const loads = opened(chrome).length;
      const failure = await driver.openSigninLink(apexCall(ApexLink, say)).catch((error: unknown) => error);
      expect(failure).toMatchObject({ outcome: "refused", code: "unsafe_frame" });
      expect((failure as { detail?: string }).detail).toBeUndefined();
      expect(opened(chrome)).toHaveLength(loads);
    }
    // A site of an ordinary host answers as it did, with no `landed`.
    const { driver } = await world();
    expect(JSON.parse(await driver.openSigninLink(call("open_signin_link", { run: "run-1", url: LINK })))).toEqual({
      opened: true,
      url: "https://www.example.com",
    });
  });

  it("reads apex only on a connection of minor 41 or later", async () => {
    const { driver } = await at(ApexPage);
    await expect(driver.openSigninLink(call("open_signin_link", { run: "run-1", url: ApexLink, apex: true }, LINK_APEX_MINOR - 1))).rejects.toMatchObject({
      code: "unsafe_frame",
    });
    expect(checkBoxArgs("open_signin_link", { run: "run-1", url: ApexLink, apex: true }, LINK_APEX_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("open_signin_link", { run: "run-1", url: ApexLink, apex: true }, LINK_APEX_MINOR - 1)).toMatchObject({ ok: false });
    expect(checkBoxArgs("open_signin_link", { run: "run-1", url: ApexLink, apex: false }, LINK_APEX_MINOR)).toMatchObject({ ok: false });
  });
});
