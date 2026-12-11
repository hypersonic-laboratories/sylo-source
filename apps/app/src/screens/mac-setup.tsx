/** Setting up Computer use over the app (the desktop window's first run, and the sidebar's This Mac row): src/features/hands/SetupFlow.tsx. */
import { SetupFlow } from "@/features/hands/SetupFlow";

export default function MacSetup() {
  return <SetupFlow over="app" />;
}
