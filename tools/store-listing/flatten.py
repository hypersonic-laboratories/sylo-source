"""Strips the alpha channel (the stores refuse transparency) and checks the size: flatten.py FILE WIDTH HEIGHT."""
import sys
from PIL import Image

path, w, h = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
im = Image.open(path)
if im.size != (w, h):
    sys.exit(f"{path}: {im.size}, expected {(w, h)}")
bg = Image.new("RGB", im.size, "white")
bg.paste(im.convert("RGBA"), mask=im.convert("RGBA").split()[3])
bg.save(path, optimize=True)
