// The Worker the workerd proofs run under the home's own configuration (../config.ts), in place of your Sylo's bundle: a `Sylo` class with only
// what the proofs look at (its storage, its alarm, its hibernatable sockets, its start), and routes that reach the home's bindings and the
// network from inside the runtime. A test fixture: never built into a home.
import { DurableObject } from "cloudflare:workers";

const START_MS = 300;

export class Sylo extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.instance = crypto.randomUUID();
    this.started = false;
    // As your Sylo's own start does: nothing else reaches the object until this has finished.
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS seen (what TEXT NOT NULL)");
      await scheduler.wait(START_MS);
      this.started = true;
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const sql = this.ctx.storage.sql;
    switch (url.pathname) {
      case "/start":
        return Response.json({ started: this.started, instance: this.instance });
      case "/put":
        sql.exec("INSERT INTO seen (what) VALUES (?)", url.searchParams.get("what"));
        return Response.json({ instance: this.instance });
      case "/rows":
        return Response.json(
          sql
            .exec("SELECT what FROM seen ORDER BY rowid")
            .toArray()
            .map((row) => row.what),
        );
      case "/alarm":
        await this.ctx.storage.setAlarm(Date.now() + Number(url.searchParams.get("in")));
        return Response.json({ at: await this.ctx.storage.getAlarm() });
      case "/alarm/at":
        return Response.json({ at: await this.ctx.storage.getAlarm() });
      case "/socket": {
        const pair = new WebSocketPair();
        this.ctx.acceptWebSocket(pair[1]);
        pair[1].serializeAttachment({ openedBy: this.instance });
        return new Response(null, { status: 101, webSocket: pair[0] });
      }
      default:
        return new Response("no such route", { status: 404 });
    }
  }

  alarm() {
    this.ctx.storage.sql.exec("INSERT INTO seen (what) VALUES (?)", `alarm by ${this.instance}`);
  }

  webSocketMessage(socket, message) {
    const sockets = this.ctx.getWebSockets().length;
    socket.send(JSON.stringify({ instance: this.instance, attachment: socket.deserializeAttachment(), sockets, message }));
  }
}

/** What a fetch from inside the runtime came to: the answer's status and text, or the error it threw. */
async function reach(target) {
  try {
    const answer = await fetch(target, { signal: AbortSignal.timeout(10_000) });
    return { reached: true, status: answer.status, body: (await answer.text()).slice(0, 200) };
  } catch (error) {
    return { reached: false, error: String(error) };
  }
}

// biome-ignore lint/style/noDefaultExport: the runtime takes a module Worker's handlers from its default export.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/egress") {
      return Response.json(await reach(url.searchParams.get("to")));
    }
    if (url.pathname === "/keeper") {
      const answer = await env.HOME_KEEPER.fetch("http://keeper/backend/v1/intents", { method: "POST", body: "from the runtime" });
      return Response.json({ status: answer.status, body: await answer.text() });
    }
    if (url.pathname === "/blob") {
      const body = request.method === "PUT" ? await request.arrayBuffer() : undefined;
      // The path as given, written into the binding's URL unchanged, as a bug writing a blob's id into it would.
      const answer = await env.HOME_BLOBS.fetch(`http://blobs/${url.searchParams.get("path")}`, { method: request.method, body });
      return new Response(answer.status === 200 ? await answer.arrayBuffer() : null, { status: answer.status });
    }
    const name = url.searchParams.get("object") ?? "one";
    return env.SYLO.get(env.SYLO.idFromName(name)).fetch(request);
  },
};
