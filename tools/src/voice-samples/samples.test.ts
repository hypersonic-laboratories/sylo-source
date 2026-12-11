// The call voices' samples: one for each voice the protocol lists, by the Telnyx voice staging's calls speak in, uploaded where the link
// Worker serves them, with the key only in the one request and checked to be an MP3 of the opening before it goes.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { callVoiceFamilies } from "@sylo/protocol/client/call";
import { STAGING_VOICE_SAMPLES } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { mp3Seconds, optionsOf, SAMPLE_TEXT, sampleProblem, speechRequest, stagingBucket, stagingVoices, uploadCommand } from "./samples.ts";

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");
const { SAMPLE_VOICES, sampleKey } = (await import(new URL("../../../apps/link/src/voices.ts", import.meta.url).href)) as {
  readonly SAMPLE_VOICES: readonly string[];
  readonly sampleKey: (voice: string) => string;
};
const VOICES = SAMPLE_VOICES;

/** `n` MPEG-2 Layer III frames at 128 kbit/s and 24 kHz, as Telnyx answers: 384 bytes and 24 ms each. */
function frames(n: number): Uint8Array {
  const frame = new Uint8Array(384);
  frame.set([0xff, 0xf3, 0xc4, 0xc4]);
  const bytes = new Uint8Array(384 * n);
  for (let i = 0; i < n; i += 1) {
    bytes.set(frame, i * 384);
  }
  return bytes;
}

describe("the voices", () => {
  it("are the link Worker's list, which is the protocol's twelve, each with a Telnyx voice in staging's CALL_VOICES", () => {
    expect(VOICES).toEqual(callVoiceFamilies.flat());
    const telnyx = stagingVoices(read("apps/edge/wrangler.jsonc"));
    expect([...telnyx.keys()]).toEqual([...VOICES]);
    for (const voice of telnyx.values()) {
      expect(voice).toMatch(/^Telnyx\.Ultra\.[0-9a-f-]{36}$/u);
    }
  });

  it("go to the bucket staging's link Worker reads, at voices/<voice>.mp3", () => {
    expect(stagingBucket(read("apps/link/wrangler.jsonc"))).toBe("sylo-desktop-staging");
    expect(sampleKey("hazel")).toBe("voices/hazel.mp3");
  });

  it("are all of them by default, or the ones named, and a name off the list is refused", () => {
    expect(optionsOf([], VOICES)).toEqual({ voices: VOICES, out: undefined, upload: true });
    expect(optionsOf(["wren", "hazel", "--no-upload"], VOICES)).toEqual({ voices: ["hazel", "wren"], out: undefined, upload: false });
    expect(optionsOf(["own"], VOICES)).toMatchObject({ exit: 2 });
    expect(optionsOf(["--env", "production"], VOICES)).toMatchObject({ exit: 2 });
    expect(optionsOf(["--help"], VOICES)).toMatchObject({ exit: 0, text: expect.stringContaining(`${STAGING_VOICE_SAMPLES}/<voice>.mp3`) });
  });
});

describe("a sample", () => {
  it("says the call's opening, asked of Telnyx as MP3 bytes in the voice given, the key in the header alone", () => {
    expect(SAMPLE_TEXT).toMatch(/^Hi, this is Sylo, an AI calling for someone\. This call is recorded and transcribed\. /u);
    const init = speechRequest("the-api-key", "Telnyx.Ultra.voice");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ voice: "Telnyx.Ultra.voice", text: SAMPLE_TEXT, output_type: "binary_output" });
    expect(String(init.body)).not.toContain("the-api-key");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer the-api-key");
  });

  it("is uploaded only as an MP3 that plays the opening once: not empty, not something else, not seconds or a minute", () => {
    expect(mp3Seconds(frames(375))).toBeCloseTo(9, 5);
    expect(sampleProblem(frames(375))).toBeUndefined();
    expect(sampleProblem(new Uint8Array())).toMatch(/0 bytes/u);
    expect(sampleProblem(new TextEncoder().encode('{"errors":[{"code":"10015"}]}'))).toBe("isn't an MP3");
    expect(sampleProblem(frames(375).subarray(0, 384 * 100 + 7))).toBe("isn't an MP3");
    expect(sampleProblem(frames(50))).toMatch(/plays 1\.2 s/u);
    expect(sampleProblem(frames(1000))).toMatch(/plays 24\.0 s/u);
  });

  it("reads past an ID3v2 tag at the start and an ID3v1 tag at the end", () => {
    const tagged = new Uint8Array(10 + 20 + 384 * 250 + 128);
    tagged.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 20]);
    tagged.set(frames(250), 30);
    tagged.set([0x54, 0x41, 0x47], 30 + 384 * 250);
    expect(mp3Seconds(tagged)).toBeCloseTo(6, 5);
  });

  it("is uploaded with wrangler to the remote bucket as audio/mpeg, the Cloudflare credentials in its environment alone", () => {
    const environ = { PATH: "/usr/bin", TELNYX_API_KEY: "telnyx-secret", CLOUDFLARE_API_TOKEN: "shell-token" };
    const command = uploadCommand("/repo", environ, { token: "cf-token", account: "acct" }, "sylo-desktop-staging", "voices/moss.mp3", "/out/moss.mp3");
    expect(command.args).toEqual([
      "exec",
      "wrangler",
      "r2",
      "object",
      "put",
      "sylo-desktop-staging/voices/moss.mp3",
      "--file",
      "/out/moss.mp3",
      "--content-type",
      "audio/mpeg",
      "--remote",
    ]);
    expect(command.cwd).toBe("/repo/apps/link");
    expect(command.env).toEqual({ PATH: "/usr/bin", CLOUDFLARE_API_TOKEN: "cf-token", CLOUDFLARE_ACCOUNT_ID: "acct", WRANGLER_SEND_METRICS: "false" });
  });
});
