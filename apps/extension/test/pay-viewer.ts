// The phone watching a task's tab, as the owner's run had it: a view opened in the extension, the phone's signed offer, the extension's reply, and then the sealed
// pictures the extension takes of the tab for as long as the view is open. It never taps and never takes the browser; it only watches, so every press the task
// makes happens with pictures being taken, which is what broke the press in the owner's run (pay-diag-2). The sealed channel passes through the harness's link
// unread, as it passes through the edge.
import type { KeyRole, SealedView } from "@sylo/crypto";
import { encodeViewMsg, readDown, slices, type ViewDown } from "@sylo/protocol/box/view";
import type { Harness } from "./pay-harness.ts";
import { ok, type Phone } from "./pay-phone.ts";

export class Watching {
  readonly #harness: Harness;
  readonly #me: Phone;
  readonly #run: string;
  readonly #sessionPk: Uint8Array;
  readonly #say: (line: string) => void;
  /** Pictures received by the open view so far. */
  frames = 0;
  /** The view id, while one is open. */
  view: string | undefined;
  #pump: ReturnType<typeof setInterval> | undefined;
  #sealed: SealedView | undefined;

  // Explicit fields, not parameter properties: Node runs these scripts by stripping the types alone.
  constructor(harness: Harness, me: Phone, run: string, sessionPk: Uint8Array, say: (line: string) => void) {
    this.#harness = harness;
    this.#me = me;
    this.#run = run;
    this.#sessionPk = sessionPk;
    this.#say = say;
  }

  /** Opens a view of the task's tab and watches it: true when the extension answered the offer and a picture came. */
  async open(view: string): Promise<boolean> {
    await this.#harness.done("view_open", { view, run: this.#run });
    const begun = ok(this.#me.crypto.beginView({ browser: this.#sessionPk }));
    const role: KeyRole = "biometric";
    const now = Date.now();
    const prepared = ok(
      this.#me.device.prepare(
        "view-offer",
        { account: this.#me.account, view, run: this.#run, browser: begun.browser, pk: begun.pk, at: now, exp: now + 60_000 },
        role,
      ),
    );
    const signed = ok(
      this.#me.device.finish({ type: "view-offer", role, body: prepared.body, signature: await this.#me.keys.sign(role, prepared.message) }),
    ).signed;
    ok(begun.sealedView.offered(signed));
    this.#send(view, signed);
    const reply = await this.#harness.nextViewMessage(view);
    if (reply === undefined || !begun.sealedView.establish({ reply }).ok) {
      this.#say(`view ${view}: no reply to the offer`);
      return false;
    }
    this.view = view;
    this.#sealed = begun.sealedView;
    this.#pump = setInterval(() => this.#drain(view), 80);
    const end = Date.now() + 12_000;
    while (this.frames === 0 && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    this.#say(`view ${view}: open, ${this.frames} picture(s) so far`);
    return this.frames > 0;
  }

  /** Closes the view: no more pictures. */
  async close(): Promise<void> {
    if (this.#pump !== undefined) {
      clearInterval(this.#pump);
      this.#pump = undefined;
    }
    if (this.view !== undefined) {
      await this.#harness.call("view_close", { view: this.view });
      this.view = undefined;
    }
  }

  #send(view: string, message: Uint8Array): void {
    const parts = slices(message);
    parts.forEach((data, at) => {
      this.#harness.sendRaw(encodeViewMsg({ view, more: at < parts.length - 1, data }));
    });
  }

  #drain(view: string): void {
    for (const message of this.#harness.takeViewMessages(view)) {
      const read = this.#sealed?.open(message);
      const down: ViewDown | undefined = read?.ok === true ? readDown(read.payload) : undefined;
      if (down?.kind === "frame") {
        this.frames += 1;
      }
    }
  }
}
