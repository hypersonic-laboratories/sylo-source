#!/usr/bin/env python3
"""Makes the Hub's pictures (apps/hub/content/*/*/picture.webp, and each story's card art) from the app's own clay set, at the resolution phones need.

    python3 -I apps/hub/scripts/pictures.py

The Hub has no art of its own: every picture is an object of the one clay set the whole app is drawn in (`clay/`, `topics/`, `creatures/` of apps/app/assets), so the Hub
looks like the rest of Sylo. The app's clay sprites are small (64 to 256 px, drawn at 32 to 48 pt), too small for a Hub picture drawn at 92 to 128 pt on a 3x phone, so the
objects a Hub picture or story shows are taken from `apps/hub/art/`: the same sprites brought up to 1024 px by `upscale-art.py` (see `apps/hub/art/README.md`). An entry's
picture is its object at 512 px, on no background: the app draws the soft wash under it, light or dark (a soul's is its clay object in `art/souls/` at 540 px, with its own saturated ground: the Hub draws it in a round frame). A story's card art is made here too: a few of those objects set on a transparent card, 4x the card's points (1344 by 944 px), with the drop shadow
the Hub's mockups give them, so the card's wash is the app's to draw in either scheme.

The same files come out each time (nothing is drawn from a clock or a seed), so a change of a picture is a change of this file or of the app's assets.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
CONTENT = HERE.parent / "content"
ASSETS = HERE.parents[1] / "app" / "assets"
ART = HERE.parent / "art"

# entry -> the asset it shows, under apps/app/assets
PICTURES: dict[str, str] = {
    "apps/meeting-notes": "clay/step-log.webp",
    "apps/remote": "clay/code.webp",
    "skills/audit": "clay/ask-first.webp",
    "skills/book-a-flight": "clay/task-flight.webp",
    "skills/book-a-hotel": "clay/task-hotel.webp",
    "skills/book-a-table": "clay/task-table.webp",
    "skills/cancel-a-subscription": "topics/recycle.webp",
    "skills/check-in-for-a-flight": "topics/plane.webp",
    "skills/move-from-muse": "clay/people.webp",
    "skills/pack-for-a-trip": "topics/sun.webp",
    "skills/prep-a-meeting": "topics/calendar.webp",
    "skills/remind-me": "clay/task-appointment.webp",
    "skills/reply-for-me": "clay/chats.webp",
    "skills/return-an-order": "clay/move.webp",
    "skills/standup-my-sessions": "clay/tool-log.webp",
    "skills/tidy-my-inbox": "clay/task-inbox.webp",
    "skills/watch-a-price": "clay/task-price.webp",
}

# The twenty souls: each is one clay object on its own saturated ground (`art/souls/<id>.webp`, 1024 px, see `art/README.md`), 540 px square here, not an avatar's creature.
SOULS = (
    "analyst", "archivist", "bookkeeper", "butler", "calm", "chief-of-staff", "coach", "deadpan", "diplomat", "editor",
    "language-partner", "local-guide", "old-friend", "plain-english", "skeptic", "sounding-board", "sous-chef", "storyteller", "straight-talker", "tutor",
)
SOUL_PICTURE = 540

# A story's card is 336 by 236 points, drawn at four times that; an entry's picture is PICTURE px square.
CARD_W, CARD_H, SCALE = 336, 236, 4
PICTURE = 512
SHADOW = (60, 50, 110, int(255 * 0.22))


def master(path: str) -> Path | None:
    """The 1024 px master of a clay sprite ("clay/task-table.webp" -> art/clay-task-table.webp), when it has one."""
    found = ART / path.replace("/", "-")
    return found if found.exists() else None


def asset(path: str) -> Image.Image:
    return Image.open(master(path) or ASSETS / path).convert("RGBA")


def shadowed(sprite: Image.Image, blur: float, dy: float) -> Image.Image:
    """The sprite with a soft drop shadow under it (CSS `drop-shadow(0 dy blur colour)`), on a canvas big enough for both."""
    pad = int(blur * 3 + dy + 4)
    canvas = Image.new("RGBA", (sprite.width + 2 * pad, sprite.height + 2 * pad), (0, 0, 0, 0))
    alpha = Image.new("L", canvas.size, 0)
    alpha.paste(sprite.getchannel("A"), (pad, pad + int(dy)))
    alpha = alpha.filter(ImageFilter.GaussianBlur(blur / 2))
    tint = Image.new("RGBA", canvas.size, SHADOW[:3] + (0,))
    tint.putalpha(alpha.point(lambda v: v * SHADOW[3] // 255))
    canvas.alpha_composite(tint)
    canvas.alpha_composite(sprite, (pad, pad))
    return canvas


def place(card: Image.Image, path: str, width: float, left: float, top: float, turn: float = 0) -> None:
    """One clay object `width` points wide with its top left corner at (left, top), turned `turn` degrees clockwise about its middle."""
    source = asset(path)
    size = round(width * SCALE)
    sprite = source.resize((size, round(size * source.height / source.width)), Image.Resampling.LANCZOS)
    if turn:
        sprite = sprite.rotate(-turn, resample=Image.Resampling.BICUBIC, expand=True)
    sprite = shadowed(sprite, 20 * SCALE / 2, 14 * SCALE / 2)
    # the sprite was grown by its shadow's padding and by its turn: keep its middle where the unturned one's would be
    cx = (left + width / 2) * SCALE
    cy = (top + width * source.height / source.width / 2) * SCALE
    card.alpha_composite(sprite, (round(cx - sprite.width / 2), round(cy - sprite.height / 2)))


def empty() -> Image.Image:
    return Image.new("RGBA", (CARD_W * SCALE, CARD_H * SCALE), (0, 0, 0, 0))


def remote() -> Image.Image:
    card = empty()
    place(card, "clay/code.webp", 190, CARD_W / 2 - 95, 20)
    place(card, "clay/home-computer.webp", 80, CARD_W - 36 - 80, 24, 8)
    place(card, "clay/ask-first.webp", 66, 30, 88, -8)
    return card


def table() -> Image.Image:
    card = empty()
    place(card, "clay/task-table.webp", 168, CARD_W / 2 - 84, 20)
    place(card, "clay/people.webp", 62, CARD_W - 44 - 62, 40, 8)
    place(card, "topics/food.webp", 66, 34, 96, -7)
    return card


def flight() -> Image.Image:
    card = empty()
    place(card, "topics/plane.webp", 184, CARD_W / 2 - 92, 34)
    place(card, "topics/map.webp", 64, CARD_W - 46 - 64, 26, 7)
    place(card, "clay/ask-first.webp", 54, 36, 96, -8)
    return card


def butler() -> Image.Image:
    card = empty()
    for name, size, left, top in (("butler", 118, 38, 44), ("coach", 100, 196, 30), ("straight-talker", 84, 168, 116)):
        still = Image.open(ART / "souls" / f"{name}.webp").convert("RGBA").resize((round(size * SCALE),) * 2, Image.Resampling.LANCZOS)
        # the round edge is drawn at four times the size and brought down, so it is smooth: a mask drawn at the sprite's own size has a stair-stepped edge
        grow = 4
        disc = Image.new("L", (still.width * grow, still.height * grow), 0)
        ImageDraw.Draw(disc).ellipse((0, 0, still.width * grow - 1, still.height * grow - 1), fill=255)
        disc = disc.resize(still.size, Image.Resampling.LANCZOS)
        still.putalpha(ImageChops.multiply(still.getchannel("A"), disc))
        sprite = shadowed(still, 20 * SCALE / 2, 14 * SCALE / 2)
        card.alpha_composite(sprite, (round((left + size / 2) * SCALE - sprite.width / 2), round((top + size / 2) * SCALE - sprite.height / 2)))
    return card


STORIES = {"apps/remote": remote, "skills/book-a-flight": flight, "skills/book-a-table": table, "souls/butler": butler}


def main() -> None:
    for entry, source in PICTURES.items():
        out = CONTENT / entry / "picture.webp"
        if master(source):
            asset(source).resize((PICTURE, PICTURE), Image.Resampling.LANCZOS).save(out, "WEBP", quality=90, alpha_quality=100, method=6)
        else:
            out.write_bytes((ASSETS / source).read_bytes())
    for soul in SOULS:
        picture = Image.open(ART / "souls" / f"{soul}.webp").convert("RGB").resize((SOUL_PICTURE, SOUL_PICTURE), Image.Resampling.LANCZOS)
        picture.save(CONTENT / "souls" / soul / "picture.webp", "WEBP", quality=90, method=6)
    for entry, make in STORIES.items():
        make().save(CONTENT / entry / "story.webp", "WEBP", quality=92, alpha_quality=100, method=6)


if __name__ == "__main__":
    main()
