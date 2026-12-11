/**
 * The web build's sign-in page for a browser, logged in through a phone or the desktop app (src/features/pairing/HereScreen.tsx): this
 * browser's code, renewed while the page stays, then the wait for the person to approve on their phone, and on to wherever the walk goes
 * once the login is kept. A browser under the switch (src/core/companion/web-login.ts) with no login lands here; anywhere else (a phone, the
 * desktop window, a browser before the switch) the page goes on at once, as it has nothing to log in.
 *
 * Sample-data build, dev only: the same page on a stand-in (?state=showing|showing-qr|waiting|joined|ended|starting|logged-out).
 */
import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";

import { MOCK } from "@/api/config";
import { loginEndLine } from "@/core/companion/login-words";
import { linkHostFor } from "@/core/pairing/backend";
import { type BrowserJoinSources, useBrowserJoin } from "@/core/pairing/use-browser-join";
import { endLine } from "@/core/pairing/words";
import { getAppLinks } from "@/features/pairing/get-app";
import { HereScreen, type HereView } from "@/features/pairing/HereScreen";
import { useOnward } from "@/session/onward";
import { useSession } from "@/session/session";

function LiveWebLogin() {
  const endpoints = useSession((s) => s.endpoints) ?? undefined;
  // the session's own companion core, the one its chat proves each connection with: a login kept here is the session's at once
  const companion = useSession((s) => s.companionCore);
  const ended = useSession((s) => (s.companion?.state === "none" ? s.companion.ended : undefined));
  useOnward(["web-login"]);
  const sources = useMemo((): BrowserJoinSources | undefined => {
    if (companion === undefined || endpoints?.apiOrigin === undefined) return undefined;
    const linkHost = linkHostFor(endpoints.env);
    return {
      companion,
      environment: endpoints.env,
      apiOrigin: endpoints.apiOrigin,
      edgeOrigin: endpoints.edgeOrigin,
      ...(linkHost === undefined ? {} : { linkHost }),
    };
  }, [companion, endpoints]);
  const join = useBrowserJoin(sources);
  // someone with no Sylo on a phone has a way on: the phone's stores, and the desktop app that signs in with an email
  const downloadPage = useSession((s) => s.endpoints?.downloadPage);
  const getApp = useMemo(() => getAppLinks(endpoints === undefined ? undefined : linkHostFor(endpoints.env), downloadPage), [endpoints, downloadPage]);
  return <HereScreen kind="login" view={join} noun="browser" onRetry={join.retry} notice={loginEndLine(ended)} getApp={getApp} />;
}

const SAMPLE_LINK = "https://link.staging.sylo.im/p#K7MPQ9WX4J";
const SAMPLE_GET_APP = getAppLinks("link.staging.sylo.im", "https://link.staging.sylo.im/download");

const SAMPLES: Readonly<Record<string, HereView & { readonly notice?: string | undefined }>> = {
  starting: { step: "starting", isAvailable: true },
  showing: { step: "showing", code: "K7MPQ-9WX4J", isAvailable: true },
  "showing-qr": { step: "showing", code: "K7MPQ-9WX4J", link: SAMPLE_LINK, isAvailable: true },
  waiting: { step: "waiting", isAvailable: true },
  joined: { step: "joined", isAvailable: true },
  ended: { step: "ended", isAvailable: true, ended: { line: endLine("declined", "browser") } },
  "logged-out": { step: "showing", code: "K7MPQ-9WX4J", link: SAMPLE_LINK, isAvailable: true, notice: loginEndLine({ reason: "ended" }) },
};

function SampleWebLogin() {
  const params = useLocalSearchParams<{ state?: string }>();
  const view = (params.state === undefined ? undefined : SAMPLES[params.state]) ?? SAMPLES.showing;
  return view === undefined ? null : <HereScreen kind="login" view={view} noun="browser" onRetry={() => {}} notice={view.notice} getApp={SAMPLE_GET_APP} />;
}

export default function WebLoginRoute() {
  return MOCK ? <SampleWebLogin /> : <LiveWebLogin />;
}
