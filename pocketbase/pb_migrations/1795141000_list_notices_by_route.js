/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const notices = app.findCollectionByNameOrId('notices');
    notices.listRule = null;
    notices.removeIndex('idx_notices_published_created');
    notices.indexes = [
      ...notices.indexes,
      'CREATE INDEX idx_notices_published_created_id ON notices (isPublished, created, id)',
    ];
    app.save(notices);
  },
  (app) => {
    const notices = app.findCollectionByNameOrId('notices');
    notices.listRule = 'isPublished = true';
    notices.removeIndex('idx_notices_published_created_id');
    notices.indexes = [
      ...notices.indexes,
      'CREATE INDEX idx_notices_published_created ON notices (isPublished, created)',
    ];
    app.save(notices);
  },
);
