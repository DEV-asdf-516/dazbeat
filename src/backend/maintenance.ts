import type PocketBase from 'pocketbase';
import type { RecordModel } from 'pocketbase';
import type { MaintenanceWindow } from '../maintenance.js';
import { MAINTENANCE_WINDOWS } from '../pbCollections.js';
import { asc, select, sortBy } from '../pbQuery.js';
import { readRecordDateMs } from './recordField.js';

export async function loadMaintenanceWindow(pb: PocketBase): Promise<MaintenanceWindow | null> {
  const {
    items: [record],
  } = await pb.collection(MAINTENANCE_WINDOWS.name).getList(1, 1, {
    ...select(MAINTENANCE_WINDOWS, ['startsAt', 'endsAt']),
    sort: sortBy(MAINTENANCE_WINDOWS, [asc('startsAt')]),
    skipTotal: true,
  });
  return record === undefined ? null : parseMaintenanceWindowRecord(record);
}

function parseMaintenanceWindowRecord(record: RecordModel): MaintenanceWindow | null {
  const startsAtMs = readRecordDateMs(record, MAINTENANCE_WINDOWS.name, 'startsAt');
  const endsAtMs = readRecordDateMs(record, MAINTENANCE_WINDOWS.name, 'endsAt');
  if (endsAtMs <= startsAtMs) {
    console.warn('Ignoring maintenance window that ends before it starts', record.id);
    return null;
  }
  return {
    startsAtMs,
    endsAtMs,
  };
}
