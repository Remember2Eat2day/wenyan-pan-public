# -*- coding: utf-8 -*-
"""一次性素材加工：去水印 / 抠透明底 / 生成 ico。仅开发期使用，不进打包产物。"""
import os
from PIL import Image, ImageDraw

# 素材来源：开发期从剪贴板导出的两张原图，路径按各自机器改这里（仓库里不写死个人目录）
SRC1 = os.environ.get('WENYAN_BRAND_SRC1', r'C:\path\to\clipboard-2026-11-26-brand.jpg')
SRC2 = os.environ.get('WENYAN_BRAND_SRC2', r'C:\path\to\clipboard-2026-11-26-title.jpg')
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public')
BUILD = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'build')


def px(im, x, y):
    return im.getpixel((x, y))


def diff_bg(p, bg):
    return max(abs(p[0] - bg[0]), abs(p[1] - bg[1]), abs(p[2] - bg[2]))


# ---------- 图一：标志 ----------
im1 = Image.open(SRC1).convert('RGB')
w, h = im1.size
bg = px(im1, 2, 2)
print('img1 bg =', bg)

mask = Image.new('L', (w, h), 0)
mp = mask.load()
for y in range(h):
    for x in range(w):
        d = diff_bg(px(im1, x, y), bg)
        mp[x, y] = min(255, (d - 14) * 5) if d > 14 else 0

# 去右下角水印：该区域 mask 清零（标志主体不进入此区）
for y in range(int(h * 0.88), h):
    for x in range(int(w * 0.84), w):
        mp[x, y] = 0

bbox = mask.getbbox()
print('img1 content bbox =', bbox)
pad = 12
box = (max(0, bbox[0] - pad), max(0, bbox[1] - pad), min(w, bbox[2] + pad), min(h, bbox[3] + pad))
im1c = im1.crop(box)
maskc = mask.crop(box)
logo = im1c.convert('RGBA')
logo.putalpha(maskc)
logo.save(os.path.join(OUT, 'logo.png'))
print('logo.png', logo.size)

# 图标版：浅色圆角底 + 居中内容
side = max(logo.size) + 80
tile = Image.new('RGBA', (side, side), (0, 0, 0, 0))
draw = ImageDraw.Draw(tile)
draw.rounded_rectangle([0, 0, side - 1, side - 1], radius=int(side * 0.22), fill=(246, 246, 249, 255))
ox = (side - logo.size[0]) // 2
oy = (side - logo.size[1]) // 2
tile.alpha_composite(logo, (ox, oy))

sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
tile.save(os.path.join(BUILD, 'icon.ico'), sizes=sizes)
print('icon.ico written with sizes', sizes)

# ---------- 图二：书法字 ----------
im2 = Image.open(SRC2).convert('RGB')
w2, h2 = im2.size
alpha2 = Image.new('L', (w2, h2), 0)
a2 = alpha2.load()
src2 = im2.load()
for y in range(h2):
    for x in range(w2):
        p = src2[x, y]
        lum = (p[0] * 299 + p[1] * 587 + p[2] * 114) // 1000
        a = 255 - lum
        a2[x, y] = min(255, max(0, (a - 18) * 3))
# 去右下角水印
for y in range(int(h2 * 0.78), h2):
    for x in range(int(w2 * 0.88), w2):
        a2[x, y] = 0
bbox2 = alpha2.getbbox()
print('img2 content bbox =', bbox2)
pad2 = 6
box2 = (max(0, bbox2[0] - pad2), max(0, bbox2[1] - pad2), min(w2, bbox2[2] + pad2), min(h2, bbox2[3] + pad2))
title = Image.new('RGBA', (box2[2] - box2[0], box2[3] - box2[1]), (0, 0, 0, 0))
black = Image.new('RGBA', title.size, (24, 24, 28, 255))
black.putalpha(alpha2.crop(box2))
title = black
title.save(os.path.join(OUT, 'brand-title.png'))
print('done')
