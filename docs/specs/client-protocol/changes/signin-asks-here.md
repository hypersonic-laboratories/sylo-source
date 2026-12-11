# A sign-in is asked on the device the person is using, and on no other

- **PR:** #2754
- **Rules:** 591 and 1018 amended in place; no new rule number, no wire change, no capability, no minor
- **Deep-gated:** yes

A sign-in request (rule 591) used to ask the backend for a `card` notification whoever was connected and in front, except while a vault connection was unlocked, so the phone was pushed while the person was in front of the web chat or another app. The ask now stays on the device in use: the edge weighs a request when the first two seconds of it have gone (as it did), and asks for the notification only when the request is still open, the level is not `transcendence` with `actsFirst` on a build that is not a store build, no client connection of the person's (a browser's companion connection included) is open, synced and not hidden (rule 1018), and no vault connection is unlocked (rule 1078).

A request still open when the last device in front goes hidden, closes or locks is weighed again two seconds after, so a person who walks away from the web chat is asked on their phone.

At `transcendence` with `actsFirst` no sign-in request asks the backend for anything: nothing waits on the person, and they are told after in the chat. Payment requests, cards and Vault requests keep rule 1018's "asked for whatever the state".

Also at `transcendence` with `actsFirst`, the server no longer hands a sign-in over, or waits on a card for it, for want of a device that says what it does with a request (the `signin_hold` capability, rule 593). With no full device connected at all the attempt ends at once with the existing `no_device` stop, which the task reads; with one connected that says nothing (an older key page, which signs in by itself all the same) no card is drawn and the attempt's own clock ends it with `no_device` if the device never answers.

Nothing about the frames changes; a client reads the same `signin` frames as before.
