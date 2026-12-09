#!/usr/bin/env python3
"""Builds the room's Fluent emoji set (#556) from microsoft/fluentui-emoji.

    python3 -I scripts/fluent-emoji/build_fluent_emoji.py \
        <fluentui-emoji checkout> <unicode-emoji-json data-ordered-emoji.json> <commit>

Writes one 64px WebP per emoji (the 3D style, default skin tone) to
public/emoji/fluent3d/, the upstream MIT license beside them, and the
picker's index to src/COMPONENTs/emoji/fluent_emoji_index.json. The ordered
list only sorts the picker the way Unicode does; it is not shipped.
"""
import glob
import json
import os
import shutil
import sys

from PIL import Image

SIZE = 64
GROUPS = [
    "Smileys & Emotion",
    "People & Body",
    "Animals & Nature",
    "Food & Drink",
    "Travel & Places",
    "Activities",
    "Objects",
    "Symbols",
    "Flags",
]


def key_of(codepoints):
    return "-".join(c for c in codepoints if c != "fe0f")


def main(src, ordered_path, commit):
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    out_dir = os.path.join(root, "public", "emoji", "fluent3d")
    index_path = os.path.join(root, "src", "COMPONENTs", "emoji", "fluent_emoji_index.json")
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(os.path.dirname(index_path), exist_ok=True)

    with open(ordered_path, encoding="utf-8") as f:
        ordered = json.load(f)
    rank = {key_of(f"{ord(ch):x}" for ch in glyph): i for i, glyph in enumerate(ordered)}

    items = []
    for meta_path in sorted(glob.glob(os.path.join(src, "assets", "*", "metadata.json"))):
        with open(meta_path, encoding="utf-8") as f:
            meta = json.load(f)
        base = os.path.dirname(meta_path)
        pngs = glob.glob(os.path.join(base, "3D", "*.png")) or glob.glob(
            os.path.join(base, "Default", "3D", "*.png")
        )
        if not pngs or meta.get("group") not in GROUPS:
            raise SystemExit(f"unexpected asset layout: {meta_path}")
        key = key_of(meta["unicode"].lower().split(" "))
        Image.open(pngs[0]).convert("RGBA").resize((SIZE, SIZE), Image.LANCZOS).save(
            os.path.join(out_dir, f"{key}.webp"), "WEBP", quality=88, method=6
        )
        name = meta["cldr"]
        words = [k for k in meta.get("keywords", []) if k != name]
        items.append(
            (GROUPS.index(meta["group"]), rank.get(key, 10**6), key, meta["glyph"], name, " ".join(words))
        )

    items.sort(key=lambda it: (it[0], it[1], it[2]))
    index = {
        "source": f"microsoft/fluentui-emoji@{commit}",
        "style": "3D",
        "size": SIZE,
        "groups": GROUPS,
        # [key, glyph, name, group index, keywords]
        "items": [[key, glyph, name, group, words] for group, _, key, glyph, name, words in items],
    }
    with open(index_path, "w", encoding="utf-8") as fh:
        json.dump(index, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write("\n")
    shutil.copy(os.path.join(src, "LICENSE"), os.path.join(out_dir, "LICENSE.txt"))
    print(f"{len(items)} emoji -> {os.path.relpath(out_dir, root)}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])
