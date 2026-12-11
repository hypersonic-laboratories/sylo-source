// The app's code and the packages it shares with the edge (@sylo/protocol, @sylo/mepedia) are written to ES2025, which Node and workerd run
// in full. Hermes, the JavaScript engine React Native runs on phones, lacks some of it, and a call to a method it lacks throws a TypeError
// the first time that line runs: Mepedia's article reader sorted its problems with Array.prototype.toSorted, so on iOS and Android every
// page with an article your Sylo wrote threw while the tab drew, and the tab showed "Something went wrong" for good (GlitchTip issues 10,
// 11, 12 and 16). Each method below is installed only where the engine lacks it, as the built-in would be: not enumerable, writable,
// configurable. `POLYFILLED` names them all, and tools/src/hermes-apis.test.ts holds every newer method app-reachable code calls to that list.

/** Whether every surrogate in `text` is half of a pair: what isWellFormed answers. */
export function isWellFormed(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return false;
      }
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** `text` with each lone surrogate replaced by U+FFFD: what toWellFormed answers. */
export function toWellFormed(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text.slice(index, index + 2);
        index += 1;
      } else {
        out += "�";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "�";
    } else {
      out += text.charAt(index);
    }
  }
  return out;
}

/** A sorted copy, the original untouched: what toSorted answers. Holes read as undefined, which sorts last, as the built-in has it. */
export function toSorted<T>(items: ArrayLike<T>, compare?: (one: T, other: T) => number): T[] {
  if (compare !== undefined && typeof compare !== "function") {
    throw new TypeError("The comparison function must be either a function or undefined");
  }
  const copy = Array.from(items);
  return compare === undefined ? copy.sort() : copy.sort(compare);
}

/** A reversed copy: what toReversed answers. */
export function toReversed<T>(items: ArrayLike<T>): T[] {
  return Array.from(items).reverse();
}

/** A copy with `skip` items from `start` replaced by `inserted`: what toSpliced answers, arguments read as splice reads them. */
export function toSpliced<T>(items: ArrayLike<T>, ...args: readonly unknown[]): T[] {
  const copy = Array.from(items);
  if (args.length === 0) {
    return copy;
  }
  const [start, skip, ...inserted] = args;
  if (args.length === 1) {
    copy.splice(Number(start));
  } else {
    copy.splice(Number(start), Number(skip), ...(inserted as T[]));
  }
  return copy;
}

/** A copy with the item at `index` (from the end when negative) replaced: what `with` answers, a RangeError for an index outside. */
export function withItem<T>(items: ArrayLike<T>, index: number, value: T): T[] {
  const copy = Array.from(items);
  const relative = Math.trunc(Number(index)) || 0;
  const at = relative < 0 ? copy.length + relative : relative;
  if (at < 0 || at >= copy.length) {
    throw new RangeError("Invalid index");
  }
  copy[at] = value;
  return copy;
}

/** The index of the last item `test` holds for, or -1: what findLastIndex answers. */
export function findLastIndex<T>(items: ArrayLike<T>, test: (item: T, index: number, items: ArrayLike<T>) => unknown, self?: unknown): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (test.call(self, items[index] as T, index, items)) {
      return index;
    }
  }
  return -1;
}

/** The last item `test` holds for, or undefined: what findLast answers. */
export function findLast<T>(items: ArrayLike<T>, test: (item: T, index: number, items: ArrayLike<T>) => unknown, self?: unknown): T | undefined {
  const index = findLastIndex(items, test, self);
  return index === -1 ? undefined : items[index];
}

/** A promise with its resolve and reject handed out: what Promise.withResolvers answers. */
export function withResolvers<T>(): { promise: Promise<T>; resolve: (value: T | PromiseLike<T>) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Every method this file installs where it's missing, as `Owner.prototype.name` or `Owner.name`. */
export const POLYFILLED = [
  "String.prototype.isWellFormed",
  "String.prototype.toWellFormed",
  "Array.prototype.toSorted",
  "Array.prototype.toReversed",
  "Array.prototype.toSpliced",
  "Array.prototype.with",
  "Array.prototype.findLast",
  "Array.prototype.findLastIndex",
  "Promise.withResolvers",
] as const;

function install(owner: object, name: string, value: (...args: never[]) => unknown): void {
  if (typeof (owner as Record<string, unknown>)[name] !== "function") {
    Object.defineProperty(owner, name, { configurable: true, writable: true, enumerable: false, value });
  }
}

export function installPolyfills(): void {
  install(String.prototype, "isWellFormed", function (this: string): boolean {
    return isWellFormed(String(this));
  });
  install(String.prototype, "toWellFormed", function (this: string): string {
    return toWellFormed(String(this));
  });
  install(Array.prototype, "toSorted", function <T>(this: T[], compare?: (one: T, other: T) => number): T[] {
    return toSorted(this, compare);
  });
  install(Array.prototype, "toReversed", function <T>(this: T[]): T[] {
    return toReversed(this);
  });
  install(Array.prototype, "toSpliced", function <T>(this: T[], ...args: unknown[]): T[] {
    return toSpliced(this, ...args);
  });
  install(Array.prototype, "with", function <T>(this: T[], index: number, value: T): T[] {
    return withItem(this, index, value);
  });
  install(Array.prototype, "findLast", function <T>(this: T[], test: (item: T, index: number, items: ArrayLike<T>) => unknown, self?: unknown) {
    return findLast(this, test, self);
  });
  install(Array.prototype, "findLastIndex", function <T>(this: T[], test: (item: T, index: number, items: ArrayLike<T>) => unknown, self?: unknown): number {
    return findLastIndex(this, test, self);
  });
  install(Promise, "withResolvers", withResolvers);
}
