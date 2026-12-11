// The link Worker (pairing code spec, rules 12 to 14; the people spec, rules 21 and 22, for invite links): a small public Worker of its own on
// the link host, apart from the web app and the marketing site. It holds nothing and reads nothing of a code or an invite. It also serves the desktop downloads under /download (download.ts), which
// the public site's host routes to it, and the call voices' samples under /voices (voices.ts), and counts the public site's page views at /c and /c.js (collect.ts). Logs hold the route, the status and whether it redirected: never a path, a query or a User-Agent.
import { type Answer, answer } from "./answer.ts";
import { answerCollect, isCollectPath } from "./collect.ts";
import { type LinkEnv, readConfig } from "./config.ts";
import { DaySalt } from "./day-salt.ts";
import { answerDownload, isDownloadPath, readOnly } from "./download.ts";
import { releaseKey } from "./release-key.ts";
import { answerVoices, isVoicesPath } from "./voices.ts";

/** The Durable Object class the wrangler config binds as DAY_SALT: the Worker's module must export it. */
export { DaySalt };

function log({ route, response, redirected, failure }: Answer): void {
  const line =
    failure === undefined
      ? { event: "link", route, status: response.status, redirected }
      : { event: "link", route, status: response.status, redirected, failure };
  // biome-ignore lint/suspicious/noConsole: Workers Logs collect console output, and this is the Worker's one line per request, content-free.
  console.log(JSON.stringify(line));
}

export default {
  async fetch(request: Request, env: LinkEnv, ctx?: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    const store = readOnly(env.DESKTOP_DOWNLOADS);
    let files: Answer | undefined;
    if (isCollectPath(pathname)) {
      files = await answerCollect(request, env, (work) => ctx?.waitUntil(work));
    } else if (isDownloadPath(pathname)) {
      files = await answerDownload(request, { store, key: await releaseKey() });
    } else if (isVoicesPath(pathname)) {
      files = await answerVoices(request, store);
    }
    const answered = files ?? answer(request, readConfig(env));
    log(answered);
    return answered.response;
  },
} satisfies ExportedHandler<LinkEnv>;
