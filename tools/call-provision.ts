// `pnpm call:provision`: makes our Telnyx assistant for an environment, or puts the definition in code over the one it has, then reads it back
// and checks that Telnyx kept retention and recording off. The definition is apps/edge/src/phone/assistant.ts; this only runs it.
//
//   pnpm call:provision --origin https://<edge>                            make one; prints its id for TELNYX_ASSISTANT_ID
//   pnpm call:provision --origin https://<edge> --assistant <id>           update that one
//   pnpm call:provision --origin https://<edge> --assistant <id> --verify  read it back and check it, changing nothing
//   pnpm call:provision --origin https://<edge> --line <connection id>     read the app's numbers and the Integration Secret
//   pnpm call:provision --origin https://<edge> --print                    print the definition, send nothing
//
// Staging's origin is the deployment table's STAGING_EDGE_ORIGIN (packages/protocol/src/deployments.ts), which `pnpm call:staging` passes.
//
// The API key comes from the environment variable TELNYX_API_KEY, read without showing it (docs/ops/secrets.md), never from the command line.
// The Integration Secret the assistant names (`sylo-call-llm`, holding TELNYX_LLM_SECRET) is made in Telnyx's portal first. Every line printed
// is one of the plain forms below, which `pnpm call:staging` reads; none holds a secret.

import { parseArgs } from "node:util";
import { assistantDefinition, provisionAssistant, verifyAssistant } from "../apps/edge/src/phone/assistant.ts";
import { callNumbersValue, LLM_SECRET_REF } from "../apps/edge/src/phone/config.ts";
import { TelnyxError, TelnyxLine, TelnyxPrivacyError } from "../apps/edge/src/phone/telnyx.ts";

const USAGE = "pnpm call:provision --origin https://<edge> [--assistant <id> [--verify]] [--line <connection id>] [--voice <voice id>] [--print]";

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    assistant: { type: "string" },
    voice: { type: "string" },
    line: { type: "string" },
    verify: { type: "boolean", default: false },
    print: { type: "boolean", default: false },
  },
  strict: true,
});

const origin = values.origin ?? "";
if (!/^https:\/\/[a-z0-9.-]+$/u.test(origin)) {
  fail(`Give the edge's https origin, with nothing after it.\n${USAGE}`);
}
const input = { edgeOrigin: origin, ...(values.voice === undefined ? {} : { voice: values.voice }) };

if (values.print) {
  process.stdout.write(`${JSON.stringify(assistantDefinition(input), null, 2)}\n`);
  process.exit(0);
}
if (values.verify && values.assistant === undefined) {
  fail(`--verify reads the assistant --assistant names.\n${USAGE}`);
}
if (values.line !== undefined && !/^[A-Za-z0-9_-]{1,128}$/u.test(values.line)) {
  fail(`--line takes the Voice API application's id.\n${USAGE}`);
}

const apiKey = process.env.TELNYX_API_KEY ?? "";
if (apiKey === "") {
  fail("Set TELNYX_API_KEY in this shell first, without showing it (docs/ops/secrets.md).");
}

/** The app's pool and whether Telnyx holds our Integration Secret: two lines `pnpm call:staging` reads, or the reason there is no pool. */
async function readLine(line: TelnyxLine, connectionId: string): Promise<void> {
  const secret = await line.hasIntegrationSecret(LLM_SECRET_REF);
  process.stdout.write(`Integration Secret ${LLM_SECRET_REF}: ${secret ? "found" : "missing"}\n`);
  const pool = callNumbersValue(await line.numbers(connectionId));
  if (!pool.ok) {
    fail(`No pool: ${pool.problem}.`);
  }
  process.stdout.write(`CALL_NUMBERS=${pool.value}\n`);
  if (!secret) {
    process.exit(1);
  }
}

try {
  const line = new TelnyxLine(apiKey, (url, init) => fetch(url, init));
  if (values.line !== undefined) {
    await readLine(line, values.line);
    process.exit(0);
  }
  if (values.verify) {
    const checked = await verifyAssistant(line, values.assistant ?? "", origin);
    if (!checked.ok) {
      fail(`Not as it should be: ${checked.problem}. Don't use this assistant's id.`);
    }
    process.stdout.write(`Checked the assistant: ${checked.id}\n`);
    process.exit(0);
  }
  const result = await provisionAssistant(line, { ...input, ...(values.assistant === undefined ? {} : { existing: values.assistant }) });
  if (!result.ok) {
    fail(`Not provisioned: ${result.problem}. Don't use this assistant's id.`);
  }
  process.stdout.write(`${result.made ? "Made" : "Updated"} the assistant: ${result.id}\n`);
} catch (error) {
  if (error instanceof TelnyxError || error instanceof TelnyxPrivacyError) {
    fail(error.message);
  }
  throw error;
}
