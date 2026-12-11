/**
 * One document from a bundle's view. The app's frame allows only inline script and style and no network (./policy.ts), so the files a view names by a relative path are put into
 * the page itself: a script's text, a stylesheet's text, a picture as a data URL. Only files under `view/` are read; an address that is absolute, protocol-relative or leaves the
 * folder is left as written (the frame's policy refuses it), so nothing outside the bundle's own view can be pulled in.
 */

const MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
};

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 of `bytes` (a phone's JS engine has no `btoa` that takes bytes). */
export function base64Of(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63] as string;
    out += B64[(n >> 12) & 63] as string;
    out += b === undefined ? "=" : (B64[(n >> 6) & 63] as string);
    out += c === undefined ? "=" : (B64[n & 63] as string);
  }
  return out;
}

/** `ref` as a bundle path, resolved against the folder of `from`, or `undefined` for an address that is not a plain relative file under `view/`. */
export function resolveRef(from: string, ref: string): string | undefined {
  const bare = ref.split(/[?#]/u)[0] ?? "";
  if (bare === "" || /^[a-z][a-z0-9+.-]*:/iu.test(bare) || bare.startsWith("/") || bare.startsWith("\\")) return undefined;
  const parts = from.split("/").slice(0, -1);
  for (const part of bare.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.pop() === undefined) return undefined;
    } else {
      parts.push(part);
    }
  }
  const path = parts.join("/");
  return path.startsWith("view/") ? path : undefined;
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
/** Text that sits in a `<script>` or `<style>` must not close it early. */
const safeIn = (body: string, tag: "script" | "style"): string => body.replace(new RegExp(`</(${tag})`, "giu"), "<\\/$1");

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "iu")
    .exec(tag)
    ?.slice(1)
    .find((each) => each !== undefined);
}

const without = (tag: string, name: string): string => tag.replace(new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, "iu"), "");

/** The page of `files[entry]` with each relative script, stylesheet and picture it names put into it. */
export function inlineView(files: Readonly<Record<string, Uint8Array>>, entry: string): string {
  const page = text(files[entry] as Uint8Array);
  return page
    .replace(/<script\b[^>]*>\s*<\/script\s*>/giu, (tag) => {
      const path = resolveRef(entry, attr(tag, "src") ?? "");
      const file = path === undefined ? undefined : files[path];
      if (file === undefined) return tag;
      return `${without(tag.replace(/<\/script\s*>$/iu, ""), "src")}${safeIn(text(file), "script")}</script>`;
    })
    .replace(/<link\b[^>]*>/giu, (tag) => {
      if (!/\srel\s*=\s*["']?stylesheet/iu.test(tag)) return tag;
      const path = resolveRef(entry, attr(tag, "href") ?? "");
      const file = path === undefined ? undefined : files[path];
      return file === undefined ? tag : `<style>${safeIn(text(file), "style")}</style>`;
    })
    .replace(/<img\b[^>]*>/giu, (tag) => {
      const src = attr(tag, "src");
      const path = src === undefined ? undefined : resolveRef(entry, src);
      const file = path === undefined ? undefined : files[path];
      const mime = path === undefined ? undefined : MIME[path.split(".").pop()?.toLowerCase() ?? ""];
      if (file === undefined || mime === undefined || src === undefined) return tag;
      const at = tag.search(/\ssrc\s*=\s*["']/iu);
      const open = tag.indexOf(src, at);
      return `${tag.slice(0, open)}data:${mime};base64,${base64Of(file)}${tag.slice(open + src.length)}`;
    });
}
