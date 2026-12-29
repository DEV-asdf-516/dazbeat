# 새 곡 추가 절차

유튜브 영상 하나를 시드 곡(`pocketbase/seed/data/`)으로 만드는 순서다. 채보 생성은 `pocketbase/seed/chartgen/README.md`, manifest 필드와 `npm run seed` 동작은 `docs/pocketbase-operations.md` 가 원본이다. 명령은 모두 저장소 루트에서 실행한다.

## 작업 폴더

음원, 분석 결과, 분석용 가상환경은 저장소 밖 작업 폴더에 둔다(타사 음원이고 용량이 크다). 지금 작업 폴더는 `~/Documents/Codex/2026-10-19/task/` 이고, 아래에서 `$WORK` 로 부른다.

- `audio/<videoId>.wav`, `audio/<videoId>.info.json`: 받은 음원과 yt-dlp 정보
- `struct/<videoId>.json`: all-in-one 구조 분석. 앙상블로 다시 본 곡은 `review_struct_ensemble/<videoId>.json` 에 있다.
- `review_stems/htdemucs/<videoId>/{bass,drums,other,vocals}.wav`: Demucs 스템
- `.venv-ytdlp/`: yt-dlp
- `.venv-allin1/`: all-in-one, Demucs, librosa, Pillow. 이 폴더의 스크립트도 이 파이썬으로 돌린다.
- `.cache/`: 모델 캐시

한 번에 추가하는 곡 묶음은 메타 폴더 하나(`<메타 폴더>/meta.json`, `<메타 폴더>/thumbs/<videoId>.jpg`)로 다룬다.

## 순서

1. 받는다. 샌드박스 밖에서 `SSL_CERT_FILE=/etc/ssl/cert.pem` 을 줘야 받힌다. 결과는 `<videoId>.wav`, `<videoId>.info.json`, 썸네일 jpg 다. 쓰던 yt-dlp 옵션은 기록이 없어 미확인이다.

   ```sh
   SSL_CERT_FILE=/etc/ssl/cert.pem "$WORK/.venv-ytdlp/bin/python" -I -m yt_dlp <영상 주소>
   ```

   `DAZBEE - Topic` 자동 생성 음원은 "Video unavailable" 로 막힌다. 공식 채널 영상 주소가 따로 있어야 한다.

2. 구조를 분석하고 스템을 나눈다. 두 명령 모두 아래 환경 변수를 준다.

   ```sh
   export TORCH_HOME="$WORK/.cache/torch" XDG_CACHE_HOME="$WORK/.cache" MPLCONFIGDIR="$WORK/.cache/matplotlib" \
     OMP_NUM_THREADS=4 VECLIB_MAXIMUM_THREADS=4 MKL_NUM_THREADS=4 OPENBLAS_NUM_THREADS=4
   "$WORK/.venv-allin1/bin/all-in-one-infer" -o "$WORK/struct" -m harmonix-fold0 -d cpu --no-multiprocess "$WORK/audio/<videoId>.wav"
   "$WORK/.venv-allin1/bin/demucs-infer" -n htdemucs -d cpu -j 0 -o "$WORK/review_stems" "$WORK/audio/<videoId>.wav"
   ```

3. 끝 지점을 본다. 구간 라벨과 시작 초, 초마다 보컬 스템 세기(0~9)를 30초씩 찍는다. `struct=` 는 읽은 구조 분석 폴더다(`review_struct_ensemble` 에 없으면 `struct`). 판단 규칙은 아래 "끝 지점" 이다.

   ```sh
   "$WORK/.venv-allin1/bin/python" pocketbase/seed/songimport/compact.py "$WORK" <videoId> ...
   ```

4. `<메타 폴더>/meta.json` 을 쓴다. 곡마다 아래 필드를 넣는다. `credit` 은 info.json 제목과 `YouTube: <채널>` 이다.

   ```json
   [
     {
       "videoId": "07G5-BRvc78",
       "existingKey": null,
       "key": "yt-07G5-BRvc78",
       "date": "2026-11-06",
       "title": "水平線",
       "category": "cover",
       "constellation": "sagittarius",
       "gameStartMs": 0,
       "gameEndMs": 111330,
       "credit": ["水平線 (back number) ／ダズビー COVER", "YouTube: DAZBEE official"]
     }
   ]
   ```

5. 재킷과 강조색을 만든다. 썸네일 가운데를 720×720 으로 잘라 `pocketbase/seed/data/<key>/jacket.jpg` 에 쓰고, 강조색을 `<메타 폴더>/accents.json` 에 쓴다.

   ```sh
   "$WORK/.venv-allin1/bin/python" pocketbase/seed/songimport/build_jackets_square.py <메타 폴더> pocketbase/seed/data
   ```

6. meta.json 값을 `pocketbase/seed/data/manifest.json` 의 `songs` 항목으로 옮기고, 미리듣기 시작점을 정한다(아래 "미리듣기"). 필드 규칙은 `docs/pocketbase-operations.md` 다.
7. 채보는 `pocketbase/seed/chartgen/README.md` 대로 만든다. zsh 에서는 곡 키 목록을 xargs 로 넘긴다(변수는 단어로 안 쪼개진다).
8. 샌드박스 밖에서 `npm run seed` 로 넣는다. 채보를 일괄 바꾸기 전에는 시드 폴더를 `~/Desktop/project/*.tgz` 로 백업한다.

## 끝 지점

- 기본은 "2절 호흡 전까지"다. 보컬 스템에서 2절 진입의 호흡 시작 −150ms 로 잡고, 넘친 노트는 지우고 롱노트는 탭으로 바꾼다.
- 공식 자막 시각은 실제 보컬보다 0.3~0.6초 이르므로 끝 지점은 보컬 스템 세기로 정한다.
- all-in-one 경계는 후렴 끝 가사가 다운비트를 넘어 이어지면 프레이즈를 자른다. 의심되면 같은 페이드 클립을 잘라 들려 주고 사용자가 고른다.
- 간주 없이 2절로 넘어가는 곡은 1절 끝과 긴 간주 끝이 모두 후보다. 둘 다 들려 준다. 끝을 히트 직후에 두면 필인에서 끊긴 것처럼 들리니 악기 스템 onset 도 본다.
- 늘릴 때는 trim 이 아니라 그 곡 채보를 다시 만든다.
- 보컬이 짧은 구간은 짧게 느끼므로 간주 끝보다 가사량을 우선한다. 듀엣곡은 다즈비 파트를 음색 비교로 추정하고 사용자 청취로 확정한 뒤 `gameStartMs` 를 옮긴다.

## 미리듣기

10초 이후 첫 `chorus` 시작 −1000ms 가 기본이다. 사비 첫 가사 직전 보컬 숨 자리에서 시작하고, 앞 못갖춘마디와 앞 소절 꼬리는 빼며, 한 마디 앞당기기는 쓰지 않는다. 자막이 없으면 보컬 스템 세기로 훅 위치를 본다. 곡별 값은 `.claude/skills/feature/specs/feature_048/preview-starts.json` 이다.

## 재킷

정사각 크롭이고, 사용자가 지목한 곡만 수동 위치로 둔다. 자동 attention 크롭은 쓰지 않는다.

## 별자리

곡 성격으로 고른다.

| 별자리      | 곡 성격                                               |
| ----------- | ----------------------------------------------------- |
| aries       | 질주와 투지. 빠르고 공격적인 록, 배틀 앤섬, 정면 돌파 |
| taurus      | 포근한 일상. 따뜻한 그루브, 시티팝, 소소한 사랑       |
| gemini      | 장난과 말맛. 빠른 말맛 보카로, 재치와 이중성          |
| cancer      | 그리움과 고향. 지브리와 애니 동심, 추억과 가족        |
| leo         | 무대와 당당함. 화려한 쇼, 자신감, 에픽 OST            |
| virgo       | 섬세함과 정갈함. 피아노와 어쿠스틱 편곡, 절제된 고요  |
| libra       | 조화와 듀엣. 듀엣과 콜라보, 재즈풍의 우아함           |
| scorpio     | 어둠과 집착. 다크하고 관능적인, 집착적인 사랑과 비밀  |
| sagittarius | 모험과 자유. 여행, 하늘, 여름, 탁 트인 희망           |
| capricorn   | 겨울과 각오. 겨울 노래, 이별 뒤의 다짐, 장엄함        |
| aquarius    | 미래와 전자. 일렉트로닉, SF, 독특한 개성              |
| pisces      | 꿈과 눈물. 몽환적인 발라드, 물과 비와 달의 이미지     |

## 값을 고칠 때

- 시드는 있는 곡을 갱신하지 않으므로 곡 값을 고칠 때는 시드 파일과 로컬 PocketBase 를 둘 다 고친다. 사용자가 확정한 값이 CSV 값보다 우선한다.
- 로컬 PocketBase 는 `songs.gameEndMs` 를 먼저 늘려야 charts 갱신이 훅(ends after gameEndMs)에 막히지 않는다.
- 채보가 바뀌면 revision 이 달라져 기존 점수와 랭킹이 현재 기준에서 빠진다.
