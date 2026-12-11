// Publishing to the Hub's bucket (the hub spec, rules 1 and 18): the index first, then every blob, and the head last, so no head ever names a file that is not served yet. An
// object under `index/` or `blob/` is named by its hash and never changes: a key that already holds other bytes stops the publication before anything is written, and this
// module has no way to delete.

export interface Bucket {
  /** The bytes under `key`, or nothing. */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Writes `key`; with `onlyNew` it fails rather than replace an object. */
  put(key: string, bytes: Uint8Array, options: { onlyNew: boolean }): Promise<void>;
}

export interface Publication {
  readonly indexHash: string;
  readonly index: Uint8Array;
  readonly blobs: ReadonlyMap<string, Uint8Array>;
  readonly head: Uint8Array;
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.compare(a, b) === 0;

/** Uploads a publication in order. Returns how many objects it wrote; throws before writing a byte when a hash key holds other bytes. */
export async function upload(bucket: Bucket, publication: Publication): Promise<number> {
  const files: [string, Uint8Array][] = [
    [`index/${publication.indexHash}`, publication.index],
    ...[...publication.blobs].sort(([a], [b]) => a.localeCompare(b)).map(([hash, bytes]): [string, Uint8Array] => [`blob/${hash}`, bytes]),
  ];
  const missing: [string, Uint8Array][] = [];
  for (const [key, bytes] of files) {
    const held = await bucket.get(key);
    if (held === undefined) {
      missing.push([key, bytes]);
    } else if (!same(held, bytes)) {
      throw new Error(`${key} is served with other bytes: a named file never changes, so nothing was uploaded`);
    }
  }
  for (const [key, bytes] of missing) {
    await bucket.put(key, bytes, { onlyNew: true });
  }
  await bucket.put("head", publication.head, { onlyNew: false });
  return missing.length + 1;
}
