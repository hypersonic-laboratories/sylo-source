# High-resolution clay masters for the Hub

The Hub's pictures and story cards are drawn at up to 128 pt (pictures) and 445 pt (cards), so up to 384 to 1344 px on a 3x phone or a wide desktop. The app's own clay
sprites (`apps/app/assets/clay/`, `topics/`) are 64 to 256 px, drawn in the app at 32 to 48 pt, and blur at that size. Each file here is one of those sprites, the same
object in the same style and framing, brought up to 1024 px square (WebP with alpha). `apps/hub/scripts/pictures.py` builds every Hub picture (512 px, a soul's 540 px) and story card (1344 by 944 px)
from them; the app's own copies are unchanged.

Made by `apps/hub/scripts/upscale-art.py`: the sprite on plain white, sent to fal's Recraft Crisp Upscale (`fal-ai/recraft/upscale/crisp`, 4x; chosen over aura-sr, esrgan and
clarity-upscaler on task-table, which gave halos, smoothness or hallucinated texture), matted with Apple Vision's foreground instance mask (`matte.swift`, as the clay set was;
a part of the sprite's own matte that Vision took for the white behind it is kept), its mean colour set back to the sprite's, written as WebP quality 92. Nothing is drawn
anew, so each master is the same object as its sprite. The original 1024 px renders of the clay set are not in the repo.

| File | From (apps/app/assets) | Size of the sprite |
|---|---|---|
| `clay-task-flight`, `-hotel`, `-table`, `-tickets`, `-appointment`, `-inbox`, `-price` | `clay/task-*.webp` | 64 px |
| `clay-chats`, `clay-tool-log` | `clay/` | 80 px |
| `clay-context`, `clay-move`, `clay-people`, `clay-ask-first` | `clay/` | 112 px |
| `clay-home-computer` | `clay/home-computer.webp` | 384 px |
| `topics-laptop`, `-recycle`, `-plane`, `-sun`, `-travel`, `-calendar`, `-shop`, `-map`, `-food` | `topics/` | 256 px |

`souls/<id>.webp` (1024 px, opaque) are the twenty Souls' own pictures: one clay object each (a service bell, a whistle, two mugs...) on its own saturated ground, drawn by an image model
from the clay set above as the style reference, with one fixed setup (soft light from the upper left, a slight three-quarter view, a contact shadow, one object, no text). Each is then scaled
about its object so that all twenty fill the same share of the frame and sit in the middle of the round crop the Hub draws them in. They are not the creatures' avatars, which a person picks for their Sylo.

`clay-code.webp` (1024 px, alpha) is the one master that is not an upscale: the Code app's picture, rendered by `scripts/render-code-art.py` (Blender, Cycles) from the Chat tab
glyph's own bubble outline and a prompt, both in `art/code-src/`, inflated and lit like the clay set. Two stray slivers at the tail's neck, where the inflated outline folds on itself,
were median-filled in the written file.

`clay-parcel.webp` (1024 px, alpha) is not an upscale either: a parcel drawn for the chat's Brief card with the topic icons' prompt and model (FLUX.2 Klein 9B), matted with
`scripts/matte.swift` and framed as they are. How it was made is in `apps/app/assets/README.md` ("The brief's item pictures").

`clay-call.webp` and `clay-text.webp` (1024 px, alpha) are drawn the same way: a desk telephone and a speech bubble for the chat's phone cards
(`apps/app/assets/README.md`, "The phone cards' pictures").
