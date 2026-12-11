// A WebSocket for the key page's tests: frames in as the edge would encode them, frames out as the page sent them.

import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { SocketLike } from "./connection.ts";

export class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];
  closedWith: number | undefined;
  readonly url: string;
  readonly protocols: readonly string[];
  constructor(url: string, protocols: readonly string[]) {
    this.url = url;
    this.protocols = protocols;
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }
  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  hear(frame: Record<string, unknown>): void {
    this.onmessage?.({ data: encodeServerFrame(frame as never, { minor: 273, caps: new Set(["web_vault", "autonomy"]) }) });
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  types(): unknown[] {
    return this.sent.map((frame) => frame.type);
  }
}
