// Where an entry's source is read in full: the public mirror of the Hub's content, one folder per accepted version. The address is signed into the index
// (the hub spec, rule 10), so a person's "See full source" opens the folder of exactly the version they hold, and that folder holds the bytes the index's
// hashes cover (mirror.ts makes it, tools/ci/hub-mirror.sh publishes it).

export const MIRROR_REPOSITORY = "https://github.com/hypersonic-laboratories/sylo-hub-source";
export const MIRROR_BASE = `${MIRROR_REPOSITORY}/tree/main`;

/** The mirror's folders, by the kind of the entry they hold. */
export const MIRROR_FOLDER = { soul: "souls", skill: "skills", app: "apps" } as const;
export type MirrorKind = keyof typeof MIRROR_FOLDER;

/** The mirror's path of one version of one entry: `skills/audit/v3`. */
export function mirrorPath(kind: MirrorKind, id: string, version: number): string {
  return `${MIRROR_FOLDER[kind]}/${id}/v${version}`;
}

/** The address of one version of one entry, as its `source` holds it. */
export function mirrorAddress(kind: MirrorKind, id: string, version: number): string {
  return `${MIRROR_BASE}/${mirrorPath(kind, id, version)}`;
}

/** What is wrong with an entry's `source` as a mirror address, or nothing: it names the mirror, this entry's kind and id, and this entry's version. */
export function mirrorProblem(entry: {
  readonly id?: unknown;
  readonly kind?: unknown;
  readonly version?: unknown;
  readonly source?: unknown;
}): string | undefined {
  const { id, kind, version, source } = entry;
  if (typeof id !== "string" || typeof version !== "number" || (kind !== "soul" && kind !== "skill" && kind !== "app")) {
    return "is not an entry (an id, a kind and a version)";
  }
  if (typeof source !== "string" || source === "") {
    return "has no mirror address";
  }
  const wanted = mirrorAddress(kind, id, version);
  if (source === wanted) {
    return undefined;
  }
  if (!source.startsWith(`${MIRROR_BASE}/`)) {
    return `has a source outside the public mirror: ${source}`;
  }
  const named = source.slice(source.lastIndexOf("/v") + 2);
  if (/^\d+$/.test(named) && Number(named) !== version) {
    return `is version ${version} but its mirror address is of version ${named}`;
  }
  return `has the mirror address ${source}, and ${wanted} is the one of this entry`;
}
