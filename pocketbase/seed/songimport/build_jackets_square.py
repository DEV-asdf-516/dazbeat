"""유튜브 maxresdefault(1280×720) 썸네일을 가운데 720×720 정사각으로 잘라 재킷과 강조색을 만든다."""

import colorsys
import json
import sys
from pathlib import Path

from PIL import Image

S = Path(sys.argv[1])
DATA = Path(sys.argv[2])
SIDE = 720

meta = json.loads((S / 'meta.json').read_text())
accents = {}
for song in meta:
    vid = song['videoId']
    im = Image.open(S / 'thumbs' / f'{vid}.jpg').convert('RGB')
    w, h = im.size
    side = min(w, h)
    left, top = (w - side) // 2, (h - side) // 2
    im = im.crop((left, top, left + side, top + side)).resize((SIDE, SIDE), Image.LANCZOS)
    out = DATA / song['key'] / 'jacket.jpg'
    out.parent.mkdir(parents=True, exist_ok=True)
    im.save(out, 'JPEG', quality=85, optimize=True, progressive=True)

    # 채도·명도가 높은 픽셀의 색상 히스토그램 최빈 색상을 강조색으로
    bins = [[0.0, 0.0, 0.0, 0.0] for _ in range(24)]
    for r, g, b in im.resize((72, 72)).getdata():
        hh, ss, vv = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        if ss < 0.2 or vv < 0.25:
            continue
        weight = (ss ** 2) * vv
        bucket = bins[int(hh * 24) % 24]
        bucket[0] += weight
        bucket[1] += r * weight
        bucket[2] += g * weight
        bucket[3] += b * weight
    best = max(bins, key=lambda x: x[0])
    if best[0] == 0:
        rgb = (0xB8, 0xC4, 0xE8)
    else:
        r, g, b = (best[i] / best[0] / 255 for i in (1, 2, 3))
        hh, ss, vv = colorsys.rgb_to_hsv(r, g, b)
        # 어두운 UI 배경 위에서 읽히도록 채도·명도 하한을 둔다
        ss = min(max(ss, 0.45), 0.85)
        vv = min(max(vv, 0.82), 0.98)
        rgb = tuple(round(c * 255) for c in colorsys.hsv_to_rgb(hh, ss, vv))
    accents[vid] = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]

(S / 'accents.json').write_text(json.dumps(accents))
print(len(accents), 'jackets', {k: f'#{v:06X}' for k, v in accents.items()})
