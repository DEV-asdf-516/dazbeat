import { META } from 'pb-query';
import { createRecords } from 'pb-query/sdk';
import type PocketBase from 'pocketbase';
import type { MaintenanceWindow } from '../maintenance.js';
import { MAINTENANCE_WINDOWS } from '../pbSchema.js';
import { readRecordDateMs } from './recordField.js';
import type { RecordFields } from './recordField.js';

export async function loadMaintenanceWindow(pb: PocketBase): Promise<MaintenanceWindow | null> {
  const record = await createRecords(pb)
    .select(MAINTENANCE_WINDOWS.startsAt, MAINTENANCE_WINDOWS.endsAt)
    .from(MAINTENANCE_WINDOWS)
    .orderBy(MAINTENANCE_WINDOWS.startsAt.asc())
    .fetchFirst();
  return record === null ? null : parseMaintenanceWindowRecord(record);
}

function parseMaintenanceWindowRecord(record: RecordFields): MaintenanceWindow | null {
  const startsAtMs = readRecordDateMs(record, MAINTENANCE_WINDOWS[META].name, 'startsAt');
  const endsAtMs = readRecordDateMs(record, MAINTENANCE_WINDOWS[META].name, 'endsAt');
  if (endsAtMs <= startsAtMs) {
    console.warn('Ignoring maintenance window that ends before it starts', record.id);
    return null;
  }
  return {
    startsAtMs,
    endsAtMs,
  };
}
