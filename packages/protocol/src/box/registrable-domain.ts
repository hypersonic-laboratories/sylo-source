// A host's registrable domain, approximately: the two-part suffixes of country domains and the shared hosts that matter, no public-suffix list. It is
// the one the edge names a purchase's merchant by (`payments.ts`, `browser-tasks.ts`), so the person's own Chrome holds the merchant it is told to the
// same reading before it types a card (rule 186). Moved here from the feed pictures' code (`@sylo/loop/feed-media` still exports both functions).

const HOST_MAX = 253;

// Hosts whose every subdomain is a different owner, so the registrable domain is the whole host's tenant name, one label above the suffix.
const SHARED_SUFFIXES = new Set([
  "github.io",
  "gitlab.io",
  "githubusercontent.com",
  "blogspot.com",
  "herokuapp.com",
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "workers.dev",
  "r2.dev",
  "web.app",
  "firebaseapp.com",
  "cloudfront.net",
  "azureedge.net",
  "akamaized.net",
  "fastly.net",
  "b-cdn.net",
  "imgix.net",
  "amazonaws.com",
  "s3.amazonaws.com",
  "googleusercontent.com",
  "twimg.com",
  "wordpress.com",
  "wixsite.com",
  "weebly.com",
  "webflow.io",
  "squarespace.com",
  "myshopify.com",
  "tumblr.com",
  "substack.com",
  "notion.site",
  "medium.com",
  "azurewebsites.net",
  "appspot.com",
  "onrender.com",
  "fly.dev",
  "glitch.me",
  "repl.co",
  "surge.sh",
  "ngrok.io",
  "ngrok-free.app",
  "trycloudflare.com",
  "duckdns.org",
  "eu.org",
  "me.uk",
]);
// The second-level labels country domains use as part of the suffix (`co.uk`, `com.au`, `ne.jp`).
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac", "ne", "or", "go", "gob", "mil", "nom", "ltd", "plc", "sch"]);
const LOCAL_TLDS = new Set(["local", "localhost", "internal", "lan", "intranet", "corp", "home", "onion", "arpa"]);
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/u;

/**
 * `host` itself when it is the bare address of a shared host (`substack.com`, not `someone.substack.com`) with one leading `www.` dropped: the host's own site, which has no registrable
 * domain of its own because every tenant under it is another owner. Undefined for anything else, a tenant included.
 */
export function sharedApex(host: string): string | undefined {
  const bare = host.toLowerCase().replace(/^www\./u, "");
  return SHARED_SUFFIXES.has(bare) ? bare : undefined;
}

/** Whether `host` (as the URL parser gave it) is a DNS name that could be public: not an IP literal in any spelling, not a local suffix. */
export function isPublicName(host: string): boolean {
  if (host.length === 0 || host.length > HOST_MAX) {
    return false;
  }
  const labels = host.split(".");
  const tld = labels.at(-1) ?? "";
  return labels.length >= 2 && TLD.test(tld) && !LOCAL_TLDS.has(tld) && labels.every((label) => LABEL.test(label));
}

function suffixLength(labels: readonly string[]): number {
  const blogspot = labels.indexOf("blogspot");
  if (blogspot > 0) {
    // `blogspot` comes with every country's ending (`blogspot.co.uk`): the tenant is the label before it.
    return labels.length - blogspot;
  }
  if (labels.length > 2 && labels.at(-1) === "com" && labels.at(-2) === "amazonaws") {
    // Every `*.amazonaws.com` host is its own tenant (buckets, regions).
    return labels.length - 1;
  }
  for (const count of [3, 2]) {
    if (labels.length >= count && SHARED_SUFFIXES.has(labels.slice(-count).join("."))) {
      return count;
    }
  }
  const top = labels.at(-1) ?? "";
  if (top.length === 2 && SECOND_LEVEL.has(labels.at(-2) ?? "")) {
    return 2;
  }
  return 1;
}

/** The registrable domain of a public name, approximately (see the file's header): `a.b.example.co.uk` is `example.co.uk`. Undefined for a suffix itself, a shared one included. */
export function registrableDomain(host: string): string | undefined {
  if (!isPublicName(host)) {
    return undefined;
  }
  const labels = host.split(".");
  const suffix = suffixLength(labels);
  return labels.length <= suffix ? undefined : labels.slice(-(suffix + 1)).join(".");
}

/**
 * The site of a host, the one reading the box and the edge share: the bare address of a shared host is its own site (`substack.com`), a tenant of it is the
 * tenant's (`someone.substack.com`), and anything else is its registrable domain. Undefined for a host that is neither (an IP literal, a local name, a suffix that is no shared host).
 */
export function siteOfHost(host: string): string | undefined {
  return sharedApex(host) ?? registrableDomain(host);
}

/**
 * Whether `host` is `site`'s own host: the one the edge's flow and the command line both ask of a page that is to stay on the named site. The two names are equal once one leading `www.` is read off each, so
 * the site itself and its `www.` are, and a sub-domain of it (a login host, a tenant of a shared host) never is, nor `www.www.` of it.
 */
export function isSiteHost(host: string, site: string): boolean {
  const bare = (name: string): string => name.toLowerCase().replace(/^www\./u, "");
  return bare(host) !== "" && bare(host) === bare(site);
}
