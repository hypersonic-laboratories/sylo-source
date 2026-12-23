// The requests for the `peers` secret (client protocol, rule 1170): one open for each reason, closed when nothing waits for it or its own release came.
import type { IntentRequestFrame } from "@sylo/protocol/client/frames";
import { beforeEach, describe, expect, it } from "vitest";
import { PeersAsks } from "./peers-asks.ts";

let told: IntentRequestFrame[] = [];
let ids = 0;
const make = (): PeersAsks => {
  const newId = (): string => {
    ids += 1;
    return `rq-${ids}`;
  };
  return new PeersAsks({ newId, tell: (frame) => void told.push(frame), log: () => undefined });
};
const said = (): string[] => told.splice(0).map((frame) => `${frame.reason} ${frame.state} ${frame.requestId}`);

beforeEach(() => {
  told = [];
  ids = 0;
});

describe("the requests for the `peers` secret", () => {
  it("are one for each reason, told once, with the scope `peers`", () => {
    const asks = make();
    asks.settle({ send: true, open: false });
    asks.settle({ send: true, open: true });
    asks.settle({ send: true, open: true });
    expect(told.every((frame) => frame.scope === "peers")).toBe(true);
    expect(said()).toEqual(["send open rq-1", "open open rq-2"]);
    expect(asks.frames().map((frame) => frame.requestId)).toEqual(["rq-1", "rq-2"]);
  });

  it("close when nothing waits any more, or when a release of their own reason came", () => {
    const asks = make();
    asks.settle({ send: true, open: true });
    said();
    asks.released("open");
    expect(said()).toEqual(["open closed rq-2"]);
    asks.settle({ send: true, open: false });
    expect(said()).toEqual([]);
    // the open release sent what waited too: the request to send closes by leaving nothing waiting
    asks.settle({ send: false, open: false });
    expect(said()).toEqual(["send closed rq-1"]);
    expect(asks.frames()).toEqual([]);
    asks.settle({ send: true, open: false });
    expect(said()).toEqual(["send open rq-3"]);
  });
});
