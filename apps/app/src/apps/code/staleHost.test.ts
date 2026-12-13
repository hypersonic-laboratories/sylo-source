import { describe, expect, it } from "vitest";
import type { Host, Session } from "./model";
import { resolveStaleHosts, staleHostResolver } from "./staleHost";

const host = (id: string, online: boolean, machine?: string, label = "Beast"): Host => ({
  id,
  label,
  online,
  harnesses: [{ id: "claude" }],
  ...(machine === undefined ? {} : { machine }),
});
const sess = (key: string, hostId: string): Session =>
  ({ key, hostId, run: undefined, session: key, folder: "/x", title: key, state: "offline", at: 1, harness: "claude" }) as Session;

describe("a session kept under a host record the Mac left when it was linked again", () => {
  const hosts = [host("old", false, "m1"), host("new", true, "m1"), host("air", false, "m2", "Air")];
  it("is read as on the online computer with the same machine id", () => {
    const out = resolveStaleHosts(hosts, [sess("a", "old"), sess("b", "new")]);
    expect(out.map((s) => `${s.key}@${s.hostId}`)).toEqual(["a@new", "b@new"]);
  });
  it("is dropped when the online computer lists the same session already", () => {
    expect(resolveStaleHosts(hosts, [sess("a", "old"), sess("a", "new")]).map((s) => s.hostId)).toEqual(["new"]);
  });
  it("stays on its own computer when no online one shares the machine", () => {
    const rows = [sess("c", "air")];
    expect(resolveStaleHosts(hosts, rows)).toEqual(rows);
  });
  it("drops a copy on an offline computer when an online one lists the same session, with no machine id to match", () => {
    const h = [host("old", false, undefined, "Studio"), host("new", true)];
    expect(resolveStaleHosts(h, [sess("a", "old"), sess("a", "new"), sess("z", "old")]).map((s) => `${s.key}@${s.hostId}`)).toEqual(["a@new", "z@old"]);
  });
  it("reads a record with no machine id as the online computer that goes by the same name", () => {
    const h = [host("old", false), host("new", true), host("air", false, undefined, "Air")];
    expect(resolveStaleHosts(h, [sess("a", "old"), sess("c", "air")]).map((s) => `${s.key}@${s.hostId}`)).toEqual(["a@new", "c@air"]);
  });
  it("keeps the same objects while nothing changed", () => {
    const r = staleHostResolver();
    const rows = [sess("a", "old")];
    expect(r(hosts, rows)).toBe(r(hosts.slice(), rows));
  });
});
