/**
 * A stand-in for a native module, for a test that loads a screen's wiring (features/chat/link.ts) in Node: every name is a callable, constructible,
 * indexable nothing, and `Platform` is iOS. Used as `vi.mock("react-native", async () => (await import("./native-stand-in.fixtures.ts")).any)`.
 */
type Stub = Record<string, unknown>;

const platform = { OS: "ios", select: (options: Stub) => options.ios ?? options.default };

function make(): unknown {
  const stand = (() => {}) as unknown as object;
  return new Proxy(stand, {
    get(_target, key) {
      if (key === "then") {
        return undefined;
      }
      if (key === Symbol.toPrimitive) {
        return () => "";
      }
      if (key === "__esModule") {
        return true;
      }
      if (key === "OS") {
        return "ios";
      }
      if (key === "select") {
        return platform.select;
      }
      return make();
    },
    apply() {
      return make();
    },
    construct() {
      return make() as object;
    },
    has() {
      return true;
    },
  });
}

export const any = new Proxy({} as Stub, {
  get(_target, key) {
    if (key === "then") {
      return undefined;
    }
    if (key === "__esModule") {
      return true;
    }
    if (key === "Platform") {
      return platform;
    }
    return make();
  },
  has() {
    return true;
  },
});
