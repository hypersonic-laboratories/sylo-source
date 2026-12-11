# A failed step names the error code of its command

- **PR:** #4261
- **Rules:** 58 amended in place; capability `step_code` (`CAPS`), no new minor and no new rule number

A step that ends `failed` shows the person nothing about why, and a test or support read of a conversation can only say "that didn't work". With the capability `step_code`, a message turn's
`failed` step frame may carry `code` (a lowercase word of at most 32 characters: the command's error code, such as `not_asked` or `unknown_flag`). It is the field the content-free
`command.ran` log line already carries, so it holds no flag, value or result. It is dropped for a connection that did not say the capability, and a client that shows it shows it beside
the failed step. A step that ended another way (a stop, a timeout) carries none.
