/// <reference path="../pb_data/types.d.ts" />
const SUBMISSION_MAX_BYTES = 2 * 1024 * 1024;

migrate(
  (app) => {
    const playResults = app.findCollectionByNameOrId('play_results');

    const playInputs = new Collection({
      type: 'base',
      name: 'play_inputs',
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: 'playResult',
          type: 'relation',
          required: true,
          collectionId: playResults.id,
          maxSelect: 1,
          cascadeDelete: true,
        },
        { name: 'submission', type: 'json', required: true, maxSize: SUBMISSION_MAX_BYTES },
        { name: 'songKey', type: 'text', required: true },
        { name: 'gameStartMs', type: 'number', required: false },
        { name: 'gameEndMs', type: 'number', required: false },
      ],
      indexes: ['CREATE UNIQUE INDEX idx_play_inputs_play_result ON play_inputs (playResult)'],
    });
    app.save(playInputs);

    const chartSnapshots = new Collection({
      type: 'base',
      name: 'chart_snapshots',
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        { name: 'revision', type: 'text', required: true },
        { name: 'data', type: 'json', required: true },
      ],
      indexes: ['CREATE UNIQUE INDEX idx_chart_snapshots_revision ON chart_snapshots (revision)'],
    });
    app.save(chartSnapshots);

    playResults.fields.add(new JSONField({ name: 'inputSignals' }));
    app.save(playResults);
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId('play_inputs'));
    app.delete(app.findCollectionByNameOrId('chart_snapshots'));
    const playResults = app.findCollectionByNameOrId('play_results');
    playResults.fields.removeByName('inputSignals');
    app.save(playResults);
  },
);
