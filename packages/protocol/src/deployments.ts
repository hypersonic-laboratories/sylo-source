// Our own deployments' addresses, each written once. A build takes its deployment's from here when it is built: nothing here picks one, and
// nothing a request, a link, a frame or storage carries ever sets one. Literal constants only; a test holds that, and every other copy to these.

export const STAGING_EDGE_HOST = "edge.staging.sylo.im";
export const STAGING_EDGE_ORIGIN = "https://edge.staging.sylo.im";
export const STAGING_EDGE_CONNECT = "wss://edge.staging.sylo.im/connect";
export const STAGING_KEY_PAGE = "https://keys.staging.sylo.im";
export const STAGING_PASSKEY_DOMAIN = "keys.staging.sylo.im";
export const STAGING_APP_ORIGIN = "https://app.staging.sylo.im";
export const STAGING_APP_HOST = "app.staging.sylo.im";
export const STAGING_LINK_HOST = "link.staging.sylo.im";
export const STAGING_DOWNLOAD_PAGE = "https://link.staging.sylo.im/download";
export const STAGING_VOICE_SAMPLES = "https://link.staging.sylo.im/voices";
export const STAGING_HUB_ORIGIN = "https://hub.staging.sylo.im";
export const STAGING_REVIEW_HOST = "review.staging.sylo.im";

export const PRODUCTION_EDGE_HOST = "edge.sylo.im";
export const PRODUCTION_EDGE_ORIGIN = "https://edge.sylo.im";
export const PRODUCTION_EDGE_CONNECT = "wss://edge.sylo.im/connect";
export const PRODUCTION_BACKEND = "https://app-api.sylo.im";
export const PRODUCTION_KEY_PAGE = "https://keys.sylo.im";
export const PRODUCTION_PASSKEY_DOMAIN = "keys.sylo.im";
export const PRODUCTION_APP_ORIGIN = "https://app.sylo.im";
export const PRODUCTION_APP_HOST = "app.sylo.im";
export const PRODUCTION_LINK_HOST = "link.sylo.im";
export const PRODUCTION_VOICE_SAMPLES = "https://link.sylo.im/voices";
export const PRODUCTION_HUB_ORIGIN = "https://hub.sylo.im";

// HQ, the team's company dashboard: one deployment, which staging's and production's edges both reach for the accounts they list.
export const PRODUCTION_HQ_ORIGIN = "https://admin.sylo.im";
