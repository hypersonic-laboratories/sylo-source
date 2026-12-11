// The Worker the tunnel proofs run under the home's own configuration in place of your Sylo's bundle: a `Sylo` class that opens an outbound
// WebSocket to the edge service, as the runtime's tunnel does, and carries one inner connection as a WebSocket pair it accepted itself with
// tags, as a channel's is carried. A test fixture: never built into a home.
import { DurableObject } from "cloudflare:workers";

export class Sylo extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.instance = crypto.randomUUID();
    this.tunnel = undefined;
    this.inner = undefined;
  }

  async fetch(request) {
    if (new URL(request.url).pathname !== "/open") {
      return new Response("no such route", { status: 404 });
    }
    const headers = new Headers([
      ["Upgrade", "websocket"],
      ["Sec-WebSocket-Protocol", "sylo.home"],
    ]);
    const response = await this.env.HOME_EDGE.fetch("http://edge/home/proof", { headers });
    const tunnel = response.webSocket;
    if (tunnel === null) {
      return Response.json({ opened: false, status: response.status });
    }
    tunnel.accept();
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], ["client", "channel-1"]);
    pair[1].serializeAttachment({ openedBy: this.instance });
    pair[0].accept();
    pair[0].addEventListener("message", (event) => tunnel.send(`inner:${event.data}`));
    tunnel.addEventListener("message", (event) => {
      if (event.data === "who") {
        tunnel.send(`instance:${this.instance}`);
      } else {
        pair[0].send(String(event.data));
      }
    });
    this.tunnel = tunnel;
    this.inner = pair[0];
    return Response.json({ opened: true, instance: this.instance, protocol: response.headers.get("Sec-WebSocket-Protocol") });
  }

  webSocketMessage(socket, message) {
    const tags = this.ctx.getTags(socket);
    socket.send(
      JSON.stringify({ instance: this.instance, tags, attachment: socket.deserializeAttachment(), message, clients: this.ctx.getWebSockets("client").length }),
    );
  }
}

// biome-ignore lint/style/noDefaultExport: the runtime takes a module Worker's handlers from its default export.
export default {
  fetch(request, env) {
    return env.SYLO.get(env.SYLO.idFromName("proof.main")).fetch(request);
  },
};
