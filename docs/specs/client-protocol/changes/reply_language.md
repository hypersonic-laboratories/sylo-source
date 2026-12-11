# Your Sylo writes in the language the person set the app to

- **PR:** #3331
- **Rules:** none added (no rule number is claimed); capability `reply_language` (`CAPS`), no new minor
- **Deep-gated:** no

A device that speaks `reply_language` tells your Sylo the language the person set the app to, with `language_set` and its `tag`: a BCP 47 tag such as `ko` or `es-419`, 2 to 35 characters of letters, digits and hyphens, the same shape as `hello.locale`.
The device sends it again after every `welcome`, and whenever the person changes the language. It asks nothing and is answered with nothing.
A connection that does not say `reply_language` is refused a `language_set` as a type it does not define (`unknown_frame`); an older device, which never sends it, works as it did.
Your Sylo keeps the primary language of the tag (`ko`) sealed in the person's own object (`core`, kind `language`), opened only under a key, and in memory while the session is open; it keeps no region and sends it to no device.
Only the lab loop mode keeps it and uses it: in any other mode the frame changes nothing and the prompt is as it was. In lab, the prompt of a turn, a task and a routine's run carries one line when the language is not English: the person reads that language and your Sylo writes to them in it, unless they write to it in another. A reply to a message follows the language the person wrote in, as it always did. Nothing else about the language is stored or logged.
