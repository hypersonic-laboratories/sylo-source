# An app's numbers, and an app answer that always arrives

- **PR:** #3609
- **Rules:** 1097 added; rule 2 amended in place; capability `pod_app_numbers` (`CAPS`), no new minor
- **Deep-gated:** no

The strict JSON of rule 2 takes only whole numbers, which a weather answer (a temperature, a latitude) is not: the frame was refused whole by the receiver, so the call was never answered and the screen waited out
the bridge's 75 second deadline. An app's data is not the protocol's, so the `args` of an `app_call` and the `result` of an `app_result` may now hold any finite number on a connection that said `pod_app_numbers`;
everything else stays strict. The server checks that the text of an `app_result` it sends reads back strictly (fractions allowed there) and otherwise answers the call `invalid`; an answer over 120 KiB (the frame
limit leaves no more room than that; the bridge's 256 KiB is only the limit of the arguments now) is answered `too_large`. A connection without the capability is told an answer with a fraction as `invalid`, at
once. A client that cannot read an `app_result` but can read its `call` fails that call with `invalid` at once, instead of waiting.

A hello may now name 80 capabilities (it was 72: the named capabilities filled the places). The limit is `MAX_HELLO_CAPS`; the attachment's 2 KiB still holds the 80 with the longest places (`caps-wire.test.ts`).
