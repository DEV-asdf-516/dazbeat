import json, sys
from pathlib import Path
import librosa, numpy as np
T = Path(sys.argv[1])
for vid in sys.argv[2:]:
    v, sr = librosa.load(T / 'review_stems/htdemucs' / vid / 'vocals.wav', sr=11025, mono=True)
    rms = librosa.feature.rms(y=v, frame_length=2048, hop_length=512)[0]
    fps = sr / 512
    ref = np.percentile(rms, 95) + 1e-9
    n = int(len(v) / sr)
    lv = ''.join(str(min(9, int(np.mean(rms[int(i*fps):int((i+1)*fps)]) / ref * 10))) for i in range(n))
    p = T / 'review_struct_ensemble' / f'{vid}.json'
    if not p.exists(): p = T / 'struct' / f'{vid}.json'
    st = json.loads(p.read_text())
    segs = ' '.join(f"{s['label'][:3]}@{s['start']:.1f}" for s in st['segments'])
    print(f'## {vid} dur={len(v)/sr:.1f} bpm={st.get("bpm")} struct={p.parent.name}\n  {segs}')
    for i in range(0, n, 30):
        print(f'  {i:4d}| ' + ' '.join(lv[j:j+10] for j in range(i, min(n, i+30), 10)))
