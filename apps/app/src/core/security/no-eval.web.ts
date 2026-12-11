// The web build is served under a content policy that forbids evaluating strings as script, so its schemas parse without zod's compiler. This runs
// before any schema is made: index.ts imports it first. The phones' file (no-eval.ts) does nothing.
import "@sylo/protocol/jitless";
