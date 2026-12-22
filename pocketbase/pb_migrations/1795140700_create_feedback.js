/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users');
    const feedback = new Collection({
      type: 'base',
      name: 'feedback',
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: 'kind',
          type: 'select',
          required: true,
          maxSelect: 1,
          values: ['bug', 'improvement', 'other'],
        },
        { name: 'body', type: 'text', required: true, max: 1000 },
        { name: 'appVersion', type: 'text', required: true, max: 40 },
        { name: 'userAgent', type: 'text', required: false, max: 512 },
        {
          name: 'renderer',
          type: 'select',
          required: true,
          maxSelect: 1,
          values: ['webgl', 'canvas'],
        },
        {
          name: 'user',
          type: 'relation',
          required: false,
          collectionId: users.id,
          maxSelect: 1,
          cascadeDelete: true,
        },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      ],
      indexes: ['CREATE INDEX idx_feedback_created ON feedback (created)'],
    });
    app.save(feedback);
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId('feedback'));
  },
);
