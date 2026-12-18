"""Turn the generated character sheets (3x2 cells on chroma green or magenta) into aligned,
transparent sprite sheets for the office. Needs pillow and numpy.

  python3 assets/gen/studio.py <folder with NAME.d/NAME.png> ui/studio
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image

NAMES = ['kai', 'claude', 'codex', 'opencode', 'hermes', 'gemini', 'other']


def key(im: Image.Image) -> np.ndarray:
    a = np.asarray(im.convert('RGB')).astype(np.float32)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    corner = a[4, 4]
    if corner[1] > corner[0]:  # green screen
        spill = g - np.maximum(r, b)
        base = corner[1] - max(corner[0], corner[2])
        limit = np.maximum(r, b)
        alpha = 1 - np.clip((spill - 30) / (base - 90), 0, 1)
        g = np.where(spill > 0, np.minimum(g, limit + 0), g)
    else:  # magenta screen
        spill = np.minimum(r, b) - g
        base = min(corner[0], corner[2]) - corner[1]
        alpha = 1 - np.clip((spill - 30) / (base - 90), 0, 1)
        over = np.maximum(spill, 0)
        r, b = r - over, b - over
    return np.dstack([r, g, b, alpha * 255]).clip(0, 255)


def shift(c: np.ndarray, dx: int, dy: int) -> np.ndarray:
    out = np.zeros_like(c)
    h, w = c.shape[:2]
    ys, yd = (0, dy) if dy >= 0 else (-dy, 0)
    xs, xd = (0, dx) if dx >= 0 else (-dx, 0)
    out[yd:h - ys, xd:w - xs] = c[ys:h - yd, xs:w - xd]
    return out


def align(cells: list, band: tuple, reach: int = 14) -> list:
    """Shift every cell so the part that should not move (desk, shoulders) matches cell 1."""
    y0, y1 = band
    ref = cells[0][y0:y1, reach:-reach, 3] / 255
    ref_l = cells[0][y0:y1, reach:-reach, :3].mean(2) * ref
    out = [cells[0]]
    for c in cells[1:]:
        best = None
        for dy in range(-reach, reach + 1):
            for dx in range(-reach, reach + 1):
                ys0, ys1 = y0 - dy, min(512, y1 - dy)
                part = c[ys0:ys1, reach - dx:512 - reach - dx]
                lum = part[..., :3].mean(2) * part[..., 3] / 255
                n = lum.shape[0]
                err = np.abs(lum[::2, ::2] - ref_l[:n][::2, ::2]).mean()
                if best is None or err < best[0]:
                    best = (err, dx, dy)
        out.append(shift(c, best[1], best[2]))
    return out


def sheet(path: Path, face: bool) -> Image.Image:
    a = key(Image.open(path))
    cells = [a[y * 512:(y + 1) * 512, x * 512:(x + 1) * 512].copy() for y in range(2) for x in range(3)]
    cells = align(cells, (400, 490) if face else (440, 490))
    out = np.zeros((1024, 1536, 4), np.float32)
    for i, c in enumerate(cells):
        out[(i // 3) * 512:(i // 3) * 512 + 512, (i % 3) * 512:(i % 3) * 512 + 512] = c
    return Image.fromarray(out.astype(np.uint8), 'RGBA').resize((1152, 768), Image.LANCZOS)


if __name__ == '__main__':
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    dst.mkdir(parents=True, exist_ok=True)
    for n in NAMES:
        sheet(src / f'{n}.d' / f'{n}.png', False).save(dst / f'{n}.webp', quality=86, method=6)
        sheet(src / f'{n}-face.d' / f'{n}-face.png', True).save(dst / f'{n}-face.webp', quality=86, method=6)
    Image.open(src / 'bg.d' / 'bg.png').convert('RGB').save(dst / 'room.webp', quality=84, method=6)
