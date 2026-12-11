// Shared by the store listing tools: the listing (one source for both stores), its checks, and small clients for App Store Connect and Google Play.
// No dependencies: Node's crypto and fetch. Credentials are read from files named by the environment and never printed.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const here = path.dirname(fileURLToPath(new URL(import.meta.url)));
export const LISTING = path.join(here, "listing.json");

export function loadListing(file = LISTING) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// The description for one store: the shared text with that store's plan line in place.
export function descriptionFor(listing, store) {
  return listing.description.replace("{{plan}}", listing.plan[store]).replace("{{privacy}}", listing.privacy[store]).trim();
}

export const LIMITS = {
  appleName: 30,
  appleSubtitle: 30,
  applePromotionalText: 170,
  appleKeywords: 100,
  appleDescription: 4000,
  playTitle: 30,
  playShort: 80,
  playFull: 4000,
};

// Returns the list of problems; empty means the listing may be sent to both stores.
export function problems(listing) {
  const out = [];
  const apple = { description: descriptionFor(listing, "apple") };
  const playText = { description: descriptionFor(listing, "play") };
  const len = (what, text, max) => text.length > max && out.push(`${what} is ${text.length} characters, over ${max}`);
  len("name", listing.name, Math.min(LIMITS.appleName, LIMITS.playTitle));
  len("subtitle", listing.subtitle, LIMITS.appleSubtitle);
  len("promotionalText", listing.promotionalText, LIMITS.applePromotionalText);
  len("keywords", listing.keywords, LIMITS.appleKeywords);
  len("shortDescription", listing.shortDescription, LIMITS.playShort);
  len("apple description", apple.description, LIMITS.appleDescription);
  len("play description", playText.description, LIMITS.playFull);
  // The being is "your Sylo", never a bot; keywords are search terms nobody reads, so they are not checked for it.
  const read = {
    name: listing.name,
    subtitle: listing.subtitle,
    promotionalText: listing.promotionalText,
    shortDescription: listing.shortDescription,
    "apple description": apple.description,
    "play description": playText.description,
  };
  for (const f of listing.screenshots.frames) {
    read[`screenshot ${f.headline}`] = f.headline;
    read[`screenshot line ${f.subline}`] = f.subline;
  }
  for (const [what, text] of Object.entries(read)) {
    if (/[–—]/.test(text)) {
      out.push(`${what} holds a dash character`);
    }
    if (/\b(bot|assistant|agent)\b/i.test(text)) {
      out.push(`${what} calls the being a bot, assistant or agent`);
    }
  }
  // Apple's rules: no other platform in the metadata, no beta, and no price or plan for something the app sells outside its purchase flow.
  for (const [what, text] of Object.entries({
    name: listing.name,
    subtitle: listing.subtitle,
    promotionalText: listing.promotionalText,
    "apple description": apple.description,
  })) {
    const hit = text.match(/\b(android|google play|play store|beta)\b/i);
    if (hit) {
      out.push(`${what} says "${hit[0]}", which the App Store refuses`);
    }
    if (/\bSylo Plus\b|\$\s?\d/.test(text)) {
      out.push(`${what} names a plan or a price`);
    }
  }
  if (listing.keywords.split(",").some((k) => k !== k.trim() || !k)) {
    out.push("keywords hold a blank or padded entry");
  }
  const shots = listing.screenshots;
  const n = shots.frames.length;
  for (const store of ["ios", "play"]) {
    if (shots[store].some((f) => !Number.isInteger(f) || f < 1 || f > n)) {
      out.push(`screenshots.${store} names a frame that does not exist`);
    }
    if (shots[store].length < 2 || shots[store].length > 10) {
      out.push(`screenshots.${store} must hold 2 to 10 frames`);
    }
  }
  return out;
}

export function assertListing(listing) {
  const p = problems(listing);
  if (p.length) {
    throw new Error(`listing.json is not ready:\n- ${p.join("\n- ")}`);
  }
}

export function readEnvFile(file) {
  const env = {};
  for (const l of fs.readFileSync(file.replace(/^~/, os.homedir()), "utf8").split("\n")) {
    const i = l.indexOf("=");
    if (i > 0 && !l.trim().startsWith("#")) {
      env[l.slice(0, i).trim()] = l
        .slice(i + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return env;
}

const b64url = (b) => Buffer.from(b).toString("base64url");

// ---- App Store Connect ----

export function asc(envFile = process.env.ASC_ENV_FILE || "~/.config/sylo-app/asc-api.env") {
  const env = readEnvFile(envFile);
  const key = fs.readFileSync(env.ASC_KEY_PATH.replace(/^~/, os.homedir()));
  const token = () => {
    const now = Math.floor(Date.now() / 1000);
    const h = b64url(JSON.stringify({ alg: "ES256", kid: env.ASC_KEY_ID, typ: "JWT" }));
    const c = b64url(JSON.stringify({ iss: env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: "appstoreconnect-v1" }));
    return `${h}.${c}.${crypto.sign("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  };
  async function call(method, url, body) {
    for (let i = 0; i < 4; i++) {
      const r = await fetch(url.startsWith("http") ? url : `https://api.appstoreconnect.apple.com${url}`, {
        method,
        headers: { Authorization: `Bearer ${token()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (r.status >= 500 && i < 3) {
        await new Promise((ok) => setTimeout(ok, 5000));
        continue;
      }
      const text = await r.text();
      if (!r.ok) {
        throw new Error(`ASC ${method} ${url.split("?")[0]} -> ${r.status}: ${text.slice(0, 600)}`);
      }
      return text ? JSON.parse(text) : {};
    }
  }
  return { call, get: (u) => call("GET", u) };
}

// ---- Google Play ----

export function play(pkg = "im.sylo.app", saFile = process.env.PLAY_SERVICE_ACCOUNT || "~/.config/sylo-app/service-account.json") {
  const sa = JSON.parse(fs.readFileSync(saFile.replace(/^~/, os.homedir()), "utf8"));
  let tok = null;
  async function token() {
    if (tok) {
      return tok;
    }
    const now = Math.floor(Date.now() / 1000);
    const h = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const c = b64url(
      JSON.stringify({
        iss: sa.client_email,
        scope: "https://www.googleapis.com/auth/androidpublisher",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3000,
      }),
    );
    const sig = crypto.sign("sha256", Buffer.from(`${h}.${c}`), sa.private_key).toString("base64url");
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${h}.${c}.${sig}` }),
    });
    tok = (await r.json()).access_token;
    if (!tok) {
      throw new Error("could not get a Play API token");
    }
    return tok;
  }
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}`;
  const upload = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${pkg}`;
  async function call(method, p, body, { raw = null, host = base } = {}) {
    const r = await fetch(host + p, {
      method,
      headers: {
        Authorization: `Bearer ${await token()}`,
        ...(raw ? { "Content-Type": "image/png" } : body ? { "Content-Type": "application/json" } : { "Content-Length": "0" }),
      },
      body: raw || (body ? JSON.stringify(body) : method === "POST" ? "" : undefined),
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`Play ${method} ${p.split("?")[0]} -> ${r.status}: ${text.slice(0, 600)}`);
    }
    return text ? JSON.parse(text) : {};
  }
  return { call, upload };
}
