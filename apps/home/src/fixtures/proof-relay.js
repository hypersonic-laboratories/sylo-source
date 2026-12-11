// A stand-in for the edge in the tunnel proofs: one object that takes the home's tunnel and the test's own connection, and passes text
// between them. A test fixture: never built into a home.
import { DurableObject } from "cloudflare:workers";

export class Relay extends DurableObject {
  async fetch(request) {
    const home = new URL(request.url).pathname.startsWith("/home");
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [home ? "home" : "test"]);
    const headers = home ? { "Sec-WebSocket-Protocol": "sylo.home" } : {};
    return new Response(null, { status: 101, webSocket: pair[0], headers });
  }

  webSocketMessage(socket, message) {
    const to = this.ctx.getTags(socket).includes("home") ? "test" : "home";
    for (const other of this.ctx.getWebSockets(to)) {
      other.send(message);
    }
  }
}

// biome-ignore lint/style/noDefaultExport: the runtime takes a module Worker's handlers from its default export.
export default {
  fetch(request, env) {
    return env.RELAY.get(env.RELAY.idFromName("relay")).fetch(request);
  },
};
