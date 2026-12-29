`conventions.md`에서 생성한 파일이다. 직접 고치지 않고 원본을 고친 뒤 `npm run rules:generate`를 돌린다.

### 2.5 `pocketbase/`

서버 코드와 로컬 개발용 시드를 둔다.

- 마이그레이션을 더하면 `npm run schema:generate`로 스키마와 타입을 다시 만든다.
- `pb_hooks/`는 요청·이벤트 레코드를 `lib/`에 넘기고 응답만 만든다. 트랜잭션은 해당 작업을 맡은 쪽이 연다.
- `lib/`: 훅이 쓰는 서버 로직(순수 TS). `npm run build:hooks`가 `pb_hooks/lib/<경로>.cjs`로 번들하면 훅이 `require`한다. 공용 모듈(`jsvm`, `context`, `cursor`, `httpStatus`, `originPolicy`)은 `lib/` 바로 아래.
- `lib/<도메인>/`에서 일이 여럿이면 `service/<일>.ts`로 나눈다.
  - `dto.ts`: 요청 파싱·거절 코드·타입.
  - `repository.ts`: 조회 결과가 없으면 거절 대신 `undefined`. dbx 함수 먼저, 레코드 API 뒤.
  - `service.ts`: 판단과 흐름(repository 결과를 해석·거절하는 `load*`).
  - export 함수 이름 동사(`eslint.config.mjs` `LIB_FUNCTION_VERBS`)는 기존 동사로 안 될 때만 더한다.
  - service 동사는 DB 저장 여부로 고른다.
    - 저장 안 함: `decide`·`check`·`get`은 판단·계산만, `fill`은 넘겨받은 레코드의 필드만 채우고 저장은 부른 쪽이 한다.
    - 저장함: `record`는 일어난 일을 남기고, `apply`는 정해진 결과를 기존 상태에 반영한다.
- `seed/`: 로컬 개발용 시드.

## 4. PocketBase 서버 (`pocketbase/`)

- 목록 페이지는 정렬 끝에 고유값을 둔다. 정렬·`LIMIT`은 SQL에서 처리하고 다음 페이지 유무는 한 개 더 읽어 판단한다. 총 개수는 첫 요청에서만 센다. 새 목록 쿼리는 `sqlite_stat1`이 있는 DB에서 `EXPLAIN QUERY PLAN`으로 확인한다.
- 필터·fields·expand·정렬·SQL은 `pb-query`와 생성된 컬렉션으로 만든다.
- dbx 쿼리는 행을 고르고 묶는 데(조인·조건·정렬·집계)만 쓴다. 쿼리의 결과를 해석하는 책임은 코드에 둔다.
- 트랜잭션을 열거나 컬렉션 조회(`createCollections`)·`PRAGMA`(`createSchemaSql`)가 필요한 함수만 `app`을 받는다.
- 읽기. 같은 조인·조건을 쓰는 조회는 같은 방식으로 쓰고 한 함수로 붙인다.
  - 고쳐 저장하거나 지울 레코드는 id나 고유 인덱스 조건으로 찾는다. 요청이 이미 쥔 `e.auth`·`e.record`는 다시 찾지 않고 `lib/`에 넘긴다.
  - 값만 읽고 행이 없을 수 있으면 `fetchFirst`, 여러 행은 `fetch`를 쓴다. JSON 열은 텍스트로 오므로 파싱한다.
  - 조건: `pb-query` 연산자(`collate`·`glob`·`match`·`unaryPlus` 포함)·`and`·`or`·`not`. `sql` 템플릿은 연산자로 못 쓰는 조건 하나(`LIKE ... ESCAPE`·`IS` 비교)만.
- 네이티브로 남기는 곳: `pb-query`에 없는 트랜잭션 열기, 라우트·훅·cron 등록, `$security`·`$apis`, 컬렉션 설정 저장, 마이그레이션, SDK `authStore`·`pb.send`.
- 요청마다 같은 쿼리 조각은 모듈 상수로 둔다.
- 넣기·고치기는 `tx.records`의 `create`·`update`를 쓴다. `save` 경로에서 id·autodate·검증·레코드 훅이 돈다. 찾은 레코드는 `tx.records.delete`로 지운다. 서버 전용 컬렉션 지우기와 `save` 경로가 필요 없는 복제 열 일괄 수정은 `tx.db`의 `deleteFrom`·`update`를 쓴다.
- 고치거나 지울 레코드는 한 번 찾아 값 해석과 저장·삭제 함수에 넘긴다. 같은 레코드를 다시 찾지 않는다.
- 서버 전용 컬렉션은 훅으로만 쓴다.
