# A Hub tool app asks Sylo's AI with a schema, or holds a conversation (`ai.ask`, `ai.chat`)

- **PR:** #2526
- **Rules:** 15, 17, 18, 21

Rule 15: the manifest is `1` or `2`; a `2` has the same members, and its app is given the AI as `ai.ask(instruction, input, options)` and `ai.chat(messages, options)` in place of
`ai(instruction, input)`. Rule 18: `ask` takes an instruction of 1 to 4000 characters and an input, together at most 24000; `chat` takes 1 to 32 messages `{role, content}`,
`user` or `assistant`, first and last `user`, at most 24000 characters in all; either may take `schema`, a JSON Schema in the app schema subset (types, `enum`, `maxLength`,
`minimum`, `maximum`, `items`, `maxItems`, `properties`, all required, nothing else; depth 5, 128 nodes, 8192 bytes), and then answers the parsed JSON value, or refuses `invalid`
when the answer is not JSON or does not match, with no second call. The model is the person's main model at the moment of the call, never one the app names, and never Sylo's in
place of theirs when theirs fails (client protocol, rule 924). An AI refusal the app can catch is a `SyloError` whose message is one of `too_large`, `rate_limited` (optionally
followed by ` retry_after=` and whole seconds), `invalid`, `out_of_sparks`, `model_unavailable`, `provider_unavailable` or `content_refused`; the call goes on. An app makes at most 8
AI calls a tool call (3 for a manifest 1 app), 60 a minute and 2000 a UTC day; the 200 a day is gone. Only a refusal before the request left (no model, the Sparks or the account's day spent, or the person's own provider no longer offered) gives back the app's day and its
minute; a call that left counts toward both whatever it came back with (`content_refused`, `provider_unavailable` and a provider's `rate_limited` included), so an app cannot loop on
a refusal. A refusal that is Sylo's or the provider's does not count as a failed run (rule 21). Rule 17: a manifest 2 app is given the object of rule 18 under the same limits. Rule 21: a run whose AI call was refused for a reason
that is not the app's counts for neither side. No wire change: the manifest number is the version of the app's API, and a reader that knows only manifest 1 holds a manifest 2 app.
