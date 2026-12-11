/**
 * Dev only: a deletion's core over a stand-in backend and device, so Data controls and the notice show each state without a backend, for
 * headless screenshots, from any address: `?deletion=none|pending|started|refused`. `none` has no deletion until the hold asks for one;
 * `refused` waits, and refuses to be kept, as a backend that began the purge does. Nothing here is reached in a release build: the notice
 * asks for it only under `__DEV__` (DeletionNotice.tsx).
 */
import { DeletionCore } from "@/core/deletion/deletion-core";
import { memoryStore } from "@/core/platform/device-store";

const WEEK = 7 * 86_400_000;

export function devDeletionCore(kind: string): DeletionCore | undefined {
  if (kind !== "none" && kind !== "pending" && kind !== "started" && kind !== "refused") return undefined;
  const requested = Date.now();
  let held = kind !== "none";
  const deletion = () => ({ deletion: { requested, due: requested + WEEK, device: "AAAAAAAAAAAAAAAAAAAAAA", proof: "AAAA", started: kind === "started" } });
  const fetch = async (_url: string, init: RequestInit): Promise<Response> => {
    if (init.method === "DELETE") {
      if (kind === "refused") return Response.json({ error: "deletion_started" }, { status: 409 });
      held = false;
      return Response.json({});
    }
    if (init.method === "POST") held = true;
    return Response.json(held ? deletion() : {});
  };
  const core = new DeletionCore({
    target: { origin: "https://api.example.invalid", backendToken: async () => "dev", fetch },
    device: async () => ({
      account: () => new Uint8Array(32),
      presenceRequestProof: async () => ({ ok: true, proof: new Uint8Array(1) }),
      checkDeletionProof: () => ({ ok: true, device: new Uint8Array(16) }),
      adoptChain: async () => true,
    }),
    account: async () => "dev",
    erase: async () => undefined,
    onDeleted: () => undefined,
    store: memoryStore(),
  });
  void core.refresh();
  return core;
}
