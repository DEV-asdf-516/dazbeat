/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const maintenanceWindows = new Collection({
      type: 'base',
      name: 'maintenance_windows',
      listRule: 'endsAt > @now',
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        { name: 'startsAt', type: 'date', required: true },
        { name: 'endsAt', type: 'date', required: true },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      ],
      indexes: ['CREATE INDEX idx_maintenance_windows_starts ON maintenance_windows (startsAt)'],
    });
    app.save(maintenanceWindows);
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId('maintenance_windows'));
  },
);
