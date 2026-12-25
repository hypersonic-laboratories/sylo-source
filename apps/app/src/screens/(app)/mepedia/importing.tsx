/**
 * Importing (/mepedia/importing): src/features/mepedia/imports/ImportLiveScreen.tsx, the one place an import is. Import opens it the moment a paste is
 * started (quick or deep, from any app), the bar over Mepedia opens it, and `?source=<id>` is that import's own record, going or done. Nothing a person
 * said is ever in the route: only the source's opaque id.
 *
 * Dev, in the sample-data build only: `?mock=<percent>` stands the screen on made-up pages and an import read that far, `&grow=<n>` with
 * n pages (default 200), `&phase=sending|reading|writing|done|cut|stopped|refused` (`&code=offline|busy|full|too_large`), `&history=1` (a whole history's reading: `&phase=reading|merging|pages|paused|sparks|spend|done`), `&kind=quick|deep` (default deep) and `&from=<app>` (default ChatGPT).
 * A mock is a labelled stand-in, never a real import.
 */
import { useLocalSearchParams } from "expo-router";
import { useLayoutEffect, useMemo, useState } from "react";
import { IMPORT_PICK, type ImportFrom } from "@/features/mepedia/assistants";
import { ImportLiveScreen } from "@/features/mepedia/imports/ImportLiveScreen";
import { setDevPages, useMepediaSource } from "@/features/mepedia/noted/use-noted";
import { usePages } from "@/features/mepedia/pages/use-pages";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ ? (require("@/features/mepedia/imports/dev-live") as typeof import("@/features/mepedia/imports/dev-live")) : undefined;

export default function ImportingRoute() {
  const { mock, grow, phase, kind, from, source, code, history } = useLocalSearchParams<{
    mock?: string;
    grow?: string;
    phase?: string;
    kind?: string;
    from?: string;
    source?: string;
    code?: string;
    history?: string;
  }>();
  if (samples && typeof mock === "string") {
    const way = {
      kind: kind === "quick" ? ("quick" as const) : ("deep" as const),
      ...(IMPORT_PICK.some((each) => each === from) ? { from: from as ImportFrom } : {}),
      ...(typeof code === "string" ? { code } : {}),
      ...(history === "1" ? { history: true } : {}),
    };
    return <Mock percent={Number(mock)} grow={typeof grow === "string" ? Number(grow) : 200} phase={phase} way={way} />;
  }
  return <ImportLiveScreen {...(typeof source === "string" && source !== "" ? { source } : {})} />;
}

function Mock({
  percent,
  grow,
  phase,
  way,
}: {
  percent: number;
  grow: number;
  phase: string | undefined;
  way: Parameters<NonNullable<typeof samples>["mockSeed"]>[3];
}) {
  const [stood, setStood] = useState(false);
  useLayoutEffect(() => {
    setDevPages(`grow-${Number.isFinite(grow) && grow > 0 && grow <= 1000 ? Math.floor(grow) : 200}`);
    setStood(true);
  }, [grow]);
  const pages = usePages(useMepediaSource().pages).pages;
  const seed = useMemo(() => samples?.mockSeed(pages, Number.isFinite(percent) ? percent : 50, phase, way), [pages, percent, phase, way]);
  if (!stood || seed === undefined) return null;
  return <ImportLiveScreen seed={seed} />;
}
