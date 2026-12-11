// The picture maker in workerd: built from env, posting through a fetch that is mocked (a recorded answer in the shape OpenRouter gives), with the
// zero-retention routing on every request, the cost booked, and no word of the prompt or byte of a picture in an error.
import { env } from "cloudflare:workers";
import { describe, expect, test, vi } from "vitest";
import {
  assertPrivatePicture,
  CHANGE_PICTURE_MODEL,
  DRAW_PICTURE_MODEL,
  ESTIMATE_PICTURE_USD,
  estimateUsd,
  PICTURE_SHAPES,
  type PictureAi,
  type PictureEnv,
  PictureError,
  type PictureFetch,
  type PictureRequest,
  pictureBody,
  pictureCost,
  pictureMakerFromEnv,
  pictureOf,
  WORKERS_ATTEMPTS,
  WORKERS_PICTURE_MODEL,
  WORKERS_SOURCE_SIDE,
  workersPictureUsd,
} from "./picture-make.ts";
import { PrivacyOptionsError } from "./request.ts";
import type { SpendGuard } from "./spend.ts";

const KEY = "sk-or-test-key";
const WITH_KEY: PictureEnv = { MODEL_BASE_URL: env.MODEL_BASE_URL, OPENROUTER_API_KEY: KEY };
const PROMPT = "a hedgehog reading a newspaper, zanzibar";
const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 250, 251]);

function dataUrl(bytes: Uint8Array): string {
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
}

/** The shape of OpenRouter's answer to a drawing model: the picture a data URL in `message.images`, the cost in `usage`. */
const answer = (cost?: number) => ({
  choices: [{ message: { role: "assistant", content: "Here you go.", images: [{ type: "image_url", image_url: { url: dataUrl(BYTES) } }] } }],
  usage: { prompt_tokens: 12, completion_tokens: 1380, ...(cost === undefined ? {} : { cost }) },
});

interface Sent {
  readonly url: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
}

function provider(reply: () => Response | Promise<Response>): {
  readonly send: PictureFetch;
  readonly sent: Sent[];
  readonly redirects: (string | undefined)[];
} {
  const sent: Sent[] = [];
  const redirects: (string | undefined)[] = [];
  const send: PictureFetch = async (url, init) => {
    redirects.push(init.redirect);
    sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return await reply();
  };
  return { send, sent, redirects };
}

function ledger(allows = true): SpendGuard & { readonly booked: [number, number | undefined][] } {
  const booked: [number, number | undefined][] = [];
  return { allows: () => allows, record: (usd, calls) => void booked.push([usd, calls]), booked };
}

async function failure(call: Promise<unknown>): Promise<unknown> {
  return await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

describe("the request", () => {
  test("asks for a picture under the zero-retention routing, with no user or session id", async () => {
    const world = provider(() => Response.json(answer(0.0336)));
    const maker = pictureMakerFromEnv(WITH_KEY, world.send, undefined, ledger());
    await maker?.make({ prompt: PROMPT });
    expect(world.sent).toHaveLength(1);
    const [sent] = world.sent;
    expect(sent?.url).toBe(`${env.MODEL_BASE_URL.replace(/\/+$/, "")}/chat/completions`);
    expect(sent?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent?.body).toMatchObject({
      model: DRAW_PICTURE_MODEL,
      modalities: ["image"],
      provider: { zdr: true, data_collection: "deny" },
      stream: false,
      messages: [{ role: "user", content: [{ type: "text", text: PROMPT }] }],
    });
    for (const field of ["user", "session_id", "metadata"]) {
      expect(sent?.body).not.toHaveProperty(field);
    }
  });

  test("sends words alone to the drawing model and pictures given to the model that changes them, both under the zero-retention routing", async () => {
    const world = provider(() => Response.json(answer(0.137)));
    const maker = pictureMakerFromEnv(WITH_KEY, world.send, undefined, ledger());
    await maker?.make({ prompt: PROMPT });
    await maker?.make({ prompt: "make it night", sources: [{ bytes: BYTES, mimeType: "image/webp" }] });
    await maker?.make({
      prompt: "image 1 in the room of image 2",
      sources: [
        { bytes: BYTES, mimeType: "image/webp" },
        { bytes: BYTES, mimeType: "image/webp" },
      ],
    });
    expect(world.sent.map((one) => one.body.model)).toEqual([DRAW_PICTURE_MODEL, CHANGE_PICTURE_MODEL, CHANGE_PICTURE_MODEL]);
    expect(world.sent.map((one) => one.body.modalities)).toEqual([["image"], ["image", "text"], ["image", "text"]]);
    for (const one of world.sent) {
      expect(one.body.provider).toMatchObject({ zdr: true, data_collection: "deny" });
    }
  });

  test("never follows a redirect, and answers unavailable, nothing booked, to a 3xx", async () => {
    const guard = ledger();
    const world = provider(() => new Response(null, { status: 307, headers: { location: "https://elsewhere.example/" } }));
    const reason = (await failure(Promise.resolve(pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT })))) as PictureError;
    expect(reason.code).toBe("unavailable");
    expect(guard.booked).toEqual([]);
    expect(world.sent).toHaveLength(1);
    expect(world.redirects).toEqual(["manual"]);
  });

  test("refuses, before anything is sent, a body the builder made without the zero-retention routing", async () => {
    const world = provider(() => Response.json(answer(0.03)));
    const retaining = ((model: string, request: PictureRequest) => ({
      ...pictureBody(model, request),
      provider: { zdr: false, data_collection: "allow" },
    })) as unknown as typeof pictureBody;
    const maker = pictureMakerFromEnv(WITH_KEY, world.send, undefined, ledger(), retaining);
    expect(await failure(Promise.resolve(maker?.make({ prompt: PROMPT })))).toBeInstanceOf(PrivacyOptionsError);
    expect(world.sent).toEqual([]);
  });

  test("says plainly that a pinned picture-only model cannot change or follow pictures, sending and booking nothing", async () => {
    const guard = ledger();
    const world = provider(() => Response.json(answer(0.03)));
    const maker = pictureMakerFromEnv({ ...WITH_KEY, IMAGE_MODEL_ID: DRAW_PICTURE_MODEL }, world.send, undefined, guard);
    const reason = (await failure(
      Promise.resolve(maker?.make({ prompt: "make it night", sources: [{ bytes: BYTES, mimeType: "image/webp" }] })),
    )) as PictureError;
    expect(reason.code).toBe("unsupported");
    expect(reason.message).not.toMatch(/mai|microsoft/iu);
    expect(world.sent).toEqual([]);
    expect(guard.booked).toEqual([]);
    await maker?.make({ prompt: PROMPT });
    expect(world.sent).toHaveLength(1);
  });

  test("sends every request to the one model the deployment pins, for words and for pictures", async () => {
    const world = provider(() => Response.json(answer(0.03)));
    const maker = pictureMakerFromEnv({ ...WITH_KEY, IMAGE_MODEL_ID: "google/gemini-3.1-flash-image" }, world.send, undefined, ledger());
    await maker?.make({ prompt: PROMPT });
    await maker?.make({ prompt: "make it night", sources: [{ bytes: BYTES, mimeType: "image/webp" }] });
    expect(world.sent.map((one) => one.body.model)).toEqual(["google/gemini-3.1-flash-image", "google/gemini-3.1-flash-image"]);
    expect(world.sent.map((one) => one.body.modalities)).toEqual([
      ["image", "text"],
      ["image", "text"],
    ]);
  });

  test("the picture-only model is asked for a picture alone and every other for a picture and text", () => {
    expect(pictureBody(DRAW_PICTURE_MODEL, { prompt: PROMPT }).modalities).toEqual(["image"]);
    expect(pictureBody(CHANGE_PICTURE_MODEL, { prompt: PROMPT }).modalities).toEqual(["image", "text"]);
  });

  test("uses the model the deployment names, and the shape as an aspect ratio", () => {
    const body = pictureBody("vendor/other-model", { prompt: PROMPT, shape: "wide" });
    expect(body.model).toBe("vendor/other-model");
    expect(body.image_config).toEqual({ aspect_ratio: PICTURE_SHAPES.wide });
    expect(pictureBody("m/x", { prompt: PROMPT })).not.toHaveProperty("image_config");
  });

  test("sends the picture to change as an image part", () => {
    const body = pictureBody("m/x", { prompt: "make it night", sources: [{ bytes: BYTES, mimeType: "image/webp" }] });
    const parts = body.messages[0].content;
    expect(parts).toHaveLength(2);
    expect(parts[1]).toEqual({ type: "image_url", image_url: { url: `data:image/webp;base64,${btoa(String.fromCharCode(...BYTES))}` } });
  });

  test("is refused before it leaves when the routing allows retention or the body names a person", () => {
    const body = pictureBody("m/x", { prompt: PROMPT });
    expect(() => assertPrivatePicture(body)).not.toThrow();
    expect(() => assertPrivatePicture({ ...body, provider: { zdr: false, data_collection: "deny" } } as never)).toThrow(PrivacyOptionsError);
    expect(() => assertPrivatePicture({ ...body, provider: { zdr: true, data_collection: "allow" } } as never)).toThrow(PrivacyOptionsError);
    expect(() => assertPrivatePicture({ ...body, user: "someone" } as never)).toThrow(PrivacyOptionsError);
  });

  test("has no maker while the key is missing", () => {
    expect(pictureMakerFromEnv({ MODEL_BASE_URL: env.MODEL_BASE_URL })).toBeUndefined();
    expect(pictureMakerFromEnv({ ...WITH_KEY, IMAGE_MODEL_ID: "not a model id!" })).toBeUndefined();
  });
});

describe("the answer", () => {
  test("gives the picture's bytes and books the cost the provider reported, once, as a call", async () => {
    const guard = ledger();
    const meter: number[] = [];
    const world = provider(() => Response.json(answer(0.0336)));
    const made = await pictureMakerFromEnv(WITH_KEY, world.send, { add: (usd) => void meter.push(usd) }, guard)?.make({ prompt: PROMPT });
    expect(Array.from(made?.bytes ?? [])).toEqual(Array.from(BYTES));
    expect(made?.costUsd).toBe(0.0336);
    expect(guard.booked).toEqual([[0.0336, 1]]);
    expect(meter).toEqual([0.0336]);
  });

  test("books the estimate when the provider reports no cost", async () => {
    const guard = ledger();
    const world = provider(() => Response.json(answer()));
    await pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT });
    expect(guard.booked).toEqual([[estimateUsd(DRAW_PICTURE_MODEL), 1]]);
    // The estimate is the model's own price rounded up, and the dearest for a model it does not know.
    expect(estimateUsd(DRAW_PICTURE_MODEL)).toBeGreaterThan(0.039);
    expect(estimateUsd(CHANGE_PICTURE_MODEL)).toBeGreaterThan(0.1374);
    expect(estimateUsd("vendor/unknown")).toBe(ESTIMATE_PICTURE_USD);
    expect(pictureCost({ usage: { cost: -1 } })).toBe(ESTIMATE_PICTURE_USD);
    expect(pictureCost({ usage: { cost: Number.NaN } })).toBe(ESTIMATE_PICTURE_USD);
  });

  test("reads only a data URL of a picture, never an address to fetch", () => {
    expect(pictureOf(answer())).toBeDefined();
    const remote = { choices: [{ message: { images: [{ image_url: { url: "https://example.com/a.png" } }] } }] };
    expect(pictureOf(remote)).toBeUndefined();
    const svg = { choices: [{ message: { images: [{ image_url: { url: "data:image/svg+xml;base64,AAAA" } }] } }] };
    expect(pictureOf(svg)).toBeUndefined();
    expect(pictureOf({ choices: [] })).toBeUndefined();
    expect(pictureOf(null)).toBeUndefined();
  });

  test("an answer with no picture is booked, since the service billed it, and fails as none", async () => {
    const guard = ledger();
    const world = provider(() => Response.json({ choices: [{ message: { content: "I can't draw that." } }], usage: { cost: 0.001 } }));
    const error = await failure(pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT }) as Promise<unknown>);
    expect(error).toBeInstanceOf(PictureError);
    expect((error as PictureError).code).toBe("none");
    expect(guard.booked).toEqual([[0.001, 1]]);
  });
});

describe("refusals and failures", () => {
  test("sends nothing once the account's day is used up", async () => {
    const world = provider(() => Response.json(answer()));
    const error = await failure(pictureMakerFromEnv(WITH_KEY, world.send, undefined, ledger(false))?.make({ prompt: PROMPT }) as Promise<unknown>);
    expect((error as PictureError).code).toBe("day_limit");
    expect(world.sent).toEqual([]);
  });

  test.each([
    [400, "refused"],
    [403, "refused"],
    [402, "busy"],
    [429, "busy"],
    [500, "unavailable"],
    [503, "unavailable"],
  ] as const)("a status %i is %s, and books nothing", async (status, code) => {
    const guard = ledger();
    const world = provider(() => new Response("provider words about the prompt", { status }));
    const error = await failure(pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT }) as Promise<unknown>);
    expect((error as PictureError).code).toBe(code);
    expect(guard.booked).toEqual([]);
  });

  test("an answer that never arrives whole is booked at the estimate", async () => {
    const guard = ledger();
    const world = provider(() => new Response("{not json", { status: 200 }));
    const error = await failure(pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT }) as Promise<unknown>);
    expect((error as PictureError).code).toBe("lost");
    expect(guard.booked).toEqual([[estimateUsd(DRAW_PICTURE_MODEL), 1]]);
  });

  test("a request the caller stops after it left is booked at the estimate once, and the stop is theirs", async () => {
    const guard = ledger();
    const meter: number[] = [];
    const stop = new AbortController();
    const world = provider(() => {
      stop.abort(new DOMException("stopped", "AbortError"));
      return new Promise<Response>(() => undefined);
    });
    const error = await failure(
      pictureMakerFromEnv(WITH_KEY, world.send, { add: (usd) => void meter.push(usd) }, guard)?.make({ prompt: PROMPT }, stop.signal) as Promise<unknown>,
    );
    expect(world.sent).toHaveLength(1);
    expect(error).toBeInstanceOf(PictureError);
    expect((error as PictureError).code).toBe("lost");
    expect((error as PictureError).cause).toBe(stop.signal.reason);
    expect(guard.booked).toEqual([[estimateUsd(DRAW_PICTURE_MODEL), 1]]);
    expect(meter).toEqual([estimateUsd(DRAW_PICTURE_MODEL)]);
  });

  test("a request that times out after it left is booked at the estimate once", async () => {
    const guard = ledger();
    const timeout = new AbortController();
    const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    try {
      const world = provider(() => {
        timeout.abort(new DOMException("timed out", "TimeoutError"));
        return new Promise<Response>(() => undefined);
      });
      const error = await failure(pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT }) as Promise<unknown>);
      expect(world.sent).toHaveLength(1);
      expect((error as PictureError).code).toBe("lost");
      expect(guard.booked).toEqual([[estimateUsd(DRAW_PICTURE_MODEL), 1]]);
    } finally {
      spy.mockRestore();
    }
  });

  test("a connection that fails after the request went out is booked at the estimate once", async () => {
    const guard = ledger();
    const world = provider(() => Promise.reject(new TypeError("connection reset")));
    const error = await failure(pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT }) as Promise<unknown>);
    expect((error as PictureError).code).toBe("lost");
    expect(guard.booked).toEqual([[estimateUsd(DRAW_PICTURE_MODEL), 1]]);
  });

  test("a caller that had already stopped sends nothing and books nothing, and the stop is theirs", async () => {
    const guard = ledger();
    const stop = new AbortController();
    stop.abort(new DOMException("stopped", "AbortError"));
    const world = provider(() => Response.json(answer()));
    const error = await failure(pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT }, stop.signal) as Promise<unknown>);
    expect(error).toBe(stop.signal.reason);
    expect(world.sent).toEqual([]);
    expect(guard.booked).toEqual([]);
  });

  test("an answer larger than any picture can be is cut off unread past the limit, and booked at the estimate", async () => {
    const guard = ledger();
    const chunk = new Uint8Array(1_048_576).fill(0x20);
    let sent = 0;
    const world = provider(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              sent += 1;
              controller.enqueue(chunk);
              if (sent >= 40) {
                controller.close();
              }
            },
          }),
          { status: 200 },
        ),
    );
    const error = await failure(pictureMakerFromEnv(WITH_KEY, world.send, undefined, guard)?.make({ prompt: PROMPT }) as Promise<unknown>);
    expect((error as PictureError).code).toBe("none");
    expect(sent).toBeLessThan(20);
    expect(guard.booked).toEqual([[estimateUsd(DRAW_PICTURE_MODEL), 1]]);
  });

  test("no error carries the key, a word of the prompt or a byte of the picture", async () => {
    const world = provider(() => {
      throw new Error(`network: ${KEY} ${PROMPT}`);
    });
    const error = await failure(
      pictureMakerFromEnv(WITH_KEY, world.send, undefined, ledger())?.make({
        prompt: PROMPT,
        sources: [{ bytes: BYTES, mimeType: "image/webp" }],
      }) as Promise<unknown>,
    );
    expect(error).toBeInstanceOf(PictureError);
    expect(String((error as Error).message)).not.toContain(KEY);
    expect(String((error as Error).message)).not.toContain("zanzibar");
  });
});

describe("the open-weight model on Workers AI", () => {
  const Base64 = btoa(String.fromCharCode(...BYTES));

  interface Run {
    readonly model: string;
    readonly form: FormData;
    readonly args: number;
  }

  function workers(reply: (run: Run) => unknown | Promise<unknown>): { readonly ai: PictureAi; readonly runs: Run[] } {
    const runs: Run[] = [];
    const ai: PictureAi = {
      run: async (model, ...rest) => {
        const [inputs] = rest;
        const form = await new Response(inputs.multipart.body, { headers: { "content-type": inputs.multipart.contentType } }).formData();
        const run = { model, form, args: rest.length + 1 };
        runs.push(run);
        return await reply(run);
      },
    };
    return { ai, runs };
  }

  const drawn = () => ({ image: Base64 });

  test("draws with the Workers AI binding when the deployment pins its model, with no OpenRouter call", async () => {
    const { ai, runs } = workers(drawn);
    const maker = pictureMakerFromEnv({ ...WITH_KEY, AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, () => Promise.reject(new Error("OpenRouter was called")));
    const made = await maker?.make({ prompt: PROMPT, shape: "wide" });
    expect(made?.bytes).toEqual(BYTES);
    expect(made?.costUsd).toBe(workersPictureUsd(0));
    expect(runs).toHaveLength(1);
    expect(runs[0]?.model).toBe(WORKERS_PICTURE_MODEL);
    expect(runs[0]?.args).toBe(2);
    expect(runs[0]?.form.get("prompt")).toBe(PROMPT);
    expect(runs[0]?.form.get("width")).toBe("1344");
    expect(runs[0]?.form.get("height")).toBe("768");
    expect([...(runs[0]?.form.keys() ?? [])].sort()).toEqual(["height", "prompt", "seed", "width"]);
  });

  test("works with no OpenRouter key at all, and says what it takes of pictures given", () => {
    const maker = pictureMakerFromEnv({ AI: workers(drawn).ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL });
    expect(maker?.sourcesMax).toBe(4);
    expect(maker?.sourceSide).toBe(WORKERS_SOURCE_SIDE);
  });

  test("sends each picture given as input_image_<n>, in order", async () => {
    const { ai, runs } = workers(drawn);
    const maker = pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL });
    const second = new Uint8Array([9, 8, 7]);
    await maker?.make({
      prompt: "image 1 in the room of image 2",
      sources: [
        { bytes: BYTES, mimeType: "image/webp" },
        { bytes: second, mimeType: "image/webp" },
      ],
    });
    const form = runs[0]?.form as FormData;
    expect(new Uint8Array(await (form.get("input_image_0") as File).arrayBuffer())).toEqual(BYTES);
    expect(new Uint8Array(await (form.get("input_image_1") as File).arrayBuffer())).toEqual(second);
    expect(form.get("input_image_2")).toBeNull();
  });

  test("books the price once the picture is drawn, on the run's meter and the account's guard", async () => {
    const guard = ledger();
    const meter = {
      total: 0,
      add(usd: number) {
        this.total += usd;
      },
    };
    await pictureMakerFromEnv({ AI: workers(drawn).ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, meter, guard)?.make({ prompt: PROMPT });
    expect(guard.booked).toEqual([[workersPictureUsd(0), 1]]);
    expect(meter.total).toBe(workersPictureUsd(0));
  });

  test("is OpenRouter by default even where the binding is bound, and Workers AI only where the deployment pins its model", async () => {
    const { ai, runs } = workers(drawn);
    const { send, sent } = provider(() => Response.json(answer(0.03)));
    await pictureMakerFromEnv({ ...WITH_KEY, AI: ai }, send)?.make({ prompt: PROMPT });
    await pictureMakerFromEnv({ ...WITH_KEY, AI: ai, IMAGE_MODEL_ID: CHANGE_PICTURE_MODEL }, send)?.make({ prompt: PROMPT });
    await pictureMakerFromEnv(WITH_KEY, send)?.make({ prompt: PROMPT });
    expect(runs).toEqual([]);
    expect(sent).toHaveLength(3);
    expect(pictureMakerFromEnv({})).toBeUndefined();
    // Pinned to Workers AI with no binding, or to another Workers AI model: no maker, rather than a Workers AI id sent to OpenRouter.
    expect(pictureMakerFromEnv({ ...WITH_KEY, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL })).toBeUndefined();
  });

  test("refuses a day of paid work that is used up before anything leaves", async () => {
    const { ai, runs } = workers(drawn);
    const reason = await failure(
      Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, ledger(false))?.make({ prompt: PROMPT })),
    );
    expect(reason).toBeInstanceOf(PictureError);
    expect((reason as PictureError).code).toBe("day_limit");
    expect(runs).toEqual([]);
  });

  test("refuses more pictures than the model takes", async () => {
    const { ai, runs } = workers(drawn);
    const sources = Array.from({ length: 5 }, () => ({ bytes: BYTES, mimeType: "image/webp" as const }));
    const reason = await failure(Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL })?.make({ prompt: PROMPT, sources })));
    expect((reason as PictureError).code).toBe("refused");
    expect(runs).toEqual([]);
  });

  test("says busy or unavailable for what Workers AI throws, books nothing, and carries no word of the prompt", async () => {
    for (const [message, code] of [
      ["3040: Capacity temporarily exceeded", "busy"],
      ["5006: internal error", "unavailable"],
    ] as const) {
      const guard = ledger();
      const { ai, runs } = workers(() => Promise.reject(new Error(`${message} ${PROMPT}`)));
      const reason = (await failure(
        Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT })),
      )) as PictureError;
      expect(reason.code).toBe(code);
      expect(reason.message).not.toContain("zanzibar");
      expect(guard.booked).toEqual([]);
      expect(runs).toHaveLength(1);
    }
  });

  test("tries again, with a seed of its own, after an internal error that drew nothing, and books only the picture that came", async () => {
    const guard = ledger();
    let calls = 0;
    const { ai, runs } = workers(() => {
      calls += 1;
      return calls < 3 ? Promise.reject(new Error("3043: Internal server error")) : drawn();
    });
    const made = await pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT });
    expect(made?.bytes).toEqual(BYTES);
    expect(runs).toHaveLength(3);
    expect(new Set(runs.map((run) => run.form.get("seed"))).size).toBe(3);
    expect(guard.booked).toEqual([[workersPictureUsd(0), 1]]);
  });

  test("gives up after three internal errors with nothing booked", async () => {
    const guard = ledger();
    const { ai, runs } = workers(() => Promise.reject(new Error("3043: Internal server error")));
    const reason = (await failure(
      Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT })),
    )) as PictureError;
    expect(reason.code).toBe("unavailable");
    expect(runs).toHaveLength(WORKERS_ATTEMPTS);
    expect(guard.booked).toEqual([]);
  });

  test("tries a flagged picture again with another seed, books each that was drawn, and says refused when all are held back", async () => {
    const guard = ledger();
    const { ai, runs } = workers(() => Promise.reject(new Error(`3030: Your output has been flagged ${PROMPT}`)));
    const reason = (await failure(
      Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT })),
    )) as PictureError;
    expect(reason.code).toBe("refused");
    expect(reason.message).not.toContain("zanzibar");
    expect(runs).toHaveLength(WORKERS_ATTEMPTS);
    expect(guard.booked).toHaveLength(WORKERS_ATTEMPTS);
    expect(reason.booked).toBe(true);
  });

  test("books a price that grows with the pictures given, to the most it can cost", async () => {
    const guard = ledger();
    const sources = [1, 2, 3, 4].map(() => ({ bytes: BYTES, mimeType: "image/webp" as const }));
    const made = await pictureMakerFromEnv({ AI: workers(drawn).ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({
      prompt: PROMPT,
      sources,
      shape: "wide",
    });
    expect(made?.costUsd).toBe(workersPictureUsd(4));
    expect(workersPictureUsd(0)).toBeLessThan(0.02);
    // 1344 by 768 drawn and four pictures given, each counted as a whole megapixel: $0.015 + $0.00006 + 4 * $0.002 = $0.02306
    expect(workersPictureUsd(4)).toBeGreaterThan(0.0231);
    expect(guard.booked).toEqual([[workersPictureUsd(4), 1]]);
  });

  test("draws with no model of Workers AI but the one it is priced for", () => {
    expect(pictureMakerFromEnv({ AI: workers(drawn).ai, IMAGE_MODEL_ID: "@cf/black-forest-labs/flux-2-dev" })).toBeUndefined();
  });

  test("books an error with no code from the service, as a dropped connection, and says the request was lost", async () => {
    const guard = ledger();
    const { ai, runs } = workers(() => Promise.reject(new Error("Network connection lost")));
    const reason = (await failure(
      Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT })),
    )) as PictureError;
    expect(reason.code).toBe("lost");
    expect(reason.booked).toBe(true);
    expect(runs).toHaveLength(1);
    expect(guard.booked).toEqual([[workersPictureUsd(0), 1]]);
  });

  test("does not try a held-back picture again after a stop", async () => {
    const stop = new AbortController();
    const guard = ledger();
    const { ai, runs } = workers(() => {
      stop.abort(new Error("stopped"));
      return Promise.reject(new Error("3030: Your output has been flagged"));
    });
    const reason = (await failure(
      Promise.resolve(
        pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT }, stop.signal),
      ),
    )) as PictureError;
    expect(reason.booked).toBe(true);
    expect(runs).toHaveLength(1);
  });

  test("says refused at once, with nothing tried again or booked, for a refusal of what was asked rather than of what was drawn", async () => {
    const guard = ledger();
    const { ai, runs } = workers(() => Promise.reject(new Error("3030: Your input has been flagged for safety")));
    const reason = (await failure(
      Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT })),
    )) as PictureError;
    expect(reason.code).toBe("refused");
    expect(reason.booked).toBe(false);
    expect(guard.booked).toEqual([]);
    expect(runs).toHaveLength(1);
  });

  test("keeps the place in the day when a picture held back is followed by a try that ends busy or unavailable", async () => {
    for (const [after, code, tries] of [
      ["3043: Internal server error", "unavailable", WORKERS_ATTEMPTS],
      ["3040: Capacity temporarily exceeded", "busy", 2],
    ] as const) {
      const guard = ledger();
      let calls = 0;
      const { ai, runs } = workers(() => {
        calls += 1;
        return Promise.reject(new Error(calls === 1 ? "3030: Your output has been flagged" : after));
      });
      const reason = (await failure(
        Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT })),
      )) as PictureError;
      expect(reason.code).toBe(code);
      expect(reason.booked).toBe(true);
      expect(guard.booked).toEqual([[workersPictureUsd(0), 1]]);
      expect(runs).toHaveLength(tries);
    }
  });

  test("asks the day again before each try, and stops a try that would pass the ceiling, keeping the place of a held-back picture", async () => {
    let asked = 0;
    const booked: [number, number | undefined][] = [];
    const guard: SpendGuard = { allows: () => ++asked < 2, record: (usd, calls) => void booked.push([usd, calls]) };
    const { ai, runs } = workers(() => Promise.reject(new Error("3030: Your output has been flagged")));
    const reason = (await failure(
      Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT })),
    )) as PictureError;
    expect(reason.code).toBe("day_limit");
    expect(reason.booked).toBe(true);
    expect(runs).toHaveLength(1);
    expect(booked).toEqual([[workersPictureUsd(0), 1]]);
  });

  test("does not take an error text that only holds a number as a refusal by the service", async () => {
    const guard = ledger();
    const { ai } = workers(() => Promise.reject(new Error("fetch failed to port 4000 after 3500 ms")));
    const reason = (await failure(
      Promise.resolve(pictureMakerFromEnv({ AI: ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT })),
    )) as PictureError;
    expect(reason.code).toBe("lost");
    expect(reason.booked).toBe(true);
  });

  test("books a picture that drew but whose answer holds none, as one that was made", async () => {
    const guard = ledger();
    const reason = (await failure(
      Promise.resolve(
        pictureMakerFromEnv({ AI: workers(() => ({})).ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL }, undefined, undefined, guard)?.make({ prompt: PROMPT }),
      ),
    )) as PictureError;
    expect(reason.code).toBe("none");
    expect(guard.booked).toEqual([[workersPictureUsd(0), 1]]);
  });

  test("books a request stopped after it left, since the service may have drawn it", async () => {
    const guard = ledger();
    const stop = new AbortController();
    const maker = pictureMakerFromEnv(
      { AI: workers(() => new Promise(() => stop.abort(new Error("stopped")))).ai, IMAGE_MODEL_ID: WORKERS_PICTURE_MODEL },
      undefined,
      undefined,
      guard,
    );
    const reason = (await failure(Promise.resolve(maker?.make({ prompt: PROMPT }, stop.signal)))) as PictureError;
    expect(reason.code).toBe("lost");
    expect(guard.booked).toEqual([[workersPictureUsd(0), 1]]);
  });
});
