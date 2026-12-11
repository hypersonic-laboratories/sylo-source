/** The files a person gives, as random-access sources (./zip): a browser's File, and a phone's own copy of a chosen file. */
import type { ByteSource } from "./zip";

/** A browser file: only the range asked for is read, so a gigabyte archive is never held. */
export function fromBrowserFile(file: Blob & { readonly name: string }): ByteSource {
  return {
    name: file.name,
    size: file.size,
    async read(start, length) {
      return new Uint8Array(await file.slice(start, start + length).arrayBuffer());
    },
  };
}

/** A phone's handle on its copy of a file (expo-file-system's FileHandle, as far as reading goes). */
export type Handle = { offset: number | null; readBytes(length: number): Uint8Array; close(): void };

export function fromHandle(name: string, size: number, handle: Handle): ByteSource {
  return {
    name,
    size,
    async read(start, length) {
      handle.offset = start;
      return handle.readBytes(Math.min(length, Math.max(0, size - start)));
    },
  };
}
