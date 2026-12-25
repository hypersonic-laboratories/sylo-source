// The epoch name `talk-box` at the person's Durable Object (crypto objects rule 371), with the real crypto core in workerd: a head that lists
// it is pinned like any other, through a rotation that turns it, and the object finds the scopes it works with beside it and holds none of
// it. The chain is the talk vectors' own, since a rotation head is made only on the device it keeps. Lab runs it as the default mode does.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile } from "@sylo/vectors/vectors";
import { expect, it } from "vitest";
import talk from "../../../docs/specs/crypto-objects-talk/v1.vectors.json?raw";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });

it("a head that lists talk-box is pinned, and its epochs stand beside the scopes an intent may name", async () => {
  const found = parseVectorFile(talk, "crypto-objects-talk", 1).cases.find((each) => each.id === "talk-chain-state-rotated");
  const heads = (found?.inputs.array("heads") ?? []).flatMap((head) => (head instanceof Uint8Array ? [head] : []));
  const opened = core.openChain({ heads: heads.slice(0, 1), pinned: null });
  if (!opened.ok) {
    throw new Error("the vectors' genesis doesn't verify");
  }
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", opened.account, state.storage, () => 1_800_000_000_000);
    const listed: string[] = [];
    for (const head of heads) {
      expect(await keys.takeHead(head, async () => [])).toBe("taken");
      listed.push(
        keys
          .listedEpochs()
          .map(({ scope, epoch }) => `${scope}/${epoch}`)
          .join(" "),
      );
    }
    // The genesis lists none; a plain head adds the first; each of the two rotations turns every name and keeps the epochs before.
    expect(listed.map((names) => names.split(" ").filter((name) => name.startsWith("talk-box/")))).toEqual([
      [],
      ["talk-box/1"],
      ["talk-box/1", "talk-box/2"],
      ["talk-box/1", "talk-box/2", "talk-box/3"],
    ]);
    expect(listed.at(-1)).toContain("core/3");
    expect(keys.heldScopes()).toEqual([]);
  });
});
