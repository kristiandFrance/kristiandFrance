"""Builds subsetted, base64 woff2 fonts for embedding in the SVGs."""
import base64, io, sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

CHARS = ''.join(chr(c) for c in range(32, 127)) + '·→■—–’▸…×'

def Build(path, axes):
    """Instances a variable font at the given axes, subsets it and returns a base64 woff2 string."""
    font = TTFont(path)
    font = instancer.instantiateVariableFont(font, axes)
    opts = subset.Options(); opts.flavor = 'woff2'; opts.layout_features = ['kern', 'liga']
    sub = subset.Subsetter(opts); sub.populate(text=CHARS); sub.subset(font)
    buf = io.BytesIO(); font.flavor = 'woff2'; font.save(buf)
    return base64.b64encode(buf.getvalue()).decode()

if __name__ == '__main__':
    d = sys.argv[1]
    import json
    out = {
        'saira800': Build(f'{d}/Saira%5Bwdth,wght%5D.ttf', {'wght': 800, 'wdth': 100}),
        'saira500': Build(f'{d}/Saira%5Bwdth,wght%5D.ttf', {'wght': 500, 'wdth': 100}),
        'mono400': Build(f'{d}/JetBrainsMono%5Bwght%5D.ttf', {'wght': 400}),
        'mono700': Build(f'{d}/JetBrainsMono%5Bwght%5D.ttf', {'wght': 700}),
    }
    json.dump(out, open('fonts.json', 'w'))
    print({k: len(v) for k, v in out.items()})
