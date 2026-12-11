#!/usr/bin/env python3
"""Makes each creature's two resting clips, `idle` and `greeting`, the way the creature media was made: Kling O1 image-to-video between two keyframes on fal,
BiRefNet's mask of the result, then framed and composited onto the light and dark pills.

    FAL_KEY=... python3 tools/creature-media/motion.py generate --kind idle|greeting [--species fox,owl] [--take a] [--work DIR] [--budget 10]
    python3 tools/creature-media/motion.py build    --kind idle|greeting [--species fox,owl] [--take a] [--work DIR] [--ref DIR] [--root apps/app/assets/creatures]

`generate` needs FAL_KEY in the environment (it is read there and nowhere else: never printed, logged or written). It writes, per species, kind and take,
`<species>-<kind>-<take>-kling.mp4` (the raw 1440 px clip) and `<species>-<kind>-<take>-mask.mp4` (BiRefNet's mask) into --work, and a `ledger.txt` of what each
request cost. `build` needs ffmpeg (libx264 and libvpx-vp9, the WebM twin of each clip: webm.py), numpy and Pillow, no key. Run `node tools/creature-media/manifest.mjs` after it only when files were added.

  - Keyframes: the species' own idle still (the rest pose the state clips start from and return to), used as BOTH the first and the last frame, so the clip
    begins and ends on one pose. Kling O1: `fal-ai/kling-video/o1/image-to-video`, $0.112 a second.
  - Mask: `fal-ai/birefnet/v2/video` (General Use (Light), 2048 operating resolution, mask output).
  - Pills: light #ECE7E1 and dark #2A2622, with the contact shadow of the idle still beneath. The creature is lifted off the light backdrop it was generated on
    (its edge colour decontaminated against that backdrop), so it sits cleanly on both.
  - Loop: the clip is cut where the creature is back at rest, and both its ends blend into the idle clip's own first frame (the frame every state clip starts
    from and returns to), so the first and the last frame are that frame, bit for bit, and the clip loops with no seam.
  - Encode: 540 px, H.264 Main, yuv420p, 24 fps, one constant quantiser with a key frame on frame 0 and on the first resting frame, no audio.
  - `idle` is 5 s (what the state clips' hub has always been), `greeting` 4 s. The idle is the creature sitting calmly: breathing, blinking, glancing around.
    The greeting is a clear wave at the viewer that ends in the idle pose, so it can fall back to idle. Their prompts are PROMPTS below.
"""
import argparse
import base64
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from webm import twin

SIZE = 540
FPS = 24
THEMES = {"light": (236, 231, 225), "dark": (42, 38, 34)}  # the pills, #ECE7E1 and #2A2622
SPECIES = ("bear", "bunny", "fox", "hedgehog", "owl", "penguin")
LOOP_QP = 31  # the constant quantiser of a clip made to loop exactly
# frames at each end blended into the idle's first frame: the greeting settles quickly; the idle loops, so it eases in and out over longer (no step across
# the loop point bigger than a breath's)
SETTLE = {"idle": 14, "greeting": 8}
KLING = "fal-ai/kling-video/o1/image-to-video"
BIREFNET = "fal-ai/birefnet/v2/video"
KLING_PER_SECOND = 0.112
# what each kind asks Kling for, and the frames it keeps (the clip is cut where the creature is back at rest, within the last half second)
KINDS = {"idle": {"seconds": 5, "frames": 120}, "greeting": {"seconds": 4, "frames": 96}}

NAMES = {
    "bear": "teddy bear",
    "bunny": "lilac bunny with long floppy ears",
    "fox": "orange fox",
    "hedgehog": "hedgehog",
    "owl": "grey owl",
    "penguin": "navy penguin",
}
# the limb that waves, and how the creature's arms rest at idle
LIMB = {
    "bear": "right paw (the viewer's left)",
    "bunny": "right paw (the viewer's left)",
    "fox": "right paw (the viewer's left)",
    "hedgehog": "right paw (the viewer's left)",
    "owl": "right wing (the viewer's left)",
    "penguin": "right flipper (the viewer's left)",
}
ARMS = {
    "bear": "paws",
    "bunny": "paws",
    "fox": "paws",
    "hedgehog": "paws",
    "owl": "wings",
    "penguin": "flippers",
}

PROMPTS = json.loads((Path(__file__).resolve().parent / "motion-prompts.json").read_text())


def prompt(species: str, kind: str, variant: str) -> str:
    return PROMPTS[kind][variant].replace("{NAME}", NAMES[species]).replace("{LIMB}", LIMB[species]).replace("{ARMS_ONE}", ARMS[species][:-1]).replace("{ARMS}", ARMS[species])


# ---------------------------------------------------------------- fal (generate)
def fal_request(key: str, method: str, url: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(
        url, method=method, data=None if body is None else json.dumps(body).encode(), headers={"Authorization": "Key " + key, "Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as f:
            return json.loads(f.read() or b"{}")
    except urllib.error.HTTPError as e:  # the message carries no header, so no key
        raise SystemExit(f"fal: HTTP {e.code} on {method} {url.split('?')[0]}: {e.read()[:300].decode('utf8', 'replace')}") from None


def fal_run(key: str, endpoint: str, payload: dict, limit: int = 900) -> tuple[str, dict]:
    sub = fal_request(key, "POST", f"https://queue.fal.run/{endpoint}", payload)
    started = time.time()
    while True:
        status = fal_request(key, "GET", sub["status_url"]).get("status")
        if status == "COMPLETED":
            return sub["request_id"], fal_request(key, "GET", sub["response_url"])
        if status not in ("IN_QUEUE", "IN_PROGRESS"):
            raise SystemExit(f"fal: {endpoint} {sub['request_id']} ended {status}")
        if time.time() - started > limit:
            raise SystemExit(f"fal: {endpoint} {sub['request_id']} timed out")
        time.sleep(6)


def fetch(url: str, path: Path) -> None:
    with urllib.request.urlopen(url, timeout=300) as f:
        path.write_bytes(f.read())


# ---------------------------------------------------------------- build
def decode(path: Path, pix: str) -> "np.ndarray":
    import numpy as np

    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-vf", f"scale={SIZE}:{SIZE}:flags=lanczos", "-f", "rawvideo", "-pix_fmt", pix, "-"], capture_output=True, check=True
    ).stdout
    a = np.frombuffer(raw, np.uint8)
    return a.reshape(-1, SIZE, SIZE, 3) if pix == "rgb24" else a.reshape(-1, SIZE, SIZE)


def plate(root: Path, species: str, theme: str, alpha0: "np.ndarray") -> "np.ndarray":
    """The pill with the idle still's contact shadow, and the creature's place left as flat pill."""
    import numpy as np
    from PIL import Image, ImageFilter

    pill = np.array(THEMES[theme], float)
    still = np.asarray(Image.open(root / species / f"idle.{theme}.webp").convert("RGB"), float)
    # the shipped clips decode one level under the pill's own value; the still carries the same offset, so lift it back to the pill
    still = still + (pill - np.median(still[:6, :6].reshape(-1, 3), axis=0))
    cover = Image.fromarray((alpha0 > 0.02).astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(7))
    m = (np.asarray(cover, float) / 255)[..., None]
    return still * (1 - m) + pill * m


def encode(path: Path, frames: list["np.ndarray"], rest_from: int | None) -> None:
    """rest_from: the frame the creature is back at rest from, to the end, one source frame like the first. Then both are key frames at one constant
    quantiser (the rest of the tail skips from that key frame), so the first frame and every frame from there on decode to the same picture to the bit.
    None: a clip that loops (the idle): only the first is a key frame, and the last frame is the one before the first."""
    keys = "eq(n,0)" if rest_from is None else f"eq(n,0)+eq(n,{rest_from})"
    quality = ["-qp", str(LOOP_QP), "-force_key_frames", f"expr:{keys}"]
    cmd = [
        "ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{SIZE}x{SIZE}", "-r", str(FPS), "-i", "-",
        "-c:v", "libx264", "-preset", "veryslow", "-profile:v", "main", *quality, "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(path),
    ]  # fmt: skip
    subprocess.run(cmd, input=b"".join(f.tobytes() for f in frames), check=True)


# ---------------------------------------------------------------- settling
HEAD_FROM, HEAD_TO = 300, 340  # rows: the head (above) moves to meet the rest, the body (below) stays; a ramp between


def head_shift(a: "np.ndarray", dy: int, dx: int) -> "np.ndarray":
    """a with its upper part moved by (dy, dx) and the lower part left, over a soft seam."""
    import numpy as np

    ramp = np.clip((HEAD_TO - np.arange(a.shape[0])) / (HEAD_TO - HEAD_FROM), 0, 1).reshape((-1,) + (1,) * (a.ndim - 1))
    return a * (1 - ramp) + np.roll(a, (dy, dx), (0, 1)) * ramp


def head_offset(frame: "np.ndarray", rest: "np.ndarray") -> tuple[int, int]:
    """Where the head of frame has to move to sit on the head of rest (the take's pose at its ends is a few pixels off the idle's, mostly a nod)."""
    import numpy as np

    box = (slice(40, 300), slice(100, 440))
    a, b = frame.mean(-1), rest.mean(-1)
    cost, dy, dx = min((float(np.abs(np.roll(a, (dy, dx), (0, 1))[box] - b[box]).mean()), dy, dx) for dy in range(-12, 13) for dx in range(-12, 13))
    return dy, dx


def generate(species: str, kind: str, take: str, variant: str, root: Path, work: Path, key: str) -> float:
    from PIL import Image

    work.mkdir(parents=True, exist_ok=True)
    start = work / f"{species}-start.png"
    # the idle still, not the clip: the keyframe every state clip was made from
    Image.open(root / species / "idle.light.webp").convert("RGB").resize((1080, 1080), Image.LANCZOS).save(start)
    uri = "data:image/png;base64," + base64.b64encode(start.read_bytes()).decode()
    seconds = KINDS[kind]["seconds"]
    tag = f"{species}-{kind}-{take}"
    rid, res = fal_run(key, KLING, {"prompt": prompt(species, kind, variant), "start_image_url": uri, "end_image_url": uri, "duration": str(seconds)})
    video = res["video"]["url"]
    fetch(video, work / f"{tag}-kling.mp4")
    rid2, res2 = fal_run(
        key,
        BIREFNET,
        {"video_url": video, "model": "General Use (Light)", "operating_resolution": "2048x2048", "output_mask": True, "refine_foreground": True,
         "video_output_type": "X264 (.mp4)", "video_quality": "maximum"},
    )  # fmt: skip
    fetch(res2["mask_video"]["url"], work / f"{tag}-mask.mp4")
    cost = KLING_PER_SECOND * seconds
    with open(work / "ledger.txt", "a") as f:
        f.write(f"{time.strftime('%F %T')} {tag} variant={variant} kling {seconds}s ${cost:.3f} (request {rid}) + birefnet (request {rid2})\n")
    return cost


def build(species: str, kind: str, take: str, root: Path, ref: Path, work: Path, out: Path | None, end_by: int | None = None) -> None:
    """The clip from the take's raw video and mask, into `out` (default: next to the other clips in `root`). `ref` is where the idle still and the idle clip's
    first frame come from (a copy of the media as it was, when the idle clip itself is being replaced)."""
    import numpy as np

    frames_max = KINDS[kind]["frames"]
    settle = SETTLE[kind]
    tag = f"{species}-{kind}-{take}"
    kling = decode(work / f"{tag}-kling.mp4", "rgb24").astype(np.float32)
    mask = decode(work / f"{tag}-mask.mp4", "gray").astype(np.float32) / 255
    n = min(len(kling), len(mask), frames_max + 8)
    kling, mask = kling[:n], mask[:n, ..., None]
    # cut where the creature is back at rest: the frame in the last half second that is closest to the first
    cut = end_by if end_by is not None else frames_max
    lo, hi = max(settle + 1, cut - 12), min(n, cut)
    end = min(range(lo, hi), key=lambda i: float(np.abs(kling[i] - kling[0]).mean()))
    kling, mask = kling[: end + 1], mask[: end + 1]
    # the creature without the backdrop it was made on: C = a F + (1 - a) B, so F = (C - (1 - a) B) / a, B being that frame's own corner
    light = np.array(THEMES["light"], np.float32)
    bg = kling[:, :24, :24].reshape(len(kling), -1, 3).mean(1)[:, None, None, :]
    bg = np.where(np.abs(bg - light) < 6, bg, light)
    fg = np.clip((kling - (1 - mask) * bg) / np.maximum(mask, 1e-3), 0, 255)
    for theme in THEMES:
        base = plate(ref, species, theme, mask[0, ..., 0])
        frames = np.clip(mask * fg + (1 - mask) * base, 0, 255)
        # both ends are the idle clip's own first frame (what every state clip starts from and returns to): the first frames drift out of it, the last drift
        # back into it (smoothstep), so the last frame is the first and the loop has no seam
        rest = decode(ref / species / f"idle.{theme}.mp4", "rgb24")[0].astype(np.float32)
        rest = rest + (np.array(THEMES[theme], np.float32) - np.median(rest[:6, :6].reshape(-1, 3), axis=0))  # the same one-level lift as the plate
        # the ends are not on the idle's pose to the pixel (a head nod, mostly): each blended frame's head is moved onto the idle's as the weight of the idle
        # grows, so the blend does not show two heads
        for i in range(settle):
            k = (i + 1) / settle
            w = k * k * (3 - 2 * k)
            at = len(frames) - settle + i
            dy, dx = head_offset(frames[at], rest)
            m = min(1.0, 2 * w)
            frames[at] = head_shift(frames[at], round(dy * m), round(dx * m)) * (1 - w) + rest * w
            k = i / settle
            w = k * k * (3 - 2 * k)
            dy, dx = head_offset(frames[i], rest)
            m = min(1.0, 2 * (1 - w))
            frames[i] = rest * (1 - w) + head_shift(frames[i], round(dy * m), round(dx * m)) * w
        rest_from = len(frames) - 1
        dest = (out / species if out else root / species) / f"{kind}.{theme}.mp4"
        dest.parent.mkdir(parents=True, exist_ok=True)
        out_frames = [np.clip(f + 0.5, 0, 255).astype(np.uint8) for f in frames]
        out_frames[rest_from:] = [out_frames[0]] * (len(out_frames) - rest_from)  # the rest the blend lands on, bit for bit the first frame
        if kind == "idle":
            # it loops: the frame after the last is the first, so the last is the one before it (not a second copy of it, which would hold for a frame)
            encode(dest, out_frames[:-1], rest_from=None)
            n_frames = len(out_frames) - 1
        else:
            # it plays once and hands over to idle: it ends on the very frame idle begins on
            encode(dest, out_frames, rest_from=rest_from)
            n_frames = len(out_frames)
        print(f"{dest}: {n_frames} frames, {n_frames / FPS:.2f} s, {dest.stat().st_size / 1024:.1f} KB")
        print(f"{twin(dest)}: the WebM twin")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=("generate", "build"))
    ap.add_argument("--kind", choices=tuple(KINDS), required=True)
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2] / "apps/app/assets/creatures")
    ap.add_argument("--ref", type=Path, default=None, help="where the idle still and the idle clip's first frame are read (default --root)")
    ap.add_argument("--work", type=Path, default=Path("motion-work"))
    ap.add_argument("--out", type=Path, default=None, help="build into here instead of next to the other clips")
    ap.add_argument("--species", default=",".join(SPECIES))
    ap.add_argument("--take", default="a", help="a name for the take, so more than one can sit side by side in --work")
    ap.add_argument("--variant", default="v1", help="which of the kind's prompts in motion-prompts.json")
    ap.add_argument("--end-by", type=int, default=None, help="cut the take by this frame (a take that ends on a second blink)")
    ap.add_argument("--qp", type=int, default=None, help="the constant quantiser of the encode (default LOOP_QP)")
    ap.add_argument("--budget", type=float, default=10.0, help="stop before a request that would take the spend of this run past this many dollars")
    args = ap.parse_args()
    if args.qp is not None:
        global LOOP_QP
        LOOP_QP = args.qp
    species = args.species.split(",")
    ref = args.ref or args.root
    if args.command == "generate":
        key = os.environ.get("FAL_KEY")
        if not key:
            raise SystemExit("generate needs FAL_KEY in the environment")
        spent = 0.0
        for sp in species:
            if spent + KLING_PER_SECOND * KINDS[args.kind]["seconds"] > args.budget:
                raise SystemExit(f"stopping before {sp}: ${spent:.2f} spent, the next clip would pass ${args.budget:.2f}")
            spent += generate(sp, args.kind, args.take, args.variant, ref, args.work, key)
            print(f"{sp}: ${spent:.2f} spent so far")
    else:
        for sp in species:
            build(sp, args.kind, args.take, args.root, ref, args.work, args.out, args.end_by)
    return 0


if __name__ == "__main__":
    sys.exit(main())
