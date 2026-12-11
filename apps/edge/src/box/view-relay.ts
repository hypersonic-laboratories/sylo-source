// The sealed view's relay for a task in the person's own browser: chunks of ciphertext between the viewing device's `/view` connection and the
// extension's link, passed on as they are. This reads a chunk's view id and size and nothing else: the offer, the reply, the pictures and the
// taps are sealed or signed bytes to the edge, and what it logs is counts.
import { chunkWire, encodeViewMsg, readChunkWire, readViewMsg } from "@sylo/protocol/box/view";
import type { Log } from "../log.ts";

const CLOSE_NORMAL = 1000;
const CLOSE_POLICY = 1008;

export interface ViewRelayOptions {
  /** Writes one frame to the extension's link; false when no browser is linked. */
  toBrowser(text: string, start: string): boolean;
  readonly log: Log;
}

export class ChromeViewRelay {
  readonly #options: ViewRelayOptions;
  readonly #viewers = new Map<string, WebSocket>();
  /** The browser connection (its start) each view was opened on: chunks pass to and from that one alone. */
  readonly #homes = new Map<string, string>();

  constructor(options: ViewRelayOptions) {
    this.#options = options;
  }

  /** Joins the viewing device's connection to the extension for `view`; a view already joined is refused. */
  join(view: string, viewer: WebSocket, start: string): boolean {
    if (this.#viewers.has(view)) {
      return false;
    }
    this.#viewers.set(view, viewer);
    this.#homes.set(view, start);
    viewer.binaryType = "arraybuffer";
    viewer.addEventListener("message", (event) => this.#fromViewer(view, viewer, event.data));
    return true;
  }

  /** Lets go of `view`'s viewer: the connection closes. */
  leave(view: string): void {
    const viewer = this.#viewers.get(view);
    this.#viewers.delete(view);
    this.#homes.delete(view);
    shut(viewer, CLOSE_NORMAL);
  }

  /** Every viewer lets go: the browser's link is gone. */
  leaveAll(): void {
    for (const view of [...this.#viewers.keys()]) {
      this.leave(view);
    }
  }

  get joined(): number {
    return this.#viewers.size;
  }

  /** A `view_msg` frame from the extension: passed to the view's viewer as the bytes it holds. */
  fromBrowser(text: string, start: string): void {
    const chunk = readViewMsg(text);
    const viewer = chunk === undefined ? undefined : this.#viewers.get(chunk.view);
    // A chunk from a browser connection the view was not opened on (another Chrome linked to the account) is nothing of this view's.
    if (chunk === undefined || viewer === undefined || this.#homes.get(chunk.view) !== start) {
      this.#options.log("box.view", { step: "dropped", side: "browser" });
      return;
    }
    try {
      viewer.send(chunkWire(chunk.data, chunk.more));
    } catch {
      // Closed: its close ends the view.
    }
  }

  #fromViewer(view: string, viewer: WebSocket, data: string | ArrayBuffer): void {
    const chunk = typeof data === "string" ? undefined : readChunkWire(new Uint8Array(data));
    if (chunk === undefined) {
      this.#options.log("box.view", { step: "refused", side: "viewer" });
      shut(viewer, CLOSE_POLICY);
      return;
    }
    const start = this.#homes.get(view);
    if (start === undefined || !this.#options.toBrowser(encodeViewMsg({ view, more: chunk.more, data: chunk.data }), start)) {
      this.#options.log("box.view", { step: "dropped", side: "viewer" });
    }
  }
}

function shut(socket: WebSocket | undefined, code: number): void {
  try {
    socket?.close(code);
  } catch {
    // Already closed.
  }
}
