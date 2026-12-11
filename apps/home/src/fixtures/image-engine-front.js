// A front door to the real engine for a test in Node, on a home's own configuration: the edge's adapter over the loader, with what the sandbox answers.
import { DurableObject } from "cloudflare:workers";
import { sandboxedImages } from "../../../edge/src/services/image-sandbox.ts";

export class Sylo extends DurableObject {}

// biome-ignore lint/style/noDefaultExport: the runtime takes a Worker's entry from its default export.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ping") {
      return new Response("pong");
    }
    const engine = sandboxedImages(env.LOADER, env.HOME_IMAGE_SANDBOX, env.HOME_IMAGE_WASM);
    const bytes = new Uint8Array(await request.arrayBuffer());
    try {
      if (url.pathname === "/info") {
        return Response.json(await engine.info(bytes));
      }
      if (url.pathname === "/thumbnail") {
        return new Response(await engine.thumbnail(bytes));
      }
      const height = url.searchParams.get("height");
      const box = {
        width: Number(url.searchParams.get("width")),
        quality: Number(url.searchParams.get("quality")),
        ...(height === null ? {} : { height: Number(height) }),
      };
      return new Response(await engine.transform(bytes, box));
    } catch {
      return new Response("refused", { status: 422 });
    }
  },
};
