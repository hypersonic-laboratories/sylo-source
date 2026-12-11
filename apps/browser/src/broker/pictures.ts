// A view's pictures (the browser-box spec, rule 126, `sylo/pictures`): for a window that has no WebRTC, the box's screen as one JPEG at a time on the
// view's own connection, taken from neko's screencast with the view's own session. One picture is asked for, sent and (if the connection's
// network is still busy with the last one) skipped before the next is asked for, so a slow viewer slows only itself. What is sent is counted and
// never kept, logged or looked at past its first bytes.

/** The least time between the end of one picture and the asking for the next: about ten a second at most. */
export const PICTURE_GAP_MS = 90;
/** How long the feed waits after a failed ask, which grows with the failures in a row, up to the last. */
const PICTURE_BACKOFF_MS = [250, 500, 1000, 2000] as const;
/** After this many asks in a row that failed, the feed ends: neko has no screencast, or the session is gone. */
export const PICTURE_FAILURES = 30;
/** The most a picture may be: Cloudflare takes a WebSocket message of 1 MiB at most. */
export const PICTURE_MAX_BYTES = 900 * 1024;

/** What a feed counts, and nothing else: how many pictures and bytes were sent, and why others were not. */
export interface PictureCounts {
  sent: number;
  bytes: number;
  /** Asked for and the same as the last one sent. */
  same: number;
  /** Asked for and not sent because the connection had not taken the last yet. */
  busy: number;
  /** Not a JPEG, or past `PICTURE_MAX_BYTES`. */
  refused: number;
  /** Asks that failed. */
  failed: number;
}

export interface PictureSource {
  /** The latest picture of the screen. */
  picture(): Promise<Uint8Array>;
}

export interface PictureSink {
  readonly open: boolean;
  /** Bytes written and not yet taken by the network; absent when the sink can't tell. */
  readonly buffered?: number;
  send(data: Uint8Array): void;
}

/** Whether `bytes` begin as a JPEG does (the start-of-image marker and the marker after it): the one check a viewer relies on for a picture message. */
export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.byteLength > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b);
}

export class PictureFeed {
  readonly counts: PictureCounts = { sent: 0, bytes: 0, same: 0, busy: 0, refused: 0, failed: 0 };
  readonly #source: PictureSource;
  readonly #sink: PictureSink;
  readonly #gap: number;
  #stopped: boolean = false;
  #wake: (() => void) | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #last: Uint8Array | undefined;

  constructor(source: PictureSource, sink: PictureSink, gap: number = PICTURE_GAP_MS) {
    this.#source = source;
    this.#sink = sink;
    this.#gap = gap;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  /** Starts asking; the first picture is sent as soon as neko has one. */
  start(): void {
    void this.#run();
  }

  /** Ends the feed: no ask is made after this, and a picture that comes back after it is dropped. */
  stop(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    this.#wake?.();
  }

  async #run(): Promise<void> {
    let failures = 0;
    while (!this.stopped && this.#sink.open) {
      let pause = this.#gap;
      try {
        const picture = await this.#source.picture();
        if (this.stopped || !this.#sink.open) {
          break;
        }
        failures = 0;
        this.#offer(picture);
      } catch {
        this.counts.failed += 1;
        failures += 1;
        if (failures >= PICTURE_FAILURES) {
          break;
        }
        pause = PICTURE_BACKOFF_MS[Math.min(failures, PICTURE_BACKOFF_MS.length) - 1] ?? this.#gap;
      }
      await this.#sleep(pause);
    }
    this.#stopped = true;
  }

  #offer(picture: Uint8Array): void {
    if (!isJpeg(picture) || picture.byteLength > PICTURE_MAX_BYTES) {
      this.counts.refused += 1;
    } else if (this.#last !== undefined && same(this.#last, picture)) {
      this.counts.same += 1;
    } else if ((this.#sink.buffered ?? 0) > 0) {
      this.counts.busy += 1;
    } else {
      this.#sink.send(picture);
      this.#last = picture;
      this.counts.sent += 1;
      this.counts.bytes += picture.byteLength;
    }
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopped) {
        resolve();
        return;
      }
      const done = (): void => {
        if (this.#timer !== undefined) {
          clearTimeout(this.#timer);
        }
        this.#timer = undefined;
        this.#wake = undefined;
        resolve();
      };
      this.#wake = done;
      this.#timer = setTimeout(done, ms);
    });
  }
}
