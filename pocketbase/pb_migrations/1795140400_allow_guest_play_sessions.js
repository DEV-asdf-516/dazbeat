/// <reference path="../pb_data/types.d.ts" />
const USER_INDEX = 'idx_play_sessions_user';
const GUEST_EXPIRES_INDEX = 'idx_play_sessions_guest_expires';

migrate(
  (app) => {
    const playSessions = app.findCollectionByNameOrId('play_sessions');
    playSessions.fields.getByName('user').required = false;
    playSessions.removeIndex(USER_INDEX);
    playSessions.indexes = [
      `CREATE UNIQUE INDEX ${USER_INDEX} ON play_sessions (user) WHERE user != ''`,
      ...playSessions.indexes,
      `CREATE INDEX ${GUEST_EXPIRES_INDEX} ON play_sessions (expiresAt) WHERE user = ''`,
    ];
    app.save(playSessions);
  },
  (app) => {
    app
      .db()
      .delete('play_sessions', $dbx.hashExp({ user: '' }))
      .execute();
    const playSessions = app.findCollectionByNameOrId('play_sessions');
    playSessions.fields.getByName('user').required = true;
    playSessions.removeIndex(USER_INDEX);
    playSessions.removeIndex(GUEST_EXPIRES_INDEX);
    playSessions.indexes = [
      `CREATE UNIQUE INDEX ${USER_INDEX} ON play_sessions (user)`,
      ...playSessions.indexes,
    ];
    app.save(playSessions);
  },
);
