# 시드 채보 생성 도구

음원을 분석해 시드 채보(`pocketbase/seed/data/`)를 다시 만들고, 청취 파일로 확인한 뒤 로컬 PocketBase 에 반영하는 순서다. 명령은 모두 저장소 루트에서 실행한다.

## 1. 설치

```sh
uv venv .venv-chartgen --python 3.11
uv pip install --python .venv-chartgen/bin/python -r pocketbase/seed/chartgen/requirements.txt
```

- `.venv-chartgen/` 는 `.gitignore` 대상이다.
- 첫 분석 실행 때 Beat This!(`final0`)와 Demucs(`htdemucs`) 체크포인트를 내려받는다. 인터넷 연결이 필요하다.

## 2. 시드 데이터 백업

시드 데이터는 git 기록이 없으므로 `--write` 전에 반드시 백업한다.

```sh
tar -czf ~/Desktop/project/pb_seed_data_backup_$(date +%Y%m%d)_pre_chartgen.tgz -C pocketbase/seed data
```

## 3. 음원 분석

음원은 `<videoId>.wav` 파일이 있는 폴더를 `--audio-dir` 로 넘긴다.

전 곡(약 238곡, 3~4시간 예상이라 백그라운드로 돌린다):

```sh
.venv-chartgen/bin/python pocketbase/seed/chartgen/analyze_audio.py \
  --manifest pocketbase/seed/data/manifest.json \
  --audio-dir <videoId.wav 가 있는 폴더> \
  --out audio-check/chartgen/features-v2/
```

곡 지정(곡 키를 뒤에 나열):

```sh
.venv-chartgen/bin/python pocketbase/seed/chartgen/analyze_audio.py \
  --manifest pocketbase/seed/data/manifest.json \
  --audio-dir <videoId.wav 가 있는 폴더> \
  --out audio-check/chartgen/features-v2/ \
  <songKey> <songKey>
```

- 분석 버전·음원·오프셋·구간이 같은 결과가 이미 있으면 건너뛴다. 다시 돌리려면 `--force`.
- 음원이 게임 영상과 다른 원본이면 `--audio-offset-ms N`(영상 ms = 음원 ms + N).
- 종료 코드: 0 성공, 1 음원 없는 곡이 있음(나머지는 진행), 2 인자 오류나 manifest 에 없는 곡 키.

## 4. 채보 생성

먼저 `--write` 없이 돌려 리포트만 만든다(dry run, 시드는 그대로).

```sh
node --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/generateCharts.ts \
  --data pocketbase/seed/data \
  --features audio-check/chartgen/features-v2 \
  --out audio-check/chartgen/reports \
  [songKey…]
```

리포트를 확인한다.

- `audio-check/chartgen/reports/summary.csv`: 채보마다 노트 수, nps, 레벨, 경고. 분석 JSON 이 없어 건너뛴 곡은 `skipped` 줄.
- `audio-check/chartgen/reports/<songKey>/report.json`: 채보별 경고와 통계.
- `audio-check/chartgen/reports/<songKey>/decisions-<difficulty>.csv`: 소리마다 넣었는지, 뺐는지와 그 이유.
  - Hard 는 Normal 의 박·마디첫박 타격만 고정하고, 나머지 Normal 타격(1/2박, 미확정)은 후보로 다시 겨룬다. 순서는 소리 점수에 구절 비중(그 소리 묶음의 점수 합 ÷ 중심 소리 묶음의 점수 합, 앞뒤 한 마디 포함)을 곱한 값이다. 한 타격에 여러 소리가 겹치면 비중을 곱한 값이 가장 큰 소리로 센다. 박·마디첫박 후보는 비중을 곱하지 않는다.
  - Expert 는 Hard 의 핵심(아래 난이도에서 이어진 것과 박·마디첫박)만 물려받고, 마디의 중심 소리를 먼저 고른다.
  - 아래 난이도 타격이 간격이나 밀도 상한에 걸려 빠지면 `아래 난이도 보조 타격, 간격 부족으로 <시각> <소리>에 밀림`처럼 자리를 차지한 타격을 적고, 그 타격 쪽에는 `<시각> <소리> 대신`을 붙인다. 밀도 상한은 그 2초 창에 마지막으로 들어간 타격을 적는다.
- `audio-check/chartgen/reports/<songKey>/sections.csv`: 마디마다 중심 소리(앞뒤 한 마디를 더한 소리 묶음별 점수 합이 가장 큰 것), 난이도별 노트 수, Hard 와 Expert 에서 밀린 아래 난이도 타격 수.

경고 통계가 괜찮으면 같은 명령에 `--write` 를 붙여 시드 채보 파일과 manifest 의 `levels` 를 쓴다.

```sh
node --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/generateCharts.ts \
  --data pocketbase/seed/data \
  --features audio-check/chartgen/features-v2 \
  --out audio-check/chartgen/reports \
  --write [songKey…]
```

## 5. 후보 비교

실험 후보는 시드 사본에 `--write` 해서 만든다. 실제 시드(`pocketbase/seed/data`)에는 쓰지 않는다. 사본은 `manifest.json` 의 `songs` 를 대상 곡으로 줄이고 그 곡 폴더를 복사한 것이다.

```sh
node --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/generateCharts.ts \
  --data audio-check/chartgen/experiments/<후보>/data \
  --features audio-check/chartgen/features-v2 \
  --out audio-check/chartgen/experiments/<후보>/reports \
  --write <songKey…>
```

측정(구간은 영상 ms, 생략하면 곡 전체):

```sh
node --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/measureCharts.ts \
  --data pocketbase/seed/data \
  --features audio-check/chartgen/features-v2 \
  --variant 현재=pocketbase/seed/data \
  --variant <이름>=<후보 data 폴더> \
  --out <출력 폴더> \
  [--lanes 4,5,6] [--difficulties hard,expert] [--range <startMs>-<endMs>] <songKey…>
```

- `metrics.csv`, `metrics.md`: 노트 수, NPS, 2초 피크, 4마디별 노트 수(첫 칸은 첫 마디 전), 동시타 조합, 손별 노트, 같은 손 빠른 연속, 빠른 연타, 4노트 모양(최다, ABAB, 계단), 홀드 중 같은 손과 반대 손 노트, 겹홀드, 아래 난이도 시각 공유율.
- 후보 채보는 `parseChart` 로 검증한다. 같은 레인 겹침이 있으면 멈춘다.

한 구간만 바꾼 채보(구간 안은 후보, 밖은 기준 채보):

```sh
node --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/spliceCharts.ts \
  --data pocketbase/seed/data \
  --base pocketbase/seed/data \
  --variant <후보 data 폴더> \
  --out <출력 data 폴더> \
  --range <startMs>-<endMs> [--lanes 4] [--difficulties hard,expert] <songKey…>
```

## 6. 청취 파일

원본 믹스에 박 클릭과 노트 클릭을 얹은 WAV 를 만든다. 시간 범위(`--start-ms`·`--end-ms`)는 영상 ms 다. 출력은 `audio-check/<곡 제목>/` 에 둔다.

박만(Lucy 부터 확인한다):

```sh
.venv-chartgen/bin/python pocketbase/seed/chartgen/render_check.py \
  --audio <videoId.wav 가 있는 폴더>/<videoId>.wav \
  --features audio-check/chartgen/features-v2/<songKey>.json \
  --start-ms 30000 --end-ms 60000 \
  --out "audio-check/<곡 제목>/beats.wav"
```

노트(박 클릭을 빼려면 `--no-beats`):

```sh
.venv-chartgen/bin/python pocketbase/seed/chartgen/render_check.py \
  --audio <videoId.wav 가 있는 폴더>/<videoId>.wav \
  --features audio-check/chartgen/features-v2/<songKey>.json \
  --chart pocketbase/seed/data/<songKey>/charts/<채보 파일>.json \
  --no-beats \
  --start-ms 30000 --end-ms 60000 \
  --out "audio-check/<곡 제목>/notes-expert.wav"
```

- 박 클릭은 마디 첫 박이 높은 음, 나머지 박이 낮은 음이다. 노트 클릭은 레인마다 음높이가 다르고, 홀드는 끝까지 작은 소리가 이어진다.
- 종료 코드 2: 범위가 비었거나 음원 길이 밖이다.

Lucy 다음에는 성격이 다른 곡 몇 개를 같은 방법으로 확인한다.

## 7. 블라인드 비교

원본(백업) 채보와 새 채보를 이름을 가린 채 비교한다.

1. 백업 tgz 를 `audio-check/chartgen/original/` 에 푼다.

   ```sh
   mkdir -p audio-check/chartgen/original
   tar -xzf ~/Desktop/project/pb_seed_data_backup_<YYYYMMDD>_pre_chartgen.tgz -C audio-check/chartgen/original
   ```

2. 같은 구간, 같은 설정(박 클릭 여부 포함)으로 원본 채보(`audio-check/chartgen/original/data/<songKey>/charts/<채보 파일>.json`)와 새 채보(`pocketbase/seed/data/<songKey>/charts/<채보 파일>.json`)를 각각 `render_check.py` 로 만든다.
3. 두 파일 이름을 `X.wav`, `Y.wav` 로 가린다. 어느 쪽이 원본인지는 짝 키 파일(예: `audio-check/<곡 제목>/key.txt`)에 따로 적고, 평가가 끝날 때까지 열지 않는다. 곡마다 X·Y 순서를 번갈아 바꾼다.
4. 원본, 후보라는 설명 없이 아래 세 가지를 묻는다.
   - “어느 쪽이 노래를 치는 느낌이었나?”
   - “어느 초에 무슨 소리를 쳤는지 바로 알겠나?”
   - “손이 불편했던 대목은?”
5. 점수는 참고만 한다. 차이를 설명할 수 없으면 개선으로 판정하지 않고 의견과 구간을 남긴다.

## 8. 로컬 PocketBase 반영

사용자 확인을 받은 뒤에만 한다. 로컬 점수가 가리키는 채보 revision 이 바뀌어 되돌리기 어렵다.

```sh
node --env-file-if-exists=.env --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/patchLocalCharts.ts \
  [--data pocketbase/seed/data] [songKey…]
```

- `.env` 의 `VITE_POCKETBASE_URL` 이 loopback(localhost, 127.0.0.1, [::1])일 때만 동작한다.
- 곡 키를 안 주면 manifest 전 곡이다. 서버의 `data`, `level` 이 시드와 다른 채보만 갱신하고, 서버에 짝이 없는 채보는 경고 한 줄로 모아 알린다.

## 9. 산출물 위치

모두 `.gitignore` 대상인 `audio-check/` 아래에 둔다.

| 산출물    | 위치                                                                |
| --------- | ------------------------------------------------------------------- |
| 분석 JSON | `audio-check/chartgen/features-v2/<songKey>.json`                   |
| 실험 후보 | `audio-check/chartgen/experiments/<후보>/`                          |
| 리포트    | `audio-check/chartgen/reports/`                                     |
| 청취 파일 | `audio-check/<곡 제목>/`                                            |
| 원본 채보 | `audio-check/chartgen/original/` (백업 tgz 를 푼 것)                |
| 시드 백업 | `~/Desktop/project/pb_seed_data_backup_<YYYYMMDD>_pre_chartgen.tgz` |

## 10. 미검증 표시

청취·플레이·블라인드 평가 전에는 미검증, '채보 개선 완료'라고 쓰지 않는다. 하지 못한 항목은 보고에 "미검증"으로 남긴다.
