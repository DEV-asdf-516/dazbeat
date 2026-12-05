/// <reference path="../pb_data/types.d.ts" />
const ADDED_INDEXES = [
  {
    collection: 'feedback',
    name: 'idx_feedback_user',
    sql: 'CREATE INDEX idx_feedback_user ON feedback (user)',
  },
  {
    collection: 'play_sessions',
    name: 'idx_play_sessions_user_expires',
    sql: 'CREATE INDEX idx_play_sessions_user_expires ON play_sessions (user, expiresAt)',
  },
  {
    collection: 'users',
    name: 'idx_users_email',
    sql: 'CREATE INDEX idx_users_email ON users (email)',
  },
];
const REMOVED_INDEXES = [
  {
    collection: 'play_sessions',
    name: 'idx_play_sessions_guest_expires',
    sql: "CREATE INDEX idx_play_sessions_guest_expires ON play_sessions (expiresAt) WHERE user = ''",
  },
];

function addIndexes(app, indexes) {
  for (const { collection, sql } of indexes) {
    const target = app.findCollectionByNameOrId(collection);
    target.indexes = [...target.indexes, sql];
    app.save(target);
  }
}

function removeIndexes(app, indexes) {
  for (const { collection, name } of indexes) {
    const target = app.findCollectionByNameOrId(collection);
    target.removeIndex(name);
    app.save(target);
  }
}

migrate(
  (app) => {
    removeIndexes(app, REMOVED_INDEXES);
    addIndexes(app, ADDED_INDEXES);
  },
  (app) => {
    removeIndexes(app, ADDED_INDEXES);
    addIndexes(app, REMOVED_INDEXES);
  },
);
