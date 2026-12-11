// The one place that asks where this Sylo runs in order to pick its services.
import { isHome, readDeployment } from "../env.ts";
import type { ReportsEnv } from "../errors.ts";
import type { HomeGatewayEnv } from "../model/home-gateway.ts";
import type { LocalEnv } from "../model/local.ts";
import { type CloudServicesEnv, cloudServices } from "./cloud.ts";
import { type HomeImagesEnv, homeServices } from "./home.ts";
import type { Services } from "./services.ts";

export function servicesFor(
  env: CloudServicesEnv &
    LocalEnv &
    HomeImagesEnv &
    HomeGatewayEnv &
    ReportsEnv & { readonly SYLO_ENV?: string | undefined; readonly HOME_ENVIRONMENT?: string | undefined },
): Services {
  return isHome(readDeployment(env.SYLO_ENV)) ? homeServices(env) : cloudServices(env);
}
