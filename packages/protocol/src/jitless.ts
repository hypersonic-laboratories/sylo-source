import * as z from "zod";

// Zod compiles each object schema into a function with `new Function`, after a probe for whether the page allows it. A page whose content policy
// forbids script evaluation reports that probe as a violation even though zod then falls back, so the web build imports this first (before any
// schema is made) and parses without the compiler.
z.config({ jitless: true });
