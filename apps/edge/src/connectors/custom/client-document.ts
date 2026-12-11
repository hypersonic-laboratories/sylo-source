// The client metadata document a custom server may take as Sylo's client id (the connectors spec, rule 122; OAuth client ID metadata documents): static, with no
// state and no person in it. It lists the edge's one callback as the only redirect URI, so a code can only come back here.
import { readDeployment } from "../../env.ts";
import type { SyloEnv } from "../../sylo-env.ts";
import { ConnectSettings } from "../settings.ts";
import { offersCustomConnectors } from "./mode.ts";

export const CLIENT_DOCUMENT_PATH = "/oauth/client.json";

export function clientDocument(request: Request, env: SyloEnv): Response {
  const deployment = readDeployment(env.SYLO_ENV);
  const callback = new ConnectSettings(env).callback;
  const offered = offersCustomConnectors({ deployment, homeEnvironment: env.HOME_ENVIRONMENT });
  if (request.method !== "GET" || !offered || callback === undefined) {
    return new Response("Not found\n", { status: 404 });
  }
  const own = new URL(request.url);
  const document = {
    client_id: `${own.origin}${CLIENT_DOCUMENT_PATH}`,
    client_name: "Sylo",
    redirect_uris: [callback],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  return new Response(JSON.stringify(document), { status: 200, headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" } });
}
