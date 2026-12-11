/** A staged file's words and address, on the web: the browser's own File, read and shown through object URLs. */

/** The file's text, at most `max` characters. */
export async function readText(source: unknown, max: number): Promise<string> {
  const text = await (source as Blob).text();
  return text.length > max ? text.slice(0, max) : text;
}

/** The file's bytes. */
export async function readBytes(source: unknown): Promise<Uint8Array> {
  return new Uint8Array(await (source as Blob).arrayBuffer());
}

/** An address the file can be shown from (a frame's `src`). Release it with `release`. */
export function addressOf(source: unknown): string {
  return URL.createObjectURL(source as Blob);
}

export function release(address: string): void {
  URL.revokeObjectURL(address);
}

/** Hands the file to the person's other apps: the browser downloads it. */
export async function openElsewhere(source: unknown, name: string, mime: string): Promise<void> {
  const blob = (source as Blob).type === mime || mime === "" ? (source as Blob) : new Blob([source as Blob], { type: mime });
  const address = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(address), 10_000);
}
