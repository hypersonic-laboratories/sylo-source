// biome-ignore-all lint: a stand-in server copied from hf-stack, not product code
// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all assist: a stand-in server copied from hf-stack, not product code
// preload for the API: no Google. The sign-in mail code goes to a file as in the owner-check recipe; the FCM token exchange is answered locally and
// each FCM message the API's own sender posts is written, byte for byte, to a file the injector reads.
import fs from "node:fs";
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.includes("api.cloudflare.com") && u.includes("/email/sending/send")) {
    try { fs.appendFileSync(process.env.MAIL_OUT, String(init?.body) + "\n"); } catch {}
    return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: { delivered: [], permanent_bounces: [], queued: [] } }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (u.startsWith("https://oauth2.googleapis.com/token")) {
    return new Response(JSON.stringify({ access_token: "local-fcm-token", expires_in: 3600, token_type: "Bearer" }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (u.startsWith("https://fcm.googleapis.com/")) {
    try { fs.appendFileSync(process.env.FCM_OUT, String(init?.body) + "\n"); } catch {}
    return new Response(JSON.stringify({ name: "projects/local/messages/0:1" }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return real(url, init);
};
