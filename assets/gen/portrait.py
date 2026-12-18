"""
Kai's terminal portrait: 32x30 pixels -> 32 columns x 15 lines of half-blocks.
Drawn for the terminal (not cropped from the full-body sprite): a bigger face, big anime eyes,
side locks, darker hair edges instead of black outlines, and a hoodie collar.
"""
from kai_sprite import Canvas, PAL

W, H = 32, 30
CX = 15.5  # the face is symmetric about the gap between columns 15 and 16


def mirror_set(c, x, y, col):
    """Set (x, y) and its mirror across the centre line."""
    c.set(x, y, col)
    c.set(int(2 * CX - x), y, col)


def base(c):
    # hood behind the head, with pointed cat ears
    for y in range(1, 9):
        w = min(y, 4)
        for x in range(5 - w // 2, 5 + w):
            mirror_set(c, x, y + 1, 'hoodie')
    for y in range(3, 7):
        mirror_set(c, 5 + (y - 3) // 2, y, 'hoodie_light')
    # back hair mass: rounded top, falls to the jaw on both sides
    for y in range(3, 26):
        if y < 13:
            half = [4, 7, 9, 10, 11, 12, 12, 13, 13, 13][min(y - 3, 9)]
        elif y < 22:
            half = 13
        else:
            half = 12
        for dx in range(half + 1):
            mirror_set(c, int(CX - 0.5 - dx), y, 'hair_dark' if y > 18 else 'hair')
    # face: wide cheeks, soft pointed chin
    rows = {11: 8, 12: 9, 13: 10, 14: 10, 15: 10, 16: 10, 17: 10, 18: 10, 19: 9, 20: 9, 21: 8, 22: 7, 23: 5, 24: 3}
    for y, half in rows.items():
        for dx in range(half):
            mirror_set(c, int(CX - 0.5 - dx), y, 'skin')
    # jaw shading and neck
    for dx in range(3, 8):
        mirror_set(c, int(CX - 0.5 - dx), 22, 'skin_dark')
    for y in (25, 26):
        for dx in range(2):
            mirror_set(c, int(CX - 0.5 - dx), y, 'skin_dark' if y == 25 else 'skin')
    # hoodie collar and shoulders
    for y in range(26, 30):
        half = {26: 8, 27: 12, 28: 14, 29: 15}[y]
        for dx in range(half):
            mirror_set(c, int(CX - 0.5 - dx), y, 'hoodie')
    for dx in range(3, 8):
        mirror_set(c, int(CX - 0.5 - dx), 26, 'hoodie_light')
    for y in range(27, 30):
        c.set(15, y, 'trim'); c.set(16, y, 'trim')
    mirror_set(c, 13, 28, 'trim'); mirror_set(c, 13, 29, 'trim')  # drawstrings
    # bangs: clean clumps, each a downward point (centre x, tip y, half width)
    for cx, tip, hw in [(7, 13, 2), (10, 15, 2), (13, 14, 2), (16, 15, 2), (19, 14, 2), (22, 15, 2), (25, 13, 2)]:
        for y in range(5, tip + 1):
            span = hw if y < tip - 2 else (1 if y < tip else 0)
            for x in range(cx - span, cx + span + 1):
                c.set(x, y, 'hair')
        c.set(cx, tip, 'hair_dark')
    for x in range(7, 25):  # forehead line between clumps sits in shadow
        if c.get(x, 12) == PAL['skin']:
            c.set(x, 12, 'skin_dark')
    # side locks framing the face, ending in points by the chin
    for y in range(12, 25):
        w = 2 if y < 21 else 1
        for dx in range(w):
            mirror_set(c, 6 - dx + (1 if y > 21 else 0), y, 'hair')
    # shine on the crown
    for x, y in [(9, 7), (10, 7), (11, 6), (12, 6), (13, 6), (19, 6), (20, 6)]:
        c.set(x, y, 'hair_light')
    # ahoge
    for x, y in [(16, 2), (17, 1), (18, 1), (19, 2), (19, 3)]:
        c.set(x, y, 'hair')
    c.set(16, 3, 'hair'); c.set(16, 4, 'hair')


EYE_L, EYE_R, EYE_Y = 9, 18, 16  # left edge x of each 5-wide eye, top row of the eye


def eye(c, x0, kind, look=0, right=False):
    y0 = EYE_Y
    if kind == 'closed':
        for x in range(x0, x0 + 5): c.set(x, y0 + 3, 'outline')
        c.set(x0 + (4 if right else 0), y0 + 2, 'outline')
        return
    if kind == 'happy':
        for i, x in enumerate(range(x0, x0 + 5)): c.set(x, y0 + 3 - (2 - abs(2 - i)), 'outline')
        return
    if kind == 'heart':
        pts = [(1, 1), (3, 1), (0, 2), (1, 2), (2, 2), (3, 2), (4, 2), (0, 3), (1, 3), (2, 3), (3, 3), (4, 3), (1, 4), (2, 4), (3, 4), (2, 5)]
        for dx, dy in pts: c.set(x0 + dx, y0 + dy, 'heart')
        c.set(x0 + 1, y0 + 2, 'white')
        return
    top, h = y0, 6
    if kind == 'focus': top, h = y0 + 2, 4
    if kind == 'wide': top, h = y0 - 1, 7
    # white, iris (two tones), pupil, highlights
    for y in range(top + 1, top + h):
        for x in range(x0, x0 + 5): c.set(x, y, 'white')
    for i, y in enumerate(range(top + 1, top + h)):
        for x in range(x0 + 1 + look, x0 + 4 + look):
            c.set(x, y, 'iris_top' if i < (h - 1) // 2 else 'iris_bot')
    if kind != 'wide':
        for y in range(top + 2, top + h - 1):
            c.set(x0 + 2 + look, y, 'pupil')
    else:
        c.set(x0 + 2 + look, top + 3, 'pupil')
    c.set(x0 + 1 + look, top + 1, 'white'); c.set(x0 + 1 + look, top + 2, 'white')
    c.set(x0 + 3 + look, top + h - 2, 'white')
    # heavy upper lash with an outer flick, light lower lash
    for x in range(x0 - (0 if right else 1), x0 + 5 + (1 if right else 0)): c.set(x, top, 'outline')
    c.set(x0 + 5 if right else x0 - 1, top - 1, 'outline')
    if kind == 'sad':
        c.set(x0 + 1, top + h - 1, 'tear'); c.set(x0 + 1, top + h, 'tear')


def brows(c, kind):
    y = EYE_Y - 2
    if kind == 'sad':
        c.set(EYE_L + 3, y - 1, 'hair_dark'); c.set(EYE_L + 4, y - 1, 'hair_dark'); c.set(EYE_L + 1, y, 'hair_dark')
        c.set(EYE_R, y - 1, 'hair_dark'); c.set(EYE_R + 1, y - 1, 'hair_dark'); c.set(EYE_R + 3, y, 'hair_dark')
    elif kind == 'focus':
        for x in range(EYE_L + 1, EYE_L + 5): c.set(x, y + 1, 'hair_dark')
        for x in range(EYE_R, EYE_R + 4): c.set(x, y + 1, 'hair_dark')


def mouth(c, kind):
    y, x = 23, 15
    shapes = {
        'smile': [(0, 0), (1, 0)], 'open': [(0, 0), (1, 0), (0, 1), (1, 1)], 'flat': [(0, 0), (1, 0)],
        'o': [(0, 0), (1, 0), (0, 1), (1, 1)], 'frown': [(0, 1), (1, 1), (-1, 1), (2, 1)][:2] + [(0, 0), (1, 0)],
        'cat': [(-1, 0), (0, 1), (1, 1), (2, 0)],
    }
    for dx, dy in shapes[kind]:
        c.set(x + dx, y + dy, 'mouth')
    if kind == 'smile':
        c.set(x - 1, y - 1, 'mouth'); c.set(x + 2, y - 1, 'mouth')


def extra(c, kind):
    if kind == 'bang':
        for y in range(2, 7): c.set(29, y, 'amber')
        c.set(29, 8, 'amber')
    if kind == 'sparkle':
        for dx, dy in [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)]: c.set(2 + dx, 10 + dy, 'amber')
        for dx, dy in [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)]: c.set(29 + dx, 4 + dy, 'amber')
    if kind == 'heart':
        for dx, dy in [(0, 0), (2, 0), (0, 1), (1, 1), (2, 1), (1, 2)]: c.set(27 + dx, 3 + dy, 'heart')
    if kind == 'sweat':
        c.set(26, 12, 'tear'); c.set(26, 13, 'tear'); c.set(25, 13, 'tear')


EMOTES = {
    'idle': ('closed', 'smile', None, None),
    'happy': ('happy', 'open', None, None),
    'thinking': ('open', 'flat', None, 1),
    'focused': ('focus', 'flat', 'focus', 0),
    'calling': ('wide', 'o', 'bang', 0),
    'proud': ('happy', 'cat', 'sparkle', None),
    'sad': ('sad', 'frown', 'sweat', 0),
    'surprised': ('wide', 'open', None, 0),
    'love': ('heart', 'cat', 'heart', None),
}


def portrait(emote):
    eyes, m, ex, look = EMOTES[emote]
    c = Canvas(W, H)
    base(c)
    eye(c, EYE_L, eyes, look or 0)
    eye(c, EYE_R, eyes, look or 0, right=True)
    brows(c, 'sad' if eyes == 'sad' else 'focus' if eyes == 'focus' else '')
    for dx in range(3):  # blush
        c.set(EYE_L - 1 + dx, 22, 'blush'); c.set(EYE_R + 3 + dx, 22, 'blush')
    mouth(c, m)
    if ex: extra(c, ex)
    c.outline()
    return c
