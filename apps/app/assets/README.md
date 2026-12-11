# Where the creature media comes from

`creatures/` (the six animals' clips and stills), `stickers/` (the earned sticker images) and `art/empty/` (the empty-screen scenes) were
made for Sylo with image and video models hosted on [fal](https://fal.ai):

- Google's Nano Banana image edit models (`fal-ai/nano-banana-pro/edit`, and Nano Banana 2.1 Edit for the first masters): each
  creature's master image, from Sylo's own hedgehog mascot, and every pose and sticker from those masters.
- Kling O1 image-to-video (`fal-ai/kling-video/o1/image-to-video`): the clips, between two of those images.
- BiRefNet v2 (`fal-ai/birefnet/v2`, `fal-ai/birefnet/v2/video`) and Bria background removal (`fal-ai/bria/background/remove`): the
  cut-outs and the clips' mattes.

Every `.mp4` in `creatures/` and `mascot/` has a `.webm` (VP9) twin beside it, made by `tools/creature-media/webm.py` (and by `motion.py build` for a new clip); the Linux desktop app's web view has no H.264 decoder, so it plays the twins (`presence/media/WebClip.web.tsx`), and every other engine keeps the mp4. `node tools/creature-media/manifest.mjs` lists them in `presence/media/twins.ts`.

The `idle` and `greeting` clips of every species were made again on 2026-10-20 by `tools/creature-media/motion.py` (the prompts are in `motion-prompts.json`): Kling O1
image-to-video from the species' own idle still as both the first and the last frame, BiRefNet's mask of the result, framed to 540 px and composited onto the light and dark
pills. The idle (5 s or a little less) is the creature sitting calmly: it breathes, blinks and glances left and right, with its mouth still and its arms down; it loops with
no step at the loop point bigger than a breath's. The greeting (about 4 s) is a clear wave at the viewer that ends on the very frame the idle begins on, so it falls back to idle
with no seam. Both begin on the first frame of the idle clip they replace (the frame every state clip starts from and returns to), by blending the take's ends into it.
Several takes of each were made and the best chosen on contact sheets by a fresh reviewer (64 takes in all, about $32.6 of Kling time at $0.112 a second, plus the small BiRefNet masking charge). The script holds the settings and the request costs; it needs a fal key in the
environment to generate, and none to build the clips again from the raw clips and masks. The seasonal outfits (an idle and a wave per outfit and species) were taken out on the
same day: the avatar set is six creatures and nothing more, and a seventh or a variant means filming every state clip for it, so it is the owner's decision
(`apps/app/src/presence/avatar-set.test.ts`).
A second round (owner review, same day) made the fox's greeting again as a one-paw wave (its first was both paws at the cheeks, which read as a cheer), and the bunny's idle (it blinked every 0.8 s) and greeting (it winked) again; blinks and one-eye closures were counted per frame on both eyes, not only judged by eye. The prompts that made them are `greeting` v3 (bunny's greeting), v4 (the fox's) and `idle` v2 (the bunny's) in `motion-prompts.json`.
The owl's greeting before that date was the exception: none of Kling's takes held its eyes open through the wave, so it kept the clip first built from its own filmed `wave`.

The `covering`, `idle-to-covering` and `covering-to-idle` clips of every species were made again on 2026-12-03 by `tools/creature-media/covering.py` (prompts `covering`, `idle-to-covering` and `covering-to-idle` v1 in `motion-prompts.json`): the older loop let the creature lift its paws and peek. Nano Banana Pro drew a covered keyframe from each idle still (both paws flat over both eyes), Kling O1 filmed the loop from that keyframe back to itself and the two transitions between it and the idle still, and the clips were framed, composited and encoded as the idle's are, with the clear clip solved from the light and dark pills. Two takes of every clip (three for the hedgehog's loop) were judged on contact sheets by fresh reviewers, who counted every frame with an eye showing past the paws; any in a loop rejected the take.

Nothing in them is a third-party character, logo or brand. The models' output was framed, encoded and checked by hand; their use is
governed by each provider's terms (fal's, and those of the model's maker), so see those before reusing the files elsewhere.

Clips and stills are 540 px square (H.264 Main, 24 fps; WebP stills) and sticker images 640 px WebP with alpha, so they stay sharp at 3x
where they are drawn up to 200 pt. Generated for Sylo by the Sylo team. `tools/creature-media/` writes the app's manifests from these folders (`manifest.mjs` for
`creatures/`, `stickers.mjs` for `stickers/`): run it again after adding or changing a file.

## The Feed's topic icons

`topics/` holds 105 clay icons, one per key in `src/ui/topic-icons.ts`: the original 40 topics and 65 specific objects, each with the original topic
it stands for (the picture a client without it draws). They are in Sylo's own clay style, the same family as `clay/`, so the Feed looks like Sylo.
Each is a 256 px square WebP with alpha, 5 to 18 KiB, drawn at 32 to 48 pt (sharp up to 85 pt at 3x). `src/ui/topic-icon-assets.ts` registers the
files for the bundler; `src/ui/topic-icons.test.ts` checks that every key has a picture and a parent and that every picture has a key.

Made the way the `clay/` set was (the prompts in [`topic-prompts.md`](topic-prompts.md)):

- **Model:** FLUX.2 Klein 9B on fal (`fal-ai/flux-2/klein/9b`), 1024 x 1024 PNG, $0.006 per started megapixel, which bills a 1024 px image as 2 MP, so
  $0.012 an image. Three candidates a key, a fixed seed per key and candidate; the best of the three was picked on contact sheets.
- **Prompt:** `Soft 3D clay render icon of <concept>, <suffix>`, with the prefix and suffix byte for byte those of the `clay/` set (pastel sky blue,
  lilac pink, peach coral and cream; matte vinyl-toy material; soft even studio light; single object on plain white; no text, no outline). The
  concept is one object in one view with the one detail that makes it read at 32 pt; a natural accent (green leaf, gold coin, a football's black
  and white) only where the object needs it.
- **Matte:** Apple Vision's foreground instance mask (`VNGenerateForegroundInstanceMaskRequest`), as for `clay/`, which drops the render's own
  shadow and leaves a crisp alpha edge. Then the alpha is cleaned up (faint haze removed, the edge drawn in 1 px and softened), the object cropped
  and centred on a 256 px transparent square, sized so its visual size (the geometric mean of its sides) is 84% of the square and its long edge
  never passes 94%, so wide and tall objects weigh the same, and written as WebP (quality 88, lossless alpha).
- **Checked:** contact sheets of all 105 beside nine of the `clay/` set, on light and dark, and a sheet at the real 48 px, judged by a fresh
  reviewer for one family, legibility, style match, no two alike and clean edges. Keys that failed were redrawn with a sharper concept (23 keys, once or twice).
- **Cost:** 105 keys x 3 candidates and the redraws, 384 images in all, about $4.6.

Add a key by adding its row to `src/ui/topic-icons.ts` and `topic-icon-assets.ts`, its concept to `topic-prompts.md`, and its 256 px WebP to
`topics/`; the test fails until all of them agree.

## The brief's item pictures

`clay/brief/` holds the pictures the chat's Brief card puts at the start of each item, one per kind (`features/chat/ui/brief-art.ts`), at 192 px so they stay crisp at
36 pt on a 3x phone:
- `appointment`, `table`, `flight`, `price`, `inbox` and `people` are the Hub's 1024 px masters of the `clay/` set (`apps/hub/art/clay-task-*`, `clay-people`), scaled down.
- `parcel` is new (Nov 26). It was drawn with FLUX.2 Klein 9B on fal (`fal-ai/flux-2/klein/9b`, 1024 px, three candidates at seed 5203, $0.012 each), with the topic icons'
  prefix and suffix byte for byte around "a chunky rounded cardboard shipping box with its top flaps closed by a wide strip of tape and a small blank shipping label on
  its front side, seen at a slight angle". It was matted with Apple Vision's foreground instance mask (`apps/hub/scripts/matte.swift`) and framed as the topic icons
  are (visual size 84% of the square, long edge at most 94%). Its 1024 px master is `apps/hub/art/clay-parcel.webp`. An earlier round with a ribbon bow read as a gift
  and was dropped.

## The phone cards' pictures

`clay/text.webp` and `clay/call.webp` (192 px, alpha) head the chat's phone cards: a text Sylo drafted for you, a call it set up for you, and a call it makes for you
(`features/chat/cards/phone/art.ts`). New on Nov 27, made as `parcel` was: FLUX.2 Klein 9B on fal, 1024 px, three candidates each ($0.012 an image), with the topic icons'
prefix and suffix byte for byte around
- `call` (seed 6111): "a chunky rounded retro desk telephone with its curved handset resting across the top and a round rotary dial on its front, seen at a slight
  angle";
- `text` (seed 6201): "a single chubby rounded speech bubble with a short tail at its lower left and three round typing dots across its middle".

Matted with Apple Vision's foreground instance mask, framed as the topic icons are. A first round for `call`, a lone handset, was tall and thin and read faint at
40 pt, so it was dropped for the desk phone. The 1024 px masters are `apps/hub/art/clay-call.webp` and `clay-text.webp`. Judged on a sheet beside `inbox` and
`parcel`, on white, dark and the sky's blue, at 192 and 80 px.

## The delete ask's picture

`clay/delete.webp` (192 px, alpha) heads an ask to delete something (`features/chat/asks/preview-art.ts`). New on Dec 4, made as `call` and `text` were:
FLUX.2 Klein 9B on fal, 1024 px, three candidates ($0.012 an image), with the topic icons' prefix and suffix byte for byte around "a chunky rounded swing-top
waste bin with a domed lid and a few soft vertical ridges down its sides, seen at a slight angle" (seed 7302, picked; 7301 was the same bin with a lilac rim) and
"a chunky rounded pedal bin with its round lid tipped slightly open and a crumpled ball of paper resting on the rim" (seed 7311, dropped: it read as a jar).
Matted with Apple Vision's foreground instance mask, framed as the topic icons are. The 1024 px master is `apps/hub/art/clay-delete.webp`. Judged on white,
dark and the sky's blue, at 192 and 80 px. The recycle arrows (`topics/recycle`) were not used: they say the thing comes back.

## The written pieces' pictures

A written piece in the chat (an email, a message, a note, a post, a document: `features/chat/ui/quote-art.ts`) heads with one picture per kind at 40 pt, all
from the app's own sets, so none was drawn for it: the inbox (`clay/brief/inbox.webp`), the speech bubble (`clay/text.webp`), the pencil and ruler
(`topics/design.webp`) for a note, the laid-out page (`topics/newspaper.webp`) for a post, and `clay/doc.webp`, a scroll, for a document. `doc` is the Hub's
1024 px master of `clay/tool-log` (`apps/hub/art/clay-tool-log.webp`) scaled down to 192 px. The note and the post borrow topic pictures for now.

## The answers' pictures

An answer laid out in the chat heads its card with a picture from the app's own sets (`features/chat/ui/answer-art.ts`): the plane (`topics/plane.webp`)
over a list of flights, a bed (`clay/hotel.webp`) over places to stay, and the map (`topics/map.webp`) over a place. `hotel` is the Hub's 1024 px master of
`clay/task-hotel` (`apps/hub/art/clay-task-hotel.webp`) scaled down to 192 px, so it stays crisp at 40 pt on a 3x phone. None was drawn for it.

## Where your Sylo lives

`clay/home-computer.webp`, `clay/home-cloud.webp` and `clay/home-other.webp` are the pictures of the choice of where your Sylo lives: the
hedgehog peeking over a laptop, sitting on a cloud with a face, and beside a desktop computer. Each is a 384 px square WebP with alpha (sharp
up to 128 pt at 3x). Made as the topic icons were: FLUX.2 Klein 9B (`fal-ai/flux-2/klein/9b`) drew each scene with the `clay/` prefix and
suffix, FLUX.2 Klein's edit model then put Sylo's own hedgehog in it from the mascot still, and Apple Vision's foreground mask, the same
clean-up and the same framing (visual size 84% of the square, the long edge at most 94%) made the cut-outs. Near-white was tinted to the set's
cream. Judged on contact sheets beside the `clay/` set, on light and dark.
