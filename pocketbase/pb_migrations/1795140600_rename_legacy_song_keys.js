/// <reference path="../pb_data/types.d.ts" />
const RENAMED_KEYS = {
  sample: 'yt-9q-o32Z72Do',
  karma: 'yt-BKxrYqIAJOY',
  lucy: 'yt-kxi2-AJx5QM',
  moechakka: 'yt-it0GixHkSRE',
};

function renameSongKeys(app, renames) {
  for (const [from, to] of Object.entries(renames)) {
    for (const song of app.findRecordsByFilter('songs', 'key = {:key}', '', 1, 0, { key: from })) {
      song.set('key', to);
      app.save(song);
      for (const chart of app.findRecordsByFilter('charts', 'song = {:song}', '', 0, 0, {
        song: song.id,
      })) {
        const data = JSON.parse(toString(chart.get('data')));
        data.songId = to;
        chart.set('data', data);
        chart.set('revision', $security.sha256(toString(chart.get('data'))));
        app.save(chart);
      }
    }
  }
}

migrate(
  (app) => {
    renameSongKeys(app, RENAMED_KEYS);
  },
  (app) => {
    renameSongKeys(
      app,
      Object.fromEntries(Object.entries(RENAMED_KEYS).map(([from, to]) => [to, from])),
    );
  },
);
