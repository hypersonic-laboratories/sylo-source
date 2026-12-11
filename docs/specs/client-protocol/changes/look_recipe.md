# A recipe for the picture behind the app, asked of your Sylo

- **PR:** #4916
- **Rules:** 1116 added; capability `look_recipe` (`CAPS`), no new minor; `MAX_HELLO_CAPS` 96 to 104
- **Deep-gated:** yes

A person who has chosen a picture of their own as the app's background can ask their Sylo to enhance how it is treated. The device sends
`look_recipe_ask` (`ask`, `brief`, `picture`): what it measured of the picture and a small copy of it (at most 61440 bytes). Your Sylo answers the
asking connection alone with `look_recipe_result`: a `recipe` (numbers and colours: `blur`, `dark`, `light`, `grain`, `dither`, `tint`, `focal`, and a
`note` of one line), or one fixed `code` (`busy`, `no_keys`, `unavailable`, `out_of_sparks`, `failed`).

The recipe is advice. The device reads it by its own rules and holds every number to the picture's readable minimum, as it holds the person's own
sliders, so no answer can make the app hard to read. The copy and the measurements are given to the model for the one answer and kept nowhere; the
ask is no message and enters no thread. A connection asks at most 6 times a minute, and an answer takes at most 18000 ms.

A connection that did not say the capability is refused the ask with `unknown_frame` and is never sent the result; the app then shows no button.
A companion's ask (the person's own signed-in browser) is answered as a device's is.

A hello may now name 104 capabilities (it was 96: the named capabilities filled the places). The limit is `MAX_HELLO_CAPS`, and an edge published
before this change refuses a hello that names more than 96; the connection's 2 KiB attachment still holds the 104 with the longest places
(`caps-wire.test.ts`: about 1.1 KiB), so the edge ships before an app that names `look_recipe` (`docs/ops/release-order.md`).
