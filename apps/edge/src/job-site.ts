import { registrableDomain } from "@sylo/protocol/box/registrable-domain";

/** Hosts whose subdomains and paths belong to whoever signed up there: naming the parent site names none of them. */
const SHARED_HOSTING: readonly string[] = Object.freeze([
  "docs.google.com",
  "sites.google.com",
  "forms.google.com",
  "drive.google.com",
  "script.google.com",
  "storage.googleapis.com",
  "github.io",
  "githubusercontent.com",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "vercel.app",
  "netlify.app",
  "web.app",
  "firebaseapp.com",
  "herokuapp.com",
  "notion.site",
  "typeform.com",
  "wixsite.com",
  "blogspot.com",
  "wordpress.com",
  "azurewebsites.net",
  "amazonaws.com",
  "cloudfront.net",
  "ngrok.io",
  "ngrok-free.app",
  "trycloudflare.com",
  "repl.co",
  "glitch.me",
  "onrender.com",
  "fly.dev",
  "surge.sh",
  "000webhostapp.com",
]);

/**
 * More places anyone can publish a page, a form or a link (site and form builders, hosting for apps, dynamic DNS, link shorteners). Not in `sharedHosting`, which
 * is what naming a site means to the place rails; only the job-site rule refuses them, since a page there belongs to whoever signed up, not to a business.
 */
const OPEN_PUBLISHING: readonly string[] = Object.freeze([
  "appspot.com",
  "myshopify.com",
  "weebly.com",
  "weeblysite.com",
  "wix.com",
  "carrd.co",
  "webflow.io",
  "tumblr.com",
  "medium.com",
  "substack.com",
  "strikingly.com",
  "godaddysites.com",
  "squarespace.com",
  "mailchimpsites.com",
  "jotform.com",
  "forms.gle",
  "forms.office.com",
  "sharepoint.com",
  "airtable.com",
  "notion.so",
  "surveymonkey.com",
  "formstack.com",
  "cognitoforms.com",
  "wufoo.com",
  "typedream.app",
  "framer.app",
  "framer.website",
  "bubbleapps.io",
  "replit.app",
  "replit.dev",
  "stackblitz.io",
  "codesandbox.io",
  "pythonanywhere.com",
  "railway.app",
  "deno.dev",
  "ondigitalocean.app",
  "digitaloceanspaces.com",
  "pantheonsite.io",
  "azurestaticapps.net",
  "core.windows.net",
  "gitbook.io",
  "readthedocs.io",
  "duckdns.org",
  "no-ip.org",
  "ddns.net",
  "hopto.org",
  "loca.lt",
  "lhr.life",
  "serveo.net",
  "bit.ly",
  "tinyurl.com",
  "t.co",
  "ow.ly",
  "linktr.ee",
  "goo.gl",
  "page.link",
]);

/** Whether `host` is, or is under, a shared-hosting site. */
export function sharedHosting(host: string): boolean {
  return SHARED_HOSTING.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/** Whether `host` is, or is under, a place anyone can publish at (`OPEN_PUBLISHING`), or shared hosting: no business's own site. */
export function openPublishing(host: string): boolean {
  return sharedHosting(host) || OPEN_PUBLISHING.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * The sites that some words mention, each as its registrable domain: what the task read on a page (a result's address line, a link's text) and may then have
 * typed as an address. A site mentioned there is not one the task opened of itself.
 */
export function mentionedSites(texts: readonly string[]): string[] {
  const found = new Set<string>();
  // (a host as it is written in words: a link or a bare `name.tld`, with an optional `www.` and path)
  const hostInWords = /(?<![\w@.-])(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+))(?![\w-])/giu;
  for (const text of texts) {
    for (const match of text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, " ").matchAll(hostInWords)) {
      const site = registrableDomain((match[1] ?? "").toLowerCase());
      if (site !== undefined) {
        found.add(site);
      }
    }
  }
  return [...found];
}
