// Where a browser task's secret could end up past the box, for the tests that plant one: everything the person's object says or writes, by name. What is
// sealed is read as it goes in to be sealed: a search of sealed bytes finds nothing whatever they hold.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { expect, vi } from "vitest";
import { SyloKeys } from "../sylo-keys.ts";
import { holds } from "../test-absent.ts";
import { dumpOf, type World } from "./test-signin.ts";

export interface SealedText {
  /** What was sealed: a row's kind or its use (`checkpoint`, `blob`). */
  readonly what: string;
  readonly text: string;
}

/** Everything the object seals for itself or the backend from here on, before it is sealed: a task's rows, checkpoints, records and blobs all go through these two. */
export function watchSeals(): readonly SealedText[] {
  const sealed: SealedText[] = [];
  for (const method of ["seal", "sealToWait"] as const) {
    const real = SyloKeys.prototype[method];
    vi.spyOn(SyloKeys.prototype, method).mockImplementation(function (this: SyloKeys, ctx, plaintext) {
      sealed.push({ what: "kind" in ctx ? String(ctx.kind) : ctx.use, text: new TextDecoder().decode(plaintext) });
      return real.call(this, ctx, plaintext);
    });
  }
  return sealed;
}

/** What the backend was given: the envelopes, the notifications asked for and the log, as text. */
function backendText(world: World): string {
  const { backend } = world;
  const envelopes = [...backend.blobs.values(), ...backend.records.values(), ...[...backend.unlockLog.values()].flat()].map((each) =>
    new TextDecoder().decode(each.envelope),
  );
  return [...envelopes, JSON.stringify(backend.notified), JSON.stringify(backend.answered)].join("\n");
}

/** Each place a secret could be, by name, with its text. */
export async function sinksOf(world: World, saw: readonly string[], sealed: readonly SealedText[]): Promise<Record<string, string>> {
  return {
    "model messages": saw.join("\n"),
    checkpoints: textOf(sealed, "checkpoint"),
    "sealed rows": sealed.map((each) => each.text).join("\n"),
    "client frames": JSON.stringify([world.phone, world.laptop, world.older].map((device) => device.arrivals)),
    logs: world.logged.join("\n"),
    "object storage": await dumpOf(world.person.name),
    backend: backendText(world),
    "box calls": JSON.stringify(world.box.brokers.flatMap((broker) => broker.calls)),
  };
}

function textOf(sealed: readonly SealedText[], what: string): string {
  return sealed
    .filter((each) => each.what === what)
    .map((each) => each.text)
    .join("\n");
}

export function holding(sinks: Readonly<Record<string, string>>, secret: string): string[] {
  const texts = [secret, encodeBase64url(new TextEncoder().encode(secret))];
  return Object.entries(sinks)
    .filter(([, text]) => texts.some((each) => holds(text, each)))
    .map(([name]) => name);
}

/** The task's page is in what the model read and in what its checkpoint kept, so a search that found no secret there looked at the real thing. */
export function searchedAll(sinks: Readonly<Record<string, string>>): void {
  for (const name of ["model messages", "checkpoints", "sealed rows", "box calls"]) {
    expect(sinks[name], name).toContain("www.example.com");
  }
  for (const name of ["client frames", "logs", "object storage", "backend"]) {
    expect(sinks[name]?.length, name).toBeGreaterThan(100);
  }
}
