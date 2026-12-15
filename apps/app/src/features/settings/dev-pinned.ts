// The sample-data build's pinned install, for renders (`?server=1` on a Settings, Pod, Plan or storage screen): a dev build on sample data only,
// as the screens' other dev states are (`?notifications=`, `?sparks=`). A signed-in build never reads it.
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { MOCK } from "@/api/config";
import type { Pin } from "@/core/server/pin";
import { setPinned } from "@/core/server/pinned";
import { usePlanStore } from "./sparks";

const SAMPLE: Pin = {
  env: "staging",
  identity: "aN0tReAlK3y-ofAnyS3rver_justTheR1ghtLengthQ",
  keyId: "Kq3vX9-fT2_mZ8yLpW4nR7sB1cD5eH0jA6gU-oVxYiQ",
  fingerprint: "K7MPQ-9WX4J-3HDRT-ZB8EN",
  origin: "https://sylo.example.com",
  connect: "wss://sylo.example.com/connect",
  api: "https://sylo.example.com",
  release: "2026.12.1",
  apiVersion: "1.72",
  code: "printed",
};

export function useDevPinned(): void {
  const params = useLocalSearchParams<{ server?: string }>();
  useState(() => {
    if (__DEV__ && MOCK && params.server === "1") {
      setPinned("yes", "https://sylo.example.com", SAMPLE);
      // the week as a self-hosted server reads it: plan max, the largest exact number as its limit
      const { sparks } = usePlanStore.getState().plan;
      usePlanStore.getState().setLive({ plan: "max", used: sparks.used, limit: Number.MAX_SAFE_INTEGER, renews: sparks.refillsAt });
    }
  });
}
