// A stand-in for a browser page's clipboard, for the tests of the web clipboard write.
import type { FallbackField, WebClipboardEnv } from "./web-clipboard.ts";

/** A page whose clipboard can be told to refuse, like a browser whose user-activation window has lapsed. */
export function page(opts: { api?: "takes" | "refuses" | "absent" | "needs-tap"; copy?: "takes" | "refuses" | "throws" }) {
  const log: string[] = [];
  const state = { clipboard: "", appended: 0, removed: 0, focused: 0, selected: "", tapping: false };
  const field = (): FallbackField => {
    const f: FallbackField = {
      value: "",
      readOnly: false,
      style: {},
      setAttribute: () => undefined,
      select: () => {
        state.selected = f.value;
      },
      setSelectionRange: () => undefined,
      remove: () => {
        state.removed += 1;
      },
    };
    return f;
  };
  const env: WebClipboardEnv = {
    clipboard:
      opts.api === "absent"
        ? undefined
        : {
            writeText: async (text) => {
              log.push("writeText");
              if (opts.api === "refuses" || (opts.api === "needs-tap" && !state.tapping)) {
                throw new DOMException("Document is not focused", "NotAllowedError");
              }
              state.clipboard = text;
            },
          },
    document: {
      body: {
        appendChild: () => {
          state.appended += 1;
        },
      },
      activeElement: {
        focus: () => {
          state.focused += 1;
        },
      },
      createElement: () => field(),
      copySelection: () => {
        log.push("execCommand");
        if (opts.copy === "throws") {
          throw new Error("not supported");
        }
        if (opts.copy === "refuses") {
          return false; // the browser answers false and does not throw
        }
        state.clipboard = state.selected;
        return true;
      },
    },
  };
  return { env, log, state };
}
