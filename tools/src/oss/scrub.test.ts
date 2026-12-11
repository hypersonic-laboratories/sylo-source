import { describe, expect, test } from "vitest";
import { formatFinding, isBinary, looksMadeUp, type Machine, type OtherProduct, type Person, scrubFile, scrubText } from "./scrub.ts";

const rules = (path: string, text: string) => scrubText(path, text).map((finding) => `${finding.line} ${finding.rule} ${finding.match}`);

describe("personal paths", () => {
  test("a real person's home folder is found, on macOS, Linux and Windows, with its line", () => {
    expect(rules("apps/x/run.sh", 'cd "/Users/jdoe/code"\nok\nHOME=/home/jdoe/\nC:\\Users\\jdoe\\AppData')).toEqual([
      "1 personal-path /Users/jdoe/",
      "3 personal-path /home/jdoe/",
      "4 personal-path C:\\Users\\jdoe\\",
    ]);
  });

  test("made-up people and system accounts pass, whatever their case", () => {
    expect(rules("a.ts", "/Users/ana/x /Users/Shared/y /home/runner/work /home/neko/.config D:/Users/Eve/x /Users/me/")).toEqual([]);
  });

  test("a folder named home inside a path isn't a home folder", () => {
    expect(rules("a.ts", "apps/home/src/main.ts ~/home/jdoe/ ./home/jdoe/")).toEqual([]);
  });

  test("a home folder as a shell default's value is found, after `:-` or `${NAME-`, a made-up one passing", () => {
    const script = [`OUT="\${OUT:-/Users/jdoe/out}"`, `DIR=\${DIR-/home/jdoe/x}`, `W="\${W:-C:\\Users\\jdoe\\x}"`, `A=\${A:-/Users/ada/x}`];
    expect(rules("apps/x/run.sh", script.join("\n"))).toEqual([
      "1 personal-path /Users/jdoe/",
      "2 personal-path /home/jdoe/",
      "3 personal-path C:\\Users\\jdoe\\",
    ]);
  });

  test("a dash that ends a name right before a path is still no boundary", () => {
    expect(rules("a.ts", `my-/Users/jdoe/ a-/home/jdoe/ x--/Users/jdoe/ \${-/Users/jdoe/} dir-C:\\Users\\jdoe\\`)).toEqual([]);
  });
});

describe("internal hosts", () => {
  test("a private Railway host is found anywhere, docs too", () => {
    expect(rules("docs/x.md", "reach metabase.railway.internal:3000")).toEqual(["1 internal-host metabase.railway.internal"]);
  });

  test("staging and dev hosts and Railway's public names are found in code and config, not in prose", () => {
    const text = 'const EDGE = "https://edge.staging.sylo.im";\nkeys.dev.sylo.im\napi-1a2b.up.railway.app';
    expect(rules("apps/x/config.ts", text)).toEqual([
      "1 internal-host edge.staging.sylo.im",
      "2 internal-host keys.dev.sylo.im",
      "3 internal-host api-1a2b.up.railway.app",
    ]);
    expect(rules("docs/architecture/x.md", text)).toEqual([]);
  });

  test("production and example hosts pass", () => {
    expect(rules("a.ts", "https://edge.sylo.im https://sylo.im/download https://example.com https://devsylo.im")).toEqual([]);
  });

  test("a made-up Railway name, the label example or example- and letters or digits, passes whatever stands around that label", () => {
    const text = [
      "https://example.up.railway.app",
      "example-1a2b.up.railway.app",
      "EXAMPLE-1A2B.up.railway.app",
      "https://testkey@a.example.up.railway.app/7",
      "-example.up.railway.app",
      "example.up.railway.app.example.com",
    ].join("\n");
    expect(rules("a.ts", text)).toEqual([]);
  });

  test("any other label on Railway's suffix is found, one that only starts or ends like the made-up one too", () => {
    const text = [
      "examples.up.railway.app",
      "example-.up.railway.app",
      "myexample.up.railway.app",
      "a-example.up.railway.app",
      "example-1a2b-c.up.railway.app",
      "example1.up.railway.app",
      "example.real-1a2b.up.railway.app",
    ].join("\n");
    expect(rules("a.ts", text)).toEqual([
      "1 internal-host examples.up.railway.app",
      "2 internal-host example-.up.railway.app",
      "3 internal-host myexample.up.railway.app",
      "4 internal-host a-example.up.railway.app",
      "5 internal-host example-1a2b-c.up.railway.app",
      "6 internal-host example1.up.railway.app",
      "7 internal-host real-1a2b.up.railway.app",
    ]);
  });
});

describe("our own deployments' hosts", () => {
  const own: ReadonlySet<string> = new Set(["edge.staging.sylo.im", "keys.dev.sylo.im"]);
  const found = (text: string, hosts = own) => scrubText("apps/x/config.ts", text, [], [], hosts).map((at) => `${at.line} ${at.rule} ${at.match}`);

  test("a host the tables name is no finding wherever it stands, in any case and at a sentence's end", () => {
    const text = 'const EDGE = "https://edge.staging.sylo.im/connect";\n[keys.dev.sylo.im]\nwss://EDGE.staging.sylo.im\n// served on edge.staging.sylo.im.';
    expect(found(text)).toEqual([]);
  });

  test("a longer name holding one, as the pattern sees it, and every other host under our zones stay findings", () => {
    const text = [
      "x.edge.staging.sylo.im",
      "edge.staging.sylo.im.example.com",
      "*.edge.staging.sylo.im",
      "x-edge.staging.sylo.im",
      "-edge.staging.sylo.im",
      "edge.staging.sylo.im-x",
      "review.staging.sylo.im",
      "staging.sylo.im",
      "edge.dev.sylo.im",
    ].join("\n");
    expect(found(text)).toEqual([
      "1 internal-host x.edge.staging.sylo.im",
      "2 internal-host edge.staging.sylo.im",
      "3 internal-host edge.staging.sylo.im",
      "4 internal-host x-edge.staging.sylo.im",
      "5 internal-host edge.staging.sylo.im",
      "6 internal-host edge.staging.sylo.im",
      "7 internal-host review.staging.sylo.im",
      "8 internal-host staging.sylo.im",
      "9 internal-host edge.dev.sylo.im",
    ]);
  });

  test("an own host lifts only the check of our zones: a private or Railway name given as one is still found", () => {
    const listed = new Set([...own, "db.railway.internal", "api-1a2b.up.railway.app"]);
    expect(found("db.railway.internal\napi-1a2b.up.railway.app", listed)).toEqual([
      "1 internal-host db.railway.internal",
      "2 internal-host api-1a2b.up.railway.app",
    ]);
  });

  test("prose names them as it names every host, and with none given every host under our zones is found", () => {
    expect(scrubText("docs/x.md", "x.edge.staging.sylo.im", [], [], own)).toEqual([]);
    expect(found("edge.staging.sylo.im keys.dev.sylo.im", new Set())).toEqual(["1 internal-host edge.staging.sylo.im", "1 internal-host keys.dev.sylo.im"]);
  });
});

describe("emails", () => {
  test("a team member's address is found, and the company's role mailboxes pass", () => {
    expect(rules("a.toml", 'who = "Someone <someone@hypersoniclabs.co>"\nsecurity@hypersoniclabs.co')).toEqual(["1 team-email someone@hypersoniclabs.co"]);
  });

  test("a person's own free-mail address is found; made-up and short fixture names pass, with a +tag too", () => {
    expect(rules("a.ts", "jane.real.person@gmail.com ana@gmail.com a.b+two@googlemail.com yara@outlook.com someone.else@icloud.com")).toEqual([
      "1 personal-email jane.real.person@gmail.com",
    ]);
  });

  test("third-party records keep their authors' addresses", () => {
    expect(rules("crypto/supply-chain/imports.lock", 'who = "A Person <a.person@gmail.com>"')).toEqual([]);
    expect(rules("crypto/core/src/psl/public_suffix_list.dat", "// Submitted by A Person <a.person@gmail.com>")).toEqual([]);
    expect(rules("crypto/supply-chain/audits.toml", 'who = "A Person <a.person@gmail.com>"')).toEqual(["1 personal-email a.person@gmail.com"]);
  });
});

describe("secrets", () => {
  // Assembled at run time so this file holds no secret-shaped string for gitleaks to find.
  // biome-ignore lint/security/noSecrets: a made-up token for the scrubber to find.
  const github = ["ghp", "R8kQ2mVx7LpZ4nW9sT3yH6jB1cF5dG0aE2uK"].join("_");
  // biome-ignore lint/security/noSecrets: a made-up key id for the scrubber to find.
  const aws = ["AKIA", "Q7RZ4WN2KX8VDM3P"].join("");
  const header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
  const footer = ["-----END", "RSA PRIVATE KEY-----"].join(" ");

  test("a real-looking token or key is found, and the report shows only its start", () => {
    const found = scrubText("a.ts", `const t = "${github}";\nkey=${aws}`);
    expect(found.map((finding) => `${finding.line} ${finding.rule}`)).toEqual(["1 secret", "2 secret"]);
    expect(formatFinding(found[0] ?? { path: "", line: 0, rule: "secret", match: "" })).toBe("a.ts:1  secret  ghp_R8kQ…");
  });

  test("a private key with a body is found at its header's line, on lines or in one escaped string", () => {
    // biome-ignore lint/security/noSecrets: made-up characters standing for a key's body.
    const body = "MIIEpAIBAAKCAQEA7d9Qk2Lx4Vb8Rz1Nw5Yt3Hc6Jm0Pq2Ks9Fg4Ua7Ei1Ob3Wl8Xn5Zr2Dv6Cy0Tj9Mh4Sp7Gk1";
    expect(rules("a.pem", `x\n${header}\n${body}\n${footer}`).map((line) => line.slice(0, 9))).toEqual(["2 secret "]);
    expect(rules("a.ts", `"${header}\\n${body}\\n${footer}"`)).toHaveLength(1);
  });

  test("a key header around a few made-up characters, as masking tests hold, passes", () => {
    expect(rules("a.rs", `"${header}\\nMIIE\\n${footer}"`)).toEqual([]);
  });

  test("tests' made-up keys pass: documented examples, sequences, repeats, words", () => {
    for (const token of [
      // biome-ignore lint/security/noSecrets: AWS's documented example key id.
      "AKIAIOSFODNN7EXAMPLE",
      // biome-ignore lint/security/noSecrets: the alphabet and the digits, a made-up token.
      ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_"),
      ["sk", "ant", "mock", "0".repeat(40)].join("-"),
      ["sk", "the", "quick", "brown", "fox", "jumps", "over", "the", "lazy", "dog"].join("-"),
    ]) {
      expect(looksMadeUp(token)).toBe(true);
      expect(rules("a.ts", token)).toEqual([]);
    }
    expect(looksMadeUp(github)).toBe(false);
  });
});

describe("other products' names", () => {
  // Invented products, so this file names no real one.
  const otherapp: OtherProduct = {
    name: "Otherapp",
    notPartOf: ["OpenOtherapp"],
    allowed: [
      { prefix: "apps/x/move-from-otherapp/", reason: "moving data from it" },
      { prefix: "apps/x/about.ts", reason: "how ours differs" },
    ],
  };
  const named = (path: string, text: string, product = otherapp) =>
    scrubText(path, text, [product]).map((found) => `${found.line} ${found.rule} ${found.match}`);

  test("the name is found as a word and inside identifiers and file names, in its three cases", () => {
    // biome-ignore lint/security/noSecrets: identifiers holding an invented product name, not a secret.
    expect(named("a.ts", "Otherapp does it\notherapp-bench fromOtherapp OtherappImport\nOTHERAPP_KEY is_otherapp otherappPack")).toEqual([
      "1 other-product Otherapp",
      "2 other-product otherapp",
      "2 other-product Otherapp",
      "2 other-product Otherapp",
      "3 other-product OTHERAPP",
      "3 other-product otherapp",
      "3 other-product otherapp",
    ]);
  });

  test("a longer word that holds it, and another project's name, are not it", () => {
    expect(named("a.ts", "otherapps anotherapp Otherapply OTHERAPPS AOTHERAPP otherappish OpenOtherapp OtHerApp")).toEqual([]);
  });

  test("a name written in mixed case is found as written too", () => {
    const zibble: OtherProduct = { name: "ZibbleKit", notPartOf: [], allowed: [] };
    expect(named("a.ts", "ZibbleKit fromZibbleKit Zibblekit zibblekit ZIBBLEKIT ZibbleKits", zibble)).toEqual([
      "1 other-product ZibbleKit",
      "1 other-product ZibbleKit",
      "1 other-product Zibblekit",
      "1 other-product zibblekit",
      "1 other-product ZIBBLEKIT",
    ]);
  });

  test("the prefixes where a feature is about that product let it through, a folder by its start and a file by its whole path", () => {
    expect(named("apps/x/move-from-otherapp/body.md", "Move from Otherapp")).toEqual([]);
    expect(named("apps/x/about.ts", "Otherapp")).toEqual([]);
    expect(named("apps/x/about.test.ts", "Otherapp")).toEqual(["1 other-product Otherapp"]);
  });

  test("with no names given, nothing is found", () => {
    expect(scrubText("a.ts", "Otherapp")).toEqual([]);
  });
});

describe("team members' names", () => {
  // Invented people, so this file names no real one: a first name that is also a common word, and two handles.
  const people: Person[] = [{ name: "Wren" }, { name: "team-WrenAlder" }, { name: "quill42" }];
  const named = (path: string, text: string) => scrubText(path, text, [], people).map((found) => `${found.line} ${found.rule} ${found.match}`);

  test("a name is found as a whole word, with its possessive and in capitals, and a handle as written", () => {
    expect(named("docs/x.md", "Wren's ask\nas Wren’s notes say (Wren)\nWREN-9 is a doc\n@team-WrenAlder asked\nsee github.com/quill42.")).toEqual([
      "1 person Wren",
      "2 person Wren",
      "2 person Wren",
      "3 person WREN",
      "4 person team-WrenAlder",
      "5 person quill42",
    ]);
  });

  test("a longer word, an identifier, the name in lower case and a name inside a longer handle are not it", () => {
    expect(named("a.ts", "Wrens Wrenfield fromWren WrenAlder Wren_x x_Wren Wren9 a wren sang team-WrenAlders quill420 xquill42 QUILL42x")).toEqual([]);
  });

  test("a full name is found only with its words together, as written or in capitals, and either word alone is free", () => {
    const full: Person[] = [{ name: "Wren Alder" }];
    const found = (text: string) => scrubText("apps/x/a.test.ts", text, [], full).map((each) => `${each.line} ${each.rule} ${each.match}`);
    const lines = ["Wren Alder is COO", "with Wren  Alder's team", "WREN ALDER", "(Wren\tAlder)"];
    expect(found(lines.join("\n"))).toEqual(["1 person Wren Alder", "2 person Wren  Alder", "3 person WREN ALDER", "4 person Wren\tAlder"]);
    expect(found("Wren moved to Turin\nAlder Street\nWren and Alder\nWren Alderson\nMcWren Alder\nwren alder\nWren\nAlder")).toEqual([]);
  });

  test("third-party records keep the people they name, and an audit of our own doesn't", () => {
    expect(named("crypto/supply-chain/imports.lock", 'who = "Wren"')).toEqual([]);
    expect(named("crypto/core/src/psl/public_suffix_list.dat", "// Submitted by Wren")).toEqual([]);
    expect(named("crypto/supply-chain/audits.toml", 'who = "Wren"')).toEqual(["1 person Wren"]);
  });

  test("with no people given, nothing is found", () => {
    expect(scrubText("a.ts", "Wren's ask")).toEqual([]);
  });
});

describe("the company's own machines", () => {
  // Invented boxes and an invented bucket, so this file names no real one; one is allowed where a tool's own table holds it.
  const machines: Machine[] = [
    { name: "boxen1", allowed: [{ prefix: "tools/x/table.", reason: "the table that names it" }] },
    { name: "qbox", allowed: [] },
    { name: "tidepool-east", allowed: [] },
  ];
  const named = (path: string, text: string) => scrubText(path, text, [], [], undefined, machines).map((found) => `${found.line} ${found.rule} ${found.match}`);

  test("a name is found however it is written, alone, in a longer label, in a path, with a possessive and in an identifier", () => {
    const lines = [
      "runs on boxen1",
      "BOXEN1 and Boxen1-wsl",
      "ssh fleet@boxen1.",
      "from QBOX's own address",
      "rclone ls remote:tidepool-east/builds",
      "QBOX_HOST boxen1_slots",
    ];
    expect(named("docs/x.md", lines.join("\n"))).toEqual([
      "1 machine boxen1",
      "2 machine BOXEN1",
      "2 machine Boxen1",
      "3 machine boxen1",
      "4 machine QBOX",
      "5 machine tidepool-east",
      "6 machine boxen1",
      "6 machine QBOX",
    ]);
  });

  test("a longer word, another number, another way of writing it and a longer bucket name are not it", () => {
    expect(named("a.ts", "boxen12 xboxen1 boxen1x qbox2 qboxes myqbox qBox fromQbox tidepool-eastern atidepool-east")).toEqual([]);
  });

  test("a name is allowed under the prefixes its entry lists, and found everywhere else", () => {
    expect(named("tools/x/table.mjs", '{ host: "boxen1" }')).toEqual([]);
    expect(named("tools/x/table.test.ts", "boxen1")).toEqual([]);
    expect(named("tools/x/other.mjs", "boxen1")).toEqual(["1 machine boxen1"]);
    expect(named("tools/x/table.mjs", "qbox")).toEqual(["1 machine qbox"]);
  });

  test("with no machines given, nothing is found", () => {
    expect(scrubText("a.ts", "runs on boxen1")).toEqual([]);
  });
});

test("a finding's line is counted the same when only some lines are read", () => {
  const text = ["x", "", "a /home/jdoe/ b", "y\r", "z", "c /home/jdoe/ and /Users/jdoe/", "", "Otherapp"].join("\n");
  const otherapp: OtherProduct = { name: "Otherapp", notPartOf: [], allowed: [] };
  expect(scrubText("a.ts", text, [otherapp]).map((found) => `${found.line} ${found.rule}`)).toEqual([
    "3 personal-path",
    "6 personal-path",
    "6 personal-path",
    "8 other-product",
  ]);
});

// Each line holds one shape and nothing another check needs, so a line is read only through its own needed text: dropping that text from a
// check, or widening a pattern past it, fails here. The tokens are put together at run time, so this file holds no secret's shape.
test("every check's needed text lets its own findings through", () => {
  // biome-ignore lint/security/noSecrets: scrambled letters for the made-up tokens below.
  const letters = "R8kQ2mVx7LpZ4nW9sT3yH6jB1cF5dG0aE2uKq7Lm3Np9Xw4Ty8Hz5Bc2Vd6Fg1Jh0Rk4Pw7Mn2Qs5";
  // biome-ignore lint/security/noSecrets: scrambled upper-case letters for the made-up key ids below.
  const upper = "Q7RZ4WN2KX8VDM3P";
  const lines: [string, string][] = [
    ["personal-path", "/Users/jdoe/"],
    ["personal-path", "/home/jdoe/"],
    ["personal-path", "C:\\Users\\jdoe\\"],
    ["internal-host", ["metabase", "railway", "internal"].join(".")],
    ["internal-host", ["edge", "staging", "sylo", "im"].join(".")],
    ["internal-host", ["keys", "dev", "sylo", "im"].join(".")],
    ["internal-host", ["api-1a2b", "up", "railway", "app"].join(".")],
    ["team-email", ["someone", "hypersoniclabs.co"].join("@")],
    ["personal-email", ["jane.real.person", "gmail.com"].join("@")],
    ["secret", ["AKIA", upper].join("")],
    ["secret", ["ASIA", upper].join("")],
    ...["ghp", "gho", "ghu", "ghs", "ghr"].map((kind): [string, string] => ["secret", [kind, letters.slice(0, 36)].join("_")]),
    ["secret", ["github", "pat", letters.slice(0, 70)].join("_")],
    ["secret", ["xoxb", letters.slice(0, 20)].join("-")],
    ["secret", ["rk", "live", letters.slice(0, 24)].join("_")],
    ["secret", ["sk", "live", letters.slice(0, 24)].join("_")],
    ["secret", ["AIza", letters.slice(0, 35)].join("")],
    ["secret", ["sk", letters.slice(0, 40)].join("-")],
    ["secret", ["sk", "ant", letters.slice(0, 40)].join("-")],
    ["secret", ["sk", "proj", letters.slice(0, 40)].join("-")],
    ["secret", ["glpat", letters.slice(0, 24)].join("-")],
    ["other-product", "Otherapp"],
    ["other-product", "otherapp"],
    ["other-product", "OTHERAPP"],
    ["person", "Wren"],
    ["person", "WREN"],
  ];
  const otherapp: OtherProduct = { name: "Otherapp", notPartOf: [], allowed: [] };
  const found = scrubText("a.ts", lines.map(([, text]) => text).join("\n"), [otherapp], [{ name: "Wren" }]);
  expect(found.map((finding) => `${finding.line} ${finding.rule}`)).toEqual(lines.map(([rule], index) => `${index + 1} ${rule}`));
});

test("a binary file isn't read", () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x00, ...new TextEncoder().encode("/Users/jdoe/")]);
  expect(isBinary(bytes)).toBe(true);
  expect(scrubFile("a.png", bytes)).toEqual([]);
  expect(scrubFile("a.sh", new TextEncoder().encode("/Users/jdoe/"))).toHaveLength(1);
});
