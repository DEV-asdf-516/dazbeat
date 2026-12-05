# TypeScript conventions

## 1. 기본 스택

- npm, TypeScript, ESM, Node.js LTS(.nvmrc). 클라이언트 Vite + Phaser, 백엔드 PocketBase(docker-compose, `pocketbase/`). 운영 코드는 `src/`.
- tsconfig: NodeNext + verbatimModuleSyntax. 상대 import는 `.js` 확장자, 타입 전용은 `import type`.
- 프레임워크를 들이면 lib·moduleResolution·JSX·테스트 환경을 그에 맞춘다. 현재 설정을 억지로 유지하지 않는다.
- package-lock.json 유지. 설치 `npm install`, 재현 설치 `npm ci`.

## 2. 폴더 구조

의존 방향은 `eslint.config.mjs`가 검사한다(7장). 화면 폴더끼리, 도메인 폴더끼리 import하지 않는다.

### 2.1 `src/` 바로 아래 순수 모듈

여러 폴더가 쓰는 의존성 없는 순수 모듈. 어디서든 import할 수 있고, 서로 외에는 아무것도 import하지 않는다. 콜론 뒤는 직접 쓰지 않고 그 모듈로 대신하는 것.

- `invariant.ts` `requireDefined`(없으면 개발 오류인 조회): `=== undefined` 검사·throw. 고정 message와 바뀌는 subject를 나눠 넘기고 message에 템플릿 문자열을 넣지 않는다(성공 경로에서도 만들어진다).
- `range.ts` `clamp`·`getDistance`·`getFraction`·`getProgress`(0~1)·`isInRange`(양 끝 포함)·`lerp`·목록 순환·이동(`ListDirection` 방향, 여러 칸은 `cycleItemBy`): 비율·보간·두 값의 거리·범위 포함 계산(범위 포함은 lint), 목록 한 칸 이동의 `-1`·`1`.
- `typeGuards.ts` `isRecord`·`isString`·`isBoolean`·`isFiniteNumber`·`isOneOf`: 외부 입력 파싱의 `typeof`.
- `codePoints.ts` `countUnicodeCodePoints`·`truncateUnicodeCodePoints`: 글자 수 제한의 `Array.from(text)`(보조 평면 문자도 한 글자).
- `json.ts` `parseJson`(실패 시 `undefined`): `JSON.parse`를 감싼 try-catch.
- `httpStatus.ts` `HTTP_STATUS`: 상태 코드 숫자(테스트 기대값은 외부 계약이라 숫자).
- `shallowEqual.ts` `isShallowEqual`(뺄 필드 지정, `null` 허용): 필드를 `===`·`&&`로 나열한 비교, 한쪽이 `null`인지 먼저 가르는 분기.
- `changedRegions.ts` `filterChangedRegions`: 부분 갱신용 필드 비교 불리언 플래그.
  - 영역 표와 고르기 함수는 상태 모듈에 둔다. 영역 간 그리는 순서에 기대지 않는다.
  - 영역은 상태 필드가 아니라 위젯 기준. 위젯 하나의 남는 모양은 한 영역에서만 칠하고 그 위젯이 읽는 값을 모두 적는다.
  - 새 위젯은 읽는 값을 이미 보는 영역에 넣고, 다른 위젯까지 쓸데없이 다시 그려질 때만 나눈다.
  - 한 번 재생하는 연출(반짝임·팝)은 연출 영역으로 두고 첫 그림 포함 여부는 상태 모듈이 정한다.
- `time.ts` `msToSec`·`secToMs`·`hasElapsed`(경과 ≥ 길이)·`isWithin`(경과 ≤ 한도): 변환의 `1000`, 시각 차이를 길이와 비교하는 식. 초는 외부 API(YouTube)·초당 속도 설정 경계에서만 쓴다.
- `pbQuery.ts` `where`·`select`(fields·expand)·`ne`·`like`·`backRelation`·`asc`·`desc`(정렬 키): 필터·fields·expand 문자열.
- `pbSql.ts` `column`·`columns`·`columnAs`·`orderTerms`·`joinOn`: 조인한 dbx 쿼리의 열·ON·조건·정렬 이름.
- `pbCollections.ts`: 컬렉션 spec(이름 + 조회에 쓰는 필드). 새 필드로 조회하면 여기에 추가한다.
- `publicAsset.ts` `publicAssetUrl`(빌드 때 정한 내용 해시를 `?v=` 로 붙임): `public/assets` 의 `/assets/…` 문자열 직접 사용.
- `maintenance.ts` `MaintenanceWindow`: 서버 응답(`backend/`)과 로컬 저장(`storage/`)이 함께 쓰는 점검 구간 타입. 폴더마다 같은 모양을 따로 선언하지 않는다.

### 2.2 순수·I/O 폴더

- `src/rhythm/`: 판정·점수·노트 위치 등 순수 게임 로직. import는 2.1만.
- `src/data/`: 곡·채보 타입과 런타임 검증. import는 `rhythm/`·2.1만.
- `src/backend/`: PocketBase 호출. `pocketbase` 패키지 import는 이 폴더와 `src/main.ts`만. API 경로는 모듈 맨 위 `*_PATH` 상수.
- `src/storage/`: 브라우저 로컬 저장소. import는 `rhythm/`·`i18n/language.ts`·2.1만.
- `src/audio/`: 재생·시간 소스. 문구를 만들지 않고 오류 종류 같은 값만 반환한다(번역은 `game/`).

### 2.3 `src/i18n/`

- `language.ts`: 지원 언어와 브라우저 언어 감지만 담은 순수 모듈, 어디서든 import 가능.
- `i18next` import와 인스턴스 생성은 `createI18n.ts`만. `src/main.ts`가 만들어 씬에 주입하고 씬은 `i18n` 타입만 import한다. 전역 기본 인스턴스 금지.
- 화면 문구는 `messages/`. `ko.ts`가 키 구조(`Messages`)의 기준, `ja.ts`·`en.ts`는 같은 타입을 만족한다.

### 2.4 `src/game/`

Phaser 씬과 UI. `backend/`·`createI18n.ts`를 import하지 않고 `src/main.ts`에서 주입받는다.

- 화면 폴더(`main/`, `songSelect/`, `gameplay/`, `result/`, `settings/`, `credits/`, `editor/`, `profile/`, `ranking/`, `boot/`): 바로 아래는 씬과 Controller만. `view/`는 그리는 것(위젯·텍스처·연출·테마)과 그 자원 수명, `state/`는 Phaser 없는 판단·계산(상태 전이·정책·입력 해석·표시 데이터 집계·레이아웃·appearance).
- `state/`는 Phaser·DOM·I/O를 쓰지 않고(주입된 I/O 객체의 메서드 호출, 실행 객체의 수명 관리 포함) Controller·씬·`view/`를 런타임 import하지 않는다. 스스로 시간을 진행하는 도메인 객체(`GameplaySession` 등)는 I/O가 아니다.
- 여러 층이 함께 쓰는 상태·표현 타입과 순수 입력 해석은 그 값을 만드는 `state/`·`ui/state/`가 소유한다. 타입 전용 역참조는 소유가 뒤집혔거나 순환일 때만 옮긴다.
- 공용: 앱 공통(씬 설정·경로·계정)은 `app/`, 천체는 `celestial/{view,state}/`, 그 밖은 `ui/state/`·`ui/view/{widgets,textures,input,canvas}/`. 다른 화면도 쓰게 되면 공용으로 옮긴다. 새로 쓰기 전에 이 폴더들에서 같은 일을 하는 것을 찾고, 있으면 한 줄짜리 값·문자열이라도 복사하거나 직접 쓰지 않고 그것을 쓴다.

### 2.5 `pocketbase/`

서버 코드. 클라이언트 번들에 들어가지 않는다.

- `pb_migrations/`: 적용 시점 스냅샷이라 다른 파일을 import하지 않고 헬퍼·상수를 파일 안에 둔다.
- `pb_hooks/`: JSVM 핸들러는 바깥 스코프를 보지 못하므로 헬퍼·`require`를 핸들러 안에서 한다. 훅은 요청·이벤트 레코드를 `lib/`에 넘기고 응답만 만든다. 트랜잭션은 그 일을 맡은 쪽이 열고, `e.next()`를 함께 묶을 때만 훅이 연다. 거절 응답은 핸들러 안 `fail(status, code, message)`로 만든다(lint).
- `lib/`: 훅이 쓰는 서버 로직(순수 TS). `src/data`·`src/rhythm`을 import할 수 있다. `npm run build:hooks`가 `pb_hooks/lib/<경로>.cjs`로 번들하면 훅이 `require`한다. 공용 모듈(`jsvm`, `pbQuery`, `originPolicy`)은 `lib/` 바로 아래.
- `lib/<도메인>/`(`achievement`, `session`, `profile`, `song`). 일이 여럿이면 `service/<일>.ts`.
  - `dto.ts`: 요청 파싱·거절 코드·타입.
  - `repository.ts`: DB 읽기·쓰기. 없으면 거절 대신 `undefined`. dbx 함수 먼저, 레코드 API 뒤.
  - `service.ts`: 판단과 흐름(repository 결과를 해석·거절하는 `load*`).
  - export 함수 이름의 동사는 `eslint.config.mjs`의 `LIB_FUNCTION_VERBS`. 새 동사는 기존 동사로 안 될 때만 더한다.
- `seed/`: 로컬 개발용 시드.

### 2.6 `deploy/`

- 운영 배포 구성(compose, Caddy, 배포 스크립트). 앱 코드를 import 하지 않고, 스크립트는 bash 3.2 와 GNU, BSD 공통 도구만 써서 `bash <경로>` 로 부른다.

## 3. Phaser 화면 (`src/game/`)

- 번역은 씬에서만, 위젯은 번역된 문자열을 받는다. 대문자 영어 게임 키워드(`PLAY`, `FULL COMBO`)는 번역하지 않는다.
- 클릭은 pointer up에서 실행. pointer down은 드래그·탐색 제스처에만.
- Phaser는 씬 인스턴스를 재사용한다. 상태는 `create`에서 다시 설정하고, 외부 리스너는 SHUTDOWN에서 해제하며 `close()`로 늦은 결과를 버린다.
- 판단은 `state/` 순수 함수만 한다. 조건문 유무나 줄 수가 아니라 규칙의 소유와 변경 이유로 가르고, 단순 비교를 옮기려고 래퍼 함수를 만들지 않는다.
  - 판단(의미를 정하는 일): 상태 전이, 게임·업무 규칙, 입력·I/O 결과(키 조합·상태·오류)의 의미(위치 없는 입력(키)을 팝업이 열린 동안 막거나 다른 동작으로 바꾸는 것 포함), 여러 값을 묶은 조건의 의미, 표시 데이터 집계.
  - 판단 아님: Controller 수명(닫힘)·늦은 결과·중복 요청 확인, 부수효과 실행, 받은 값으로 표현 고르기, 포인터를 어느 객체가 받는지(위에 그려진 것이 정하고 팝업 배경이 뒤를 막는다).
- Controller: 화면 state를 단독 소유한다(단계가 있으면 phase union, 열림·닫힘뿐이면 생성자에서 열어 객체 수명으로).
  - state가 정한 대로 부수효과를 순서대로 실행하고 외부 결과를 반영한다(늦은 결과·중복 요청·종료 확인 포함). state가 바뀌면 직전·다음 state를 Screen에 넘긴다.
  - 공개 메서드는 apply를 한 번 넘게 부르지 않고 다른 공개 메서드를 부르지 않는다. 도우미는 apply와 공개 메서드를 부르지 않는다. state 변화로 정해지는 부수효과(재생 멈춤 등)는 apply가 직전·다음 state를 비교해 실행한다.
  - 둘 수 있는 분기: 결과 종류마다 작업이 다를 때 잇는 `switch`(두 값으로 닫히면 if-else, 값만 다르면 인자로 넘긴다), 자원 상태 `if`.
  - I/O·시계는 Controller가 정의한 Ports interface, 표시·이동은 씬이 구현한 Screen interface로 주입받는다.
- 화면 state: 값 하나, 상태 모듈의 전이 함수로만 바뀐다. 포인터 상태는 그 안의 hover union 하나, 버튼 눌림은 그 항목에 둔다. 숨기거나 닫는 전이에서 그 대상의 hover를 푼다.
  - state 변화로 정하는 규칙(효과·소리·저장)에 한 조작만을 위한 예외 분기나 그 분기만 읽는 필드가 필요해지면 분기를 더하지 않고 state 모양을 바꾼다. 아직 확정되지 않은 값(드래그·입력 중)은 확정 값과 따로 두고 끝날 때 한 번 반영한다.
- 씬: Phaser 객체, 입력·update 위임, 그리기. 도메인 집계·검증·업무 규칙은 하지 않고, 직전 state는 상태 모듈 함수에 넘기기만 한다.
  - 그리기: 받은 값으로 표현 고르기(`switch`·`Record<Union, X>`), 값 하나로 정하는 가시성, 좌표·크기·알파·클리핑 계산, 애니메이션과 리소스 수명.
  - Screen `render`는 영역 `switch` 안에서 위젯 공개 메서드를 직접 부른다.
- 위젯: 그릴 값만 받아 씬과 같은 범위로 그린다. 포인터 이벤트는 컨트롤러에 전하기만 한다.
  - 필드는 Phaser·DOM 객체, 생성 옵션, 트윈·텍스처·애니메이션 캐시. Phaser 객체의 현재 상태는 읽어도 된다.
  - hover·포커스·눌림·선택 같은 화면 state 값이나 직전 state 캐시는 두지 않는다. 필드의 readonly·타입·이름이나 대입 위치만으로 위반을 판정하지 않는다.
- 여러 화면에 반복되는 UI(조작 안내 팝업 등)는 같은 규칙만 공용 순수 함수로 두고, 그 결과를 화면 메서드에 잇는 `switch`는 화면마다 둔다.
- 팝업 오른쪽 위 닫기(`createCloseIconButton`)는 결정을 묻지 않고 내용을 보여 주는 팝업에만 단다. 결정을 묻는 팝업(`ConfirmDialog`)은 하단 버튼으로만 닫는다.
- 비용은 도는 빈도(진입 한 번, 입력마다, 매 프레임)와 같은 순간에 겹치는 합으로 본다. 자주 도는 자리일수록 미리 만든 것을 움직이고, 보이지 않는 것은 그리지도 돌리지도 않는다. 매 프레임 그리기 경로의 계산은 객체 대신 숫자를 반환하고, 한 대상의 같은 텍스처 조각은 메시 하나에 담는다.
- Graphics와 경로 Shape는 매 프레임 다시 처리하므로 텍스처로 구워(Graphics는 굽는 붓으로만) 이미지·NineSlice·메시로 보인다. 채우기만 하는 각진 사각형 Shape는 쓴다.
- 느린 곳은 추정하지 않고 120Hz(8.3ms) 기준 가장 긴 프레임을 잰다.
- 가속 끔(Canvas 렌더러)에서도 같은 모양이어야 한다. Canvas가 빼고 그리는 Phaser 기능(틴트·NineSlice·Mesh2D·필터·Graphics 그라데이션 등)은 `ui/view/canvas/`에 Canvas 그리기가 있는 것만 쓰고, 새로 쓰면 함께 더한다.

## 4. PocketBase 서버 (`pocketbase/`)

- 목록 페이지: 페이지 번호·offset 없이 keyset. 정렬 끝에 고유값, 정렬·`LIMIT`은 SQL에서, 다음 페이지 유무는 한 개 더 읽어 판단, 총 개수는 첫 요청에서만 센다. 새 목록 쿼리는 `sqlite_stat1`이 있는 DB에서 `EXPLAIN QUERY PLAN`으로 확인한다.
- dbx 쿼리는 행을 고르고 묶는 데(조인·조건·정렬·집계)만 쓴다. 자르기·형 변환·포맷은 읽은 뒤 코드에서. `pbQuery`의 `where`는 필터 문법이라 dbx에 넣지 않는다.
- 읽기. 같은 조인·조건을 쓰는 조회는 같은 방식으로 쓰고 한 함수로 붙인다.
  - 고쳐 저장할 레코드나 id 한 건: 레코드 API(`findRecordById`·`findRecordsByFilter`).
  - 레코드가 필요한데(rule 검사 등) 레코드 API로 표현할 수 없음: `recordQuery`.
  - 값만 읽음: `app.db().select()` builder를 `selectRows`·`selectRow`로. builder로 만들 수 없는 문장(UNION 전체에 거는 `LIMIT` 등)만 `newQuery`.
  - 조건: `dbx.hashExp`·`dbx.in`·`dbx.not`·`dbx.and`·`dbx.or`·`dbx.between`. `dbx.exp`는 이것들로 못 쓰는 조건 하나(`COLLATE`·`GLOB`·FTS `MATCH`·`LIKE ... ESCAPE`·상관 `EXISTS` 서브쿼리)만.
- SQL 문자열을 쓰기 전에 PocketBase dbx에 그 함수·메서드가 있는지 보고, `jsvm.ts` 타입에 없으면 타입에 더해 쓴다.
- 쓰기: 넣기·고치기는 `save`(id·autodate·검증·레코드 훅이 이 경로에서 돈다), 서버 전용 컬렉션 지우기는 `app.db().delete()`, `save` 경로가 필요 없는 복제 열 일괄 수정은 `app.db().update()`.
- 고치거나 지울 레코드는 repository `find<Thing>Record`로 한 번 찾아 값 해석(`parse<Thing>Record`)과 저장·삭제 함수에 넘긴다. 같은 레코드를 다시 찾지 않는다.
- 서버 전용 컬렉션은 API 규칙을 모두 `null`로 두고 훅으로만 쓴다. 커스텀 라우트는 `/api/dazbeat/…`, 오류 응답은 `{ status, code(snake_case), message }`.

## 5. 코딩 룰

### 5.1 우선순위

- Correctness > Simplicity > Readability > Testability > Reusability.
- Reusability는 결과다. 재사용·확장성을 위한 선행 추상화를 만들지 않는다. 같은 개념·규칙·변경 이유가 2곳 이상이면 차이를 인자·데이터로 표현해 공통화하고, 모양만 비슷한 코드나 공통화가 분기·옵션·콜백을 늘리는 경우는 중복을 둔다.
- 새 코드 판단 순서: 플랫폼 기본 기능(PocketBase 대시보드·레코드 훅 등)으로 가능한가 → 기존 함수로 가능한가 → 기존 모듈 책임에 맞는가 → 순수 함수로 가능한가.

### 5.2 타입

- strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes 유지. `// @ts-ignore` 금지, 이유를 적은 `// @ts-expect-error <reason>`만.
- `any` 대신 `unknown`과 좁히기. `enum` 대신 union.
- union 판별 필드는 `kind`(도메인이 정한 `Note.type`·`outcome`은 유지).
- `undefined`는 호출자가 이어 처리하는 파싱·조회 실패, `null`은 의도된 빈 값. 빈 값의 필드는 `cursor?.releasedOn`·`?? null`로 꺼낸다. 키를 빼는 `...(x === null ? {} : { … })`는 키가 없는 것과 빈 값이 다르게 읽힐 때만 쓴다(dbx `hashExp`의 `IS NULL`, 선택 필드). SDK `query`는 빈 값을 스스로 뺀다.

### 5.3 클래스 / 함수 / 모듈

#### Parse, don't validate.

- 검사로 알게 된 사실은 통과한 값의 타입에 남겨 아래 코드가 다시 묻지 않게 한다. 타입에 남길 수 없으면(배열 인덱스) 검사를 한 곳에만 둔다.
- 외부 입력(JSON·네트워크·저장소)은 단언하지 않고 로드 경계에서 파싱하며 실패도 그 경계에서 한다. 사용자 입력도 의미로 해석한 뒤 처리한다.

#### 잘못된 상태는 타입으로 표현할 수 없게 만든다.

- nullable·boolean 조합이나 초기화 전 `null` 대신 종류별 union과 생성 시점 확정 값.
- 여러 조건이 얽힌 표시(선택·hover·비활성)는 쓰는 곳마다 boolean 식으로 풀지 않고 한 곳에서 union 하나로 정해 분기한다.
- 배열 위치·순번에 의미를 싣지 않는다. 순서를 바꾸면 조용히 바뀌는 값(단계·심각도·배치)과 자리마다 뜻이 다른 값(쌍·범위)은 키나 필드로 명시한다. 외부가 자리를 정한 배치(평면 버퍼·튜플)는 이름 표 하나에서 offset·길이를 얻어 이름으로 읽고, 일부 자리만 쓰면 이유를 적는다.

#### Tell, don't ask.

- 종류·상태를 꺼내 바깥에서 분기하지 않고, 그 종류를 만드는 곳이 동작을 담는다. 동작이 의존할 수 없는 계층(프레임워크 표시)에 있으면 그 계층이 분기한다.

#### 상태 없는 로직은 함수로 쓴다.

- 클래스는 지속 상태·리소스 lifecycle·객체 identity가 있을 때만.
- 이름에 `*Manager`, `*Service`, `*Helper`, `*Util` 금지(계층 파일 이름 `service.ts`는 괜찮다). 책임이 여럿이면 분리한다.
- 구현을 갈아 끼우는 추상화(메서드를 가진 `interface`를 주입받는 것)는 실제 복수 구현·테스트 대역·외부 시스템 경계에만 만든다. 값 묶음의 모양은 `interface`로 적는다.

#### 함수는 하나의 작업만 한다.

- 예외·빈 경우는 먼저 반환하고, 결과를 찾으면 바로 반환한다.
- 한 곳에서만 호출하는 함수는 인라인이 기본이다. 호출부의 분기·단계 하나를 통째로 맡아 한 줄 위임이 되고 이름이 동작을 설명할 때만 함수로 둔다. 그렇게 둔 함수는 부르는 블록의 지역 함수로 둘 수 있다. 몇 줄 변환을 감싸거나 흐름 중간만 떼어 낸 함수는 인라인한다.
- 자기 규칙 없이 값을 꺼내 다른 함수에 넘기기만 하는 함수는 호출 수와 관계없이 인라인한다.
- 진입 함수(이벤트·콜백·외부에서 처음 부르는 함수)에서 동기 호출로 내려가는 깊이는 7단계 이하. 2.1 순수 모듈 호출과 이벤트·Promise 콜백(`await` 뒤 포함)은 세지 않는다. 화면 흐름은 진입 0 → Controller 공개 메서드 1 → apply 2 → 씬 render 3 → 위젯 공개 메서드 4로 나누고, 함수의 아래 깊이는 7 − 그 함수가 불리는 가장 깊은 자리 이하다.
- 인자 2~4개는 그대로 두고, 많을 때만 의미 있는 객체로 묶는다.
- 뜻이 두 값으로 닫힌 union(있음과 없음, 머묾과 떠남)은 `switch` 대신 if-else나 삼항. 늘어날 union은 `switch`로 두고 검사 예외에 그 이유를 적는다.
- 판별 값 둘이 겹치면 다른 값의 뜻을 바꾸는 쪽을 바깥에서 한 번 가르고, 같은 값을 한 함수 안 여러 `if`에 흩어 묻지 않는다.
- 의미 있는 수치만 상수화한다(`0`, `1` 제외).

#### 의존성은 한 방향으로 유지한다.

- 순환 의존·전역 Singleton·전역 Event Bus 금지. 조립은 Composition Root에서.
- Named export만. default export는 도구가 그 형태만 읽는 설정 파일(`*.config.ts`)에만, `index.ts` barrel은 금지.
- 파일 분리 기준은 라인 수가 아니라 독립적인 책임·변경 이유·테스트 이유.

#### mutable state의 source of truth는 하나만 둔다.

- 원본 데이터와 입력은 바꾸지 않고 새 값을 반환한다.
- 바뀐 게 없으면 아무것도 하지 않는다. 재계산·다시 그리기·I/O는 바뀐 대상에만 하고, 전이 함수는 바뀐 게 없으면 같은 참조를 반환한다.
- 늦게 올 수 있는 비동기 결과는 시작 시 만든 토큰과 `===`로 비교해 버린다.

#### 불필요한 일은 처음부터 하지 않는다.

- I/O: 요청 하나에서 같은 데이터를 다시 읽지 않고, 관계를 한 건씩 나눠 읽지 않고, 쓰지 않는 열·행을 읽지 않는다.
- 계산: hot path에서 반복 parse·전체 순회·대량 객체 생성을 하지 않고, 같은 입력의 같은 계산은 메모이제이션한다. hot path가 아니어도 같은 목록에서 결과 여러 개를 만들면 루프 하나에서 함께 채운다.
- 검사: 지워도 동작이 같은 조건(다음 단계가 이미 막거나 일어날 수 없는 경우)은 두지 않는다.
- 수명·무효화를 따로 관리하는 최적화(캐시·풀링)는 프로파일링으로 병목을 확인한 뒤에만.

### 5.4 Naming

- 인접 코드의 관례 우선. 포맷은 Prettier.
- 파일: 클래스 중심 `PascalCase.ts`, 함수 모듈 `camelCase.ts`. 변수/함수 `camelCase`, 클래스/타입 `PascalCase`, 전역 상수만 `UPPER_SNAKE_CASE`. 이 코드가 이름을 정하는 Boolean 값은 `isX`·`hasX`·`canX`, 외부 API·스키마·응답이 정한 이름은 그대로.
- 단위가 있는 값은 이름에 단위(`timeoutMs`, `widthPx`, `sizeBytes`). `time`·`offset`·`duration`·`size` 단독 금지. 같은 종류 값은 한 단위로 통일(시간은 ms).
- 벽시계 시각은 `…AtMs`, 곡 타임라인 위치는 `…TimeMs`.
- 저장소에서 읽은 레코드·행을 도메인 값으로 바꾸는 함수는 `parse<Thing>Record`·`parse<Thing>Row`. `to<Thing>`은 쓰지 않는다.

### 5.5 오류 / 로그

- 복구 가능한 오류(사용자에게 표시)와 개발 오류(불변 조건 위반, throw)를 구분한다. 필수 데이터 누락은 optional chaining으로 숨기지 않고 `requireDefined`.
- Result 래퍼(`{ ok }`) 금지. 거절은 경계 모듈이 코드를 정한다: 해석은 `Invalid<Thing>Error`로 던지고 판단은 `kind` union으로 돌려주며, 상태는 코드별 표 한 곳, 메시지는 그 경계 모듈이 정하고 훅은 응답으로 바꾸기만 한다. 기본값·화면 상태로 계속 진행하는 해석만 `T | undefined`.
- 선택 리소스 실패는 경고 후 계속, 필수 리소스 실패는 중단. 빈 `catch` 금지.
- Promise는 await하거나 계약에 맞게 처리한다. fire-and-forget은 `void fn()`. Promise 하나의 실패를 로그만 남기고 계속 가는 경우는 `.catch((error: unknown) => …)`, try-catch는 동기 호출, 실패한 단계에서 나머지를 건너뛰는 여러 단계, catch에서 흐름을 바꾸는(반환·중단·상태 전환) 경우에. 실패 종류마다 다르게 처리할 때도 try는 하나로 두고 catch에서 에러 타입으로 가른다(lint: 한 블록의 연속 try).
- `console.log` 커밋 금지, `console.warn`/`console.error`만. throw·로그 메시지는 영어.

### 5.6 주석

- 새 주석은 사용자가 요청하거나 lint 가 요구할 때(`eslint-disable … -- 이유`)만 단다. 달 때는 "왜"만 한국어로 쓰고, `// TODO` 는 구체적 조건을 적는다.

## 6. 변경 범위

- 범위는 요청 때문에 값·조건·단계가 달라지는 흐름이다. diff 크기로 재지 않는다.
  - 흐름 안은 끝까지 고친다. 새 경우가 처음부터 있던 모양으로 짜고, 한 요구에서 나온 값·조건·단계는 이름 하나로 한 곳에 두며, 기존 분기를 피하려는 중간 값·재검사를 남기지 않는다.
  - 흐름 밖은 손대지 않는다. 리팩터링·재편·스타일 변경·개선은 하지 않고 언급만 한다. 그 구조 그대로는 요청을 구현할 수 없을 때만 필요한 만큼 고친다.
- 내 변경으로 생긴 dead import/변수/함수는 제거하고, 기존 dead code는 삭제하지 않고 언급만 한다.
- 새 npm package는 직접 구현이 위험·복잡하거나 표준 라이브러리가 있을 때만, 이유·대체 가능성·runtime/dev 여부를 명시해 추가한다.
- 스킬 스크립트·스키마·훅 변경은 피처의 명시적 범위에 있을 때만.
- 사용자 지시 없이 commit/push/finalize하거나 다른 작업의 변경을 되돌리지 않는다.

## 7. 검증

- 명령: `npm test`(관련 테스트 `npm test -- tests/<folder>/<file>.test.ts`), `npm run typecheck`, `npm run lint`, `npm run format:check`.
- `eslint.config.mjs`는 아래만 검사한다. 이 문서의 해당 규칙을 바꾸면 함께 고치고, 판별할 수 없는 책임 판단은 리뷰로 본다.
  - 2장의 의존 방향(`state/` → Controller·씬·`view/` 런타임 import 포함)과 `state/`·`rhythm/`·`data/`·2.1 순수 모듈의 DOM·타이머·시계 전역 사용.
  - 정확히 판별되는 그리기 규칙: Phaser 파일에서 `state/` 타입을 변경 비교 함수로 비교, `state/` 타입 객체 필드 쓰기, 위젯의 `state/` 타입 가변 필드, Graphics·경로 Shape를 표시 목록에 만들기.
  - 5.3의 두 값 union `switch`(판별 값이 리터럴 두 개인 `switch`).
  - 서버 `service`의 `saveRecord` import. 레코드 쓰기는 `repository.ts`의 `save*` 함수로 한다.
- `npm run lint`는 `scripts/call-depth.mjs`로 5.3의 호출 깊이와 3장 Controller 모양(공개 메서드의 apply 횟수, 공개 메서드끼리 호출, 도우미의 apply 호출)을 검사한다.
- `eslint.config.mjs`의 5.4 Boolean 이름과 `time`·`offset`·`duration`·`size` 단독 이름, 테스트에서 결과를 버리는 `arr[i]?.f()`(5.5) 규칙은 `scripts/convention-check.sh`가 피처 리뷰 전에 변경 파일에도 돌린다. 같은 스크립트가 변경 파일의 전체 eslint·prettier(`scripts/unit-check.sh`, unit마다도 돈다), typecheck, 호출 깊이도 함께 본다.
- `scripts/smell-check.mjs`는 5.1 중복(여러 파일의 같은 복합 조건식, 화면의 state와 씬에 함께 있는 같은 리터럴 비교)과 3장 효과 판정에서만 읽히는 필드를 출력만 하고 검사를 실패시키지 않는다. `convention-check.sh`에서 돌고, 변경 파일 목록이 있으면 그 파일이 낀 것만 보인다.
- Vitest는 단발 실행. 피처의 unit targeted_test에 구체적인 테스트 경로를 명시한다.
- 테스트 skip·passWithNoTests·린트/타입 설정 완화로 게이트를 우회하지 않고, 테스트 없는 상태를 성공으로 치지 않는다.
- 테스트는 `tests/<src 하위 폴더>/<파일명>.test.ts`로 src 구조를 따르고, 흐름을 소유한 단위(Controller·Session·화면 상태 모듈·I/O·lifecycle 클래스·backend·서버)의 외부 관찰 가능한 동작을 검증한다. 순수 함수·헬퍼는 단독 테스트하지 않고 경계값도 그 흐름을 거쳐 검증한다. 프레임워크 렌더링은 테스트하지 않는다.
- 테스트 입력은 화면에서 닿는 공개 진입으로만 넣는다(팝업 배경이 가린 버튼처럼 닿지 않는 입력은 넣지 않는다).
- 커버리지·private 상태·내부 호출 횟수를 위한 테스트는 만들지 않는다(외부 I/O 횟수가 명시적 계약이면 가능). 테스트를 위해 export하거나 운영 코드를 빼거나 추상화하지 않는다.
- `vi.mock` 금지. 대역은 직접 만든 객체, 시간은 값으로 주입한다. fake timer는 브라우저 타이머를 직접 쓰는 I/O 경계(`backend/`·`audio/`·`storage/`) 테스트에만.

## 8. 안전

- 비밀값은 `.env`에 두고 커밋하지 않는다. `.env` 변수 이름은 `.env.example`에 값 없이 기록하고, 서버 훅 변수(`DAZBEAT_`)는 docker-compose.yml에서 설정하되 비밀값은 `.env`에서 받아 넘긴다.
- 서버 비밀값은 서버의 `/etc/dazbeat/.env` 에 두고 이름은 `deploy/.env.example` 에 값 없이 적는다.
