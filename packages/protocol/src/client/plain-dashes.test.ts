import { describe, expect, test } from "vitest";
import { DashStream, plainDashes } from "./plain-dashes.ts";

const EN = "\u2013";
const EM = "\u2014";
const LAB = { en: true } as const;

/** What `DashStream` returns for `whole` pushed in `pieces`, flushed at the end. */
function streamed(whole: string, pieces: readonly number[]): string[] {
  const stream = new DashStream();
  const out: string[] = [];
  let at = 0;
  for (const size of pieces) {
    out.push(stream.push(whole.slice(at, at + size)));
    at += size;
  }
  out.push(stream.push(whole.slice(at)));
  out.push(stream.flush());
  return out;
}

describe("an en dash is plain in lab's words, and only there", () => {
  test("a range is 'to', a clause is a comma, a line start is a hyphen and a line end is gone", () => {
    expect(plainDashes(`SFO${EN}LIS, 66.7${EN}68.4 ms. **Deposit** ${EN} your cash`, LAB)).toBe("SFO to LIS, 66.7 to 68.4 ms. **Deposit**, your cash");
    expect(plainDashes(`9am${EN}5pm and $5${EN}$10 and 10%${EN}20%`, LAB)).toBe("9am to 5pm and $5 to $10 and 10% to 20%");
    expect(plainDashes(`${EN} first\nlast ${EN}\n${EN}`, LAB)).toBe("- first\nlast\n-");
    expect(plainDashes(`Done. ${EN} Next`, LAB)).toBe("Done. Next");
    expect(plainDashes(`a ${EN}b and c${EN} d`, LAB)).toBe("a, b and c, d");
    expect(plainDashes(`a "${EN}" b`, LAB)).toBe('a "-" b');
  });

  test("the em dash is a hyphen exactly as before, in both forms", () => {
    expect(plainDashes(`a${EM}b ${EM} c\n${EM} d`)).toBe("a - b - c\n- d");
    expect(plainDashes(`a${EM}b ${EM} c\n${EM} d`, LAB)).toBe("a - b - c\n- d");
  });

  test("without the option an en dash is left, as the store has always done", () => {
    expect(plainDashes(`JFK${EN}LHR`)).toBe(`JFK${EN}LHR`);
  });

  test("code, inline code, addresses, a reply's opening quote and a block's address keep their dash", () => {
    const fence = `\`\`\`ts\n// a ${EN} b\n\`\`\``;
    expect(plainDashes(`x ${EN} y\n${fence}\nsee \`a${EN}b\` at https://a.com/p${EN}q ${EN} ok`, LAB)).toBe(
      `x, y\n${fence}\nsee \`a${EN}b\` at https://a.com/p${EN}q, ok`,
    );
    expect(plainDashes(`> you said ${EN} hi\n\nSure ${EN} done`, LAB)).toBe(`> you said ${EN} hi\n\nSure, done`);
    const block = `\`\`\`sylo-ui\nroot = Stack([a])\na = Link("Docs ${EN} here", "https://x.com/a${EN}b")\n\`\`\``;
    // biome-ignore lint/security/noSecrets: a block written out, which only looks random.
    expect(plainDashes(block, LAB)).toBe('```sylo-ui\nroot = Stack([a])\na = Link("Docs, here", "https://x.com/a\u2013b")\n```');
  });
});

describe("DashStream", () => {
  test("G9: split at every character boundary, the pieces join to the plain whole", () => {
    const whole = `SFO${EN}LIS, 66.7${EN}68.4 ms. **Deposit** ${EN} your cash\`a${EN}b\``;
    // biome-ignore lint/security/noSecrets: a sentence written out, which only looks random.
    const expected = "SFO to LIS, 66.7 to 68.4 ms. **Deposit**, your cash`a\u2013b`";
    expect(plainDashes(whole, LAB)).toBe(expected);
    for (let cut = 0; cut <= whole.length; cut += 1) {
      expect(streamed(whole, [cut]).join("")).toBe(expected);
    }
    for (const size of [1, 2, 3, 7]) {
      const pieces = Array.from({ length: Math.ceil(whole.length / size) }, () => size);
      const parts = streamed(whole, pieces);
      expect(parts.join("")).toBe(expected);
    }
  });

  test("it holds only a dash and the spaces about it, and nothing when there is none", () => {
    const stream = new DashStream();
    expect(stream.push("Hello there")).toBe("Hello there");
    expect(stream.push(" and")).toBe(" and");
    expect(stream.push(` ${EN}`)).toBe("");
    expect(stream.push(" ")).toBe("");
    expect(stream.push("then")).toBe(", then");
    expect(stream.flush()).toBe("");
  });

  test("a dash that ends the reply is gone, and a stream is ready for the next reply", () => {
    const stream = new DashStream();
    expect(stream.push(`wait ${EN}`)).toBe("wait");
    expect(stream.flush()).toBe("");
    expect(stream.push("fine")).toBe("fine");
  });

  test("whatever the pieces, the pieces join to the plain whole (random text built from the pieces that change meaning)", () => {
    const tokens = [
      "a",
      "B",
      "7",
      ".",
      " ",
      " ",
      "\n",
      "\t",
      EN,
      EN,
      EM,
      "`",
      "``",
      "```",
      "```sylo-ui\n",
      '"',
      ">",
      "> ",
      "https://x.com/",
      "www.",
      "ba",
      "(",
      ")",
      "$",
      "%",
      "Link(",
      ", ",
    ];
    let seed = 20_251_111;
    const random = (): number => {
      seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return seed / 4_294_967_296;
    };
    for (let round = 0; round < 3000; round += 1) {
      let whole = "";
      for (let count = Math.floor(random() * 14) + 1; count > 0; count -= 1) {
        whole += tokens[Math.floor(random() * tokens.length)];
      }
      const pieces: number[] = [];
      for (let used = 0; used < whole.length; ) {
        const size = Math.floor(random() * 4) + 1;
        pieces.push(size);
        used += size;
      }
      const parts = streamed(whole, pieces);
      const expected = plainDashes(whole, LAB);
      expect(parts.join(""), JSON.stringify({ whole, pieces })).toBe(expected);
      // every part is final: what came before a later piece is a start of the whole answer
      let sofar = "";
      for (const part of parts) {
        sofar += part;
        expect(expected.startsWith(sofar), JSON.stringify({ whole, pieces, sofar })).toBe(true);
      }
    }
  });
});

describe("DashStream on a long reply", () => {
  test("a reply of 60000 characters with no dash costs one pass, and the words come out as they go in", () => {
    const stream = new DashStream();
    const word = "words and more words ";
    const started = Date.now();
    let out = "";
    let whole = "";
    for (let at = 0; at < 3000; at += 1) {
      out += stream.push(word);
      whole += word;
    }
    out += stream.flush();
    expect(out).toBe(whole);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("a dash that comes late in a long reply is made plain, and what was sent before it is unchanged", () => {
    const stream = new DashStream();
    const before = "A long answer with no dash in it at all. ".repeat(50);
    let out = stream.push(before);
    out += stream.push(`then 5${"\u2013"}6 apples `);
    out += stream.push("and done.");
    out += stream.flush();
    expect(out).toBe(`${before}then 5 to 6 apples and done.`);
  });
});
