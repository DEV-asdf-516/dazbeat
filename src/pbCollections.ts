import { collectionSpec } from './pbQuery.js';

export const SONGS = collectionSpec('songs', [
  'id',
  'collectionId',
  'collectionName',
  'key',
  'title',
  'category',
  'releasedOn',
  'youtubeVideoId',
  'jacket',
  'accentColor',
  'constellation',
  'album',
  'gameStartMs',
  'gameEndMs',
  'previewStartMs',
  'credit',
  'isPublished',
]);
// 곡 목록이 받는 곡 필드. collectionId 는 재킷 파일 URL 을, releasedOn 은 다음 배치 커서를 만드는 데 쓴다.
export const SONG_LIST_FIELDS = [
  'id',
  'collectionId',
  'collectionName',
  'key',
  'title',
  'category',
  'releasedOn',
  'youtubeVideoId',
  'jacket',
  'accentColor',
  'constellation',
  'gameStartMs',
  'gameEndMs',
  'previewStartMs',
  'credit',
] as const satisfies readonly (typeof SONGS.fields)[number][];
export const CHARTS = collectionSpec('charts', [
  'id',
  'song',
  'difficulty',
  'laneCount',
  'data',
  'revision',
  'level',
]);
export const SCORES = collectionSpec('scores', [
  'id',
  'user',
  'chart',
  'chartRevision',
  'score',
  'accuracy',
  'maxCombo',
  'achievedAt',
  'laneCount',
  'difficulty',
]);
export const PLAY_SESSIONS = collectionSpec('play_sessions', [
  'id',
  'user',
  'chart',
  'chartRevision',
  'chartData',
  'issuedAt',
  'expiresAt',
  'songKey',
  'gameStartMs',
  'gameEndMs',
  'difficulty',
  'laneCount',
]);
export const PLAY_SESSION_QUOTAS = collectionSpec('play_session_quotas', ['user']);
export const GUEST_PLAYER_COUNTS = collectionSpec('guest_player_counts', [
  'chart',
  'chartRevision',
  'playerCount',
]);
export const USERS = collectionSpec('users', ['id', 'email', 'nickname', 'featuredAchievement']);
export const PLAY_RESULTS = collectionSpec('play_results', [
  'id',
  'user',
  'session',
  'reviewStatus',
]);
export const PLAY_REVIEWS = collectionSpec('play_reviews', ['playResult']);
export const PLAY_INPUTS = collectionSpec('play_inputs', ['playResult']);
export const CHART_SNAPSHOTS = collectionSpec('chart_snapshots', ['revision']);
export const EARNED_CHART_MARKS = collectionSpec('earned_chart_marks', [
  'user',
  'kind',
  'song',
  'difficulty',
  'chart',
  'chartRevision',
  'constellation',
  'source',
]);
export const EARNED_SONG_MARKS = collectionSpec('earned_song_marks', ['user', 'song', 'kind']);
export const EARNED_ACHIEVEMENTS = collectionSpec('earned_achievements', [
  'user',
  'achievement',
  'earnedAt',
]);
export const ALBUMS = collectionSpec('albums', ['id', 'key', 'name', 'sortOrder']);
export const ACHIEVEMENTS = collectionSpec('achievements', [
  'id',
  'key',
  'achievementSet',
  'category',
  'sortOrder',
  'kind',
  'target',
  'mark',
  'difficulty',
  'zodiac',
  'album',
  'retired',
  'nameKo',
  'nameJa',
  'nameEn',
]);
export const NOTICES = collectionSpec('notices', [
  'id',
  'created',
  'titleKo',
  'titleEn',
  'titleJa',
  'bodyKo',
  'bodyEn',
  'bodyJa',
]);
export const MAINTENANCE_WINDOWS = collectionSpec('maintenance_windows', ['startsAt', 'endsAt']);
export const FEEDBACK = collectionSpec('feedback', ['created']);
export const DELETED_ACCOUNT_IDENTITIES = collectionSpec('deleted_account_identities', [
  'provider',
  'identityDigest',
  'keyId',
]);
export const EXTERNAL_AUTHS = collectionSpec('_externalAuths', [
  'collectionRef',
  'recordRef',
  'provider',
  'providerId',
]);
