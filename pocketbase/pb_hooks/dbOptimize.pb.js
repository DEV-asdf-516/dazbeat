/// <reference path="../pb_data/types.d.ts" />
// PocketBase 가 주기적으로 돌리는 PRAGMA optimize 는 그 연결에서 조회한 테이블만 다시 분석해, 행 수가 크게
// 바뀐 테이블의 통계가 낡은 채 남으면 플래너가 인덱스 대신 테이블 전체를 훑는다(랭킹 조회의 users 등).
cronAdd('dazbeatDbOptimize', '0 19 * * *', () => {
  const { optimizeDatabase } = require(`${__hooks}/lib/dbOptimize.cjs`);
  optimizeDatabase($app);
});
