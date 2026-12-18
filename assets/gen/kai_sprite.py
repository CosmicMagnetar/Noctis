"""
Kai: Kaizen's anime mascot. An original chibi character (blue hair with an ahoge,
big anime eyes, dark hoodie with little cat-ear hood). Drawn procedurally as pixel
art so every pose comes from one source.

Outputs:
  - Codex pet pack: pet.json + spritesheet.webp (1536x1872, 8x9 cells of 192x208)
  - kai-sheet.png (same atlas, PNG, served by `kaizen serve`)
  - tui.json: small busts for the terminal, one per Kaizen emote (palette-indexed)
  - previews

Usage: python3 kai_sprite.py <outdir>
"""
import json
import math
import sys
from pathlib import Path

from PIL import Image

W, H = 48, 52          # logical pixels per cell
SCALE = 4              # 48x52 * 4 = 192x208, the Codex cell size
COLS, ROWS = 8, 9

PAL = {
    'outline': (7, 11, 24, 255),
    'hair': (74, 123, 255, 255),
    'hair_dark': (47, 85, 212, 255),
    'hair_light': (150, 182, 255, 255),
    'skin': (255, 228, 212, 255),
    'skin_dark': (242, 190, 168, 255),
    'iris_top': (30, 92, 235, 255),
    'iris_bot': (95, 212, 255, 255),
    'pupil': (11, 22, 64, 255),
    'white': (255, 255, 255, 255),
    'blush': (255, 140, 168, 255),
    'hoodie': (38, 52, 96, 255),
    'hoodie_light': (62, 82, 140, 255),
    'trim': (90, 140, 255, 255),
    'pants': (28, 36, 66, 255),
    'shoe': (240, 244, 255, 255),
    'mouth': (150, 50, 70, 255),
    'amber': (255, 193, 77, 255),
    'screen': (120, 200, 255, 255),
    'metal': (170, 180, 200, 255),
    'tear': (140, 210, 255, 255),
    'heart': (255, 110, 150, 255),
}


class Canvas:
    def __init__(self, w=W, h=H):
        self.w, self.h = w, h
        self.px = [[None] * w for _ in range(h)]

    def set(self, x, y, c):
        x, y = int(round(x)), int(round(y))
        if 0 <= x < self.w and 0 <= y < self.h:
            self.px[y][x] = PAL[c] if isinstance(c, str) else c

    def get(self, x, y):
        if 0 <= x < self.w and 0 <= y < self.h:
            return self.px[y][x]
        return None

    def rect(self, x0, y0, x1, y1, c):
        for y in range(int(y0), int(y1) + 1):
            for x in range(int(x0), int(x1) + 1):
                self.set(x, y, c)

    def ellipse(self, cx, cy, rx, ry, c, y_min=-999, y_max=999):
        for y in range(int(cy - ry) - 1, int(cy + ry) + 2):
            for x in range(int(cx - rx) - 1, int(cx + rx) + 2):
                if y_min <= y <= y_max and ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.0:
                    self.set(x, y, c)

    def outline(self):
        """1px dark outline around every opaque pixel (classic pixel-art read at small sizes)."""
        add = []
        for y in range(self.h):
            for x in range(self.w):
                if self.px[y][x] is None:
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        n = self.get(x + dx, y + dy)
                        if n is not None and n != PAL['outline']:
                            add.append((x, y))
                            break
        for x, y in add:
            self.px[y][x] = PAL['outline']

    def image(self, scale=SCALE):
        img = Image.new('RGBA', (self.w, self.h), (0, 0, 0, 0))
        for y in range(self.h):
            for x in range(self.w):
                if self.px[y][x] is not None:
                    img.putpixel((x, y), self.px[y][x])
        return img.resize((self.w * scale, self.h * scale), Image.NEAREST)


# ---------- parts ----------

def eye(c, cx, cy, kind, look=0, flip=False):
    """Anime eye about 5x7 with a heavy upper lash. kind: open|closed|happy|sad|wide|focus|heart|tear"""
    x0 = cx - 2 + look
    if kind == 'closed':
        c.rect(cx - 2, cy + 1, cx + 2, cy + 1, 'outline')
        return
    if kind == 'happy':  # ^ shape
        c.set(cx - 2, cy + 1, 'outline'); c.set(cx - 1, cy, 'outline'); c.set(cx, cy - 1, 'outline')
        c.set(cx + 1, cy, 'outline'); c.set(cx + 2, cy + 1, 'outline')
        return
    if kind == 'heart':
        for (dx, dy) in [(-2, -1), (-1, -2), (1, -2), (2, -1), (-2, 0), (-1, -1), (0, -1), (1, -1), (2, 0),
                         (-1, 0), (0, 0), (1, 0), (-1, 1), (0, 1), (1, 1), (0, 2)]:
            c.set(cx + dx, cy + dy, 'heart')
        c.set(cx - 1, cy - 1, 'white')
        return
    top = cy - 3
    h = 7
    if kind == 'focus':  # narrowed: lid comes down
        top = cy - 1; h = 4
    if kind == 'sad':
        top = cy - 2; h = 6
    # sclera
    c.rect(x0 - look, top + 1, x0 - look + 4, top + h - 1, 'white')
    # iris with vertical gradient
    for i, y in enumerate(range(top + 1, top + h)):
        col = 'iris_top' if i < (h - 1) / 2 else 'iris_bot'
        c.rect(x0 + 1, y, x0 + 3, y, col)
    if kind == 'wide':
        c.rect(x0 + 1, top + 1, x0 + 3, top + h - 1, 'iris_bot')
        c.set(x0 + 2, cy, 'pupil')
    else:
        c.rect(x0 + 1, cy - 1 if kind != 'focus' else cy, x0 + 3, cy + (1 if kind != 'focus' else 0), 'pupil')
        c.rect(x0 + 1, top + 1, x0 + 3, top + 1, 'iris_top')
    # highlights
    c.set(x0 + 1, top + 1 if kind != 'focus' else top + 1, 'white')
    if kind not in ('focus',):
        c.set(x0 + 3, top + h - 2, 'white')
    # heavy upper lash, with a flick at the outer corner
    c.rect(x0 - look - 1 if not flip else x0 - look, top, x0 - look + 4 + (0 if not flip else 1), top, 'outline')
    if flip:
        c.set(x0 - look + 5, top - 1, 'outline')
    else:
        c.set(x0 - look - 2, top - 1, 'outline')
    if kind == 'sad':  # brows slanting up toward the middle
        c.set(x0 - look + (4 if flip else 0), top - 3, 'hair_dark')
        c.set(x0 - look + (3 if flip else 1), top - 2, 'hair_dark')
    if kind == 'tear':
        pass


def head(c, ox, oy, eyes='open', look=0, mouth='smile', blush=True, tear_y=None):
    cx, cy = 24 + ox, 20 + oy
    # cat-ear hood peeking behind the head
    for i in range(5):
        c.rect(cx - 13 + i, cy - 15 + i, cx - 12 + i, cy - 10, 'hoodie')
        c.rect(cx + 12 - i, cy - 15 + i, cx + 13 - i, cy - 10, 'hoodie')
    c.set(cx - 12, cy - 13, 'hoodie_light'); c.set(cx + 12, cy - 13, 'hoodie_light')
    # back hair
    c.ellipse(cx, cy - 1, 15, 15, 'hair_dark', y_max=cy + 10)
    # face
    c.ellipse(cx, cy + 2, 12, 11, 'skin')
    c.rect(cx - 11, cy + 9, cx + 11, cy + 9, 'skin_dark')  # jaw shade, reads as chin at small size
    c.ellipse(cx, cy + 2, 12, 11, 'skin', y_max=cy + 8)
    # hair cap
    c.ellipse(cx, cy - 5, 14, 10, 'hair', y_max=cy - 3)
    # bangs: jagged spikes over the forehead
    spikes = [(-12, 3), (-9, 5), (-6, 3), (-3, 6), (0, 4), (3, 6), (6, 3), (9, 5), (12, 3)]
    for i in range(len(spikes) - 1):
        (xa, la), (xb, lb) = spikes[i], spikes[i + 1]
        for x in range(xa, xb + 1):
            t = (x - xa) / max(1, xb - xa)
            length = la + (lb - la) * t
            tip = cy - 3 + length - abs(math.sin(t * math.pi)) * 2
            c.rect(cx + x, cy - 4, cx + x, tip, 'hair')
    # side locks framing the face
    for s in (-1, 1):
        for y in range(cy - 4, cy + 11):
            w = 2 if y < cy + 7 else 1
            x_edge = cx + s * 13
            c.rect(min(x_edge, x_edge - s * w), y, max(x_edge, x_edge - s * w), y, 'hair')
    # hair shine band
    for x in range(-8, -2):
        c.set(cx + x, cy - 10 + (x + 8) // 3, 'hair_light')
    c.set(cx + 4, cy - 11, 'hair_light'); c.set(cx + 5, cy - 11, 'hair_light')
    # ahoge: the single antenna strand
    for i, (dx, dy) in enumerate([(1, -15), (2, -16), (3, -17), (4, -17), (5, -16), (5, -15)]):
        c.set(cx + dx, cy + dy, 'hair')
    c.rect(cx, cy - 15, cx, cy - 14, 'hair')
    # eyes
    ey = cy + 4
    if eyes == 'tear':
        eye(c, cx - 6, ey, 'sad', look); eye(c, cx + 6, ey, 'sad', look, flip=True)
    else:
        eye(c, cx - 6, ey, eyes, look); eye(c, cx + 6, ey, eyes, look, flip=True)
    if blush:
        c.rect(cx - 10, ey + 4, cx - 8, ey + 4, 'blush')
        c.rect(cx + 8, ey + 4, cx + 10, ey + 4, 'blush')
    # mouth
    my = cy + 10
    if mouth == 'smile':
        c.set(cx - 1, my - 1, 'mouth'); c.set(cx, my, 'mouth'); c.set(cx + 1, my - 1, 'mouth')
    elif mouth == 'open':
        c.rect(cx - 1, my - 1, cx + 1, my, 'mouth')
    elif mouth == 'o':
        c.rect(cx, my - 1, cx, my, 'mouth')
    elif mouth == 'flat':
        c.rect(cx - 1, my, cx + 1, my, 'mouth')
    elif mouth == 'frown':
        c.set(cx - 1, my, 'mouth'); c.set(cx, my - 1, 'mouth'); c.set(cx + 1, my, 'mouth')
    elif mouth == 'cat':  # :3
        c.set(cx - 2, my - 1, 'mouth'); c.set(cx - 1, my, 'mouth'); c.set(cx, my - 1, 'mouth')
        c.set(cx + 1, my, 'mouth'); c.set(cx + 2, my - 1, 'mouth')
    if tear_y is not None:
        c.set(cx - 9, ey + 2 + tear_y, 'tear'); c.set(cx - 9, ey + 3 + tear_y, 'tear')


def body(c, ox, oy, arms='down', legs=0, item=None, frame=0):
    cx, top = 24 + ox, 32 + oy
    # legs
    lA, lB = (0, 0) if legs == 0 else ((-1, 1) if legs > 0 else (1, -1))
    for lx, lift in ((cx - 4 + lA, 0 if legs <= 0 else 1), (cx + 3 + lB, 0 if legs >= 0 else 1)):
        c.rect(lx - 1, top + 11, lx + 1, top + 15 - lift, 'pants')
        c.rect(lx - 2, top + 16 - lift, lx + 1, top + 17 - lift, 'shoe')
    # hoodie
    c.ellipse(cx, top + 6, 9, 7, 'hoodie')
    c.rect(cx - 8, top + 6, cx + 8, top + 12, 'hoodie')
    c.rect(cx - 6, top + 1, cx + 6, top + 2, 'hoodie_light')  # hood rim at neck
    c.rect(cx, top + 3, cx, top + 11, 'trim')                 # zipper
    c.set(cx - 2, top + 4, 'trim'); c.set(cx + 2, top + 4, 'trim')  # drawstrings
    c.set(cx - 2, top + 5, 'trim'); c.set(cx + 2, top + 5, 'trim')
    c.rect(cx - 8, top + 12, cx + 8, top + 12, 'hoodie_light')  # hem
    # arms
    def arm(sx, pts):
        for (x, y) in pts:
            c.rect(sx + x - 1, top + y, sx + x + 1, top + y, 'hoodie')
        hx, hy = pts[-1]
        c.rect(sx + hx - 1, top + hy + 1, sx + hx + 1, top + hy + 2, 'skin')
    L, R = cx - 9, cx + 9
    if arms == 'down':
        arm(L, [(0, y) for y in range(3, 10)]); arm(R, [(0, y) for y in range(3, 10)])
    elif arms == 'swing':
        s = 1 if frame % 2 else -1
        arm(L, [(s * (y - 3) // 3, y) for y in range(3, 10)]); arm(R, [(-s * (y - 3) // 3, y) for y in range(3, 10)])
    elif arms == 'wave':
        arm(L, [(0, y) for y in range(3, 10)])
        tilt = (-1, 0, 1, 0)[frame % 4]
        pts = [(0, 3), (1, 2), (2, 0), (2 + tilt, -2), (2 + tilt, -4), (2 + tilt * 2, -6)]
        for (x, y) in pts:
            c.rect(R + x - 1, top + y, R + x + 1, top + y, 'hoodie')
        c.rect(R + 2 + tilt * 2 - 1, top - 9, R + 2 + tilt * 2 + 1, top - 7, 'skin')
    elif arms == 'up':
        for side, sx in ((-1, L), (1, R)):
            for (x, y) in [(0, 3), (side, 1), (side * 2, -1), (side * 2, -3)]:
                c.rect(sx + x - 1, top + y, sx + x + 1, top + y, 'hoodie')
            c.rect(sx + side * 2 - 1, top - 6, sx + side * 2 + 1, top - 4, 'skin')
    elif arms == 'type':
        for sx, d in ((L, 1), (R, -1)):
            for (x, y) in [(0, 3), (0, 4), (d, 5), (d * 2, 6), (d * 3, 7)]:
                c.rect(sx + x - 1, top + y, sx + x + 1, top + y, 'hoodie')
        hop = frame % 2
        c.rect(L + 3 - 1, top + 8 - hop, L + 3 + 1, top + 8 - hop, 'skin')
        c.rect(R - 3 - 1, top + 8 - (1 - hop), R - 3 + 1, top + 8 - (1 - hop), 'skin')
    elif arms == 'hold':
        arm(L, [(0, y) for y in range(3, 10)])
        for (x, y) in [(0, 3), (-1, 4), (-2, 5), (-3, 5)]:
            c.rect(R + x - 1, top + y, R + x + 1, top + y, 'hoodie')
        c.rect(R - 5, top + 4, R - 4, top + 6, 'skin')
    # items
    if item == 'laptop':
        c.rect(cx - 7, top + 9, cx + 7, top + 10, 'metal')              # base
        c.rect(cx - 6, top + 2 + 2, cx + 6, top + 8, 'metal')            # lid back
        glow = 'screen' if frame % 3 != 2 else 'trim'
        c.rect(cx - 5, top + 5, cx + 5, top + 7, glow)
        c.set(cx, top + 6, 'white')
    if item == 'glass':
        gx, gy = R - 8, top - 2 + (frame % 3 == 1)
        for a in range(0, 360, 30):
            c.set(gx + 3 * math.cos(math.radians(a)), gy + 3 * math.sin(math.radians(a)), 'metal')
        c.ellipse(gx, gy, 2, 2, 'screen')
        c.set(gx - 1, gy - 1, 'white')
        c.rect(gx + 2, gy + 3, gx + 3, gy + 4, 'hoodie_light')


def bubble(c, x, y, kind, frame):
    if kind == 'bang':
        up = frame % 2
        c.rect(x, y - 6 - up, x + 1, y - 2 - up, 'amber')
        c.rect(x, y - up, x + 1, y + 1 - up, 'amber')
    if kind == 'sweat':
        c.set(x, y + frame % 3, 'tear'); c.set(x, y + 1 + frame % 3, 'tear'); c.set(x - 1, y + 1 + frame % 3, 'tear')
    if kind == 'sparkle':
        for (sx, sy) in [(x, y), (x + 9, y + 4)][: 1 + frame % 2]:
            c.set(sx, sy, 'amber'); c.set(sx - 1, sy, 'amber'); c.set(sx + 1, sy, 'amber')
            c.set(sx, sy - 1, 'amber'); c.set(sx, sy + 1, 'amber')
    if kind == 'heart':
        for (dx, dy) in [(-1, -1), (1, -1), (-1, 0), (0, 0), (1, 0), (0, 1)]:
            c.set(x + dx, y + dy - frame % 3, 'heart')


# ---------- poses ----------

def frame(state, f):
    c = Canvas()
    if state == 'idle':
        dy = (0, 0, 1, 1, 1, 0)[f]
        body(c, 0, dy, 'down')
        head(c, 0, dy, 'closed' if f == 3 else 'open', mouth='smile')
    elif state in ('running-right', 'running-left'):
        dy = (0, -1, 0, -1, 0, -1, 0, -1)[f]
        body(c, 0, dy, 'swing', legs=1 if f % 2 else -1, frame=f)
        head(c, 0, dy, 'open', look=1, mouth='open')
        if state == 'running-left':
            c.px = [list(reversed(r)) for r in c.px]
    elif state == 'waving':
        body(c, 0, 0, 'wave', frame=f)
        head(c, 0, 0, 'happy', mouth='open')
    elif state == 'jumping':
        dy = (0, -3, -6, -3, 0)[f]
        body(c, 0, dy, 'up', legs=1 if f in (1, 2, 3) else 0)
        head(c, 0, dy, 'happy', mouth='open')
        if f in (1, 2, 3):
            bubble(c, 6, 8 + dy, 'sparkle', f)
    elif state == 'failed':
        dy = (0, 1, 1, 2, 2, 2, 1, 1)[f]
        body(c, 0, dy, 'down')
        head(c, 0, dy, 'tear', mouth='frown', tear_y=f % 4)
        bubble(c, 39, 8 + dy, 'sweat', f)
    elif state == 'waiting':
        look = (0, -1, -1, 0, 1, 1)[f]
        body(c, 0, 0, 'down', legs=1 if f in (2, 3) else 0)
        head(c, 0, 0, 'open', look=look, mouth='o')
        bubble(c, 40, 10, 'bang', f)
    elif state == 'running':
        dy = (0, 0, 1, 0, 0, 1)[f]
        body(c, 0, dy, 'type', item='laptop', frame=f)
        head(c, 0, dy, 'focus', look=0, mouth='flat')
    elif state == 'review':
        look = (-1, -1, 0, 1, 1, 0)[f]
        body(c, 0, 0, 'hold', item='glass', frame=f)
        head(c, 0, 0, 'open', look=look, mouth='flat')
    c.outline()
    return c


ROW_STATES = ['idle', 'running-right', 'running-left', 'waving', 'jumping', 'failed', 'waiting', 'running', 'review']
ROW_FRAMES = [6, 8, 8, 4, 5, 8, 6, 6, 6]
ROW_TIMING = [[280, 110, 110, 140, 140, 320], [120] * 7 + [220], [120] * 7 + [220], [140] * 3 + [280],
              [140] * 4 + [280], [140] * 7 + [240], [150] * 5 + [260], [120] * 5 + [220], [150] * 5 + [280]]


def atlas():
    sheet = Image.new('RGBA', (COLS * W * SCALE, ROWS * H * SCALE), (0, 0, 0, 0))
    for r, (state, n) in enumerate(zip(ROW_STATES, ROW_FRAMES)):
        for f in range(n):
            sheet.paste(frame(state, f).image(), (f * W * SCALE, r * H * SCALE))
    return sheet


# ---------- terminal busts ----------
# The terminal shows head and shoulders: the same drawing, cropped. One per Kaizen emote.

EMOTES = {
    'idle': dict(eyes='closed', mouth='smile'),
    'happy': dict(eyes='happy', mouth='open'),
    'thinking': dict(eyes='open', look=1, mouth='flat'),
    'focused': dict(eyes='focus', mouth='flat'),
    'calling': dict(eyes='wide', mouth='o', bubble='bang'),
    'proud': dict(eyes='happy', mouth='cat', bubble='sparkle'),
    'sad': dict(eyes='tear', mouth='frown', tear_y=1),
    'surprised': dict(eyes='wide', mouth='open'),
    'love': dict(eyes='heart', mouth='cat', bubble='heart'),
}
BUST = (6, 2, 42, 34)  # crop box in logical pixels: 36 x 32 -> 36 cols x 16 rows in half-blocks
SMALL = 2              # downsample factor for the compact terminal bust: 18 x 16 -> 18 cols x 8 rows


def bust(emote, small=False):
    spec = dict(EMOTES[emote])
    b = spec.pop('bubble', None)
    c = Canvas()
    body(c, 0, 0, 'down')
    head(c, 0, 0, **spec)
    if b == 'bang': bubble(c, 39, 9, 'bang', 0)
    if b == 'sparkle': bubble(c, 6, 6, 'sparkle', 1)
    if b == 'heart': bubble(c, 39, 8, 'heart', 0)
    c.outline()
    x0, y0, x1, y1 = BUST
    rows = [r[x0:x1] for r in c.px[y0:y1]]
    if small:
        rows = [r[::SMALL] for r in rows[::SMALL]]
    return rows


# Hand-drawn 16x16 face for the compact terminal view (8 lines). Letters index PAL in order:
# a outline b hair c hair_dark d hair_light e skin f skin_dark g iris_top h iris_bot i pupil j white
# k blush l hoodie m hoodie_light n trim q mouth r amber u tear v heart
MINI = [
    "..ac.....a...ca.",
    ".acca...aba.acca",
    ".acbaaaabbaaabca",
    "acbbbbbbbbbbbbca",
    "abbddbbbbbbbbbba",
    "abdbbbbbbbbbbbba",
    "abbbbbbbbbbbbbba",
    "abbbebbbebbbebba",
    "abeeeeeeeeeeeeba",
    "abeeeeeeeeeeeeba",
    "abeeeeeeeeeeeeba",
    "abkkeeeeeeeekkba",
    ".aeeeeeeeeeeeea.",
    "..aaeeeeeeeeaa..",
    ".almmlllnlllmmla",
    "alllllllnlllllla",
]
MINI_EYES = {  # rows 8-10, left eye at cols 3-5, right eye at cols 10-12 (mirrored)
    'open':    ["aaa", "jgi", "hhh"],
    'closed':  ["eee", "aaa", "eee"],
    'happy':   ["eae", "aea", "eee"],
    'look':    ["aaa", "gji", "hhh"],
    'focus':   ["eee", "aaa", "gih"],
    'wide':    ["aaa", "hih", "hjh"],
    'sad':     ["eea", "aaa", "hhu"],
    'heart':   ["vev", "vvv", "eve"],
}
MINI_MOUTH = {'smile': "q", 'open': "qq", 'flat': "aa", 'o': "q", 'frown': "aa", 'cat': "qeq"}
MINI_EMOTES = {
    'idle': ('closed', 'smile', None), 'happy': ('happy', 'open', None), 'thinking': ('look', 'flat', None),
    'focused': ('focus', 'flat', None), 'calling': ('wide', 'o', 'bang'), 'proud': ('happy', 'cat', 'sparkle'),
    'sad': ('sad', 'frown', None), 'surprised': ('wide', 'open', None), 'love': ('heart', 'cat', None),
}


def mini(emote):
    eyes, mouth, extra = MINI_EMOTES[emote]
    g = [list(r) for r in MINI]
    pat = MINI_EYES[eyes]
    for i in range(3):
        for j in range(3):
            g[8 + i][3 + j] = pat[i][j]
            g[8 + i][12 - j] = pat[i][j] if eyes != 'look' else pat[i][2 - j] if False else pat[i][j]
    if eyes == 'look':  # both pupils look the same way, so the right eye is not mirrored
        for i in range(3):
            for j in range(3):
                g[8 + i][10 + j] = pat[i][j]
    m = MINI_MOUTH[mouth]
    start = 8 - len(m) // 2 if len(m) % 2 else 7
    for j, ch in enumerate(m):
        g[12][start + j] = ch
    if mouth == 'frown':
        g[12][7] = 'e'; g[12][6] = 'a'; g[12][9] = 'a'; g[12][8] = 'e'; g[12][7] = 'a'; g[12][8] = 'a'
    if extra == 'bang':
        g[0][15] = 'r'; g[1][15] = 'r'
    if extra == 'sparkle':
        g[0][1] = 'r'
    if emote == 'love':
        g[0][15] = 'v'
    return [''.join(r) for r in g]


def palette_encode(rows):
    """Palette-indexed rows for the TypeScript renderer: '.' is transparent."""
    keys = list(PAL.keys())
    alphabet = 'abcdefghijklmnopqrstuvwxyz'
    inv = {PAL[k]: alphabet[i] for i, k in enumerate(keys)}
    return [''.join('.' if p is None else inv[p] for p in r) for r in rows]


def _portrait(e):
    from portrait import portrait
    return portrait(e)


def main(out):
    out = Path(out)
    pet = out / 'codex-pet' / 'kai'
    pet.mkdir(parents=True, exist_ok=True)
    sheet = atlas()
    sheet.save(pet / 'spritesheet.webp', lossless=True)
    sheet.save(out / 'kai-sheet.png', optimize=True)
    (pet / 'pet.json').write_text(json.dumps({
        'id': 'kai',
        'displayName': 'Kai',
        'description': 'Kaizen\'s blue-haired coding buddy. Reads, types, reviews, and cheers when your tests pass.',
        'spritesheetPath': 'spritesheet.webp',
    }, indent=2) + '\n')
    keys = list(PAL.keys())
    tui = {
        'palette': {'abcdefghijklmnopqrstuvwxyz'[i]: '#%02x%02x%02x' % PAL[k][:3] for i, k in enumerate(keys)},
        'large': {e: palette_encode(bust(e)) for e in EMOTES},
        'small': {e: mini(e) for e in EMOTES},
        'portrait': {e: palette_encode(_portrait(e).px) for e in EMOTES},
        'rows': [{'state': s, 'frames': n, 'timing': t} for s, n, t in zip(ROW_STATES, ROW_FRAMES, ROW_TIMING)],
        'cell': [W * SCALE, H * SCALE],
    }
    (out / 'kai.json').write_text(json.dumps(tui))
    ts = Path(__file__).resolve().parents[2] / 'src' / 'cli' / 'kai-data.ts'
    ts.write_text('// Generated by assets/gen/kai_sprite.py. Do not edit by hand.\n'
                  'export const KAI_DATA = ' + json.dumps(tui, indent=0) + ' as const;\n')
    # previews on the dark background the app uses
    bg = (11, 16, 32, 255)
    prev = Image.new('RGBA', sheet.size, bg); prev.alpha_composite(sheet); prev.convert('RGB').save(out / 'preview-sheet.png')
    em = Image.new('RGBA', (len(EMOTES) * 36 * 4 + 8, 32 * 4 + 8), bg)
    for i, e in enumerate(EMOTES):
        rows = bust(e)
        tmp = Canvas(36, 32); tmp.px = rows
        em.alpha_composite(tmp.image(4), (4 + i * 36 * 4, 4))
    em.convert('RGB').save(out / 'preview-emotes.png')
    print('wrote', pet, out / 'kai.json')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'out')
