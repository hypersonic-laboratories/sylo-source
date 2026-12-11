// A stand-in for the edge in the runtime's end-to-end tests: one object that takes the home's tunnel and the test's own connection and passes
// every message between them as it came, text or binary, so the test plays the relay itself. It tells the test when a tunnel opens or closes,
// and closes the tunnel when the test asks. A test fixture: never built into a home.
import { DurableObject } from "cloudflare:workers";

export class Relay extends DurableObject {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const home = path.startsWith("/home/");
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [home ? "home" : "test"]);
    if (home) {
      this.#tell({ pipe: "home_open", path, protocol: request.headers.get("Sec-WebSocket-Protocol") });
    }
    const headers = home ? { "Sec-WebSocket-Protocol": "sylo.home" } : {};
    return new Response(null, { status: 101, webSocket: pair[0], headers });
  }

  webSocketMessage(socket, message) {
    if (this.ctx.getTags(socket).includes("home")) {
      for (const test of this.ctx.getWebSockets("test")) {
        test.send(message);
      }
      return;
    }
    if (typeof message === "string" && message.startsWith('{"pipe":')) {
      const asked = JSON.parse(message);
      if (asked.pipe === "close") {
        for (const home of this.ctx.getWebSockets("home")) {
          home.close(asked.code ?? 1001, "test");
        }
      }
      return;
    }
    for (const home of this.ctx.getWebSockets("home")) {
      home.send(message);
    }
  }

  webSocketClose(socket, code) {
    if (this.ctx.getTags(socket).includes("home")) {
      this.#tell({ pipe: "home_closed", code });
    }
    try {
      socket.close(code === 1005 ? 1000 : code, "closed");
    } catch {
      // Closed already.
    }
  }

  #tell(note) {
    for (const test of this.ctx.getWebSockets("test")) {
      test.send(JSON.stringify(note));
    }
  }
}

// biome-ignore lint/style/noDefaultExport: the runtime takes a module Worker's handlers from its default export.
export default {
  fetch(request, env) {
    return env.RELAY.get(env.RELAY.idFromName("relay")).fetch(request);
  },
};
