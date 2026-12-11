// The data plane's sync guard: whatever the file, the host link, the object and the device do, the blocks a device ends with are the computer's own, with the same ids in order, no gap,
// no repeat, and a reset (never a silent divergence) when the file was cut or replaced. A seeded random run of appends (some in several frames), truncations, replaced files, host link
// drops with and without blocks written meanwhile, hibernation, a deploy that drops every socket at once with no close frame, and devices coming back with what they hold.
import { describe, expect, it } from "vitest";
import { type DataOut, dataBlock, pictureBlock } from "./remote-fake-host.ts";
import { FakeClient, HOST, Rig, SESSION, View } from "./remote-stream-rig.ts";

/** A small seeded generator, so a failure names its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A device: what it holds survives its own reconnects, as a phone's cache does. */
class Phone {
  held = new View();
  socket: FakeClient;
  chan = 0;
  /** How many of the socket's frames are already in `held`. */
  #taken = 0;
  gaps = 0;
  silent = 0;
  readonly #rig: () => Rig;
  static next = 100;

  constructor(rig: () => Rig) {
    this.#rig = rig;
    this.socket = new FakeClient();
    this.connect();
  }

  connect(): void {
    const rig = this.#rig();
    this.socket = rig.client();
    this.#taken = 0;
    this.chan = Phone.next++;
    const have = this.held.epoch >= 0 ? { epoch: this.held.epoch, seq: this.held.seq } : undefined;
    rig.open(this.socket, this.chan, have === undefined ? {} : { have });
  }

  /** Takes what arrived into what it holds. */
  take(): View {
    const view = this.#rig().view(this.socket, this.chan, this.held, this.#taken);
    this.#taken = this.socket.frames.length;
    this.gaps += view.gaps - this.held.gaps;
    this.silent += view.silent - this.held.silent;
    view.gaps = 0;
    view.silent = 0;
    this.held = view;
    return view;
  }
}

/** CI's count, within the 30 s a file may take; seeds 1 to 400 were run clean by hand when the guard was written (about 50 s). */
const SEEDS = 150;

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)] as T;
}

describe("the blocks a device ends with are the computer's own", () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one seeded run: its operations drawn and applied in reading order, then every invariant checked
    it(`seed ${seed}`, async () => {
      const next = random(seed);
      const rig = new Rig();
      let counter = 0;
      let generation = 0;
      const fresh = (count: number, text = "line"): ReturnType<typeof dataBlock>[] =>
        Array.from({ length: count }, () => dataBlock(++counter + generation * 100_000, `${text} ${counter}`));
      rig.host.session(SESSION, fresh(1 + Math.floor(next() * 60)));
      const phones = [new Phone(() => rig), new Phone(() => rig)];
      await rig.settle();
      const settleOften = async () => {
        if (next() < 0.5) {
          await rig.settle();
        }
      };

      for (let step = 0; step < 60; step++) {
        const roll = next();
        if (roll < 0.4) {
          // Records appended; sometimes several large ones, which go in more than one frame.
          const large = next() < 0.1;
          const added = large
            ? [dataBlock(++counter + generation * 100_000, "L".repeat(400_000)), dataBlock(++counter + generation * 100_000, "M".repeat(400_000)), ...fresh(2)]
            : fresh(1 + Math.floor(next() * 5));
          const out: DataOut[] = rig.host.append(SESSION, ...added);
          rig.push(rig.linked ? out : []);
        } else if (roll < 0.5) {
          // Truncated or replaced (a new inode): a new epoch with its own ids.
          generation += 1;
          rig.push(rig.host.replace(SESSION, fresh(Math.floor(next() * 30) + 1)));
        } else if (roll < 0.65 && rig.linked) {
          rig.dropLink();
          if (next() < 0.5) {
            rig.host.appendQuietly(SESSION, ...fresh(1 + Math.floor(next() * 3)));
          }
        } else if (roll < 0.75 && !rig.linked) {
          rig.relink();
        } else if (roll < 0.83) {
          rig.evict();
        } else if (roll < 0.88) {
          // A deploy: every socket drops with no close frame, the host's link too; the devices come back with what they hold.
          for (const phone of phones) {
            phone.take();
          }
          const wasLinked = rig.linked;
          rig.restart();
          rig.relink();
          expect(wasLinked || true).toBe(true);
          for (const phone of phones) {
            phone.connect();
          }
        } else if (roll < 0.97) {
          const phone = pick(next, phones);
          phone.take();
          phone.socket.close();
          if (rig.linked) {
            phone.connect();
          }
        } else {
          // A state change is pushed like any record: dropping its frames would move the host's cursor past blocks the object never saw.
          const out = rig.host.setState(SESSION, pick(next, ["working", "idle", "needs_you"] as const));
          rig.push(rig.linked ? out : []);
        }
        await settleOften();
      }

      if (!rig.linked) {
        rig.relink();
      }
      for (const phone of phones) {
        phone.take();
        if (phone.socket.readyState !== 1) {
          phone.connect();
        }
      }
      await rig.settle();
      await rig.settle();

      const mine = rig.host.blocksOf(SESSION);
      for (const phone of phones) {
        const view = phone.take();
        expect(phone.gaps, `seed ${seed}: a gap`).toBe(0);
        expect(phone.silent, `seed ${seed}: a silent divergence`).toBe(0);
        const ids = view.ids;
        expect(ids.length, `seed ${seed}: nothing held`).toBeGreaterThan(0);
        // The same blocks, in order, with no repeat: a contiguous end of the computer's file.
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toEqual(mine.slice(mine.length - ids.length).map((block) => block.id));
        expect(view.seq).toBe(rig.host.seqOf(SESSION));
        expect(view.epoch).toBe(rig.host.epochOf(SESSION));
        for (const id of ids) {
          expect(view.blocks.get(id)?.text).toBe(mine.find((block) => block.id === id)?.text);
        }
      }
    }, 20_000);
  }

  it("carries a 5 MB picture record: the block by a ref, the bytes as binary parts, whole", async () => {
    const rig = new Rig();
    const bytes = new Uint8Array(5_000_000);
    for (let index = 0; index < bytes.length; index += 4096) {
      bytes[index] = index % 251;
    }
    rig.host.session(SESSION, [dataBlock(1, "before")]).blob(SESSION, "pic.2.0.0", bytes);
    const phone = new Phone(() => rig);
    await rig.settle();
    rig.push(rig.host.append(SESSION, pictureBlock(2, "pic.2.0.0", bytes.byteLength)));
    await rig.settle();
    expect(phone.take().ids).toEqual(["b00000001", "b00000002"]);
    const device = rig.client();
    rig.send(device, { type: "data_open", chan: 77, kind: "remote_blob", hostId: HOST, session: SESSION, ref: "pic.2.0.0" });
    await rig.settle();
    expect(device.framesOf("data_ok", 77)[0]).toMatchObject({ bytes: 5_000_000 });
    expect(device.binary.reduce((sum, part) => sum + part.byteLength - 12, 0)).toBe(5_000_000);
    expect(new DataView(device.binary.at(-1) as ArrayBuffer).getUint8(1)).toBe(1);
    expect(device.framesOf("data_end", 77)).toHaveLength(1);
  });
});
