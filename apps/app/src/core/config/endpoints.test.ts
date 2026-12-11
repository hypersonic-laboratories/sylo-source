import {
  PRODUCTION_BACKEND,
  PRODUCTION_EDGE_CONNECT,
  PRODUCTION_EDGE_ORIGIN,
  PRODUCTION_LINK_HOST,
  PRODUCTION_VOICE_SAMPLES,
  STAGING_DOWNLOAD_PAGE,
  STAGING_EDGE_CONNECT,
  STAGING_EDGE_ORIGIN,
  STAGING_VOICE_SAMPLES,
} from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { ConfigError, DEV_TOKEN_ENVIRONMENTS, downloadPageFor, ENVIRONMENTS, endpointsFor, PRODUCTION_DOWNLOAD_PAGE, voiceSamplesFor } from "./endpoints.ts";

describe("endpointsFor", () => {
  it("builds for the local edge and backend by default", () => {
    expect(endpointsFor({}, "web")).toEqual({
      env: "local",
      connectUrl: "ws://127.0.0.1:8787/connect",
      connectCallback: "http://127.0.0.1:8787/oauth/callback",
      edgeOrigin: "http://127.0.0.1:8787",
      apiOrigin: "http://127.0.0.1:8080",
      acceptsDevTokens: true,
      downloadPage: STAGING_DOWNLOAD_PAGE,
      voiceSamples: STAGING_VOICE_SAMPLES,
    });
  });

  it("reaches the machine it runs on from the Android emulator", () => {
    const endpoints = endpointsFor({ env: "local" }, "android");
    expect(endpoints.connectUrl).toBe("ws://10.0.2.2:8787/connect");
    expect(endpoints.apiOrigin).toBe("http://10.0.2.2:8080");
    expect(endpoints.edgeOrigin).toBe("http://10.0.2.2:8787");
    // The callback is the edge's own name for itself, which the emulator's address for this machine isn't.
    expect(endpoints.connectCallback).toBe("http://127.0.0.1:8787/oauth/callback");
    expect(endpointsFor({ env: "local", edgeUrl: "ws://localhost:9000" }, "android").connectUrl).toBe("ws://10.0.2.2:9000/connect");
  });

  it("signs in on staging, whose edge takes no dev token and whose backend's address comes with the build", () => {
    expect(endpointsFor({ env: "staging", apiUrl: "https://api.example.com/" }, "android")).toEqual({
      env: "staging",
      connectUrl: STAGING_EDGE_CONNECT,
      connectCallback: `${STAGING_EDGE_ORIGIN}/oauth/callback`,
      edgeOrigin: STAGING_EDGE_ORIGIN,
      apiOrigin: "https://api.example.com",
      acceptsDevTokens: false,
      downloadPage: STAGING_DOWNLOAD_PAGE,
      voiceSamples: STAGING_VOICE_SAMPLES,
    });
    expect(endpointsFor({ env: "staging" }, "web").apiOrigin).toBeUndefined();
  });

  it("takes an edge address given to the build, on /connect unless it names a path", () => {
    expect(endpointsFor({ edgeUrl: "wss://edge.example.com" }, "web").connectUrl).toBe("wss://edge.example.com/connect");
    expect(endpointsFor({ edgeUrl: "ws://192.0.2.1:8787/other" }, "web").connectUrl).toBe("ws://192.0.2.1:8787/other");
  });

  it("builds for production with production's own addresses and nothing of staging's or this machine's", () => {
    for (const platform of ["web", "ios", "android", "other"] as const) {
      expect(endpointsFor({ env: "production" }, platform)).toEqual({
        env: "production",
        connectUrl: PRODUCTION_EDGE_CONNECT,
        connectCallback: `${PRODUCTION_EDGE_ORIGIN}/oauth/callback`,
        edgeOrigin: PRODUCTION_EDGE_ORIGIN,
        apiOrigin: PRODUCTION_BACKEND,
        acceptsDevTokens: false,
        downloadPage: PRODUCTION_DOWNLOAD_PAGE,
        voiceSamples: PRODUCTION_VOICE_SAMPLES,
      });
    }
    expect(JSON.stringify(endpointsFor({ env: "production" }, "web"))).not.toMatch(/staging|127\.0\.0\.1|localhost|10\.0\.2\.2/);
    expect(PRODUCTION_VOICE_SAMPLES).toBe(`https://${PRODUCTION_LINK_HOST}/voices`);
  });

  it("takes a production build's own addresses when the build names them, and stops it for any other", () => {
    const own = { env: "production", edgeUrl: "wss://edge.sylo.im", apiUrl: `${PRODUCTION_BACKEND}/` };
    expect(endpointsFor(own, "ios")).toEqual(endpointsFor({ env: "production" }, "ios"));
    const edges = [STAGING_EDGE_CONNECT, "ws://127.0.0.1:8787/connect", "wss://edge.example.com", `${PRODUCTION_EDGE_CONNECT}/x`, "wss://edge.sylo.im:8443"];
    for (const edgeUrl of edges) {
      expect(() => endpointsFor({ env: "production", edgeUrl }, "web"), edgeUrl).toThrow(/EXPO_PUBLIC_EDGE_URL/);
    }
    for (const apiUrl of ["https://api.example.com", "http://127.0.0.1:8080", `${PRODUCTION_BACKEND}:8443`, `${PRODUCTION_BACKEND}.example.com`]) {
      expect(() => endpointsFor({ env: "production", apiUrl }, "web"), apiUrl).toThrow(/EXPO_PUBLIC_API_URL/);
    }
  });

  // Named, not derived: an environment added later takes no dev token until someone writes its name here.
  it("takes dev tokens only in the environments named for it, which production is never among", () => {
    expect(DEV_TOKEN_ENVIRONMENTS).toEqual(["local"]);
    for (const env of ENVIRONMENTS) {
      const settings = env === "staging" ? { env, apiUrl: "https://api.example.com" } : { env };
      expect(endpointsFor(settings, "web").acceptsDevTokens, env).toBe(env === "local");
    }
  });

  it("refuses settings it can't use, naming the variable", () => {
    expect(() => endpointsFor({ env: "preview" }, "web")).toThrow(/EXPO_PUBLIC_SYLO_ENV/);
    expect(() => endpointsFor({ env: "Production" }, "web")).toThrow(/EXPO_PUBLIC_SYLO_ENV/);
    expect(() => endpointsFor({ edgeUrl: "https://edge.example.com" }, "web")).toThrow(/EXPO_PUBLIC_EDGE_URL/);
    expect(() => endpointsFor({ edgeUrl: "wss://someone@edge.example.com" }, "web")).toThrow(ConfigError);
    expect(() => endpointsFor({ apiUrl: "http://api.example.com" }, "web")).toThrow(/EXPO_PUBLIC_API_URL/);
    expect(() => endpointsFor({ apiUrl: "not a url" }, "web")).toThrow(ConfigError);
  });

  it("names the call voices' samples on staging's link host, for a build of either environment, alone too", () => {
    expect(voiceSamplesFor({})).toBe(STAGING_VOICE_SAMPLES);
    expect(voiceSamplesFor({ env: "staging" })).toBe(endpointsFor({ env: "staging" }, "ios").voiceSamples);
    expect(voiceSamplesFor({ env: "preview" })).toBeUndefined();
  });

  it("names production's own samples and download page for a production build, alone too", () => {
    expect(voiceSamplesFor({ env: "production" })).toBe(PRODUCTION_VOICE_SAMPLES);
    expect(downloadPageFor({ env: "production" })).toBe("https://sylo.im/download");
    expect(downloadPageFor({ env: "staging" })).toBe(STAGING_DOWNLOAD_PAGE);
    expect(downloadPageFor({})).toBe(STAGING_DOWNLOAD_PAGE);
  });
});
