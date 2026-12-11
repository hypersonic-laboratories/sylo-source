# `sylo browser signin --texted`: a code texted to the person's phone is asked for, not looked for

- **PR:** #2819
- **Rules:** the rule for `sylo browser signin` (change `browser-signin`) amended in place: flag `--texted`; no new wire op; capability `signin_code_ask` (client protocol change `signin_code_ask`); deep-gated

`sylo browser signin [--sent-to <address>] [--as <account>] [--by-code] [--texted]`. `--texted` (boolean) says the page says the code went to the person's phone by
text (texted, SMS, a text message, a number ending in some digits). It changes only how the person is asked: when the attempt reaches a code field, the code's
request opens with no look in their mail (a look could never find it and would hold the attempt three minutes), the device is still asked first (a seed for the
site answers by itself), and the attempt waits on the person with the live line "Waiting for the code the site texted you", with no clock of the attempt's own, until the code is
filled, they choose Not now, or the task ends. The task's wait on the person keeps the browser watch's clock (change `hand-over-says-what-to-do`): asked once more at ten
minutes, in words that ask for the code, and stopped at twenty (I1). The task's update carries `codeAsk: "texted"`, which the device in use draws as one card at every level. The code
they type in the chat is taken by your Sylo before any run reads it and filled into that request as before. A page that says it texted a code when it did not gets
the person asked and nothing else: `--texted` fills nothing the person did not type or the Vault did not hold.

Lab alone, as staging runs it (`LoopMode.readsTextedCode`): there the flag is honoured, and the flow also reads the code step's own words (`saysTexted`: "texted",
"sent an SMS", "a code sent to your phone", a masked number with "sent"; never a page that names an email the code went to) and takes the same path without the
flag. In the default mode `--texted` changes nothing and every code is looked for in the mail as before. Only the lab browser prompt names the flag.
