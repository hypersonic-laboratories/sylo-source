// A shop page for the payment end-to-ends: a real Stripe.js card field in test mode (Stripe.js from js.stripe.com), the way the owner's shop was. Each load makes its
// own PaymentIntent on Stripe's public payments demo (test mode), so the amount is known and the proof is Stripe's own status. `/shop` takes the payment; `/shop-dead`
// is the same page whose Pay button sends nothing (a page that never sends the payment, which is how a payment ends `no_request`).
import { createServer, type Server } from "node:https";

const DEMO = "https://stripe-payments-demo.appspot.com";
const money = (cents: number): string => `€${(cents / 100).toFixed(2)}`;

interface Intent {
  readonly id: string;
  readonly secret: string;
  readonly amount: number;
  readonly path: string;
  readonly at: number;
}

export class Shop {
  /** Every PaymentIntent a page load made, in order. */
  readonly intents: Intent[] = [];
  /** What the page said of its own presses (pointer events and the confirm), for the evidence. */
  readonly events: string[] = [];
  readonly #server: Server;
  #publishable = "";

  constructor(tls: { readonly key: Buffer; readonly cert: Buffer }, port: number) {
    this.#server = createServer(tls, (req, res) => void this.#serve(req.url ?? "/", res));
    this.#server.listen(port, "127.0.0.1");
  }

  close(): void {
    this.#server.close();
  }

  /** Stripe's own status of a PaymentIntent, read through the demo's public route. */
  async status(id: string): Promise<string> {
    const answer = await fetch(`${DEMO}/payment_intents/${id}/status`);
    const body = (await answer.json()) as { paymentIntent?: { status?: string } };
    return String(body.paymentIntent?.status ?? `http ${answer.status}`);
  }

  async #serve(url: string, res: import("node:http").ServerResponse): Promise<void> {
    const parsed = new URL(url, "https://x");
    try {
      if (parsed.pathname === "/log") {
        this.events.push(`${new Date().toISOString().slice(11, 23)} ${parsed.searchParams.get("e")}`);
        res.writeHead(204).end();
        return;
      }
      if (parsed.pathname === "/shop" || parsed.pathname === "/shop-dead") {
        if (this.#publishable === "") {
          this.#publishable = ((await (await fetch(`${DEMO}/config`)).json()) as { stripePublishableKey: string }).stripePublishableKey;
        }
        const made = (await (
          await fetch(`${DEMO}/payment_intents`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ currency: "eur", items: [{ type: "sku", parent: "pins-collector", quantity: 1 }] }),
          })
        ).json()) as { paymentIntent: { id: string; client_secret: string; amount: number } };
        const intent: Intent = {
          id: made.paymentIntent.id,
          secret: made.paymentIntent.client_secret,
          amount: made.paymentIntent.amount,
          path: parsed.pathname,
          at: Date.now(),
        };
        this.intents.push(intent);
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
          .end(this.#page(intent, parsed.pathname === "/shop-dead"));
        return;
      }
      res.writeHead(404).end("nope");
    } catch (error) {
      this.events.push(`ERR ${String(error).slice(0, 120)}`);
      res.writeHead(500).end("err");
    }
  }

  #page(intent: Intent, dead: boolean): string {
    return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Pins shop</title>
<body style="font:18px system-ui;max-width:520px;margin:24px"><h1>Your order</h1>
<p id=item>Stripe Pins, collector set</p><p id=total>Total: ${money(intent.amount)}</p>
<form id=f onsubmit="return false"><div style="border:1px solid #888;padding:12px;border-radius:6px"><div id=card></div></div>
<p><button type=button id=pay style="font:18px system-ui;padding:10px 18px">Pay ${money(intent.amount)}</button></p></form><p id=done></p>
<script src="https://js.stripe.com/v3/"></script><script>
const stripe = Stripe(${JSON.stringify(this.#publishable)}); const el = stripe.elements().create("card", { hidePostalCode: true }); el.mount("#card");
const done = document.getElementById("done"); const L = (e) => fetch("/log?e=" + encodeURIComponent(e)).catch(() => {});
for (const t of ["pointerdown", "mouseup", "click"]) document.addEventListener(t, (e) => { L("doc " + t + " " + Math.round(e.clientX) + "," + Math.round(e.clientY) + " on " + (e.target.id || e.target.tagName)); }, true);
document.getElementById("pay").addEventListener("click", async () => {
  ${
    dead
      ? 'L("pay click, sending nothing");'
      : `L("pay click, confirming");
  const r = await stripe.confirmCardPayment(${JSON.stringify(intent.secret)}, { payment_method: { card: el } });
  if (r.error) { done.textContent = "The payment failed: " + r.error.message; L("confirm-error " + (r.error.code || "")); }
  else { done.textContent = "Thank you for your order. Payment " + r.paymentIntent.status + "."; L("confirm-" + r.paymentIntent.status); }`
  }
});
</script>`;
  }
}
