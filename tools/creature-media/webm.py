#!/usr/bin/env python3
"""Makes the WebM (VP9) twin of each creature clip, for the web views that have no H.264 decoder.

    python3 tools/creature-media/webm.py [--root apps/app/assets/creatures] [--force] [--check]

Every `<clip>.<theme>.mp4` under --root gets a `<clip>.<theme>.webm` beside it (the mascot folder, apps/app/assets/mascot, is a --root too). motion.py `build` calls
`twin()` on each clip it writes, so a new clip comes with its twin. --check exits 1 when a clip has none ; --force remakes them all. Needs ffmpeg with libvpx-vp9.

Why: the Linux desktop app's web view (WebKitGTK) plays media through the GStreamer plugins that ship in the AppImage, and an H.264 decoder is not among them
(gst-libav is FFmpeg, whose Ubuntu build is GPL and pulls in about seventy libraries; the AppImage would grow by tens of MB and carry every codec's patents). VP9 is
royalty-free and libgstvpx is already in the image. Every other engine keeps the mp4: apps/app/src/presence/media/WebClip.web.tsx picks the WebM only where the engine cannot play H.264.

The encode is a copy of the mp4's picture, not a new film: 540 px, 24 fps, yuv420p, one key frame at the start and one every 2 s, no audio, and a constant quality
(CRF 44, which measures SSIM 0.99 against the mp4 and is about the mp4's size). The mp4 carries no colour tags and was made with the BT.601 matrix, so the WebM says so
(smpte170m), and the avatar's pill matches the page behind it.
"""
import argparse
import subprocess
import sys
from pathlib import Path

CRF = 44


def twin(mp4: Path) -> Path:
    """Writes `mp4`'s WebM beside it and returns its path."""
    dest = mp4.with_suffix(".webm")
    cmd = [
        "ffmpeg", "-v", "error", "-y", "-i", str(mp4),
        "-c:v", "libvpx-vp9", "-crf", str(CRF), "-b:v", "0", "-pix_fmt", "yuv420p", "-deadline", "good", "-cpu-used", "2", "-row-mt", "1",
        "-g", "48", "-aq-mode", "0", "-colorspace", "smpte170m", "-color_primaries", "smpte170m", "-color_trc", "smpte170m", "-color_range", "tv",
        "-an", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", str(dest),
    ]  # fmt: skip
    subprocess.run(cmd, check=True)
    return dest


def missing(root: Path) -> list[Path]:
    """The mp4s under `root` with no WebM."""
    return [m for m in sorted(root.rglob("*.mp4")) if not m.with_suffix(".webm").exists()]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", type=Path, action="append", help="a folder of clips (default apps/app/assets/creatures and apps/app/assets/mascot)")
    ap.add_argument("--force", action="store_true", help="remake every WebM")
    ap.add_argument("--check", action="store_true", help="exit 1 when a clip has no WebM")
    args = ap.parse_args()
    base = Path(__file__).resolve().parents[2] / "apps/app/assets"
    roots = args.root or [base / "creatures", base / "mascot"]
    todo = [m for r in roots for m in (sorted(r.rglob("*.mp4")) if args.force else missing(r))]
    if args.check:
        for m in todo:
            print(f"webm: {m} has no WebM; run python3 tools/creature-media/webm.py", file=sys.stderr)
        return 1 if todo else 0
    for m in todo:
        out = twin(m)
        print(f"{out}: {out.stat().st_size / 1024:.1f} KB (mp4 {m.stat().st_size / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
