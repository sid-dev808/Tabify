"""Regenerate src/app/lib/glyphs.ts from the Bravura music font (SIL OFL 1.1).

    pip install fonttools
    npm pack @vexflow-fonts/bravura && tar xzf vexflow-fonts-bravura-*.tgz
    curl -O https://raw.githubusercontent.com/w3c/smufl/gh-pages/metadata/glyphnames.json
    python scripts/extract-glyphs.py package/bravura.otf package/metadata.json glyphnames.json

Each glyph becomes an SVG path in hundredths of a staff space (y down), so the
notation needs no font loading and exports (PDF/PNG/SVG) look identical."""
import json, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

WANT = """noteheadBlack noteheadHalf noteheadWhole noteheadDiamondBlack noteheadDiamondHalf noteheadDiamondWhole
gClef gClef8vb fClef fClef8vb 6stringTabClef 4stringTabClef brace
restWhole restHalf restQuarter rest8th rest16th
flag8thUp flag8thDown flag16thUp flag16thDown
accidentalSharp accidentalFlat accidentalNatural augmentationDot
timeSig0 timeSig1 timeSig2 timeSig3 timeSig4 timeSig5 timeSig6 timeSig7 timeSig8 timeSig9
tremolo1 tremolo2 tremolo3 guitarVibratoStroke wiggleVibrato stringsHarmonic
guitarString1 guitarString2 guitarString3 guitarString4 guitarString5 guitarString6
articAccentAbove articStaccatoAbove fermataAbove dynamicPiano dynamicForte dynamicMezzo
metNoteQuarterUp metNote8thUp metAugmentationDot""".split()
ANCHORED = ["noteheadBlack", "noteheadHalf", "noteheadWhole", "noteheadDiamondBlack", "noteheadDiamondHalf",
            "flag8thUp", "flag8thDown", "flag16thUp", "flag16thDown"]

font_path, meta_path, names_path = sys.argv[1:4]
names = json.load(open(names_path)); meta = json.load(open(meta_path))
font = TTFont(font_path); gs = font.getGlyphSet(); cmap = font.getBestCmap()
scale = 100 / (font["head"].unitsPerEm / 4)          # 4 staff spaces per em
lines = ["/* Generated from Bravura %s (Steinberg, SIL Open Font License 1.1) by" % meta["fontVersion"],
         "   scripts/extract-glyphs.py. Paths are in hundredths of a staff space, y down,",
         "   origin on the SMuFL baseline. w = advance, bb = [SW, NE] in staff spaces (y up). */", "",
         "export interface Glyph { d: string; w: number; bb: [[number, number], [number, number]] }",
         "export const GLYPHS: Record<string, Glyph> = {"]
for name in WANT:
    pen = SVGPathPen(gs, ntos=lambda v: ("%.1f" % v).rstrip("0").rstrip("."))
    gs[cmap[int(names[name]["codepoint"][2:], 16)]].draw(TransformPen(pen, (scale, 0, 0, -scale, 0, 0)))
    bb = meta["glyphBBoxes"][name]
    lines.append('  "%s": { d: "%s", w: %s, bb: %s },' % (name, pen.getCommands(), meta["glyphAdvanceWidths"][name], json.dumps([bb["bBoxSW"], bb["bBoxNE"]])))
lines += ["};", "", "/** Where stems attach to noteheads and flags (staff spaces, y up). */",
          "export const ANCHORS: Record<string, Record<string, [number, number]>> = %s;" % json.dumps({k: meta["glyphsWithAnchors"][k] for k in ANCHORED if k in meta["glyphsWithAnchors"]}),
          "", "/** Bravura's engraving defaults, in staff spaces. */",
          "export const ENGRAVING = %s as const;" % json.dumps({k: v for k, v in meta["engravingDefaults"].items() if k != "textFontFamily"})]
open("src/app/lib/glyphs.ts", "w").write("\n".join(lines) + "\n")
