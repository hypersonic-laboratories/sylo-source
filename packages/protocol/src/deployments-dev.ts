// The dev environment's addresses (the shared owner `dev`'s), each written once, beside the deployment table and apart from it: the dev tooling and
// build scripts read these, never an app at run time. Literal constants only; a test holds that, the tooling's naming rule and every copy to these.

export const DEV_EDGE_HOST = "edge.dev.sylo.im";
export const DEV_EDGE_ORIGIN = "https://edge.dev.sylo.im";
export const DEV_EDGE_CONNECT = "wss://edge.dev.sylo.im/connect";
export const DEV_KEY_PAGE = "https://keys.dev.sylo.im";
export const DEV_PASSKEY_DOMAIN = "keys.dev.sylo.im";
export const DEV_APP_ORIGIN = "https://app.dev.sylo.im";
export const DEV_APP_HOST = "app.dev.sylo.im";
