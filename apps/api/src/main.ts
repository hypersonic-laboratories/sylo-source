// The image's default command: the open edition. `node dist/main.js` serves it, and with `migrate` applies the migrations and exits (`run.ts`);
// the commercial edition starts only from its own entry, named by the deployment that runs it.
import { openEdition } from "./edition-open.ts";
import { run } from "./run.ts";

await run(openEdition());
