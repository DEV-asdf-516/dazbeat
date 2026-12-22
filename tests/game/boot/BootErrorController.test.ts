import { describe, expect, it } from 'vitest';
import { BootErrorController } from '../../../src/game/boot/BootErrorController.js';
import { getChangedRegions } from '../../../src/game/boot/state/bootErrorState.js';
import type {
  BootErrorRegion,
  BootErrorState,
} from '../../../src/game/boot/state/bootErrorState.js';
import type { MaintenanceWindow } from '../../../src/maintenance.js';

const MAINTENANCE: MaintenanceWindow = {
  startsAtMs: Date.UTC(2026, 11, 3, 2, 0),
  endsAtMs: Date.UTC(2026, 11, 3, 2, 30),
};

function createHarness(
  maintenance: MaintenanceWindow | null = null,
  nowMs = MAINTENANCE.startsAtMs,
): {
  controller: BootErrorController;
  retryCount: () => number;
  regions: BootErrorRegion[][];
  states: BootErrorState[];
} {
  let retryCount = 0;
  const regions: BootErrorRegion[][] = [];
  const states: BootErrorState[] = [];
  const controller = new BootErrorController(
    {
      retry: () => {
        retryCount += 1;
      },
      loadMaintenanceWindow: () => maintenance,
      now: () => nowMs,
    },
    {
      render: (previous, next) => {
        regions.push([...getChangedRegions(previous, next)]);
        states.push(next);
      },
    },
  );
  controller.start();
  return {
    controller,
    retryCount: () => retryCount,
    regions,
    states,
  };
}

describe('BootErrorController', () => {
  it('draws the failure and the retry button first', () => {
    const { regions } = createHarness();
    expect(regions).toEqual([['failure', 'retryButton']]);
  });

  it.each([
    ['at its start', MAINTENANCE.startsAtMs],
    ['just before its end', MAINTENANCE.endsAtMs - 1],
  ])('shows maintenance with its end while a saved maintenance runs, %s', (_label, nowMs) => {
    const { states } = createHarness(MAINTENANCE, nowMs);

    expect(states[0]?.failure).toEqual({
      kind: 'maintenance',
      endsAtMs: MAINTENANCE.endsAtMs,
    });
  });

  it.each([
    ['before the saved maintenance starts', MAINTENANCE, MAINTENANCE.startsAtMs - 1],
    ['once the saved maintenance has ended', MAINTENANCE, MAINTENANCE.endsAtMs],
    ['without a saved maintenance', null, MAINTENANCE.startsAtMs],
  ])('shows the load failure %s', (_label, maintenance, nowMs) => {
    const { states } = createHarness(maintenance, nowMs);

    expect(states[0]?.failure).toEqual({ kind: 'loadFailed' });
  });

  it('retries when the retry button is released after being pressed', () => {
    const { controller, retryCount, regions } = createHarness();
    controller.pointerOver('retry');
    controller.pointerDown('retry');
    controller.pointerUp('retry');
    expect(retryCount()).toBe(1);
    expect(regions).toHaveLength(4);
  });

  it('does not retry on a release that was not pressed on the button', () => {
    const { controller, retryCount } = createHarness();
    controller.pointerOver('retry');
    controller.pointerUp('retry');
    expect(retryCount()).toBe(0);
  });

  it('retries from the keyboard', () => {
    const { controller, retryCount } = createHarness();
    controller.retry();
    expect(retryCount()).toBe(1);
  });
});
