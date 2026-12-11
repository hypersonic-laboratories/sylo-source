import { describe, expect, it } from "vitest";
import { CHANNEL_BYTES_A_SECOND, MESSAGES_A_SECOND } from "../home/relay.ts";
import { RUNTIME_PACE } from "./tunnel-pace.ts";

describe("the limits a runtime keeps to", () => {
  it("stay under the relay's, in whichever second of the relay's a burst falls", () => {
    expect(RUNTIME_PACE.messagesPerSecond + RUNTIME_PACE.messagesAtOnce).toBeLessThan(MESSAGES_A_SECOND);
    expect(RUNTIME_PACE.channelBytesPerSecond).toBeLessThan(CHANNEL_BYTES_A_SECOND);
  });
});
