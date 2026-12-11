// `pnpm --filter @sylo/loop measure`: the prompt prefix's size by part with the largest command line (a person who has linked a Mac and added Remote and the most
// Hub apps, with the test namespace, the sandbox, the work ledger, the caps and the person's own folders) and a browser task's own, and exit code 1 when it's over
// the limit (`PREFIX_LIMIT`). An Uncensored chat's swapped line is added to the largest and held to the same limit.
import { ADDABLE, ALL_COMMAND_CAPS, syloCommandLine } from "@sylo/cli/catalog";
import { SYLO_TOOL } from "@sylo/cli/tool";
import { formatComposeMeasures, largestComposeCall, typicalComposeCall } from "../src/brief-compose-measure.ts";
import { formatConnectedAppsMeasures } from "../src/connected-apps-measure.ts";
import { formatLabelMeasures, largestLabelCall, typicalLabelCall } from "../src/import-labels-measure.ts";
import { formatMadeSkillsMeasures } from "../src/learned-skills-measure.ts";
import { formatOnFileMeasures } from "../src/on-file-measure.ts";
import { PREFIX_LIMIT } from "../src/prompt.ts";
import { largestHubApps, reportPrefix, reportUncensoredPrefix, WITH_A_MAC, withHubApps } from "../src/prompt-measure.ts";
import { formatMessagePeopleMeasures, formatRecallMeasures, largestRecall, typicalRecall } from "../src/recall-measure.ts";

const report = (line: string): void => {
  // biome-ignore lint/suspicious/noConsole: the report is what this script is for.
  console.log(line);
};
// With the most Hub tool apps a person can add as well: their index line is bounded, and this holds CI to it.
const hubApps = largestHubApps();
const addable = withHubApps(ADDABLE, hubApps);
const apps = ["remote", ...hubApps.map((app) => app.id)];
report(`Against ${PREFIX_LIMIT}:`);
const OPTIONS = {
  testActions: true,
  hands: true,
  apps,
  sandbox: true,
  ledger: true,
  caps: ALL_COMMAND_CAPS,
  bundles: true,
  chats: true,
  folders: true,
  coreMemory: true,
  learnedSkills: true,
} as const;
// The loop runs its commands without the manual rule (`loopTool`), so the index it sends lacks the line about it.
const largest = syloCommandLine(OPTIONS, addable).withoutManualGate().index();
const browserIndex = syloCommandLine({ ...OPTIONS, inBrowser: true }, addable)
  .withoutManualGate()
  .index();
const code = reportPrefix(largest, [SYLO_TOOL], report, WITH_A_MAC, browserIndex);
// An Uncensored chat's prefix is the conversation's, with the core's one line swapped and the main thread's own lines left out, held to the same limit.
const uncensoredCode = reportUncensoredPrefix(largest, [SYLO_TOOL], report, WITH_A_MAC);
// Filing an import has a prompt of its own, outside any turn: measured apart, and held to no prefix limit, as it carries no tools or history.
for (const line of formatLabelMeasures(typicalLabelCall(), largestLabelCall())) {
  report(line);
}
// So has the brief's call after the notes change: one background call, outside any turn.
for (const line of formatComposeMeasures(typicalComposeCall(), largestComposeCall())) {
  report(line);
}
// What recall puts after a message sits outside the cached prefix: measured apart, against its own cap.
for (const line of formatRecallMeasures(typicalRecall(), largestRecall())) {
  report(line);
}
// And the people a message names, against their own cap, with the line about sensitive notes (food adds a sentence to it).
for (const line of formatMessagePeopleMeasures()) {
  report(line);
}
// So does the line naming the person's connected apps, against its own cap.
for (const line of formatConnectedAppsMeasures()) {
  report(line);
}
// And the skills your Sylo made for the person, named after a message where the account has learned skills, against their own cap.
for (const line of formatMadeSkillsMeasures()) {
  report(line);
}
// And the line a new task's first message carries for the Personal Info kept, against its own cap.
for (const line of formatOnFileMeasures()) {
  report(line);
}
// biome-ignore lint/style/noRestrictedGlobals: Node runs this script; nothing here reaches a Worker.
process.exitCode = Math.max(code, uncensoredCode);
