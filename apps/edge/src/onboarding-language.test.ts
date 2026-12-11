// biome-ignore-all lint/security/noSecrets: blocks and copy written out, which only look random.
// The guided start's opening in the language the person's app told (lab mode, end to end in workerd): Korean and Spanish say the same beats in their own words with the names
// as variables, English and a language with no words say them as ever, and the default mode keeps no language, so it says them in English whatever an app tells it.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { SERVER_MINOR } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

/** A new person's device: opened, told its language as the app does just after the welcome, then named your Sylo and asked for the greeting. */
async function opening(name: string, language: string | undefined): Promise<string[]> {
  const device = await connect(name, modes);
  await device.open(0, SERVER_MINOR, "test/1.0", ["reply_language"]);
  if (language !== undefined) {
    device.send({ type: "language_set", tag: language });
  }
  device.send({ type: "profile", name: "Maple", character: "hedgehog", personName: "Ana" });
  await device.until((frame) => frame.type === "profile");
  device.send({ type: "greet", opId: "greet-1" });
  await device.until((frame) => frame.type === "greeting_result" && frame.opId === "greet-1");
  await device.until((frame) => frame.type === "message" && frame.text.includes('Connect("email")'));
  return replies(device);
}

describe("the opening in the person's language", () => {
  it("is said in Spanish for a person whose app is Spanish, region tag and all", async () => {
    const said = await opening("onb-lang-es", "es-MX");
    expect(said).toHaveLength(3);
    expect(said[0]).toBe("Mucho gusto, Ana. Soy Maple y estoy aquí para ocuparme de todo.");
    expect(said[1]).toContain("conectar tu correo");
    expect(said[2]).toContain("nunca envío nada a menos que me lo pidas");
    expect(said[2]).toContain('c = Connect("email")');
  });

  it("is said in Korean for a person whose app is Korean", async () => {
    const said = await opening("onb-lang-ko", "ko-KR");
    expect(said[0]).toBe("만나서 반가워요, Ana님. 저는 Maple, 모든 일을 챙겨 드리려고 여기 있어요.");
    expect(said[1]).toContain("이메일을 연결하는 거예요");
    expect(said[2]).toContain('c = Connect("email")');
  });

  it("is said in English for an English app, a language with no words, and an app that told none", async () => {
    for (const [name, language] of [
      ["onb-lang-en", "en-US"],
      ["onb-lang-fr", "fr"],
      ["onb-lang-none", undefined],
    ] as const) {
      const said = await opening(name, language);
      expect(said[0], name).toBe("Nice to meet you, Ana. I'm Maple, and I'm here to take care of everything.");
      expect(said[1], name).toContain("The easiest way to start is to connect your email.");
    }
  });
});
