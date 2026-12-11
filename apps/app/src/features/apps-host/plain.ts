/**
 * What the verifier takes from its caller, as plain data it owns. A value handed in is read ONCE, here, key by key, into a copy no one else holds; the checks and the use then
 * read the copy only, so a getter, a proxy or an object that answers differently the second time can lend the checks one thing and the use another no longer. Nothing the
 * caller hands in is read again after `plainCopy` has taken it.
 *
 * Plain data is what JSON holds: a string, a finite number, a boolean, `null`, `undefined`, an array and an object whose prototype is `Object.prototype` or none, nested to
 * a bounded depth and without a cycle. Anything else (a getter or setter, a symbol key, a function, a class instance, a bigint, a cycle) is a `TypeError`: a value that is not
 * data is not something to check and then trust. A proxy cannot be told apart from what it wraps, but it is read through its own traps once each and what they answered is
 * the copy, so it too ends as one set of values, the ones that were checked.
 */
const MAX_DEPTH = 32;

export function plainCopy<T>(value: T): T {
  return copy(value, 0, new Set()) as T;
}

function copy(value: unknown, depth: number, path: Set<object>): unknown {
  if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("plain data holds finite numbers");
    return value;
  }
  if (typeof value !== "object") throw new TypeError(`plain data holds no ${typeof value}`);
  if (depth >= MAX_DEPTH || path.has(value)) throw new TypeError("plain data is not nested without end or around itself");
  const isArray = Array.isArray(value);
  const prototype = Reflect.getPrototypeOf(value);
  if (prototype !== (isArray ? Array.prototype : Object.prototype) && !(prototype === null && !isArray))
    throw new TypeError("plain data is an array or an object");
  path.add(value);
  const out: Record<string, unknown> | unknown[] = isArray ? [] : {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") throw new TypeError("plain data has no symbol keys");
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable) continue;
    if (!("value" in descriptor)) throw new TypeError("plain data has no getter or setter");
    Object.defineProperty(out, key, { value: copy(descriptor.value, depth + 1, path), enumerable: true, writable: true, configurable: true });
  }
  path.delete(value);
  return out;
}
