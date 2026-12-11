// The crypto core's filler operations for the broker's Node, over the box's one instance of the core (core.ts), which holds every fill key it
// makes, each until its task's fills end or the box stops.
import type { FillKey, SyloCrypto } from "@sylo/crypto";
import { loadCore } from "./core.ts";
import type { CoreFillKey, FillerCore, OpenedFill } from "./filler.ts";

/** The core's filler on an instance of its own, on the release module. */
export async function loadFillerCore(): Promise<FillerCore> {
  return fillerOf(await loadCore());
}

/** The filler over an instance of the core: `createFillKey`, then each key's `openFill` and `drop`. */
export function fillerOf(crypto: SyloCrypto): FillerCore {
  return {
    makeKey: (run, start) => {
      const made = crypto.createFillKey({ run, start });
      if (!made.ok) {
        throw new Error(`the core made no fill key: ${made.code}`);
      }
      return keyOf(made.fillKey, crypto);
    },
  };
}

function keyOf(fillKey: FillKey, crypto: SyloCrypto): CoreFillKey {
  return {
    key: fillKey.key,
    signHost: async (input, sign) => {
      const prepared = fillKey.prepareHostKey(input);
      if (!prepared.ok) {
        return { ok: false, code: prepared.code };
      }
      const signature = await sign(prepared.message);
      const finished = crypto.finishHostFillKey({ body: prepared.body, browser: input.browser, signature });
      return finished.ok ? { ok: true, signed: finished.signed } : { ok: false, code: finished.code };
    },
    open: (request) => {
      const opened = fillKey.openFill(request);
      return opened.ok ? { ok: true, fill: fillOf(opened) } : { ok: false, code: opened.code };
    },
    drop: () => fillKey.drop(),
  };
}

// The core writes a member a seal doesn't hold as null; the filler, as absent.
function fillOf(opened: Extract<ReturnType<FillKey["openFill"]>, { ok: true }>): OpenedFill {
  if (opened.kind === "code") {
    return { kind: "code", code: opened.code };
  }
  const { username, password, item } = opened;
  return { kind: "login", ...(password === null ? {} : { password }), ...(username === null ? {} : { username }), ...(item === null ? {} : { item }) };
}
