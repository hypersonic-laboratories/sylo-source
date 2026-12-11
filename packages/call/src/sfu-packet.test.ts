import { describe, expect, test } from "vitest";
import { decodeSfuPacket, encodeSfuPacket, FRAME_BYTES, MAX_PACKET_BYTES, packetize } from "./sfu-packet.ts";

describe("the media server's packet", () => {
  test("is protobuf: field 1 and 2 varints, field 5 the payload", () => {
    expect(Array.from(encodeSfuPacket({ sequenceNumber: 1, timestamp: 300, payload: Uint8Array.from([9, 8]) }))).toEqual([
      0x08, 0x01, 0x10, 0xac, 0x02, 0x2a, 0x02, 9, 8,
    ]);
  });

  test("leaves zero scalars out, as proto3 writes them", () => {
    expect(Array.from(encodeSfuPacket({ sequenceNumber: 0, timestamp: 0, payload: Uint8Array.from([7]) }))).toEqual([0x2a, 0x01, 7]);
  });

  test("reads back what it writes, the largest numbers included, and skips unknown fields", () => {
    const packet = { sequenceNumber: 0xffff_ffff, timestamp: 123_456_789, payload: new Uint8Array(FRAME_BYTES).fill(3) };
    expect(decodeSfuPacket(encodeSfuPacket(packet))).toEqual(packet);
    const withUnknown = Uint8Array.from([0x18, 0x05, 0x22, 0x01, 0x00, 0x2a, 0x01, 0x07]);
    expect(decodeSfuPacket(withUnknown)).toEqual({ sequenceNumber: 0, timestamp: 0, payload: Uint8Array.from([7]) });
    expect(decodeSfuPacket(Uint8Array.from([0x2a, 0x05, 1]))).toBeUndefined();
    expect(decodeSfuPacket(Uint8Array.from([0x0d, 0, 0, 0, 0]))).toBeUndefined();
  });

  test("refuses to write a packet over the size limit", () => {
    expect(() => encodeSfuPacket({ sequenceNumber: 1, timestamp: 1, payload: new Uint8Array(MAX_PACKET_BYTES) })).toThrow();
  });

  test("cuts PCM into 20 ms packets numbered on, the timestamp in samples per channel", () => {
    const pcm = new Uint8Array(FRAME_BYTES * 2 + 400);
    const { packets, sequence, timestamp } = packetize(pcm, 10, 1000);
    expect(packets).toHaveLength(3);
    const read = packets.map((packet) => decodeSfuPacket(packet));
    expect(read.map((packet) => packet?.sequenceNumber)).toEqual([10, 11, 12]);
    expect(read.map((packet) => packet?.timestamp)).toEqual([1000, 1960, 2920]);
    expect(read.map((packet) => packet?.payload.length)).toEqual([FRAME_BYTES, FRAME_BYTES, 400]);
    expect(sequence).toBe(13);
    expect(timestamp).toBe(3020);
    expect(FRAME_BYTES).toBe(3840);
  });
});
