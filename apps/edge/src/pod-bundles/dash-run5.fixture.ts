// What a lane's app looked like when its guide put `secrets` beside `app` instead of inside it: the manifest as the model wrote it, and the server's one keyed call.
// The shape is the point (the hosts are example ones): rule 4 drops the stray top-level member without a word, so the installed app declares no key.
export const MISPLACED_SECRETS_MANIFEST = {
  sylo: 1,
  kind: "app",
  id: "team-counts",
  version: 1,
  title: "Team counts",
  subtitle: "How the product is used, as counts",
  description: "Tiles and charts of the team's counts, read with your own key kept on your Sylo.",
  by: "Your Sylo",
  can: ["Read your team counts from api.example.com with your key"],
  cannot: ["Change anything on the dashboard"],
  app: {
    view: "view/index.html",
    place: "tab",
    capabilities: [{ api: "net", why: "Read the counts from api.example.com", origins: ["https://api.example.com"] }],
    actions: {
      read: { says: "The latest day tiles.", kind: "read" },
      totals: { says: "The counts over 7, 30 or 90 days.", kind: "read", args: { days: { type: "number", help: "7, 30 or 90" } } },
    },
    server: { entry: "server/index.js", functions: ["read", "totals"] },
  },
  secrets: [{ name: "dash_key", label: "dash key", help: "Make one on the dashboard", origins: ["https://api.example.com"] }],
} as const;

/** The same manifest with the key declared where the standard wants it, inside `app`. */
export function declaredSecretsManifest() {
  const { secrets, ...head } = MISPLACED_SECRETS_MANIFEST;
  return { ...head, app: { ...head.app, secrets } };
}

export const KEYED_SERVER = `
async function load(days, sylo) {
  try {
    const reply = await sylo.call("net.fetch", {
      url: "https://api.example.com/v1/totals?days=" + days,
      method: "GET",
      headers: { authorization: secret("dash_key", { prefix: "Bearer " }) }
    });
    return { data: reply.body };
  } catch (error) {
    const code = (error && error.code) || "failed";
    if (code === "no_key") return { error: "needs key", code: "no_key" };
    return { error: (error && error.message) || "The dashboard did not answer.", code };
  }
}
export async function read(_args, sylo) { return load(30, sylo); }
export async function totals(args, sylo) { return load(30, sylo); }
`;
