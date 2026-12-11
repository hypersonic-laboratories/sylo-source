import { describe, expect, test } from "vitest";
import { addressesIn, hostNames, hostOf, namesHost, namesSite } from "./egress-place.ts";

describe("a place the person chose", () => {
  test("a site stands on its own in their words, at five characters or more", () => {
    expect(namesHost("www.booking.com", ["Book it on booking.com please"])).toBe(true);
    expect(namesHost("secure.booking.com", ["Book it on booking.com please"])).toBe(true);
    expect(namesHost("tap.com", ["Check in on flytap.com"])).toBe(false);
    expect(namesHost("flytap.company", ["Check in on flytap.com"])).toBe(false);
    expect(namesHost("inro.me", ["find me a hotel in Rome"])).toBe(false);
    expect(namesHost("a.io", ["a.io"])).toBe(false);
    expect(namesHost(undefined, ["booking.com"])).toBe(false);
    expect(hostNames("www.amazon.co.uk")).toEqual(["amazon.co.uk"]);
  });

  test("a shared host is named only whole", () => {
    expect(hostNames("docs.google.com")).toEqual(["docs.google.com"]);
    expect(hostNames("evil.github.io")).toEqual(["evil.github.io"]);
    expect(hostNames("my-app.pages.dev")).toEqual(["my-app.pages.dev"]);
  });

  test("helpers read hosts and addresses", () => {
    expect(hostOf("HTTPS://Evil.Example/x")).toBe("evil.example");
    expect(hostOf("ftp://x.example")).toBeUndefined();
    expect(hostOf("not a url")).toBeUndefined();
    expect(addressesIn("cc Ana@Example.org and b@c.io")).toEqual(["ana@example.org", "b@c.io"]);
  });
});

describe("a site named by its name alone", () => {
  test("wise names wise.com and www.wise.com, and Amazon names amazon.co.uk, as a whole word", () => {
    expect(namesSite("wise.com", ["Log into wise with UK login"])).toBe(true);
    expect(namesSite("www.wise.com", ["Log into Wise with UK login"])).toBe(true);
    expect(namesSite("login.wise.com", ["log in to wise"])).toBe(true);
    expect(namesSite("amazon.co.uk", ["order it on Amazon"])).toBe(true);
    expect(namesSite("www.amazon.co.uk", ["order it on Amazon."])).toBe(true);
  });

  test("not a name inside another word, not shared hosting, not a short name, not another site's subdomain", () => {
    expect(namesSite("wise.com", ["otherwise, log in to my bank"])).toBe(false);
    expect(namesSite("wise.com", ["log in to wise-login"])).toBe(false);
    expect(namesSite("wise.herokuapp.com", ["log in to wise"])).toBe(false);
    expect(namesSite("docs.google.com", ["open docs"])).toBe(false);
    expect(namesSite("bt.com", ["log in to bt"])).toBe(false);
    expect(namesSite("wise-login.evil.example", ["log in to wise"])).toBe(false);
    expect(namesSite("localhost", ["localhost"])).toBe(false);
    expect(namesSite("192.168.1.1", ["192"])).toBe(false);
    expect(namesSite(undefined, ["wise"])).toBe(false);
  });
});
