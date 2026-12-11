// The error tracker's event for a card processor no recogniser knows (the browser-box spec, rule 101): its fixed message at the level `info`
// and its one tag, the processor's host, as GlitchTip would receive it; no other event keeps a message.
import { describe, expect, it } from "vitest";
import { ErrorReports, PRODUCTION_GLITCHTIP_HOST, type SendFn, UNRECOGNISED_PROCESSOR } from "./errors.ts";

const DSN = `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`;

function recorder(): { readonly send: SendFn; readonly events: Record<string, unknown>[] } {
  const events: Record<string, unknown>[] = [];
  const send: SendFn = async (_url, init) => {
    const body = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body instanceof Uint8Array ? init.body : undefined);
    const line = body.split("\n")[2];
    if (line !== undefined) {
      events.push(JSON.parse(line) as Record<string, unknown>);
    }
    return new Response("{}", { status: 200 });
  };
  return { send, events };
}

describe("a processor no recogniser knows", () => {
  it("is one info event with the fixed message and the host as its one tag", async () => {
    const { send, events } = recorder();
    const reports = new ErrorReports({ SYLO_ENV: "production", GLITCHTIP_DSN: DSN }, { waitUntil: () => undefined, send });
    expect(reports.processorNotRecognised("checkout.processor.example")).toEqual(expect.any(String));
    await reports.flush();
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({ level: "info", message: UNRECOGNISED_PROCESSOR, tags: { processor: "checkout.processor.example" } });
    expect(Object.keys((event?.tags ?? {}) as object)).toEqual(["processor"]);
    expect(event?.exception).toBeUndefined();
    expect(JSON.stringify(event)).not.toContain("shop.example.com");
  });

  it("sends nothing where reporting is off, and an error's own message is never kept", async () => {
    const off = recorder();
    expect(new ErrorReports({}, { waitUntil: () => undefined, send: off.send }).processorNotRecognised("checkout.processor.example")).toBeUndefined();
    expect(off.events).toEqual([]);
    const { send, events } = recorder();
    const reports = new ErrorReports({ SYLO_ENV: "production", GLITCHTIP_DSN: DSN }, { waitUntil: () => undefined, send });
    reports.report(new Error(`${UNRECOGNISED_PROCESSOR} at shop.example.com`), "box");
    await reports.flush();
    expect(events[0]?.message).toBeUndefined();
  });
});
