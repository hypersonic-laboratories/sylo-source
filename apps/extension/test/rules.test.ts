import { describe, expect, it } from "vitest";
import { isPrivateName } from "../src/policy.ts";
import { ALL_RULE_IDS, networkRules } from "../src/rules.ts";

// Chrome matches a rule's pattern with RE2; these patterns use nothing RE2 and JavaScript do not share. The highest priority that matches decides.
function loads(rules: ReturnType<typeof networkRules>, url: string): boolean {
  const matching = rules.filter((rule) => rule.condition.regexFilter === undefined || new RegExp(rule.condition.regexFilter, "i").test(url));
  const top = Math.max(...matching.map((rule) => rule.priority));
  return matching.filter((rule) => rule.priority === top).every((rule) => rule.action.type === "allow");
}

describe("the network rules before the gate is on a tab", () => {
  const rules = networkRules([4, 5]);

  it("cover the tabs' main-frame documents, with no site named", () => {
    expect(rules[0]).toMatchObject({ action: { type: "block" }, condition: { tabIds: [4, 5], resourceTypes: ["main_frame", "sub_frame"] } });
    expect(rules).toHaveLength(3);
    for (const rule of rules) {
      expect(ALL_RULE_IDS).toContain(rule.id);
      expect(rule.condition.tabIds).toEqual([4, 5]);
    }
    expect(new Set(rules.map((rule) => rule.id)).size).toBe(rules.length);
  });

  it("let any public https site through, whatever its name, port or case", () => {
    for (const url of [
      "https://github.io/a",
      "https://shop.example.com:8443/a?b=c",
      "https://SHOP.example.com/",
      "https://accounts.google.com/o/oauth2/auth",
      "https://xn--bcher-kva.example/",
      "https://example.co.uk",
    ]) {
      expect(loads(rules, url), url).toBe(true);
    }
  });

  it("turn away what the gate turns away: not https, an address, a name with no dot, a local network's name, a host hidden in the user part", () => {
    for (const url of [
      "http://example.com/",
      "https://localhost/",
      "https://printer/",
      "https://127.0.0.1/",
      "https://192.168.1.1:8443/admin",
      "https://[::1]/",
      "https://10.0.0.1./",
      "https://nas.local/",
      "https://router.lan:8080/",
      "https://wiki.internal/",
      "https://app.corp/",
      "https://x.home.arpa/",
      "https://example.com@192.168.0.1/",
      "https://evil.com@printer.local/",
      "file:///etc/hosts",
      "ftp://example.com/",
    ]) {
      expect(loads(rules, url), url).toBe(false);
    }
  });

  it("agree with the gate's own test of a name on every host the two are given", () => {
    for (const host of ["example.com", "a.b.example.org", "localhost", "foo", "foo.local", "foo.internal", "a.corp", "192.168.1.1", "x.home.arpa", "1.2.3.4"]) {
      expect(loads(rules, `https://${host}/`), host).toBe(!isPrivateName(host));
    }
  });

  it("are none when there is no tab to cover, and take away the ids of the ones a version before this made for allowed sites", () => {
    expect(networkRules([])).toEqual([]);
    expect(ALL_RULE_IDS).toContain(1);
    expect(ALL_RULE_IDS).toContain(501);
  });
});
