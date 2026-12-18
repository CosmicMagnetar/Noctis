"""Mac app icon: Kai's happy bust on a navy rounded square (macOS 1024 grid). python3 make_icon.py <out.png>"""
import sys
from PIL import Image, ImageDraw
from kai_sprite import bust, Canvas

S, PAD, R = 1024, 100, 185
bg = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(bg)
for i in range(S - 2 * PAD):
    t = i / (S - 2 * PAD - 1)
    d.line([(PAD, PAD + i), (S - PAD, PAD + i)], fill=(int(16 + 14 * t), int(24 + 20 * t), int(52 + 46 * t), 255))
c = Canvas(36, 32); c.px = bust('happy')
kai = c.image(18)
bg.alpha_composite(kai, ((S - kai.width) // 2, S - PAD - kai.height + 40))
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([PAD, PAD, S - PAD, S - PAD], radius=R, fill=255)
icon = Image.new('RGBA', (S, S), (0, 0, 0, 0))
icon.paste(bg, (0, 0), mask)
icon.save(sys.argv[1] if len(sys.argv) > 1 else 'icon.png')
