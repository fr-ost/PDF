"""Makes the fonts in public/fonts that the PDF editor falls back to.

The originals come from Google Fonts (SIL Open Font License 1.1). They are
reduced to the characters the editor can write, without hinting and layout
tables, and keep their glyph shapes and widths. "Carlito" is a reserved font
name, so its reduced version is called "Unique Sans".

Usage: python scripts/reduce-fonts.py <folder with the original .ttf files>
(needs fontTools; file names as published by Google Fonts or @expo-google-fonts)
"""
import pathlib
import sys

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

FAMILIES = {"Arimo": "Arimo", "Tinos": "Tinos", "Cousine": "Cousine", "Carlito": "Unique Sans", "Caladea": "Caladea"}
STYLES = {"400Regular": ("Regular", "regular"), "700Bold": ("Bold", "bold"), "400Regular_Italic": ("Italic", "italic"), "700Bold_Italic": ("Bold Italic", "bolditalic")}
# Latin with all accents, Greek, Cyrillic, Vietnamese, punctuation, currency, letterlike, arrows, maths and simple shapes.
RANGES = [
    (0x20, 0x7E), (0xA0, 0x24F), (0x259, 0x259), (0x2BB, 0x2BC), (0x2C6, 0x2C7), (0x2C9, 0x2C9), (0x2D8, 0x2DD), (0x300, 0x304), (0x306, 0x30C),
    (0x31B, 0x31B), (0x323, 0x328), (0x370, 0x3FF), (0x400, 0x52F), (0x1E00, 0x1EFF), (0x2000, 0x206F), (0x2070, 0x209F), (0x20A0, 0x20CF),
    (0x2100, 0x218F), (0x2190, 0x21FF), (0x2200, 0x22FF), (0x2300, 0x23FF), (0x25A0, 0x25FF), (0x2600, 0x27BF),
]


def main(source: pathlib.Path) -> None:
    target = pathlib.Path(__file__).resolve().parent.parent / "public" / "fonts"
    target.mkdir(parents=True, exist_ok=True)
    for original, family in FAMILIES.items():
        for style, (label, suffix) in STYLES.items():
            path = next(source.rglob(f"{original}_{style}.ttf"))
            font = TTFont(path)
            options = Options()
            options.layout_features = []
            options.hinting = False
            options.glyph_names = False
            options.notdef_outline = True
            options.name_IDs = [0, 1, 2, 3, 4, 6, 13, 14]
            options.drop_tables += ["GSUB", "GPOS", "GDEF", "DSIG", "gasp", "kern", "STAT", "meta", "MVAR"]
            subsetter = Subsetter(options)
            subsetter.populate(unicodes=[c for a, b in RANGES for c in range(a, b + 1)])
            subsetter.subset(font)
            names = {1: family, 2: label, 3: f"{family} {label}, reduced for Unique PDF", 4: f"{family} {label}", 6: f"{family}-{label}".replace(" ", "")}
            for name_id, value in names.items():
                font["name"].setName(value, name_id, 3, 1, 0x409)
            font["name"].names = [record for record in font["name"].names if record.platformID == 3]
            out = target / f"{family.lower().replace(' ', '-')}-{suffix}.ttf"
            font.save(out)
            print(f"{out.name}: {out.stat().st_size // 1024} KB, {len(font.getBestCmap())} characters")


if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]))
