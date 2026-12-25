# 시드 채보 생성 도구

음원을 분석해 시드 채보(`pocketbase/seed/data/`)를 다시 만들고, 청취 파일로 확인한 뒤 로컬 PocketBase 에 반영하는 순서다. 명령은 모두 저장소 루트에서 실행한다.

## 1. 설치

분석 환경:

```sh
uv venv .venv-chartgen --python 3.11
uv pip install --python .venv-chartgen/bin/python -r pocketbase/seed/chartgen/requirements.txt
```

- `.venv-chartgen/` 는 `.gitignore` 대상이다.
- 첫 분석 실행 때 Beat This!, Demucs, Basic Pitch, ADTOF, ddc_onset 체크포인트를 내려받는다. 인터넷 연결이 필요하다. 고정 버전과 라이선스는 `models.json` 에 있다.

모델 채보 환경(V32, V32-mini, Ensomi R2):

```sh
bash pocketbase/seed/chartgen/setup_models.sh [설치 폴더, 기본 ~/.cache/dazbeat-chartgen] [all|mapper|ensomi]
```

- `venv-mapper`(Python 3.10, Mapperatorinator 고정 커밋)와 `venv-ensomi`(Python 3.10, ensomi-model 고정 커밋, `[mps]`)를 만들고 V32, V32-mini, Ensomi R2 가중치를 받는다. `run_chartgen.sh` 가 기본 경로에서 곡 처리 전에 가족별 한 번 자동 준비하므로 별도 설치 명령은 선택 사항이다.
- 관리 폴더의 완료 기록은 고정 코드/가중치 revision, 설치 환경, 가중치 파일을 확인할 때만 재사용한다. 확인된 설치는 오프라인에서도 다시 받지 않는다. 이전 수동 설치에 완료 기록이 없거나 파일/의존성이 빠졌다면 한 번 확인·보완한다. 설치 시 `git`, `uv`, Python 3.10 이상과 인터넷 연결이 필요하며(자동 준비는 분석 Python을 사용한다) 기존 자원 제한을 넘으면 중단한다.

명령에 넘길 생성기 버전은 아래로 읽는다. 분석, 모델, 보정 결과에 기록만 하고 캐시 키에는 쓰지 않는다.

```sh
version=$(node --import ./pocketbase/seed/resolveTsImports.mjs --input-type=module \
  -e "import { CHARTGEN_VERSION } from '$PWD/pocketbase/seed/chartgen/generateCharts.ts'; console.log(CHARTGEN_VERSION)")
```

## 2. 시드 데이터 백업

시드 데이터는 git 기록이 없으므로 `--write` 전에 반드시 백업한다.

```sh
tar -czf ~/Desktop/project/pb_seed_data_backup_$(date +%Y%m%d)_pre_chartgen.tgz -C pocketbase/seed data
```

## 3. 보정

분석 전에 검출기 시각 편향과 템포 보정 여유값을, 그다음 난이도별 물리 한계를 정한다. 두 단계가 같은 파일(`calibrationVersion` 2)을 고쳐 쓰고, 값마다 쓴 통계와 자료를 `sources` 에 남긴다.

```sh
.venv-chartgen/bin/python -B pocketbase/seed/chartgen/calibrate_chartgen.py \
  --out audio-check/chartgen/v3/calibration.json --generator-version "$version" \
  timing --work audio-check/chartgen/v3/calibration-work [case…]
```

- `detectorBiasMs`: 합성 fixture 의 정답 시각과 검출기마다 잰 시각의 차이 중앙값이다. 합치기 단계가 이 값을 빼서 드럼, 음높이, 믹스 공격점이 같은 순간을 같은 시각으로 읽게 한다.
- `tempoCorrectionMargin`: 구간별 이득(x0.5, x2 중 높은 점수 − x1 점수)에서, 정답이 x1 이 아닌 구간의 최소 이득과 x1 구간의 최대 이득의 중점이다. 둘이 겹치면 x1 최대 이득 바로 위 값으로 정해 맞던 구간은 보정하지 않고, 보정 못 하는 비-x1 구간은 `uncorrectedNonX1` 에 남긴다.

```sh
.venv-chartgen/bin/python -B pocketbase/seed/chartgen/calibrate_chartgen.py \
  --out audio-check/chartgen/v3/calibration.json --generator-version "$version" \
  charts --legacy-data <백업을 푼 data 폴더> <사람이 만든 채보가 있는 곡 key…>
```

- 옛 4K 채보(legacy)에서 난이도별 2초 창 초당 노트 수 95백분위(`maxNotesPerSecond`), 이웃 타격 간격, 같은 키 간격, 홀드 길이, 홀드 뒤 여유의 5백분위(`minGapMs`, `comfortLaneGapMs`, `minHoldMs`, `minReleaseGapMs`), rosu-pp 스타와 홀드 비율 중앙값을 정한다. 순서가 뒤집히면 앞 난이도 값으로 맞춘다.
- 홀드 시작부터 홀드가 끝난 뒤 첫 타격까지의 박 수 5백분위를 `minHoldSpanBeats` 로 정한다. 한 박은 그 곡 Easy 채보에서 가장 흔한 간격이다. 느린 곡의 짧은 음절이 ms 기준을 넘어 홀드가 되는 것을 막는다.
- legacy 4곡(sample, karma, lucy, moechakka)은 사람이 만든 채보가 아니며, 간격이 일정한 격자를 채운 모양이다. 새 기준이나 비교 대상으로 쓰지 않는다. 지금 `calibration.json` 의 난이도별 한도는 이 4곡에서 나온 임시값이라, 새 기준이 정해지면 다시 정한다.

## 4. 음원 분석

음원은 `<videoId>.wav` 파일이 있는 폴더를 `--audio-dir` 로 넘긴다. sources 단계가 모델을 돌려 곡별 캐시를 쓰고, fuse 단계가 캐시만 읽어 분석 v3 JSON 을 쓴다.

```sh
.venv-chartgen/bin/python -B pocketbase/seed/chartgen/analyze_audio.py \
  --manifest pocketbase/seed/data/manifest.json \
  --audio-dir <videoId.wav 가 있는 폴더> \
  --calibration audio-check/chartgen/v3/calibration.json \
  --sources audio-check/chartgen/v3/sources --out audio-check/chartgen/v3/analysis \
  --generator-version "$version" [--stage sources|fuse|all] [songKey…]
```

- 캐시 키(분석기 버전, 음원 해시, 구간, 모델 고정값, fuse 설정, 보정값 해시)가 같으면 건너뛴다. 다시 돌리려면 `--force`.
- 합치기 규칙:
  - 한 소리에서 같은 순간에 시작한 음(화음)은 한 번의 타격이다.
  - 타격마다 다른 검출기의 근거(`corroboratedBy`)를 적는다. 믹스 공격점, DDC 순이고 멜로디만 자기 스템 onset 도 근거로 인정한다. 근거 없는 음은 시각을 믿을 수 없어 노트가 되지 않는다. 믹스 공격점이 2초 넘게 없는 조용한 구간만 그 구간 크기에 맞춰 피크를 다시 찾아 음높이가 잡힌 음의 근거로 쓴다.
  - 박은 간격이 안정된 구간 안에서 앞뒤 4박의 중앙값 기울기로 다듬고 킥, 스네어에 위상을 맞춘다. 이동은 각각 추적기 한 프레임(20ms)까지다.
- 음원이 게임 영상과 다른 원본이면 `--audio-offset-ms N`(영상 ms = 음원 ms + N).
- 종료 코드: 0 성공, 1 실패한 곡이 있음(나머지는 진행), 2 인자 오류나 manifest 에 없는 곡 키.

내부 진단용 onset 세기. 생성기가 타격 근거로 쓰는 믹스 공격점과 같은 신호(같은 믹스의 librosa onset_strength, 22050Hz, hop 256)라서 독립 평가가 아니다:

```sh
.venv-chartgen/bin/python -B pocketbase/seed/chartgen/onset_envelope.py \
  --manifest pocketbase/seed/data/manifest.json \
  --audio-dir <videoId.wav 가 있는 폴더> \
  --out audio-check/chartgen/v3/envelopes [--audio-offset-ms N] [songKey…]
```

- `--audio-offset-ms` 는 분석에 준 값과 같게 넘긴다. 음원에서 읽는 구간이 게임 구간에서 그만큼 옮겨진다.

## 5. 모델 채보

곡마다 키 수 4, 5, 6 과 난이도마다 V32 를 한 번 돌린다(Ensomi R2 는 4K 만). 분석 v3 의 템포맵으로 타이밍 전용 `.osu` 를 만들어 넘기고(4마디마다 실측 다운비트로 다시 고정해 박이 밀리지 않는다), 따로 타이밍 모델을 띄우거나 키 수가 다른 결과는 실패로 남긴다.

```sh
.venv-chartgen/bin/python -B pocketbase/seed/chartgen/model_charts.py --model v32 \
  --analysis audio-check/chartgen/v3/analysis --audio-dir <videoId.wav 가 있는 폴더> \
  --calibration audio-check/chartgen/v3/calibration.json --out audio-check/chartgen/v3/model-charts \
  --mapper-python ~/.cache/dazbeat-chartgen/venv-mapper/bin/python \
  --mapper-src ~/.cache/dazbeat-chartgen/src/Mapperatorinator \
  --generator-version "$version" [songKey…]
```

- Ensomi R2 는 `--model ensomi --ensomi-python ~/.cache/dazbeat-chartgen/venv-ensomi/bin/python`.
- 실행 전 자원 검사(메모리 압력, 여유 메모리 6GiB, 스왑, 디스크, 부하, 무거운 프로세스)를 통과해야 시작하고, 도중에 한도를 넘으면 멈춘다. 검사에서 막힌 요청은 아무것도 쓰지 않고 다음 실행으로 남는다.
- 실패하면 V32 CPU, V32-mini(MPS, CPU), 4K 는 Ensomi R2 순으로 넘어간다. 결과 파일은 `<songKey>/<모델>-<k>k-<난이도>.json` 이고 앞선 실패와 이유를 `fallback` 에 적는다. V32 요청이 Ensomi 로 넘어간 결과는 `v32-ensomi-…` 에 따로 써서 독립 Ensomi 요청의 `ensomi-…` 를 지우거나 덮지 않는다.
- 타이밍 `.osu` 는 Mapperatorinator 의 slider 파서가 요구하는 헤더(제목, 아티스트, 제작자, 버전, 음원 파일, HP, OD)를 Mapperatorinator 기본값으로 채운다.
- `modelConditions`: V32 는 따로 돌린 `compile_args` 결과(`checkedArgs`, `conditionTokensEnabled`)와, 실제 추론에서 `Processor.get_class_vector` 가 만든 조건 토큰(`classVectors`: 설정값, 토큰 id, 이름)을 적는다. 추론이 토큰을 남기지 않으면 `status: unverified` 다. Ensomi 는 확인할 길이 없어 `unverified`.
- 실제 모델 실행은 이 문서 작성 시점에 확인하지 않았다(가짜 추론 프로그램으로만 시험).

## 6. legacy 채보 정렬

패턴 이전 백업의 legacy 채보를 영상 id 로 현재 곡에 잇고, onset 세기와 상호상관해 시간 차(lag)를 구한다. 4K expert 채보의 최고점이 다른 lag 보다 3 표준편차 이상 높을 때만 인정하고, 인정한 곡의 4K 채보를 lag 만큼 옮겨 시드와 같은 경로에 쓴다.

```sh
.venv-chartgen/bin/python -B pocketbase/seed/chartgen/align_reference.py \
  --manifest pocketbase/seed/data/manifest.json \
  --legacy-data <백업을 푼 data 폴더> \
  --envelopes audio-check/chartgen/v3/envelopes \
  --out audio-check/chartgen/v3/references
```

- 사람이 만들지 않은 legacy 4곡(sample, karma, lucy, moechakka)은 lag 를 재지 않고 `notHumanChart` 로 제외한다. 그래서 legacy 채보 F1 은 이 채보들로 재지 않는다.
- `--out` 이 `--legacy-data` 나 `--manifest` 가 있는 시드 폴더와 같거나 서로를 품으면 아무것도 쓰지 않고 거부한다(종료 코드 2). 지우거나 쓸 파일(`alignment.json`, 지난 채보, 새 채보) 중 하나라도 링크를 따라 `--out` 밖으로 나가면 역시 아무것도 바꾸지 않고 거부한다. 새 채보를 모두 읽고 옮긴 뒤에야 파일을 바꾸므로, 읽다 실패하면 지난 결과와 `alignment.json` 이 그대로 남는다. 새 채보와 `alignment.json` 은 모두 같은 폴더의 새 임시 파일에 먼저 쓴 뒤 한꺼번에 바꿔 끼우므로 하드링크로 이어진 원본을 건드리지 않는다. 임시 파일을 쓰다 실패하면 아무것도 바꾸지 않고, 바꿔 끼우다 실패하면 이미 바꾸거나 지운 파일을 되돌려 지난 결과와 보고서를 그대로 둔다. 다시 돌리면 지난 `alignment.json` 에 인정된 곡의 난이도(`difficulties`)로 적힌 채보만 지우고 새로 쓴다.
- 곡마다 lag, 점수, z 값, 인정 여부와 이유는 `<out>/alignment.json` 에 남는다. lag 를 시도하는 수가 많아 관계없는 채보도 z 3~4 가 나올 수 있으므로, 보정에 쓰기 전에 실제 곡의 z 값을 확인한다.

## 7. 채보 생성

먼저 `--write` 없이 돌려 리포트만 만든다(dry run, 시드는 그대로).

```sh
node --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/generateCharts.ts \
  --data pocketbase/seed/data \
  --features audio-check/chartgen/v3/analysis \
  --calibration audio-check/chartgen/v3/calibration.json \
  --envelopes audio-check/chartgen/v3/envelopes \
  [--model-charts audio-check/chartgen/v3/model-charts] \
  --out audio-check/chartgen/v3/reports \
  [songKey…]
```

- `--write` 는 현재 채보를 담은 별도 폴더 `--baseline <data 폴더>` 가 있어야 하고 `--data` 와 같으면 거부한다. 실제 시드에 쓸 때는 백업을 푼 폴더를 기준으로 준다.
- 채보마다 baseline(현재 채보), dsp(실측 리듬), hybrid(실측 리듬에 모델 타격을 우선), model(핵심 타격과 모델 타격만) 후보를 만든다. 셋 다 같은 핵심 타격, 홀드 규칙, 레인 탐색을 쓴다.
- hybrid, model 후보가 핵심 타격을 잃은 구절(레인 탐색에서 버렸거나, 선택에서 뺐는데 dsp 가 지키는 핵심 타격)은 그 구절만 dsp 로 바꾼다. 바꾼 경계에서 최소 간격에 걸리는 두 타격은 핵심이 아닌 쪽 중 점수가 낮은 것을 빼고(`decisions` 에 간격 제외로 남김), 반대편 첫 타격까지 울리는 홀드는 놓는 여유만큼 줄이거나 탭으로 바꾼다. 그래도 하드 검사에 걸리는 구절은 바꾸지 않고 나머지 구절의 교체는 유지한다.
- 고르는 순서: 버린 핵심 타격(레인 탐색에서 버린 것과 선택에서 뺀 것을 한 번씩)이 적은 것, 주선율 보존율이 높은 것, 손 부담이 적은 것, hybrid, dsp, model. baseline 은 다른 후보가 모두 탈락했을 때만 쓴다. onset 세기 F 는 고르는 데 쓰지 않고 내부 진단(`diagnostic`)으로만 적는다. 생성과 같은 신호라 독립 평가가 아니다.
- 곡, WAV, 오프셋, 분석, 보정 해시가 다르거나 형식이 틀린 모델 채보는 그 파일만 빼고 `quarantinedModelCharts` 에 이유를 적는다. 곡은 계속 만든다.
- `--resume`: 같은 생성기 버전과 입력 해시로 생성된 곡은 건너뛴다. 생성 규칙을 바꾸면 `CHARTGEN_VERSION` 을 올린다.
- 종료 코드: 0 전 곡 생성, 1 실패나 건너뛴 곡이 있거나 `--write` 기준 폴더가 없거나 `--data` 와 같음(이때는 아무것도 하지 않는다).

리포트(`--out` 아래):

- `--out` 이 `--data`, `--baseline`, `--features`, `--envelopes`, `--model-charts` 와 같거나 서로를 품거나, `--calibration` 파일이 `--out` 안에 있으면 아무것도 쓰지 않고 거부한다. 곡 키가 `candidates`, `state.json`, `manifest.json`, `run.json`, `summary.csv` 처럼 `--out` 바로 아래 항목 이름과 같아도 거부한다.

- `manifest.json`: 곡마다 상태, 입력 해시, 분석 버전과 WAV 해시, 모델별 요청·성공·실패 수, 뺀 모델 채보, 채보마다 고른 후보와 후보별 선택 지표(`metrics`)와 내부 진단(`diagnostic`).
- `summary.csv`: 채보마다 노트 수, nps, 레벨, 경고. 실패 이유는 `reason` 열.
- `<songKey>/report.json`: 채보별 경고, 통계, 고른 후보, 재배치 수(`replanned`), 버린 노트와 레인마다 막힌 이유(`dropped`, 자리가 있었지만 뒤 타격에 내준 레인은 `yielded`), 모델 채보의 원본, 정렬, 모델 후보 계획(`planned`), 최종 채보에 실제로 남은 채택(`adopted`, dsp 로 바꾼 구절은 `replacedPhraseBars` 에 두고 그 타격과 홀드는 세지 않으며 홀드는 채택한 타격의 것만 셈) 단계(`modelTrace`), 후보별 구절 교체 기록(`phraseReplacements`: 교체 전에 잃은 핵심 타격과 잃은 단계, dsp 로 바꾼 구절, 바꾸지 못한 구절, 경계에서 뺀 타격, 줄인 홀드), 소비한 모델 채보의 생성기 버전.
- `<songKey>/decisions-<난이도>.csv`, `decisions-<난이도>-hybrid-<k>k.csv`, `decisions-<난이도>-model-<k>k.csv`: 소리마다 넣었는지, 뺐는지와 한국어 이유. hybrid, model 결정표는 구절 교체와 경계 보정을 거친 최종 계획이다.
- `<songKey>/phrases.csv`: 마디마다 구절 주역, 그 마디의 주역, 난이도별 노트 수와 핵심 타격 수.
- `<songKey>/variants/<후보>/`: 모델 채보가 있는 곡의 후보별 채보(시드와 같은 배치). 8번 비교의 `--variant` 로 쓴다.
- `candidates/`: 생성한 곡마다 고른 최종 채보(시드와 같은 배치). `--write` 없이도 쓴다.
- `state.json`: 곡마다 생성, 실패, 건너뜀과 입력 해시, 생성한 곡이 쓴 파일(후보, 변형, 결정표, `report.json`, `phrases.csv`)별 해시와 채보별 레벨. `--resume` 은 입력 해시와 `manifest.json` 의 입력 해시가 같고 그 파일이 모두 있으며 해시가 맞는 곡만 재개한다. `--write` 면 시드 채보가 후보와 같고 시드 레벨이 기록과 같아야 재개하고, 아니면 다시 생성해 시드에 쓴다. 다시 생성하는 곡은 생성기가 쓰는 이름의 결정표(`decisions-<난이도>-<후보>-<k>k.csv`)와 `variants/` 채보 중 이번에 쓰지 않는 것만 지우므로, 다른 실행이 남긴 결과는 섞이지 않고 그 밖의 파일은 남는다.
- `run.json`: 이번 호출의 `--run-id` 와 생성한 곡, 재개한 곡, 건너뛴 곡, 실패한 곡. 생성이 끝까지 돌았을 때만 쓴다.

### 생성 규칙

- 박과 격자: 분석 v3 템포맵의 격자 구간에서 박마다 1/2, 1/3, 1/4, 1/6, 1/8 격자를 만든다. 타격은 가장 단순한 격자점 중 이웃 격자점까지 거리의 절반 안이면서 그 곡 시각 편차 3σ(없으면 35ms) 안일 때만 붙이고, 아니면 실측 시각을 둔다. 자유 템포 구간의 타격은 격자 없이 둔다.
- 시각 편차 σ: 강한 킥과 스네어가 1/3, 1/4 격자에서 벗어난 정도(MAD)로 잰다. 우연히 맞은 몫을 뺀 격자 위 타격이 절반 이하면 σ 는 흔들림이 아니라 무작위 간격을 잰 값이므로 쓰지 않는다(`sigmaMs` 는 null). 이때 소리를 묶고 믹스 공격점과 맞추는 폭은 30ms(와 검출기 프레임 길이)다.
- 주역: 소리를 보컬, 멜로디, 드럼(킥, 스네어, 탐), 베이스로 묶는다. 보컬이 마디마다 두 번 이상 들리는 마디가 절반 이상인 구절은 보컬이 주역이고, 아니면 세기 합이 큰 소리가 주역이다. 주역이 쉬는 마디는 그 마디에서 가장 센 소리가 맡는다.
- 닮은 구절: 앞 구절의 주역을 물려받는다. 한쪽에서 주선율로 친 자리에 다른 쪽에서도 또렷한 소리가 나면 양쪽 모두 주선율로 본다.
- 시각이 흐린 노래: 근거 없는 주역의 음은 1/8박(최소 60ms) 안의 또렷한 다른 소리의 시각을 빌린다. 빌릴 소리가 없으면 치지 않는다.
- 난이도 역할: Easy 와 Normal 은 주선율만, Hard 는 주선율이 반 박(최소 150ms) 넘게 쉬는 곳에서 답하는 드럼, 베이스, 다른 선율까지, Expert 는 나머지 근거 있는 소리까지 친다.
- 고르는 순서: 모든 구절의 핵심 타격을 먼저 고른 뒤 나머지를 고르고, 각각 닮은 앞 구절에서 친 자리, 한 박 넘게 쉰 뒤 다시 시작하는 소리, (hybrid) 모델이 친 타격, 구절에서 되풀이되는 자리의 점수, 그 타격의 점수. 최소 간격과 마디 밀도 상한에 걸리면 뺀다. 점수는 소리 확신도 × 박 위치 가중치 × 여러 소리 가산이다.
- 핵심 타격: 주선율 중 다시 시작하는 소리, 강세, 구절 마디의 절반을 넘게 되풀이되는 자리, 닮은 앞 구절의 핵심 자리다. 4/5/6K 와 모든 후보가 같은 핵심을 쓰고, 위 난이도는 아래 난이도의 핵심만 물려받는다.
- 박 위치: 그 자리의 박 간격이 최소 간격보다 좁으면 빼되, 구절에서 되풀이되는 엇박과 다시 시작하는 소리는 남긴다.
- 홀드: 그 마디의 주선율 파트를 치는 타격만 홀드가 될 수 있고, 반주 파트는 길게 울려도 탭으로 둔다. 치는 소리 자체가 다음 타격 전까지 `minHoldSpanBeats` 박 이상 이어질 때만 만들고, 같은 파트의 다음 공격점 전에 놓는다. 믹스로 확인되지 않아 노트로 쓰지 않는 공격점도 음이 바뀐 지점이므로 놓는 기준에 든다. 놓는 여유를 뺀 길이가 `minHoldMs` 보다 짧으면 탭으로 둔다. 홀드 비율을 맞추지 않는다.
- 레인: 핵심 타격 손실 > 보조 타격 손실 > 버린 타격의 근거 점수 합(손실 수가 같으면 약한 소리를 뺀다) > 재배치(동시타 축소, 홀드 단축, 탭 전환) > 부담과 음악(같은 비중) > 선호 > 이동 순으로 비교한다. 빔(16개)은 이 순서로 자르되, 다음 노트 시각의 손별 레인 상태(비었음, 같은 키 간격에 걸림, 홀드 중)마다 가장 싼 후보를 하나씩 더 남겨 동시타 축소안이 뒤의 핵심 타격까지 살아남게 한다. 핵심 타격은 다른 수가 없을 때만 뺀다. 보조 타격은 놓을 자리가 있어도 빼는 수를 함께 따져, 뒤 핵심 타격이 레인을 잃을 때는 앞 보조 타격을 뺀다. 같은 키를 legacy 채보보다 촘촘히(`comfortLaneGapMs`) 누르면 부담으로 센다. 6K Hard, Expert 는 같은 손 빠른 연속 수가 baseline 채보를 넘지 않는다.
- 하드 검사: 같은 시각 중복, 홀드 안 타격, 홀드 종료점 재타격, 같은 키 간격, 최소 간격, 홀드 중 같은 손, 동시타 수를 나눠 세고 하나라도 있으면 그 후보를 뺀다.

## 8. 후보 비교

실험 후보는 시드 사본에 `--write` 해서 만든다. 실제 시드(`pocketbase/seed/data`)에는 쓰지 않는다. 사본은 `manifest.json` 의 `songs` 를 대상 곡으로 줄이고 그 곡 폴더를 복사한 것이다.

```sh
node --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/measureCharts.ts \
  --data pocketbase/seed/data \
  --features audio-check/chartgen/v3/analysis \
  --envelopes audio-check/chartgen/v3/envelopes \
  --variant 현재=pocketbase/seed/data \
  --variant <이름>=<후보 data 폴더> \
  --out <출력 폴더> \
  [--references audio-check/chartgen/v3/references] [--attack-truth <폴더>] [--holdout <key,key>] [--base <이름>] \
  [--lanes 4,5,6] [--difficulties hard,expert] [--range <startMs>-<endMs>] <songKey…>
```

- `metrics.csv`, `metrics.md`: 노트 수, NPS, 손 부담, 홀드로 손이 묶인 시간(`heldMs`, 두 개 이상 `doubleHeldMs`, 양손 `bothHandsHeldMs`), 주선율 보존율(`lineKeep`), 주선율의 쉼과 노트가 들어간 쉼(`lineRests`, `brokenLineRests`)에 더해 노트와 가장 가까운 분석 타격의 시각 차(중앙값, 10·90 백분위), onset 세기 정밀도·재현율·F(내부 진단, 독립 평가 아님), 템포 구간별 표류와 박·다운비트 오차, 분리 타격 유지율, 쉼표 위반, 홀드 일치, 리듬 묶음 완결, 소리 연속성.
- `--references`: 정렬된 legacy 채보와 1:1 F1, 4노트 간격 n-gram 보존, 구절 보존, legacy 채보 기준 박 오차를 더한다. legacy 채보 파일이 없는 채보는 빈칸이다. 그 폴더에 `alignment.json` 이 없으면 채보의 출처를 알 수 없으므로 아무것도 쓰지 않고 실패한다. 인정된 곡 중 `youtubeVideoId` 가 지금 곡과 같고 키 수(`laneCount`)와 난이도(`difficulties`)가 맞는 채보만 비교하고, 탈락했거나 보고서에 없는 곡의 파일은 남아 있어도 쓰지 않는다. `laneCount` 나 `difficulties` 가 없는 예전 보고서는 4K 의 모든 난이도로 본다(예전 정렬은 4K 만, 지난 채보를 모두 지운 뒤 인정된 곡만 썼다).
- `--attack-truth`: 생성과 보정이 읽지 않는 공격점 정답과 노트 시작 시각을 1:1 로 맞춰 `truthPrecision`, `truthRecall`, `truthF1` 을 더한다(허용 오차는 onset F 와 같다). 곡마다 `<songKey>.json` 에 `songKey`, `youtubeVideoId`, 출처를 적은 `source`, 영상 기준 ms(채보 시각에서 `offsetMs` 를 뺀 시각) 목록 `attacksMs` 를 둔다. 곡이나 영상이 다르면 실패한다. 파일이 없는 곡은 빈칸이다. `evaluation.json` 에는 요청한 난이도에서 정답과 맞춘 측정 행이 하나라도 있으면 `independentEvaluation: measured` 와 그 곡의 `source` 를, 없으면 `unverified` 를 쓴다. 정답 파일이 있어도 채보가 모두 빠진 곡은 세지 않는다.
- `--variant` 이름은 겹치면 아무것도 쓰지 않고 실패한다. 폴더에 `manifest.json` 이 있으면(시드 폴더나 사본) 그 manifest 의 곡별 채보 경로로 채보를 하나씩 읽고, `youtubeVideoId` 와 게임 구간(`gameStartMs`, `gameEndMs`)이 지금 곡과 같은 곡만 측정하고 비교한다. 영상이나 게임 구간이 다르거나 그 manifest 에 없는 곡과 채보, 파일이 없는 채보는 `missing.json` 에 이유를 남기고 빼며 나머지는 계속 잰다. 같은 곡을 두 번 적은 manifest 는 거부한다. 지금 시드에 없는 키 수와 난이도는 `seed has no such chart` 로 남기고 건너뛴다. 생성기가 `--data` 로 만든 `candidates` 폴더에는 manifest 가 없어 지금 시드와 같은 상대 경로로 읽는다.
- `--base <이름>`: 그 후보 대비 `changes.csv` 와 같은 노트 수로 맞춘 비교 행(`comparison` 열 `matched`)을 쓴다. 두 채보의 `offsetMs` 가 다르면 둘 다 담을 수 있는 영상 구간(게임 구간에서 각 offset 을 뺀 구간의 공통 부분)으로 노트 수, 밀도 맞춤, 정답 비교를 함께 제한하고 그 구간을 `startMs`, `endMs` 에 적는다.
- `worst-cases.md`: tuned 와 holdout 곡을 나눠 F 가 가장 낮은 채보와 손 부담이 가장 큰 채보를 적는다.

### 한 번에 실행

곡마다 분석(sources, fuse), onset 세기, 모델 채보(V32, Ensomi)를 돌린 뒤 분석에 성공한 곡으로 생성과 측정을 한 번씩 돈다.

```sh
bash pocketbase/seed/chartgen/run_chartgen.sh \
  --data <시드 data 폴더 또는 사본> --out audio-check/chartgen/v3 \
  --calibration audio-check/chartgen/v3/calibration.json --audio-dir <videoId.wav 가 있는 폴더> \
  [--python-analysis <파이썬>] [--python-mapper <파이썬> --mapper-src <폴더>] [--python-ensomi <파이썬>] \
  [--no-models] [--baseline <비교할 data 폴더>] [--attack-truth <폴더>] [--write] [--allow-real-seed] [--resume] [songKey…]
```

- 분석에 실패한 곡은 생성에서 빠지고, 모델 단계가 실패하거나 건너뛰어도 그 곡은 모델 채보 없이 만든다. 단계별 결과는 `<out>/stages.tsv` 에 남는다.
- 기본 실행은 Mapperatorinator(V32와 V32-mini)와 Ensomi를 곡 루프 전에 각각 한 번 준비한다. `--python-mapper` 와 `--mapper-src` 를 직접 주거나 `--python-ensomi` 를 주면 해당 환경을 설치·갱신하지 않는다. Mapperatorinator의 두 경로 중 하나만 주면 다른 경로를 임의로 채우지 않는다. `--no-models` 는 자동 준비와 모델 채보를 모두 끈다.
- 자동 준비 결과는 `stages.tsv` 의 `*` 곡 키와 `v32-setup` / `ensomi-setup` 단계에 기록한다. 설치 실패 시 해당 모델을 이번 곡에서 새로 실행하지 않고 나머지 모델 및 DSP 생성·측정을 계속한다. 실패한 준비 단계가 있으므로 종료 코드는 1이다. 기존 모델 캐시의 채보는 이전처럼 입력 검증을 거쳐 사용할 수 있다.
- 결과 폴더: `<out>/sources`, `analysis`, `envelopes`, `model-charts`, `reports`, `compare`.
- 측정은 `<out>/reports/run.json` 의 실행 id 가 이번 호출과 같을 때 거기 생성하거나 재개했다고 적힌 곡만, `<out>/reports/candidates` 에 쓴 최종 채보를 `new` 로 잰다. 쓰기 없이 돌려도 시드의 기존 채보를 새 결과로 재지 않는다.
- 생성기가 `run.json` 을 쓰기 전에 멈추면 지난 실행의 기록과 후보를 재지 않고 비교를 건너뛴다.
- `--attack-truth` 는 측정에 그대로 넘긴다. 측정을 마치면 `stages.tsv` 에 `compare/evaluation.json` 의 상태로 `*	independent-evaluation	measured` 나 `unverified` 행을 남기고, `unverified` 면 stderr 에도 출력한다. onset 봉투선은 생성기의 믹스 공격점과 같은 신호이고, 정렬된 legacy 채보(`--references`)는 그 봉투선에 맞춰 lag 와 인정 여부를 정하므로 독립 1:1 평가가 아니다. 정답 파일이 없으면 `compare/` 의 점수는 내부 진단뿐이다.
- `--write` 는 `--baseline` 이 없으면 거부하고, `--data` 가 `pocketbase/seed/data` 이면 `--allow-real-seed` 없이는 거부한다(종료 코드 2, 아무것도 쓰지 않음).
- 종료 코드: 0 전 곡 성공, 1 실패한 곡이나 단계가 있음, 2 인자 오류나 쓰기 거부.

## 9. 청취 파일

원본 믹스에 박 클릭과 노트 클릭을 얹은 WAV 를 만든다. 시간 범위(`--start-ms`·`--end-ms`)는 영상 ms 다. 출력은 `audio-check/<곡 제목>/` 에 둔다.

```sh
.venv-chartgen/bin/python -B pocketbase/seed/chartgen/render_check.py \
  --audio <videoId.wav 가 있는 폴더>/<videoId>.wav \
  --features audio-check/chartgen/v3/analysis/<songKey>.json \
  [--chart <채보 파일>.json [--no-beats]] \
  --start-ms 30000 --end-ms 60000 \
  --out "audio-check/<곡 제목>/notes-expert.wav"
```

- 박 클릭은 마디 첫 박이 높은 음, 나머지 박이 낮은 음이다. 노트 클릭은 레인마다 음높이가 다르고, 홀드는 끝까지 작은 소리가 이어진다.
- 두 채보 비교: `--chart A --compare-chart B` 는 A 를 왼쪽, B 를 오른쪽 채널에 얹고, `--diff-out <csv>` 는 35ms 안에서 짝지은 노트와 한쪽에만 있는 노트를 적는다.
- 종료 코드 2: 범위가 비었거나 음원 길이 밖이다.

## 10. 블라인드 비교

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

## 11. 실제 시드 반영과 로컬 PocketBase 반영

사용자 확인을 받은 뒤에만 한다.

1. 2번으로 백업한다.
2. 사본에 `--write` 하고 8번으로 비교한 뒤, 실제 시드에 쓸 때만 `--allow-real-seed` 와 백업을 푼 `--baseline` 을 준다.
3. 로컬 PocketBase 반영(로컬 점수가 가리키는 채보 revision 이 바뀌어 되돌리기 어렵다):

```sh
node --env-file-if-exists=.env --import ./pocketbase/seed/resolveTsImports.mjs pocketbase/seed/chartgen/patchLocalCharts.ts \
  [--data pocketbase/seed/data] [songKey…]
```

- `.env` 의 `VITE_POCKETBASE_URL` 이 loopback(localhost, 127.0.0.1, [::1])일 때만 동작한다.
- 곡 키를 안 주면 manifest 전 곡이다. 서버의 `data`, `level` 이 시드와 다른 채보만 갱신하고, 서버에 짝이 없는 채보는 경고 한 줄로 모아 알린다.
- 되돌릴 때는 백업 tgz 를 `pocketbase/seed/` 에 풀고 같은 명령을 다시 돌린다.

## 12. 라이선스

모델별 라이선스는 `models.json` 이 원본이다. 최종 채보에 모델 결과를 쓰는 것은 허용하되 아래 조건 미확인 사항을 기록해 둔다.

- ADTOF: CC BY-NC-SA 4.0. 비상업 사용이고, 배포물에 출처(ADTOF 저자와 라이선스)를 적는다.
- Mapperatorinator V32, V32-mini: 코드와 가중치는 MIT 지만 학습 데이터(osu! 비트맵)의 이용 조건은 확인하지 못했다.
- Ensomi R2: 모델 카드는 MIT, README 와 모델 코드는 AGPL-3.0 으로 서로 다르다. 확인 전까지 조건 미확인으로 둔다.
- Beat This!, Demucs, ddc_onset: MIT. Basic Pitch: Apache-2.0.

## 13. 산출물 위치

모두 `.gitignore` 대상인 `audio-check/` 아래에 둔다.

| 산출물      | 위치                                                                |
| ----------- | ------------------------------------------------------------------- |
| 보정 파일   | `audio-check/chartgen/v3/calibration.json`                          |
| 소스 캐시   | `audio-check/chartgen/v3/sources/<songKey>/`                        |
| 분석 JSON   | `audio-check/chartgen/v3/analysis/<songKey>.json`                   |
| onset 세기  | `audio-check/chartgen/v3/envelopes/<songKey>.json`                  |
| 모델 채보   | `audio-check/chartgen/v3/model-charts/<songKey>/`                   |
| legacy 채보 | `audio-check/chartgen/v3/references/`                               |
| 리포트      | `audio-check/chartgen/v3/reports/`                                  |
| 실험 후보   | `audio-check/chartgen/experiments/<후보>/`                          |
| 청취 파일   | `audio-check/<곡 제목>/`                                            |
| 원본 채보   | `audio-check/chartgen/original/` (백업 tgz 를 푼 것)                |
| 시드 백업   | `~/Desktop/project/pb_seed_data_backup_<YYYYMMDD>_pre_chartgen.tgz` |

## 14. 미검증 표시

청취·플레이·블라인드 평가 전에는 미검증, '채보 개선 완료'라고 쓰지 않는다. 하지 못한 항목은 보고에 "미검증"으로 남긴다.
