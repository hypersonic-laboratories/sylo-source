import { describe, expect, it } from "vitest";
import { planeListHosts } from "./list-source";

const hosts = [
  { id: "new", first: true as const },
  { id: "old", first: undefined },
];

describe("whose list the plane gives", () => {
  it("is the computers that take a send by session id, for a person's own page", () => {
    expect([...planeListHosts(hosts, { scripted: false })]).toEqual(["new"]);
  });
  it("is none for a scripted host: the connection's own list is the source, and a guest's is the plane's like any login's", () => {
    expect(planeListHosts(hosts, { scripted: true }).size).toBe(0);
  });
});
