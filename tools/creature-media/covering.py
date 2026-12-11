#!/usr/bin/env python3
"""Makes each creature's three covering clips, `covering` (a loop), `idle-to-covering` and `covering-to-idle`, the way motion.py makes idle and greeting.

    FAL_KEY=... python3 tools/creature-media/covering.py keyframe [--species fox] [--take a] [--work DIR]
    FAL_KEY=... python3 tools/creature-media/covering.py generate --kind covering|idle-to-covering|covering-to-idle [--species fox] [--take a] [--variant v1] [--work DIR]
    python3 tools/creature-media/covering.py build --kind covering|idle-to-covering|covering-to-idle [--species fox] [--take a] [--cover-take a] [--work DIR]

`keyframe` has Nano Banana Pro edit draw the covered pose from the species' idle still (both paws flat over both eyes, no eye showing); the one picked is copied to
`<species>-cover-key.png` in --work. `generate` runs Kling O1 between the idle still and that keyframe (idle-to-covering and covering-to-idle) or from the keyframe back to
itself (the loop), then BiRefNet's mask. `build` (no key) frames them as motion.py does onto the light and dark pills and writes the clear clip too (colour premultiplied on
black above, alpha as grey below, both solved from the two pills), each with its WebM twin and still. Build `covering` first: its first frame is the rest the two transitions
end and start on, so the three join to the bit. The loop and both transitions are cut where the creature is back at rest or has arrived, as motion.py's are.
"""
import argparse
import base64
import os
import subprocess
import sys
import time
from pathlib import Path

import motion as M
from webm import twin

KINDS = {"covering": 5, "idle-to-covering": 3, "covering-to-idle": 3}
FRAMES = {"covering": 120, "idle-to-covering": 72, "covering-to-idle": 72}
NANO = "fal-ai/nano-banana-pro/edit"
NANO_COST = 0.15
KEY_PROMPT = (
    "Edit this image. The same plush {NAME} now plays peekaboo: it raises BOTH {ARMS} and presses them flat over its face so that both of its eyes are completely hidden behind them. "
    "No eye, eyelid, pupil or eye-shine is visible anywhere, and there is no gap between the {ARMS} through which an eye could show: the {ARMS} overlap in the middle and cover everything from the "
    "brow to below the eyes. The {ARMS} are the ones from the picture, same fur and colour. Everything else stays exactly as in the picture: the body, belly, feet, ears or head shape, "
    "the soft shadow, the plain warm light grey background, the framing and the size. No text, no extra objects."
)
LIFT = {"hedgehog": 4}


def cover_prompt(sp: str) -> str:
    return KEY_PROMPT.replace("{NAME}", M.NAMES[sp]).replace("{ARMS}", M.ARMS[sp])


def idle_uri(root: Path, sp: str, work: Path) -> str:
    from PIL import Image

    p = work / f"{sp}-start.png"
    Image.open(root / sp / "idle.light.webp").convert("RGB").resize((1080, 1080), Image.LANCZOS).save(p)
    return "data:image/png;base64," + base64.b64encode(p.read_bytes()).decode()


def uri_of(p: Path) -> str:
    return "data:image/png;base64," + base64.b64encode(p.read_bytes()).decode()


def keyframe(sp: str, take: str, root: Path, work: Path, key: str) -> float:
    work.mkdir(parents=True, exist_ok=True)
    rid, res = M.fal_run(key, NANO, {"prompt": cover_prompt(sp), "image_urls": [idle_uri(root, sp, work)], "num_images": 1, "output_format": "png", "resolution": "1K", "aspect_ratio": "1:1"})
    M.fetch(res["images"][0]["url"], work / f"{sp}-cover-key-{take}.png")
    with open(work / "ledger.txt", "a") as f:
        f.write(f"{time.strftime('%F %T')} {sp}-cover-key-{take} nano-banana-pro ${NANO_COST:.3f} (request {rid})\n")
    return NANO_COST


def generate(sp: str, kind: str, take: str, variant: str, root: Path, work: Path, key: str) -> float:
    work.mkdir(parents=True, exist_ok=True)
    idle, cover = idle_uri(root, sp, work), uri_of(work / f"{sp}-cover-key.png")
    start, end = {"covering": (cover, cover), "idle-to-covering": (idle, cover), "covering-to-idle": (cover, idle)}[kind]
    seconds = KINDS[kind]
    tag = f"{sp}-{kind}-{take}"
    rid, res = M.fal_run(key, M.KLING, {"prompt": M.prompt(sp, kind, variant), "start_image_url": start, "end_image_url": end, "duration": str(seconds)})
    video = res["video"]["url"]
    M.fetch(video, work / f"{tag}-kling.mp4")
    rid2, res2 = M.fal_run(
        key,
        M.BIREFNET,
        {"video_url": video, "model": "General Use (Light)", "operating_resolution": "2048x2048", "output_mask": True, "refine_foreground": True, "video_output_type": "X264 (.mp4)", "video_quality": "maximum"},
    )
    M.fetch(res2["mask_video"]["url"], work / f"{tag}-mask.mp4")
    cost = M.KLING_PER_SECOND * seconds
    with open(work / "ledger.txt", "a") as f:
        f.write(f"{time.strftime('%F %T')} {tag} variant={variant} kling {seconds}s ${cost:.3f} (request {rid}) + birefnet (request {rid2})\n")
    return cost


def enc(path: Path, frames: list, rest_from: int | None) -> None:
    h, w = frames[0].shape[:2]
    keys = "eq(n,0)" if rest_from is None else f"eq(n,0)+eq(n,{rest_from})"
    cmd = [
        "ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(M.FPS), "-i", "-",
        "-c:v", "libx264", "-preset", "veryslow", "-profile:v", "main", "-qp", str(M.LOOP_QP), "-force_key_frames", f"expr:{keys}", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(path),
    ]  # fmt: skip
    subprocess.run(cmd, input=b"".join(f.tobytes() for f in frames), check=True)


def blend_end(frame, rest, w, np):
    dy, dx = M.head_offset(frame, rest)
    return M.head_shift(frame, round(dy * min(1.0, 2 * w)), round(dx * min(1.0, 2 * w))) * (1 - w) + rest * w


def blend_start(frame, rest, w, np):
    dy, dx = M.head_offset(frame, rest)
    m = min(1.0, 2 * (1 - w))
    return rest * (1 - w) + M.head_shift(frame, round(dy * m), round(dx * m)) * w


def smooth(k: float) -> float:
    return k * k * (3 - 2 * k)


def clear_frames(light: list, dark: list, np) -> list:
    """Stacked alpha, solved per pixel from the two pills: C = a F + (1 - a) P for both, so a = 1 - (Cl - Cd) / (Pl - Pd) and the premultiplied colour is Cd - (1 - a) Pd."""
    pl, pd = np.array(M.THEMES["light"], np.float32), np.array(M.THEMES["dark"], np.float32)
    out = []
    for l, d in zip(light, dark):
        l, d = l.astype(np.float32), d.astype(np.float32)
        a = np.clip(1 - ((l - d) / (pl - pd)).mean(-1), 0, 1)
        a = np.where(a < 0.02, 0, np.where(a > 0.98, 1, a))
        col = np.clip(d - (1 - a[..., None]) * pd, 0, 255) * (a[..., None] > 0)
        top = np.clip(col + 0.5, 0, 255).astype(np.uint8)
        bot = np.repeat(np.clip(a[..., None] * 255 + 0.5, 0, 255).astype(np.uint8), 3, -1)
        out.append(np.concatenate([top, bot], 0))
    return out


def build(sp: str, kind: str, take: str, cover_take: str, root: Path, work: Path, out: Path | None) -> None:
    import numpy as np
    from PIL import Image

    tag = f"{sp}-{kind}-{take}"
    kling = M.decode(work / f"{tag}-kling.mp4", "rgb24").astype(np.float32)
    mask = M.decode(work / f"{tag}-mask.mp4", "gray").astype(np.float32) / 255
    n = min(len(kling), len(mask), FRAMES[kind] + 8)
    kling, mask = kling[:n], mask[:n, ..., None]
    light = np.array(M.THEMES["light"], np.float32)
    bg = kling[:, :24, :24].reshape(len(kling), -1, 3).mean(1)[:, None, None, :]
    bg = np.where(np.abs(bg - light) < 6, bg, light)
    fg = np.clip((kling - (1 - mask) * bg) / np.maximum(mask, 1e-3), 0, 255)
    settle = 14 if kind == "covering" else 8
    cover_rest = {t: work / f"{sp}-{cover_take}-cover-rest-{t}.npy" for t in M.THEMES}
    # the cut: the loop ends where it is closest to its own first frame; a transition arrives (or leaves) where the take is closest to the covered pose
    if kind == "covering":
        lo, hi = max(settle + 1, FRAMES[kind] - 12), min(n, FRAMES[kind])
        end = min(range(lo, hi), key=lambda i: float(np.abs(kling[i] - kling[0]).mean()))
        begin = 0
    else:
        ref0 = np.load(cover_rest["light"]).astype(np.float32)
        base = plate(root, sp, "light", mask[0, ..., 0])
        comp = mask * fg + (1 - mask) * base
        d = [float(np.abs(comp[i] - ref0).mean()) for i in range(n)]
        if kind == "idle-to-covering":
            hi_ = min(n, FRAMES[kind])
            best = min(d[36:hi_])
            end = next(i for i in range(36, hi_) if d[i] <= best * 1.15 + 0.5)
            begin = 0
        else:
            best = min(d[:36])
            begin = max(i for i in range(0, 36) if d[i] <= best * 1.15 + 0.5)
            end = min(n, FRAMES[kind]) - 1
    kling, mask = kling[begin : end + 1], mask[begin : end + 1]
    per_theme = {}
    for theme in M.THEMES:
        pill = M.plate(root, sp, theme, mask[0, ..., 0])
        frames = np.clip(mask * fg[begin : end + 1] + (1 - mask) * pill, 0, 255)
        idle = M.decode(root / sp / f"idle.{theme}.mp4", "rgb24")[0].astype(np.float32)
        idle = idle + (np.array(M.THEMES[theme], np.float32) - np.median(idle[:6, :6].reshape(-1, 3), axis=0))
        if kind == "covering":
            rest = frames[0].copy()
            for i in range(settle):
                frames[len(frames) - settle + i] = blend_end(frames[len(frames) - settle + i], rest, smooth((i + 1) / settle), np)
            u8 = [np.clip(f + 0.5, 0, 255).astype(np.uint8) for f in frames]
            u8[len(u8) - settle :] = [u8[0]] * settle
            u8 = u8[:-1]  # it loops: the last is the frame before the first
            np.save(cover_rest[theme], u8[0])
            per_theme[theme] = (u8, None)
        else:
            cov = np.load(cover_rest[theme]).astype(np.float32)
            first, last = (idle, cov) if kind == "idle-to-covering" else (cov, idle)
            for i in range(settle):
                k = (i + 1) / settle
                at = len(frames) - settle + i
                frames[at] = blend_end(frames[at], last, smooth(k), np)
                frames[i] = blend_start(frames[i], first, smooth(i / settle), np)
            u8 = [np.clip(f + 0.5, 0, 255).astype(np.uint8) for f in frames]
            u8[len(u8) - settle :] = [np.clip(last + 0.5, 0, 255).astype(np.uint8)] * settle
            u8[0] = np.clip(first + 0.5, 0, 255).astype(np.uint8)
            per_theme[theme] = (u8, len(u8) - settle)
    dest_dir = (out or root) / sp
    dest_dir.mkdir(parents=True, exist_ok=True)
    clear = clear_frames(per_theme["light"][0], per_theme["dark"][0], np)
    for theme in (*M.THEMES, "clear"):
        frames, rest_from = per_theme[theme] if theme != "clear" else (clear, per_theme["light"][1])
        dest = dest_dir / f"{kind}.{theme}.mp4"
        enc(dest, frames, rest_from)
        print(f"{dest}: {len(frames)} frames, {len(frames) / M.FPS:.2f} s, {dest.stat().st_size / 1024:.1f} KB")
        print(f"{twin(dest)}: the WebM twin")
        if theme == "clear":
            top = frames[0][:540].astype(np.float32)
            a = frames[0][540:, ..., 0:1].astype(np.float32) / 255
            rgba = np.concatenate([np.where(a > 0, top / np.maximum(a, 1e-3), 0).clip(0, 255), a * 255], -1).astype(np.uint8)
            Image.fromarray(rgba, "RGBA").save(dest_dir / f"{kind}.clear.webp", quality=90)
        else:
            Image.fromarray(frames[0]).save(dest_dir / f"{kind}.{theme}.webp", quality=90)


def plate(root, sp, theme, alpha0):
    return M.plate(root, sp, theme, alpha0)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=("keyframe", "generate", "build"))
    ap.add_argument("--kind", choices=tuple(KINDS))
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2] / "apps/app/assets/creatures")
    ap.add_argument("--work", type=Path, default=Path("covering-work"))
    ap.add_argument("--out", type=Path, default=None)
    ap.add_argument("--species", default=",".join(M.SPECIES))
    ap.add_argument("--take", default="a")
    ap.add_argument("--cover-take", default=None, help="the covering take whose first frame the transitions use (default --take)")
    ap.add_argument("--variant", default="v1")
    ap.add_argument("--budget", type=float, default=10.0)
    a = ap.parse_args()
    key = os.environ.get("FAL_KEY")
    if a.command != "build" and not key:
        raise SystemExit("needs FAL_KEY in the environment")
    spent = 0.0
    for sp in a.species.split(","):
        if a.command == "keyframe":
            spent += keyframe(sp, a.take, a.root, a.work, key)
        elif a.command == "generate":
            if spent + M.KLING_PER_SECOND * KINDS[a.kind] > a.budget:
                raise SystemExit(f"stopping before {sp}: ${spent:.2f} spent")
            spent += generate(sp, a.kind, a.take, a.variant, a.root, a.work, key)
        else:
            build(sp, a.kind, a.take, a.cover_take or a.take, a.root, a.work, a.out)
        print(f"{sp}: ${spent:.2f} spent so far", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
