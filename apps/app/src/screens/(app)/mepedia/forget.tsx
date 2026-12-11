/**
 * Forget everything (Mepedia → the foot of the list): the screen lives in src/features/mepedia/noted/ForgetAllScreen.tsx. The tab's
 * layout lets this route through only where the source can forget; anywhere else it leads back to the list.
 */
import { ForgetAllScreen } from "@/features/mepedia/noted/ForgetAllScreen";
import { useMepediaSource } from "@/features/mepedia/noted/use-noted";

export default function ForgetEverythingRoute() {
  const { noted } = useMepediaSource();
  return <ForgetAllScreen source={noted} />;
}
