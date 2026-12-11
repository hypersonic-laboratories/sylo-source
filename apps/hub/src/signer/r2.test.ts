import { describe, expect, test } from "vitest";
import { authorization, r2Bucket } from "./r2.ts";

// biome-ignore-start lint/security/noSecrets: AWS's published example credentials and signature
describe("the bucket's requests", () => {
  test("the signature is AWS's own published example (GET of a range of test.txt)", () => {
    const header = authorization({
      method: "GET",
      path: "/test.txt",
      headers: {
        host: "examplebucket.s3.amazonaws.com",
        range: "bytes=0-9",
        "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "x-amz-date": "20130524T000000Z",
      },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      region: "us-east-1",
      date: "20130524T000000Z",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    });
    expect(header).toContain("Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });

  test("a write of a named file is conditional, the head's is not, and a read of a missing key is nothing", async () => {
    const seen: { url: string; method: string; headers: Record<string, string> }[] = [];
    const bucket = r2Bucket({
      accountId: "acct",
      bucket: "sylo-hub-staging",
      accessKeyId: "id",
      secretAccessKey: "secret",
      now: () => new Date("2026-11-21T10:00:00Z"),
      fetcher: async (url, init) => {
        seen.push({ url: String(url), method: String(init?.method), headers: init?.headers as Record<string, string> });
        return new Response("", { status: init?.method === "GET" ? 404 : 200 });
      },
    });
    expect(await bucket.get("index/abc")).toBeUndefined();
    await bucket.put("blob/abc", new Uint8Array([1]), { onlyNew: true });
    await bucket.put("head", new Uint8Array([2]), { onlyNew: false });
    expect(seen.map((each) => each.url)).toEqual(
      Array(3)
        .fill(0)
        .map((_, i) => `https://acct.r2.cloudflarestorage.com/sylo-hub-staging/v1/${["index/abc", "blob/abc", "head"][i]}`),
    );
    expect(seen[1]?.headers["if-none-match"]).toBe("*");
    expect(seen[2]?.headers["if-none-match"]).toBeUndefined();
    expect(seen[1]?.headers["cache-control"]).toContain("immutable");
    expect(seen[1]?.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=id\/20261121\/auto\/s3\/aws4_request, SignedHeaders=/);
    expect(JSON.stringify(seen)).not.toContain("secret");
  });
});
// biome-ignore-end lint/security/noSecrets: AWS's published example
