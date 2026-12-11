// Reads each account's usage with the person's own sign-in. `secret(...)` is a marker: the pod puts the value in only when it sends the request, and only to the
// origins the key lists, and it never comes back here. `keep` stores the tokens a refresh answers with, so they rotate without this code ever holding one.
const CLAUDE_CLIENT = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
// biome-ignore lint/security/noSecrets: a public OAuth client id, the one the vendor's own command line sends
const CODEX_CLIENT = "app_EMoamEEZ73f0CkXaXp7hrann";

const json = (reply) => {
  if (reply.status !== 200) {
    return null;
  }
  return typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body;
};
const window = (percent, resets) => (typeof percent === "number" ? { percent, resetsAt: resets ?? null } : null);

async function claude(sylo) {
  const t = await sylo.net.fetch("https://platform.claude.com/v1/oauth/token", {
    method: "POST",
    body: {
      json: { grant_type: "refresh_token", client_id: CLAUDE_CLIENT, refresh_token: secret("claude", { pick: "claudeAiOauth.refreshToken" }) },
    },
    keep: { claude_access: "access_token", "claude:claudeAiOauth.refreshToken": "refresh_token" },
  });
  if (t.status !== 200) {
    return { status: t.status };
  }
  const u = await sylo.net.fetch("https://api.anthropic.com/api/oauth/usage", {
    headers: { authorization: secret("claude_access", { prefix: "Bearer " }), "anthropic-beta": "oauth-2025-04-20" },
  });
  const body = json(u);
  return {
    status: u.status,
    five: body && window(body.five_hour?.utilization, body.five_hour?.resets_at),
    seven: body && window(body.seven_day?.utilization, body.seven_day?.resets_at),
  };
}

async function codex(sylo) {
  const t = await sylo.net.fetch("https://auth.openai.com/oauth/token", {
    method: "POST",
    body: {
      json: { grant_type: "refresh_token", client_id: CODEX_CLIENT, refresh_token: secret("codex", { pick: "tokens.refresh_token" }) },
    },
    keep: { "codex:tokens.access_token": "access_token", "codex:tokens.refresh_token": "refresh_token" },
  });
  if (t.status !== 200) {
    return { status: t.status };
  }
  const u = await sylo.net.fetch("https://chatgpt.com/backend-api/wham/usage", {
    headers: {
      authorization: secret("codex", { pick: "tokens.access_token", prefix: "Bearer " }),
      "chatgpt-account-id": secret("codex", { pick: "tokens.account_id" }),
    },
  });
  const body = json(u);
  const at = (w) => (w?.reset_at ? new Date(w.reset_at * 1000).toISOString() : null);
  return {
    status: u.status,
    five: body && window(body.rate_limit?.primary_window?.used_percent, at(body.rate_limit?.primary_window)),
    seven: body && window(body.rate_limit?.secondary_window?.used_percent, at(body.rate_limit?.secondary_window)),
  };
}

export async function refresh(_args, sylo) {
  const status = await sylo.secrets.status();
  const set = new Set(status.items.filter((item) => item.set).map((item) => item.name));
  for (const [key, isSet, fetchUsage] of [
    ["claude", set.has("claude"), claude],
    ["codex", set.has("codex"), codex],
  ]) {
    if (!isSet) {
      continue;
    }
    let reading;
    try {
      reading = await fetchUsage(sylo);
    } catch {
      reading = { status: 0 };
    }
    await sylo.kv.set(key, { at: Date.now(), ...reading });
  }
}

// The action Sylo reads in chat ("how is my Claude usage?"): what the screen shows, from what the last refresh kept.
export async function read(_args, sylo) {
  return { claude: (await sylo.kv.get("claude")) ?? null, codex: (await sylo.kv.get("codex")) ?? null };
}
