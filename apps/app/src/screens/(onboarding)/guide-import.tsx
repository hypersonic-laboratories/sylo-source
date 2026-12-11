/**
 * Import your memory, from the onboarding guide: Mepedia's Import (src/features/mepedia/ImportScreen.tsx) on the same source, inside
 * onboarding. Its done state goes back to the guide ("Back to Maple"); an import that brought notes in is counted in the guide's record
 * as it ends, and an ended one is settled when the page goes, whichever way it was left (features/onboarding/guide/use-guide.ts). Where this build can't import, it leads back to the guide.
 */
import { t } from "@lingui/core/macro";
import { type Href, Redirect } from "expo-router";

import { ImportScreen } from "@/features/mepedia/ImportScreen";
import { useImportExtras, useMepediaSource } from "@/features/mepedia/noted/use-noted";
import { backToGuide, useGuideImport } from "@/features/onboarding/guide/use-guide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";

export default function GuideImportRoute() {
  useLanguageUpdates();
  const { brings, hasPages } = useMepediaSource();
  const extras = useImportExtras();
  const name = sentenceCase(useAgentName());
  // followed while it is up, and an ended import settled when it goes, however the person left it
  useGuideImport(brings, { leaves: true });
  if (brings === undefined) return <Redirect href={"/guide" as Href} />;
  return <ImportScreen source={brings} pages={hasPages} extras={extras} guide={{ back: t`Back to ${name}`, onBack: backToGuide }} />;
}
