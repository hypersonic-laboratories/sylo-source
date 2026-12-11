/**
 * Remove an import (Mepedia → Import → an import brought in before): the screen lives in
 * src/features/mepedia/noted/RemoveImportScreen.tsx. The tab's layout lets this route through only where the source can forget; anywhere
 * else, and with no import named, it leads back to the list.
 */
import { Redirect, useLocalSearchParams } from "expo-router";

import { RemoveImportScreen } from "@/features/mepedia/noted/RemoveImportScreen";
import { useMepediaSource } from "@/features/mepedia/noted/use-noted";

export default function RemoveImportRoute() {
  const { noted } = useMepediaSource();
  const { batch } = useLocalSearchParams<{ batch?: string }>();
  if (typeof batch !== "string" || batch === "") return <Redirect href="/mepedia" />;
  return <RemoveImportScreen source={noted} batch={batch} />;
}
