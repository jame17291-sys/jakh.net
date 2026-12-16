#!/usr/bin/env python3
"""Draw the 1200x630 link-preview images described in a job file.

Called by scripts/generate-share-images.mjs; see docs/SEO-ARCHITECTURE.md.

    python3 scripts/render-share-images.py JOBS.json FONT_DIR

JOBS.json is a list of {"out", "lang", "title", "eyebrow", "art"}. "art" is a
repository-relative illustration (960x640 WebP with transparency) or null.
FONT_DIR must hold NotoSansArabic-ExtraBold.ttf, NotoSansArabic-Bold.ttf,
Lora-Bold.ttf and Lora-SemiBold.ttf (Google Fonts, SIL Open Font License).
Needs Pillow built with libraqm, so Arabic is shaped and laid out right to
left. Only images go into the repository; the fonts stay on the machine.
"""
import json
import os
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFont, features

W, H = 1200, 630
CREAM_TOP = (255, 250, 242)
CREAM_BOTTOM = (246, 232, 212)
FRAME = (227, 201, 168)
PANEL = (249, 238, 224)
INK = (50, 32, 22)
ACCENT = (148, 67, 31)
MUTED = (96, 67, 51)
MARGIN = 72
ART_BOX = (500, 334)
JPEG_QUALITY = 84

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def load_fonts(font_dir):
    def font(name, size):
        return ImageFont.truetype(os.path.join(font_dir, name), size, layout_engine=ImageFont.Layout.RAQM)

    return {
        "ar_title": lambda size: font("NotoSansArabic-ExtraBold.ttf", size),
        "ar_small": lambda size: font("NotoSansArabic-Bold.ttf", size),
        "en_title": lambda size: font("Lora-Bold.ttf", size),
        "en_small": lambda size: font("Lora-SemiBold.ttf", size),
    }


def background():
    image = Image.new("RGB", (W, H), CREAM_TOP)
    draw = ImageDraw.Draw(image)
    for y in range(H):
        t = y / (H - 1)
        colour = tuple(round(a + (b - a) * t) for a, b in zip(CREAM_TOP, CREAM_BOTTOM))
        draw.line([(0, y), (W, y)], fill=colour)
    draw.rounded_rectangle([24, 24, W - 25, H - 25], radius=30, outline=FRAME, width=2)
    return image


def cropped_logo():
    logo = Image.open(os.path.join(ROOT, "assets/riddlearabia-logo.webp")).convert("RGB")
    plain = Image.new("RGB", logo.size, logo.getpixel((2, 2)))
    mask = ImageChops.difference(logo, plain).convert("L").point(lambda v: 255 if v > 24 else 0)
    box = mask.getbbox() or (0, 0, logo.width, logo.height)
    pad = 24
    box = (max(box[0] - pad, 0), max(box[1] - pad, 0), min(box[2] + pad, logo.width), min(box[3] + pad, logo.height))
    return logo.crop(box)


def wrap(draw, text, font, width, direction):
    words = text.split()
    lines, current = [], ""
    for word in words:
        trial = f"{current} {word}".strip()
        if not current or draw.textlength(trial, font=font, direction=direction) <= width:
            current = trial
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines


def fit_title(draw, text, make_font, width, direction, max_height):
    for size in range(68, 35, -2):
        font = make_font(size)
        lines = wrap(draw, text, font, width, direction)
        line_height = round(size * (1.42 if direction == "rtl" else 1.2))
        widest = max(draw.textlength(line, font=font, direction=direction) for line in lines)
        if len(lines) <= 4 and widest <= width and line_height * len(lines) <= max_height:
            return font, lines, line_height
    raise ValueError(f"Title does not fit the share image: {text}")


def render(job, fonts, logo):
    rtl = job["lang"] == "ar"
    direction = "rtl" if rtl else "ltr"
    image = background()
    draw = ImageDraw.Draw(image)

    # Illustration on the trailing side: right for English, left for Arabic.
    art_left = MARGIN - 8 if rtl else W - MARGIN + 8 - ART_BOX[0]
    art_top = 92
    if job.get("art"):
        art = Image.open(os.path.join(ROOT, job["art"])).convert("RGBA")
        art.thumbnail(ART_BOX, Image.LANCZOS)
        image.paste(art, (art_left + (ART_BOX[0] - art.width) // 2, art_top + (ART_BOX[1] - art.height) // 2), art)

    # Brand chip under the illustration.
    chip_h = 112
    chip = logo.copy()
    chip.thumbnail((ART_BOX[0] - 120, chip_h - 16), Image.LANCZOS)
    chip_w = chip.width + 40
    chip_left = art_left + (ART_BOX[0] - chip_w) // 2
    chip_top = H - 60 - chip_h
    draw.rounded_rectangle([chip_left, chip_top, chip_left + chip_w, chip_top + chip_h], radius=22, fill=PANEL)
    image.paste(chip, (chip_left + 20, chip_top + (chip_h - chip.height) // 2))

    text_width = W - 2 * MARGIN - ART_BOX[0] - 40
    text_left = W - MARGIN - text_width if rtl else MARGIN
    text_right = text_left + text_width
    x = text_right if rtl else text_left
    anchor = "ra" if rtl else "la"
    small = fonts["ar_small" if rtl else "en_small"]

    y = 96
    if job.get("eyebrow"):
        eyebrow_font = small(28)
        draw.text((x, y), job["eyebrow"], font=eyebrow_font, fill=ACCENT, anchor=anchor, direction=direction)
        y += 64

    title_font, lines, line_height = fit_title(
        draw, job["title"], fonts["ar_title" if rtl else "en_title"], text_width, direction, 430 - y,
    )
    for line in lines:
        draw.text((x, y), line, font=title_font, fill=INK, anchor=anchor, direction=direction)
        y += line_height

    rule_y = H - 60 - chip_h // 2
    draw.line([(text_left, rule_y - 40), (text_left + 64, rule_y - 40)] if not rtl else [(text_right - 64, rule_y - 40), (text_right, rule_y - 40)], fill=ACCENT, width=4)
    site_font = small(30)
    draw.text((x, rule_y), "riddlearabia.com", font=site_font, fill=ACCENT, anchor="rm" if rtl else "lm")

    out = os.path.join(ROOT, job["out"])
    os.makedirs(os.path.dirname(out), exist_ok=True)
    image.save(out, "JPEG", quality=JPEG_QUALITY, optimize=True, progressive=True)


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    if not features.check("raqm"):
        sys.exit("Pillow was built without libraqm; Arabic titles would not be shaped.")
    with open(sys.argv[1], encoding="utf-8") as handle:
        jobs = json.load(handle)
    fonts = load_fonts(sys.argv[2])
    logo = cropped_logo()
    for job in jobs:
        render(job, fonts, logo)
    print(f"Rendered {len(jobs)} share images.")


if __name__ == "__main__":
    main()
