// A page's picture, made again (client protocol, rule 619): nothing a device sent is in what the server keeps, but the picture it draws.

import { MAX_PICTURE_BYTES } from "@sylo/protocol/client/pictures";
import { decode, encode } from "jpeg-js";
import { describe, expect, it } from "vitest";
import { cleanPicture, MAX_PICTURE_SCANS, PICTURE_QUALITIES } from "./picture-clean.ts";

// Two pictures a canvas or a phone might write, made by another encoder than the server's: a progressive colour one (48 by 32) and a grey one.
const progressive = Uint8Array.from(
  atob(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wgARCAAgADADASIAAhEBAxEB/8QAFwABAAMAAAAAAAAAAAAAAAAABAMFBv/EABcBAQEBAQAAAAAAAAAAAAAAAAUDBAf/2gAMAwEAAhADEAAAAcAhyFM4UNRBcU7kZ161DkR5sFDkQXChyM6//8QAFhAAAwAAAAAAAAAAAAAAAAAAAAEC/9oACAEBAAEFAlAoFAoFAoFAoFAoFAoFAoFAoFAoFAoFAoFAoP/EABURAQEAAAAAAAAAAAAAAAAAAAMA/9oACAEDAQE/AReF4XheF4Xv/8QAFhEAAwAAAAAAAAAAAAAAAAAAAAID/9oACAECAQE/AWsNYaw1hrDWP//EABQQAQAAAAAAAAAAAAAAAAAAAED/2gAIAQEABj8CR//EABQQAQAAAAAAAAAAAAAAAAAAAED/2gAIAQEAAT8hR/8A/wD/AP8A/wD/AP/aAAwDAQACAAMAAAAQDNf/APff/8QAFhEAAwAAAAAAAAAAAAAAAAAAACEx/9oACAEDAQE/EJsmybJsmybP/8QAFBEBAAAAAAAAAAAAAAAAAAAAIP/aAAgBAgEBPxBAAf/EABUQAQEAAAAAAAAAAAAAAAAAAABh/9oACAEBAAE/EJpppppppppppppppppppppppv/Z",
  ),
  (letter) => letter.charCodeAt(0),
);
const grey = Uint8Array.from(
  atob(
    // biome-ignore lint/security/noSecrets: a picture's base64, not a secret.
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/wAALCAAgADABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APnDSI/u122kR/drtdIj+7Xa6RH92u20iP7tdrpEf3a/P/SI/u12ukR/drttIj+7Xa6RH92u10iP7tdtpEf3a/P/AEiP7tdrpEf3a7XSI/u122kR/drtdIj+7XS3epQaDoGo6veJK9tp9rLdyrEAXZI0LEKCQM4Bxkivg/SI/u122kR/drtdIj+7Xa6RH92u20iP7tYn7QOrPovwW8QPBdxW1zdpHZRhyuZRJIqyIobqTEZOnIAJGMZH/9k=",
  ),
  (letter) => letter.charCodeAt(0),
);

// Two pictures with restart markers, as an Apple encoder and libjpeg's write them: a baseline colour one (48 by 32, 4:2:0, a restart every 2 blocks) and a
// progressive one (a restart after every row of blocks, in each of its scans).
const restarting = Uint8Array.from(
  atob(
    // biome-ignore lint/security/noSecrets: a picture's base64, not a secret.
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAgADADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/90ABAAC/9oADAMBAAIRAxEAPwDlkh9qmWD2q3HD7VZjg9qKUecmFaxRS39qmW19qu+WF4xk09Ymb2+layVKL5d2dtOsz//QzltgOvFSLbp61bW3VevFSrF/dX86cnFdEvx/I9qnWKkUPTirPlbQMDk1PDDUwh3P06cVhTquNL3d2fGwq6n/0ZI7f1qVYyThRgetWvJydo6DrUoix8q9e5rndRRXLHRL8fJHLTqlRYVXqMn0qZYT1+6KtLDtwAMmpFhweeW9KydS2m39fj6HoU6p/9k=",
  ),
  (letter) => letter.charCodeAt(0),
);
const restartingProgressive = Uint8Array.from(
  atob(
    // biome-ignore lint/security/noSecrets: a picture's base64, not a secret.
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wgARCAAgADADAREAAhEBAxEB/8QAGAABAQADAAAAAAAAAAAAAAAAAgMBBAX/xAAZAQEBAQEBAQAAAAAAAAAAAAADAgEABAX/3QAEAAb/2gAMAwEAAhADEAAAAeVPOreo9t6ihP/Q04Gj29vJq5RZf//Rmfko9IlWWpR6n//SoPznqLkeWpRSn//EABgQAQEBAQEAAAAAAAAAAAAAAAARARIC/9oACAEBAAEFAojly5cv/9DMZiI5R//RzEZ5REf/0sxEREf/xAAYEQEBAQEBAAAAAAAAAAAAAAABAAIREv/aAAgBAwEBPwEY1Go1Go1f/9Dt2GGNQ3//0ew3qGGG/9LsMMMMN//EACERAAMAAQQBBQAAAAAAAAAAAAABAhIDESExIhMyQVFx/9oACAECAQE/ATYwPTHppdjUL5P/0JJRVqODK6MZnsy+kf/Rgq8FwRJm3xJ4wbv8P//S0hvKy3u8UOtvGT2cLs675Z//xAAUEAEAAAAAAAAAAAAAAAAAAAAg/9oACAEBAAY/Al//0F//0V//0l//xAAbEAEBAAMAAwAAAAAAAAAAAAABABAhURGBkf/aAAgBAQABPyEpSFIC/9DC6QmARwX/0Z0wHEEj1v/Svdubgjxj7v/aAAwDAQACAAMAAAAQ93m//9A5xf8A/9EUfz//0modv//EABwRAQEBAAEFAAAAAAAAAAAAAAABEUEQIDFRYf/aAAgBAwEBPxDtQGj/0Ix2Qil8Po//0Y7VD2NUH//ScY53JWvR/8QAJBEAAgEBCAIDAAAAAAAAAAAAAAERQSExUWFxseHwodGBkcH/2gAIAQIBAT8QTkUxSFMSS0DaH+tj/9BpJB9YlmJjSzkd9wJPef/ReRyamJiWN25WNe+Sg7XgN6luHfmdD//SaSYys+uRtKV+vfJnCrw521ucQROwbTdHo//EAB0QAAICAwEBAQAAAAAAAAAAAAABESExUWFBceH/2gAIAQEAAT8Q5HE5HASs0bJ//9DgcSFIlnE+GQo/UP/RxUVKFbNgxuEhbMgpehmcD//SBeHFFnDCyKOz1lBJSyB3eh//2Q==",
  ),
  (letter) => letter.charCodeAt(0),
);

/** A picture's pixels, by the decoder's own options. */
// biome-ignore lint/style/useNamingConvention: the decoder's own option name
const read = (bytes: Uint8Array) => decode(bytes, { useTArray: true });
const text = (words: string) => [...words].map((letter) => letter.charCodeAt(0));
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
const holds = (bytes: Uint8Array, words: string) => Buffer.from(bytes).includes(words);
/** The index of the first marker `marker` at a segment boundary of the headers, or -1. */
function markerAt(bytes: Uint8Array, marker: number): number {
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; ) {
    if (bytes[at + 1] === marker) {
      return at;
    }
    at += 2 + (((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number));
  }
  return -1;
}

// A picture with something in it to draw: a gradient and a bar, made by a different encoder than the server's, at a quality it would not choose.
function drawn(width: number, height: number, quality: number, noise = false): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  let seed = 7;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const at = (y * width + x) * 4;
      data[at] = noise ? seed & 255 : (x * 255) / width;
      data[at + 1] = noise ? (seed >> 8) & 255 : (y * 255) / height;
      data[at + 2] = y > height / 2 - 8 && y < height / 2 + 8 ? 255 : 40;
      data[at + 3] = 255;
    }
  }
  return Uint8Array.from(encode({ width, height, data }, quality).data);
}
const withSegment = (bytes: Uint8Array, extra: number[]) => Uint8Array.from([0xff, 0xd8, ...extra, ...bytes.subarray(2)]);
/** Everything before the first scan: the tables and the frame. */
const headersOf = (bytes: Uint8Array) => bytes.subarray(0, markerAt(bytes, 0xda));

describe("a page's picture, made again", () => {
  it("draws the same picture, written by the server's own encoder", () => {
    const sent = drawn(200, 120, 90);
    const made = cleanPicture(sent);
    expect(made).toBeDefined();
    const before = read(sent);
    const after = read(made as Uint8Array);
    expect([after.width, after.height]).toEqual([200, 120]);
    // the same picture to within what a second encoding loses
    let off = 0;
    for (let at = 0; at < before.data.length; at += 1) {
      off += Math.abs((before.data[at] as number) - (after.data[at] as number));
    }
    expect(off / before.data.length).toBeLessThan(6);
    expect([...(made as Uint8Array).subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...(made as Uint8Array).subarray(-2)]).toEqual([0xff, 0xd9]);
    expect(made?.length).toBeLessThanOrEqual(MAX_PICTURE_BYTES);
  });

  it("takes the progressive picture and the grey one a phone may send, and writes both as one baseline colour picture", () => {
    for (const sent of [progressive, grey]) {
      const made = cleanPicture(sent) as Uint8Array;
      expect(made).toBeDefined();
      expect(read(made)).toMatchObject({ width: 48, height: 32 });
      // a baseline frame (the encoder's), never a progressive one
      expect(markerAt(made, 0xc0)).toBeGreaterThan(0);
      expect(markerAt(made, 0xc2)).toBe(-1);
    }
  });

  it("drops EXIF with its place, XMP, a profile, a comment, a maker note and what follows the end", () => {
    const dirty = withSegment(drawn(64, 64, 80), [
      ...segment(0xe1, [...text("Exif\0\0"), ...text("GPS 37.7749 N 122.4194 W Jack's phone")]),
      ...segment(0xe1, [...text("http://ns.adobe.com/xap/1.0/\0"), ...text("<x:xmpmeta>secret</x:xmpmeta>")]),
      ...segment(0xe2, [...text("ICC_PROFILE\0"), 0, 1, 1, ...text("a colour profile")]),
      ...segment(0xed, [...text("Photoshop 3.0\0"), ...text("8BIM caption")]),
      ...segment(0xfe, text("taken at Jack's house")),
    ]);
    const made = cleanPicture(Uint8Array.from([...dirty, ...text("TRAILING-SECRET")])) as Uint8Array;
    expect(made).toBeDefined();
    for (const gone of ["Exif", "GPS", "xmpmeta", "ICC_PROFILE", "8BIM", "Jack", "TRAILING"]) {
      expect(holds(made, gone)).toBe(false);
    }
  });

  it("makes the tables itself: planted bytes in a quantisation table do not survive, and the tables are the server's whatever was sent", () => {
    const sent = drawn(96, 96, 80);
    const clean = cleanPicture(sent) as Uint8Array;
    const at = markerAt(sent, 0xdb);
    expect(at).toBeGreaterThan(0);
    const planted = Uint8Array.from(sent);
    const sentinel = "PLANTED-IN-DQT!!";
    planted.set(text(sentinel), at + 5);
    expect(holds(planted, sentinel)).toBe(true);
    const made = cleanPicture(planted) as Uint8Array;
    expect(made).toBeDefined();
    expect(holds(made, sentinel)).toBe(false);
    // the tables of what it keeps are its own encoder's, the same for the planted file and the clean one
    expect([...headersOf(made)]).toEqual([...headersOf(clean)]);
  });

  it("makes the Huffman tables itself: a planted table is refused or replaced, never kept", () => {
    const sent = drawn(96, 96, 80);
    const at = markerAt(sent, 0xc4);
    expect(at).toBeGreaterThan(0);
    const planted = Uint8Array.from(sent);
    const sentinel = "PLANTED-IN-DHT!!";
    // the symbols of the first table come after its 16 counts and its class byte
    planted.set(text(sentinel), at + 5 + 16);
    const made = cleanPicture(planted);
    expect(made === undefined || !holds(made, sentinel)).toBe(true);
    if (made !== undefined) {
      expect([...headersOf(made)]).toEqual([...headersOf(cleanPicture(sent) as Uint8Array)]);
    }
  });

  it("writes the scan itself: planted bytes in the scan do not survive", () => {
    const sent = drawn(96, 96, 80);
    const scan = markerAt(sent, 0xda);
    expect(scan).toBeGreaterThan(0);
    const planted = Uint8Array.from(sent);
    const sentinel = "PLANTED-IN-THE-SCAN!";
    // inside the entropy-coded data, past the scan header
    const start = scan + 2 + (((sent[scan + 2] as number) << 8) | (sent[scan + 3] as number)) + 40;
    planted.set(text(sentinel), start);
    expect(holds(planted, sentinel)).toBe(true);
    const made = cleanPicture(planted);
    expect(made === undefined || !holds(made, sentinel)).toBe(true);
  });

  it("refuses what is not a JPEG this server takes", () => {
    const good = drawn(32, 32, 80);
    expect(cleanPicture(new Uint8Array())).toBeUndefined();
    expect(cleanPicture(Uint8Array.from(text("this is not a picture")))).toBeUndefined();
    expect(cleanPicture(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeUndefined();
    // cut before its end, and without the end marker
    expect(cleanPicture(good.subarray(0, good.length - 40))).toBeUndefined();
    // a frame of a kind not taken: arithmetic coding, lossless, 12 bits, four components
    const frame = markerAt(good, 0xc0);
    for (const change of [
      (bytes: Uint8Array) => {
        bytes[frame + 1] = 0xc9;
      },
      (bytes: Uint8Array) => {
        bytes[frame + 1] = 0xc3;
      },
      (bytes: Uint8Array) => {
        bytes[frame + 4] = 12;
      },
      (bytes: Uint8Array) => {
        bytes[frame + 9] = 4;
      },
    ]) {
      const odd = Uint8Array.from(good);
      change(odd);
      expect(cleanPicture(odd)).toBeUndefined();
    }
    // more than the square a picture is made, by its header, whatever its scan says
    const wide = Uint8Array.from(good);
    wide[frame + 7] = 0x01;
    wide[frame + 8] = 0x01;
    expect(cleanPicture(wide)).toBeUndefined();
    // a scan before any frame
    expect(cleanPicture(withSegment(good, segment(0xda, [1, 1, 0, 0, 63, 0])))).toBeUndefined();
  });

  it("refuses more bytes than a picture is allowed, without reading them", () => {
    const big = new Uint8Array(MAX_PICTURE_BYTES + 1);
    big.set(drawn(8, 8, 80));
    expect(cleanPicture(big)).toBeUndefined();
  });

  it("keeps what it writes within the cap, at the first quality that fits", () => {
    expect(PICTURE_QUALITIES[0]).toBeGreaterThan(PICTURE_QUALITIES.at(-1) as number);
    // noise is the hardest thing to encode: as much as the cap lets a device send
    const noisy = drawn(96, 96, 55, true);
    expect(noisy.length).toBeLessThanOrEqual(MAX_PICTURE_BYTES);
    const made = cleanPicture(noisy);
    expect(made).toBeDefined();
    expect(made?.length).toBeLessThanOrEqual(MAX_PICTURE_BYTES);
  });

  it("reads a damaged file to a picture or to nothing, never to a hang or a larger picture", () => {
    const sent = drawn(128, 128, 75);
    let seed = 99;
    const started = Date.now();
    for (let tries = 0; tries < 300; tries += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const damaged = Uint8Array.from(sent);
      for (let hit = 0; hit < 1 + (seed % 4); hit += 1) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        damaged[seed % damaged.length] = (seed >> 8) & 255;
      }
      const made = cleanPicture(damaged);
      if (made !== undefined) {
        const drawnAgain = read(made);
        expect(drawnAgain.width).toBeLessThanOrEqual(256);
        expect(drawnAgain.height).toBeLessThanOrEqual(256);
        expect(made.length).toBeLessThanOrEqual(MAX_PICTURE_BYTES);
      }
    }
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 30_000);
});

// A 256 point grey progressive picture of one DC scan and `refinements` tiny AC scans, each a few bytes: the file a decoder works the whole frame
// again for, scan by scan. One table of each class, the AC one's only code an end-of-band run of 2 to the 14th.
function manyScans(refinements: number): Uint8Array {
  const out = [
    0xff,
    0xd8,
    ...segment(0xdb, [0, ...new Array(64).fill(1)]),
    ...segment(0xc2, [8, 1, 0, 1, 0, 1, 1, 0x11, 0]),
    ...segment(0xc4, [0x00, 1, ...new Array(15).fill(0), 0x00]),
    ...segment(0xc4, [0x10, 1, ...new Array(15).fill(0), 0xe0]),
    ...segment(0xda, [1, 1, 0x00, 0, 0, 0x01]),
    ...new Array(128).fill(0),
  ];
  for (let scan = 0; scan < refinements; scan += 1) {
    out.push(...segment(0xda, [1, 1, 0x00, 1, 63, scan === 0 ? 0 : 0x10]), 0x60, 0x01);
  }
  out.push(0xff, 0xd9);
  return Uint8Array.from(out);
}

describe("a picture with many scans", () => {
  it("is refused before a pixel is decoded when it has more scans than a picture needs, however small the scans", () => {
    expect(cleanPicture(manyScans(MAX_PICTURE_SCANS - 1))).toBeDefined();
    expect(cleanPicture(manyScans(MAX_PICTURE_SCANS))).toBeUndefined();
    const bomb = manyScans(2697);
    expect(bomb.length).toBeLessThanOrEqual(MAX_PICTURE_BYTES);
    const started = performance.now();
    for (let tries = 0; tries < 20; tries += 1) {
      expect(cleanPicture(bomb)).toBeUndefined();
    }
    // 20 refusals take a few milliseconds each at most, where one decode of it took half a second
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("is refused when the file has no end, a second frame, or a scan before its frame, and still takes what a phone writes", () => {
    expect(cleanPicture(progressive)).toBeDefined();
    expect(cleanPicture(grey)).toBeDefined();
    const whole = manyScans(3);
    expect(cleanPicture(whole.subarray(0, whole.length - 2))).toBeUndefined();
    const frame = segment(0xc2, [8, 1, 0, 1, 0, 1, 1, 0x11, 0]);
    const at = markerAt(whole, 0xc2);
    expect(cleanPicture(Uint8Array.from([...whole.subarray(0, at), ...frame, ...whole.subarray(at)]))).toBeUndefined();
    const scanAt = markerAt(whole, 0xda);
    expect(cleanPicture(Uint8Array.from([0xff, 0xd8, ...whole.subarray(scanAt)]))).toBeUndefined();
  });
});

// A file whose segments state one length and hold another: jpeg-js reads a quantisation table, a Huffman table and a scan header by what is in them and
// ignores the length stated, so a checker that steps by the stated length can be shown one scan where the decoder decodes many.
// Here a quantisation table states 3 bytes and holds 65; the bytes after the 3 look to a length-stepping walker like a comment that covers
// `hidden` more scans, and to the decoder like the table, then the scans themselves.
function hiddenScans(hidden: number): Uint8Array {
  const scans: number[] = [];
  for (let scan = 0; scan < hidden; scan += 1) {
    scans.push(...segment(0xda, [1, 1, 0x00, 1, 63, scan === 0 ? 0 : 0x10]), 0x60, 0x01);
  }
  const table = [0, 1, 1, 0xff, 0xfe, ((58 + scans.length + 2) >> 8) & 0xff, (58 + scans.length + 2) & 0xff, ...new Array(58).fill(1)];
  return Uint8Array.from([
    0xff,
    0xd8,
    ...segment(0xc2, [8, 1, 0, 1, 0, 1, 1, 0x11, 0]),
    ...segment(0xc4, [0x00, 1, ...new Array(15).fill(0), 0x00]),
    ...segment(0xc4, [0x10, 1, ...new Array(15).fill(0), 0xe0]),
    ...segment(0xda, [1, 1, 0x00, 0, 0, 0x01]),
    ...new Array(128).fill(0),
    // the table: 3 bytes stated, 65 read
    0xff,
    0xdb,
    0x00,
    0x05,
    ...table.slice(0, 3),
    ...table.slice(3),
    ...scans,
    0xff,
    0xd9,
  ]);
}

describe("a file whose segments are not as long as they say", () => {
  it("is refused when a table states less than it holds and hides more scans than the limit from a walker that steps by the stated length", () => {
    const sent = hiddenScans(MAX_PICTURE_SCANS + 8);
    // what the decoder does with it: it reads the table by its content and then every hidden scan, to a picture
    expect(read(sent).width).toBe(256);
    expect(cleanPicture(sent)).toBeUndefined();
  });

  it("is refused for a Huffman table, a scan header or a frame header that states another length than it holds, and for a reset interval", () => {
    const whole = manyScans(3);
    const stateLonger = (marker: number, by: number): Uint8Array => {
      const at = markerAt(whole, marker);
      const changed = Uint8Array.from(whole);
      changed[at + 3] = (changed[at + 3] as number) + by;
      return changed;
    };
    expect(cleanPicture(whole)).toBeDefined();
    for (const marker of [0xdb, 0xc2, 0xc4, 0xda]) {
      expect(cleanPicture(stateLonger(marker, 1)), `marker ${marker.toString(16)} stated longer`).toBeUndefined();
    }
    // a reset interval the scan does not keep: the decoder fails on it
    const reset = Uint8Array.from([...whole.subarray(0, 2), ...segment(0xdd, [0, 4]), ...whole.subarray(2)]);
    expect(cleanPicture(reset)).toBeUndefined();
    // a reset interval that is not as long as it states
    expect(cleanPicture(Uint8Array.from([...whole.subarray(0, 2), 0xff, 0xdd, 0, 5, 0, 4, 0, ...whole.subarray(2)]))).toBeUndefined();
  });

  it("is refused when a restart marker follows the last block, where the decoder goes on from just after it and a walk that stepped past it sees the file differently", () => {
    // after the scan's 1024 blocks the decoder stops at the restart, then reads "00 e0" as a malformed application segment whose number says where to go on: into
    // the comment's body, where more scans are. A walk that skips restarts reads the "00 e0" as scan data and the comment as a comment.
    const scans: number[] = [];
    for (let scan = 0; scan < MAX_PICTURE_SCANS + 8; scan += 1) {
      scans.push(...segment(0xda, [1, 1, 0x00, 1, 63, scan === 0 ? 0 : 0x10]), 0x60, 0x01);
    }
    const sent = Uint8Array.from([
      0xff,
      0xd8,
      ...segment(0xdb, [0, ...new Array(64).fill(1)]),
      ...segment(0xc2, [8, 1, 0, 1, 0, 1, 1, 0x11, 0]),
      ...segment(0xc4, [0x00, 1, ...new Array(15).fill(0), 0x00]),
      ...segment(0xc4, [0x10, 1, ...new Array(15).fill(0), 0xe0]),
      ...segment(0xda, [1, 1, 0x00, 0, 0, 0x01]),
      ...new Array(128).fill(0),
      0xff,
      0xd0,
      0x00,
      0xe0,
      0x00,
      0x06,
      ...segment(0xfe, scans),
      0xff,
      0xd9,
    ]);
    expect(read(sent).width).toBe(256);
    expect(cleanPicture(sent)).toBeUndefined();
  });
});

describe("a picture cut by a reset interval", () => {
  it("takes the restart markers a scan's interval gives, in a baseline and a progressive picture, and draws what the decoder draws", () => {
    for (const sent of [restarting, restartingProgressive]) {
      const made = cleanPicture(sent);
      expect(made).toBeDefined();
      expect(read(made as Uint8Array).width).toBe(48);
    }
  });

  it("refuses one restart more than the intervals give, and a restart in a file with no interval", () => {
    const end = restarting.length - 2;
    expect(cleanPicture(Uint8Array.from([...restarting.subarray(0, end), 0xff, 0xd0, 0xff, 0xd9]))).toBeUndefined();
    const scanAt = markerAt(restarting, 0xda);
    const bare = Uint8Array.from([...restarting.subarray(0, markerAt(restarting, 0xdd)), ...restarting.subarray(markerAt(restarting, 0xdd) + 6)]);
    expect(scanAt).toBeGreaterThan(0);
    expect(cleanPicture(bare)).toBeUndefined();
  });
});
