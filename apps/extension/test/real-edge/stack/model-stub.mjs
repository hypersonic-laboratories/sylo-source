// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all lint: a stand-in server copied from hf-stack, not product code
// biome-ignore-all assist: a stand-in server copied from hf-stack, not product code
// OpenAI-compatible model stub for the Sylo edge: node model-stub.mjs <port> <cert.pem> <key.pem> <log.jsonl>
// The edge only talks https to its model (MODEL_BASE_URL must be https), so this serves TLS with a throwaway self-signed cert.
// POST /v1/chat/completions (streaming or not) answers "Stub reply: <the last user words>"; POST /v1/embeddings answers 1024-dim unit vectors
// (the edge asks for its own `dimensions`); anything else is 404. Every request is logged as one line of metadata (never the Authorization header).
import https from "node:https";
import fs from "node:fs";
const [port, certFile, keyFile, logFile] = [Number(process.argv[2]), process.argv[3], process.argv[4], process.argv[5]];
const STUB_REPLY = process.env.HFS_STUB_REPLY; // optional fixed reply
// Optional scripted model: a run that ships `model-script.mjs` (--extra) gets it here as ./user/model-script.mjs. Its `respond(body)` returns
// undefined (the default reply), { text }, or { toolCalls: [{ name, arguments }] }; with it, every chat request's full body is also appended to
// model-bodies.jsonl next to the log (the shape of each request that carries tools: roles, tool names, clipped text), so a script that stopped matching shows what it was sent.
// `{ miss }` is a request the script should have answered and could not: it is appended to RIG_MODEL_MISSES (the rig fails on the first one: "stub did not match").
let SCRIPTED;
try { SCRIPTED = await import(new URL("./model-script.mjs", import.meta.url).href); } catch (e) { if (e?.code !== "ERR_MODULE_NOT_FOUND") console.error("model-script:", e); }
const MISSES = process.env.RIG_MODEL_MISSES ?? logFile.replace(/[^/]*$/, "model-misses.jsonl");
const BODIES = logFile.replace(/[^/]*$/, "model-bodies.jsonl");
const log = (o) => { try { fs.appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), ...o }) + "\n"); } catch {} };
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p?.text ?? "").join(" ") : "");
// The shape of every chat request that carries tools (never the whole body: it holds the person's data), so a scripted reply that stopped matching shows what it was sent.
const shapeNote = (body) => {
  if (!(body.tools ?? []).length) return;
  const clip = (t) => (t.length <= 400 ? t : `${t.slice(0, 200)} ... ${t.slice(-200)}`).replace(/\s+/g, " ");
  const messages = (body.messages ?? []).map((m) => ({ role: m.role, calls: (m.tool_calls ?? []).map((c) => c?.function?.name), text: clip(textOf(m.content)) }));
  try { fs.appendFileSync(BODIES, JSON.stringify({ t: new Date().toISOString(), tools: body.tools.map((x) => x?.function?.name ?? x?.name), messages }) + "\n"); } catch {}
};
function reply(body) {
  if (STUB_REPLY) return STUB_REPLY;
  const users = (body.messages ?? []).filter((m) => m.role === "user");
  const last = textOf(users.at(-1)?.content).replace(/\s+/g, " ").trim().slice(0, 160);
  return last ? `Stub reply: you said "${last}".` : "Stub reply.";
}
function toolCalls(res, body, calls) {
  const id = "chatcmpl-stub-" + Date.now(); const created = Math.floor(Date.now() / 1000); const model = body.model ?? "stub";
  const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
  const full = calls.map((c, index) => ({ index, id: `call_${Date.now()}_${index}`, type: "function", function: { name: c.name, arguments: typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments) } }));
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: full.map(({ index, ...c }) => c) }, finish_reason: "tool_calls" }], usage }));
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const base = { id, object: "chat.completion.chunk", created, model };
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: null, tool_calls: full }, finish_reason: null }] });
  send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
  send({ ...base, choices: [], usage });
  res.write("data: [DONE]\n\n"); res.end();
}
https.createServer({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) }, (req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch {}
    const path = new URL(req.url, "https://x").pathname;
    log({ method: req.method, path, model: body.model, stream: !!body.stream, messages: body.messages?.length, tools: body.tools?.length });
    if (req.method === "POST" && path.endsWith("/chat/completions") && SCRIPTED) {
      shapeNote(body);
      const out = SCRIPTED.respond(body);
      if (out?.miss) { // the script saw a request it should answer and has no answer for: the rig reads RIG_MODEL_MISSES and fails there, loudly, not after a timeout
        try { fs.appendFileSync(MISSES, JSON.stringify({ t: new Date().toISOString(), miss: out.miss }) + "\n"); } catch {}
        console.error("stub did not match:", out.miss);
        body = { ...body, messages: [{ role: "user", content: "" }], __text: `Stub did not match: ${out.miss}`.slice(0, 300) };
      } else if (out?.toolCalls?.length) { if (out.delayMs) return setTimeout(() => toolCalls(res, body, out.toolCalls), Number(out.delayMs)); return toolCalls(res, body, out.toolCalls); }
      else if (out?.text) body = { ...body, messages: [{ role: "user", content: "" }], __text: out.text, __delay: out.delayMs, __wordMs: out.wordMs };
    }
    if (req.method === "POST" && path.endsWith("/chat/completions")) {
      if (body.__delay && !body.__delayed) return setTimeout(() => respondChat({ ...body, __delayed: true }), Number(body.__delay)); // a scripted `delayMs`: the slow reply a send-while-dots run needs
      return respondChat(body);
    }
    function respondChat(body) {
      const text = body.__text ?? reply(body); const id = "chatcmpl-stub-" + Date.now(); const created = Math.floor(Date.now() / 1000);
      const usage = { prompt_tokens: 10, completion_tokens: Math.max(1, text.split(" ").length), total_tokens: 10 + Math.max(1, text.split(" ").length) };
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ id, object: "chat.completion", created, model: body.model ?? "stub", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage }));
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const base = { id, object: "chat.completion.chunk", created, model: body.model ?? "stub" };
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
      const words = text.split(/(?<= )/);
      let i = 0;
      const tick = () => {
        if (i < words.length) { send({ ...base, choices: [{ index: 0, delta: { content: words[i++] }, finish_reason: null }] }); return setTimeout(tick, body.__wordMs ?? 15); }
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
        send({ ...base, choices: [], usage });
        res.write("data: [DONE]\n\n"); res.end();
      };
      return tick();
    }
    if (req.method === "POST" && path.endsWith("/embeddings")) {
      const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ""];
      const dim = Number(body.dimensions) || 1024;
      const data = inputs.map((s, index) => {
        const v = new Array(dim).fill(0); let h = 2166136261;
        for (const w of String(s).toLowerCase().split(/\W+/).filter(Boolean)) { h = 2166136261; for (const ch of w) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); v[Math.abs(h) % dim] += 1; }
        const n = Math.hypot(...v) || 1;
        return { object: "embedding", index, embedding: v.map((x) => x / n) };
      });
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ object: "list", data, model: body.model ?? "stub", usage: { prompt_tokens: 1, total_tokens: 1 } }));
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "stub: not found", type: "not_found" } }));
  });
}).listen(port, "127.0.0.1", () => console.log("model stub on", port));
