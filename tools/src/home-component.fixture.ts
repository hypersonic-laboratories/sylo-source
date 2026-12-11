// Programs as signing leaves them, for the tests of the runtime component (home-component.test.ts, desktop-release.test.ts), made as
// apps/desktop/src-tauri/src/home/component's tests make them.

/** A Mac's: a 64-bit Mach-O whose __LINKEDIT holds `code` and then `signature`, at the end. */
export function macho(code: Uint8Array | string, signature: Uint8Array | string): Uint8Array {
  const [body, signed] = [Buffer.from(code), Buffer.from(signature)];
  const start = 32 + 72 + 16;
  const linkedit = body.length + signed.length;
  const head = Buffer.alloc(start);
  const words = (at: number, values: readonly number[]): void => {
    for (const [index, value] of values.entries()) {
      head.writeUInt32LE(value, at + index * 4);
    }
  };
  words(0, [0xfeedfacf, 0x0100000c, 0, 2, 2, 72 + 16, 0, 0]);
  words(32, [0x19, 72]);
  head.write("__LINKEDIT", 40, "latin1");
  // vmaddr, vmsize, fileoff, filesize: 64-bit, each below 2^32 here, so its high word stays zero.
  words(56, [0x4000, 0, Math.ceil(linkedit / 0x4000) * 0x4000, 0, start, 0, linkedit, 0]);
  words(88, [1, 1, 0, 0]);
  words(104, [0x1d, 16, start + body.length, signed.length]);
  return Buffer.concat([head, body, signed]);
}

/**
 * Windows': an x64 PE32+ of one section holding `code`, padded to the file alignment (512), its CheckSum `checksum`; with a `signature`, a
 * certificate table holding it, padded to 8 bytes as signtool pads one, after the section, its entry in data directory 4.
 */
export function pe(code: Uint8Array | string, signature?: Uint8Array | string, checksum = 0): Uint8Array {
  const body = Buffer.from(code);
  const raw = Math.ceil(body.length / 512) * 512;
  const head = Buffer.alloc(512);
  head.write("MZ", 0, "latin1");
  head.writeUInt32LE(64, 0x3c);
  head.write("PE\0\0", 64, "latin1");
  // The COFF header: Machine (x64), NumberOfSections, TimeDateStamp, PointerToSymbolTable, NumberOfSymbols, SizeOfOptionalHeader, Characteristics.
  head.writeUInt16LE(0x8664, 68);
  head.writeUInt16LE(1, 70);
  head.writeUInt16LE(240, 84);
  head.writeUInt16LE(0x22, 86);
  const opt = 88;
  head.writeUInt16LE(0x20b, opt);
  // SectionAlignment and FileAlignment, SizeOfHeaders, CheckSum, NumberOfRvaAndSizes.
  head.writeUInt32LE(0x1000, opt + 32);
  head.writeUInt32LE(512, opt + 36);
  head.writeUInt32LE(512, opt + 60);
  head.writeUInt32LE(checksum, opt + 64);
  head.writeUInt32LE(16, opt + 108);
  const section = opt + 240;
  head.write(".text\0\0\0", section, "latin1");
  // VirtualSize, VirtualAddress, SizeOfRawData, PointerToRawData.
  for (const [index, value] of [body.length, 0x1000, raw, 512].entries()) {
    head.writeUInt32LE(value, section + 8 + index * 4);
  }
  const out = Buffer.concat([head, body, Buffer.alloc(raw - body.length)]);
  if (signature === undefined) {
    return out;
  }
  const signed = Buffer.from(signature);
  const padded = Buffer.concat([signed, Buffer.alloc((8 - (signed.length % 8)) % 8)]);
  out.writeUInt32LE(out.length, opt + 144);
  out.writeUInt32LE(padded.length, opt + 148);
  return Buffer.concat([out, padded]);
}
