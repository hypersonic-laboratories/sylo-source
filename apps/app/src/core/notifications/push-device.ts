// This device's push token at the backend (backend API spec, rules 105 to 107): registered with the device's own request proof, after the
// device's registration, which it makes again first since a push token needs one; removed the same way when the person signs out here. The
// token is the OS's own, for APNs or FCM: no other service sees it. Every proof is the crypto core's; this module moves bytes.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Environment } from "../config/endpoints.ts";
import { type DevicePlatform, type EnrollingDevice, type FetchFn, proveRequest } from "../device/enroll.ts";
import { sendRegistration } from "../device/registration.ts";
import { appLog } from "../diagnostics/app-log.ts";

/** What the push token's requests need from the crypto device: `AppDevice` has all of it, and the tests can stand in for it. */
export type PushSigner = Pick<EnrollingDevice, "id" | "account" | "requestProof" | "requestProofAsync" | "coreVersion">;

export type PushService = "apns" | "fcm";
export type ApnsEnvironment = "development" | "production";

export interface PushTarget {
  /** The backend's origin. */
  readonly origin: string;
  /** The person's backend token, renewed as it nears its end. */
  readonly backendToken: () => Promise<string>;
  readonly fetch?: FetchFn;
}

/** How a request ended: the backend took it, refused it, or couldn't be asked. */
export type PushSent = "ok" | "refused" | "network";

export interface PushDevice {
  /**
   * Registers `token` as this device's, for `service`; an APNs token for the environment its build is signed for. `sealed` says this app opens
   * a sealed notice (backend API spec, rule 109), so a push to it carries the message itself, readable only here. `chats` says it opens a chat's
   * alert as well (rules 105 and 238): only such a token is sent one, and any other gets nothing for a chat at all.
   */
  register(service: PushService, token: string, options?: { readonly sealed?: boolean; readonly chats?: boolean }): Promise<PushSent>;
  /** Removes this device's token, so no notification reaches it once its person signed out here. */
  remove(): Promise<PushSent>;
}

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The APNs environment a build is signed for, which picks where the backend sends its notifications: a staging build is an internal (ad hoc)
 * or TestFlight build and a production build a store one, all signed for production; a build on this machine is a development build.
 */
export function apnsEnvironment(environment: Environment): ApnsEnvironment {
  return environment === "local" ? "development" : "production";
}

/** The push service a phone's device token is for. Undefined for the web, which gets no notifications in this version. */
export function pushServiceOf(platform: DevicePlatform): PushService | undefined {
  switch (platform) {
    case "ios":
      return "apns";
    case "android":
      return "fcm";
    default:
      return undefined;
  }
}

type Answered = { readonly sent: PushSent; readonly status?: number };

/**
 * Puts the token with what this app opens, and again with less where a backend from before a member refuses it: `went` says which way it went, for the
 * app's own log. A backend from before chat alerts refuses `chats` as an invalid request, whatever else the build names: the token goes again without it,
 * so the phone still hears of everything else, and of a chat nothing until a backend that knows the member has the token again. A backend from before
 * sealed notices (backend API 1.15) refuses `sealed` the same way: the token goes again without it, so the phone still hears of everything, in the fixed
 * words. Not for a build that names its app: a backend that knows `app` (1.57) knows `sealed`, so its 400 is for an app it does not list, and one that
 * knows neither refuses the token with or without `sealed`.
 */
async function putToken(
  put: (members: { readonly sealed?: true; readonly chats?: true }) => Promise<Answered>,
  opens: { readonly sealed: boolean; readonly chats: boolean; readonly namesApp: boolean },
): Promise<Answered & { readonly went: { readonly downgraded?: true; readonly without_chats?: true } }> {
  const sealed = opens.sealed ? { sealed: true as const } : {};
  let pushed = await put({ ...sealed, ...(opens.chats ? { chats: true as const } : {}) });
  const isOld = () => pushed.sent !== "ok" && pushed.status === 400;
  const withoutChats = opens.chats && isOld();
  if (withoutChats) {
    pushed = await put(sealed);
  }
  const downgraded = !opens.namesApp && opens.sealed && isOld();
  if (downgraded) {
    pushed = await put({});
  }
  return { ...pushed, went: { ...(downgraded ? { downgraded: true as const } : {}), ...(withoutChats ? { without_chats: true as const } : {}) } };
}

/**
 * `app` is the iOS app this build is where it is not the app itself (`namedApp`): the backend sends its notifications under that bundle id, and
 * takes a token without one as the app's own (backend API spec, rule 105).
 */
export function pushDevice(
  open: () => Promise<PushSigner | undefined>,
  target: PushTarget,
  build: { readonly platform: DevicePlatform; readonly environment: Environment; readonly app?: string | undefined },
): PushDevice {
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));

  // How the request went, and the backend's HTTP status when it answered: the app's own log keeps the status of a registration it refused.
  const call = async (device: PushSigner, method: string, path: string, body: string | undefined): Promise<{ sent: PushSent; status?: number }> => {
    try {
      const bytes = new TextEncoder().encode(body ?? "");
      const proof = await proveRequest(device, { method, target: path, body: bytes, account: device.account() });
      const response = await send(`${target.origin}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await target.backendToken()}`,
          "sylo-proof": encodeBase64url(proof),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.body?.cancel();
      return { sent: response.status === 200 ? "ok" : "refused", status: response.status };
    } catch {
      return { sent: "network" };
    }
  };

  return {
    register: async (service, token, options) => {
      const device = await open();
      if (device === undefined) {
        return "refused";
      }
      const path = `/v1/devices/${encodeBase64url(device.id)}`;
      const registered = await sendRegistration(
        build.platform,
        device.coreVersion,
        (body) => call(device, "PUT", path, body),
        (answer) => answer.status === 400,
      );
      if (registered.sent !== "ok") {
        appLog.record("push.registered", { service, outcome: registered.sent, step: "device", http_status: registered.status });
        return registered.sent;
      }
      // A backend that does not list the app refuses the token, and it is not set again without the app: under the default topic Apple would refuse every notification.
      const app = build.app === undefined ? {} : { app: build.app };
      const environment = service === "apns" ? { environment: apnsEnvironment(build.environment), ...app } : {};
      const pushed = await putToken((members) => call(device, "PUT", `${path}/push`, JSON.stringify({ service, token, ...environment, ...members })), {
        sealed: options?.sealed === true,
        chats: options?.chats === true,
        namesApp: build.app !== undefined,
      });
      appLog.record("push.registered", { service, outcome: pushed.sent, step: "token", http_status: pushed.status, ...pushed.went });
      return pushed.sent;
    },
    remove: async () => {
      const device = await open();
      return device === undefined ? "refused" : (await call(device, "DELETE", `/v1/devices/${encodeBase64url(device.id)}/push`, undefined)).sent;
    },
  };
}
