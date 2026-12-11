// The maintainers' folder in the home (`~/.sylo`: dev tokens, sign-in keys, sessions, the debug-trace key, the dev and lab devices' keys in the
// clear) is named once, in the protocol package's `sylo-config`, which the device host's fence of Sylo's own state reads (host-core's
// `own_config`): every file the chat tools keep there takes its folder from that name, and no source of this package spells the folder again, so
// moving it moves the fence with it, or turns the host's test red.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { describe, expect, it } from "vitest";
import { deviceFile } from "./enroll.ts";
import { labFile, labJournalFile } from "./lab-store.ts";
import { SeqStore } from "./seq-store.ts";
import { devKeyFile, sessionFile } from "./sign-in.ts";
import { tokenFile } from "./tokens.ts";

const HOME = "/home-of-a-test";

describe("the maintainers' folder in the home", () => {
  it("is the one the protocol package names, for every file the chat tools keep in it", () => {
    expect(MAINTAINER_STATE_FOLDER).toBe(".sylo");
    const kept = [devKeyFile, sessionFile, deviceFile, labFile, labJournalFile, tokenFile].map((file) => file(HOME, "staging"));
    for (const path of kept) {
      expect(path.startsWith(`${join(HOME, MAINTAINER_STATE_FOLDER)}/`), path).toBe(true);
    }
    expect(new SeqStore(HOME).path.startsWith(`${join(HOME, MAINTAINER_STATE_FOLDER)}/`)).toBe(true);
  });

  it("is spelled in no source of the package, so a file added later takes it from the name too", () => {
    const sources = readdirSync(new URL(".", import.meta.url)).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(sources.length).toBeGreaterThan(10);
    for (const name of sources) {
      const text = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(text.includes('".sylo"'), `${name} spells the folder`).toBe(false);
    }
  });
});
