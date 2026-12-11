// `host.fetch` on a desktop build that lists no `net_fetch` (spec 2.4.1): the edge builds the whole program and the app supplies only data. The URL and the paths of `pick`
// are checked against their grammars first; whatever passes is still written into the program only as a JSON string literal, which is a valid Python literal, never
// concatenated, so no value can become code (invariant 13). The program runs through `code_exec` with `changes` (the sandbox without it has no network), prints one JSON
// line and leaves the rest to the host: its own masking of the output (device-host rule 13) and its 8000-byte keep. An answer that does not fit that keep is not cut: the program
// writes it to a private file on that computer and the edge reads it back in slices, one `code_exec` each, checks its size and hash and deletes the file.

/** The longest address, and the most paths a `pick` names. */
export const MAX_FETCH_URL = 2048;
export const MAX_PICKS = 16;
const MAX_PICK = 200;
/** The most seconds the program runs: the request waits 15. */
export const FETCH_SECONDS = 20;
/** The bytes of the answer (status, type and body) the program prints in one line: below code_exec's 8000-byte keep. A larger answer is read back in slices. */
const KEEP_BYTES = 7000;
/** The largest answer an app is given (the projected body with its envelope). A larger one is `too_large`, named, never cut. */
export const MAX_FETCH_BODY = 120 * 1024;
/** The most the program reads from the network; more is `too_large` too. */
const MAX_RAW_BODY = 2_000_000;
/** The bytes of a slice: 4500 is a whole number of 18-byte groups, which base64 writes as 24 characters, so a slice prints as 6000 characters in 250 groups of 25 with their dash, under the keep. */
export const SLICE_BYTES = 4500;
const GROUP = 24;
/** Where the program keeps the answer between slices, under a name nobody can guess; the host's masking (rule 13) never sees it, so the edge masks the strings itself. */
const FILE_DIR = "/tmp/sylo-fetch-";
const TOKEN_GRAMMAR = /^[0-9a-f]{16}$/u;

// An address of printable ASCII with none of the characters that close a string or a line in any language: no quote mark, backslash, backtick, angle bracket, brace, space or control.
const URL_GRAMMAR = /^https?:\/\/(?!\/)[A-Za-z0-9._~:/?#[\]@!$&()*+,;=%-]+$/u;
// A path is up to eight keys of letters, digits, `_` and `-` joined by dots, any of which may end in `[]` to walk a list.
const PICK_GRAMMAR = /^[A-Za-z_][A-Za-z0-9_-]{0,39}(?:\[\])?(?:\.[A-Za-z_][A-Za-z0-9_-]{0,39}(?:\[\])?){0,7}$/u;

/** The address as given when it is one `host.fetch` takes: `http` or `https`, at most 2048 printable ASCII characters with a host and no user or password. */
export function checkedUrl(url: unknown): string | undefined {
  if (typeof url !== "string" || url.length > MAX_FETCH_URL || !URL_GRAMMAR.test(url)) {
    return undefined;
  }
  try {
    const parsed = new URL(url);
    return parsed.hostname !== "" && parsed.username === "" && parsed.password === "" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The paths of `pick` as lists of keys, `[]` marking where a list is walked; undefined when there are too many or one is not of the form `a.b[].c`. */
export function checkedPicks(pick: unknown): string[][] | undefined {
  if (pick === undefined) {
    return [];
  }
  if (!Array.isArray(pick) || pick.length > MAX_PICKS) {
    return undefined;
  }
  const out: string[][] = [];
  for (const each of pick as unknown[]) {
    if (typeof each !== "string" || each.length > MAX_PICK || !PICK_GRAMMAR.test(each)) {
      return undefined;
    }
    out.push(each.split(".").map((segment) => segment.replace(/\[\]$/u, "")));
  }
  return out;
}

const program = (): string =>
  [
    "import json, urllib.request, urllib.error",
    "def pr(o, ps):",
    "    if isinstance(o, list):",
    "        return [pr(x, ps) for x in o]",
    "    if not isinstance(o, dict):",
    "        return o",
    "    r = {}",
    "    for k in sorted({p[0] for p in ps}):",
    "        if k in o:",
    "            sub = [p[1:] for p in ps if p[0] == k]",
    "            r[k] = o[k] if any(len(s) == 0 for s in sub) else pr(o[k], [s for s in sub if s])",
    "    return r",
    "def out(v):",
    `    print(json.dumps(v, separators=(",", ":")))`,
    "    raise SystemExit",
    "try:",
    `    q = urllib.request.Request(U, headers={"Accept": "application/json"})`,
    "    try:",
    "        r = urllib.request.urlopen(q, timeout=15)",
    "    except urllib.error.HTTPError as e:",
    "        r = e",
    `    st = r.status if hasattr(r, "status") else r.code`,
    `    ty = (r.headers.get("Content-Type") or "")[:100]`,
    `    raw = r.read(${MAX_RAW_BODY + 1})`,
    "except Exception as e:",
    `    out({"status": 0, "type": "", "body": "", "error": type(e).__name__})`,
    `t = raw.decode("utf-8", "replace")`,
    "body = t",
    `if "json" in ty.lower() or t[:1] in "{[":`,
    "    try:",
    "        body = json.loads(t)",
    "        if P:",
    "            body = pr(body, P)",
    "    except Exception:",
    "        body = t",
    `b = json.dumps({"status": st, "type": ty, "body": body}, separators=(",", ":")).encode()`,
    `if len(raw) > ${MAX_RAW_BODY} or len(b) > ${MAX_FETCH_BODY}:`,
    `    out({"status": st, "type": ty, "body": "", "too_large": len(b)})`,
    `if len(b) <= ${KEEP_BYTES}:`,
    "    print(b.decode())",
    "    raise SystemExit",
    "import hashlib, os, secrets, shutil, time",
    `for n in os.listdir("/tmp"):`,
    `    if n.startswith("sylo-fetch-"):`,
    `        try:`,
    `            if time.time() - os.stat("/tmp/" + n).st_mtime > 600:`,
    `                shutil.rmtree("/tmp/" + n, ignore_errors=True)`,
    `        except Exception:`,
    `            pass`,
    "k = secrets.token_hex(8)",
    `d = "${FILE_DIR}" + k`,
    "os.makedirs(d, mode=0o700)",
    `with open(d + "/b", "wb") as f:`,
    "    f.write(b)",
    "h = hashlib.sha256(b).hexdigest()",
    `out({"status": st, "type": ty, "body": "", "chunked": {"token": k, "size": len(b), "sha": ["h" + h[i:i + 16] for i in range(0, 64, 16)]}})`,
  ].join("\n");

/** The Python program for an address and the checked paths: the two values are the only things that vary, each a JSON string literal after `U=` and `P=`. */
export function hostFetchProgram(url: string, picks: readonly (readonly string[])[]): string {
  return `U = ${JSON.stringify(url)}\nP = ${JSON.stringify(picks)}\n${program()}`;
}

/**
 * The program that prints slice `index` of the answer the first program kept under `token`: a marker line, then the bytes as base64 in groups of 24 characters (a longer run would be masked as
 * a secret), each group led by a dash: base64 of JSON begins `eyJ`, which the host's rule 13 masks as a token, and a token is read from where its run of letters begins, which the dash moves.
 */
export function hostFetchSliceProgram(token: string, index: number): string {
  return [
    `T = ${JSON.stringify(token)}`,
    `I = ${JSON.stringify(index)}`,
    "import base64",
    `with open("${FILE_DIR}" + T + "/b", "rb") as f:`,
    `    f.seek(I * ${SLICE_BYTES})`,
    `    c = f.read(${SLICE_BYTES})`,
    "g = base64.b64encode(c).decode()",
    `print("SYLO-SLICE %d" % I)`,
    `print(" ".join("-" + g[j:j + ${GROUP}] for j in range(0, len(g), ${GROUP})))`,
  ].join("\n");
}

/** The program that deletes what the first program kept under `token`. */
export function hostFetchCleanProgram(token: string): string {
  return [`T = ${JSON.stringify(token)}`, "import shutil", `shutil.rmtree("${FILE_DIR}" + T, ignore_errors=True)`].join("\n");
}

/** How many slices an answer of `size` bytes is read in. */
export function sliceCount(size: number): number {
  return Math.ceil(size / SLICE_BYTES);
}

/** The bytes of slice `index` from what the host printed, or undefined when the marker, the base64 or the length is not exactly what the slice must be (an output the host cut or masked). */
export function readSlice(text: string, index: number, size: number): Uint8Array | undefined {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.trim() === `SYLO-SLICE ${index}`);
  const data = at < 0 ? undefined : lines[at + 1]?.replaceAll(/[\s-]+/gu, "");
  const want = Math.min(SLICE_BYTES, size - index * SLICE_BYTES);
  if (data === undefined || want <= 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data) || data.length !== Math.ceil(want / 3) * 4) {
    return undefined;
  }
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
  return bytes.length === want ? bytes : undefined;
}

/** The slices joined when they are exactly `size` bytes with the hash the program printed, else undefined. */
export async function joinSlices(slices: readonly Uint8Array[], size: number, sha256: string): Promise<Uint8Array | undefined> {
  const joined = new Uint8Array(size);
  let at = 0;
  for (const slice of slices) {
    if (at + slice.length > size) {
      return undefined;
    }
    joined.set(slice, at);
    at += slice.length;
  }
  if (at !== size) {
    return undefined;
  }
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", joined)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hash === sha256 ? joined : undefined;
}

/** Where the first program kept an answer too long for one line. */
export interface HostFetchKept {
  readonly token: string;
  readonly size: number;
  readonly sha256: string;
}

export interface HostFetchResult {
  readonly status: number;
  readonly type: string;
  readonly body: unknown;
  readonly truncated?: true;
  /** The program said the answer is over the cap (or the network read over its own): the app is told `too_large`. */
  readonly tooLarge?: true;
  readonly kept?: HostFetchKept;
}

function resultOf(value: Record<string, unknown>): HostFetchResult | undefined {
  if (typeof value.status !== "number" || typeof value.type !== "string" || !("body" in value)) {
    return undefined;
  }
  const kept = keptOf(value.chunked);
  // A `chunked` the edge cannot read is no answer: the body beside it is empty.
  if ("chunked" in value && kept === undefined) {
    return undefined;
  }
  return {
    status: value.status,
    type: value.type,
    body: value.body,
    ...(value.truncated === true ? { truncated: true as const } : {}),
    ...(typeof value.too_large === "number" ? { tooLarge: true as const } : {}),
    ...(kept === undefined ? {} : { kept }),
  };
}

/** What the program printed, read: the last line that is a JSON object with a `status`; undefined when the host's text holds none (a program that failed, an output cut). */
export function readHostFetch(text: string): HostFetchResult | undefined {
  for (const line of text.split("\n").reverse()) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
      continue;
    }
    try {
      const result = resultOf(JSON.parse(trimmed) as Record<string, unknown>);
      if (result !== undefined) {
        return result;
      }
    } catch {
      // not the line
    }
  }
  return undefined;
}

function keptOf(value: unknown): HostFetchKept | undefined {
  const kept = value as { token?: unknown; size?: unknown; sha?: unknown } | null | undefined;
  if (
    typeof kept?.token !== "string" ||
    !TOKEN_GRAMMAR.test(kept.token) ||
    typeof kept.size !== "number" ||
    !Number.isInteger(kept.size) ||
    kept.size <= 0 ||
    kept.size > MAX_FETCH_BODY ||
    !Array.isArray(kept.sha) ||
    kept.sha.length !== 4 ||
    !(kept.sha as unknown[]).every((part) => typeof part === "string" && /^h[0-9a-f]{16}$/u.test(part))
  ) {
    return undefined;
  }
  return { token: kept.token, size: kept.size, sha256: (kept.sha as string[]).map((part) => part.slice(1)).join("") };
}
