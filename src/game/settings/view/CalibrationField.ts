import type Phaser from 'phaser';
import { requireDefined } from '../../../invariant.js';
import type { GameplaySession } from '../../../rhythm/GameplaySession.js';
import type { Lane } from '../../../rhythm/types.js';
import type { Settings } from '../../../storage/settings.js';
import { GAME_WIDTH } from '../../app/config.js';
import type { CelestialCatalog } from '../../celestial/state/celestialCatalog.js';
import { getPlayfieldLayout } from '../../ui/state/playfieldGeometry.js';
import { addLaneChrome, addLaneDividers } from '../../ui/view/textures/laneTextures.js';
import { ensureLightTextures } from '../../ui/view/textures/lightTextures.js';
import { CELESTIAL_COLORS, COLORS, GAMEPLAY_DEPTH, textStyle } from '../../ui/view/theme.js';
import { LaneFx } from '../../ui/view/widgets/LaneFx.js';
import { LaneKeyLabels } from '../../ui/view/widgets/LaneKeyLabels.js';
import { NoteLayer } from '../../ui/view/widgets/NoteLayer.js';
import { OrbitTrace } from '../../ui/view/widgets/OrbitTrace.js';
import {
  HUD_LABEL,
  PLAY_HUD,
  addHudText,
  addPlayHudLabel,
  withHudOutline,
} from '../../ui/view/widgets/hudObjects.js';
import { addLaneOrnaments } from '../../ui/view/widgets/laneOrnaments.js';
import { CALIBRATION_TAP_COUNT, getCalibrationNotes } from '../state/calibration.js';

const INSTRUCTION_Y_PX = 430;
const INSTRUCTION_LETTER_SPACING_PX = 6;
const INSTRUCTION_ALPHA = 0.75;
const TITLE = 'CALIBRATE';
const INSTRUCTION = 'TAP TO THE BEAT';

export class CalibrationField {
  private readonly notes: ReturnType<typeof getCalibrationNotes>;
  private readonly noteLayer: NoteLayer;
  private readonly laneFx: LaneFx;
  private readonly keyLabels: LaneKeyLabels;
  private readonly progress: OrbitTrace;
  private readonly tapCount: Phaser.GameObjects.Text;
  private spawnedCount = 0;

  constructor(scene: Phaser.Scene, celestial: CelestialCatalog, settings: Settings) {
    const { laneMode, keyBindings, scrollSpeedPxPerSecond } = settings;
    ensureLightTextures(scene);
    const playfield = getPlayfieldLayout(GAME_WIDTH, laneMode);
    addLaneChrome(scene, playfield, laneMode).setDepth(GAMEPLAY_DEPTH.lanePanel);
    addLaneDividers(scene, playfield, laneMode).setDepth(GAMEPLAY_DEPTH.laneDivider);
    addLaneOrnaments(scene, playfield, laneMode);
    addHudText(scene, playfield.centerXPx, INSTRUCTION_Y_PX, INSTRUCTION, {
      ...textStyle('meta', CELESTIAL_COLORS.highlight, HUD_LABEL.weight),
      letterSpacing: INSTRUCTION_LETTER_SPACING_PX,
    }).setAlpha(INSTRUCTION_ALPHA);
    addPlayHudLabel(scene, TITLE);
    this.tapCount = addHudText(
      scene,
      PLAY_HUD.rightXPx,
      PLAY_HUD.valueYPx,
      '',
      withHudOutline(textStyle('hudScore', COLORS.textPrimary)),
    ).setOrigin(1, 0);
    this.progress = new OrbitTrace(scene, playfield);
    this.keyLabels = new LaneKeyLabels(scene, playfield, keyBindings[laneMode]);
    this.laneFx = new LaneFx(scene, celestial, playfield);
    this.notes = getCalibrationNotes(laneMode);
    this.noteLayer = new NoteLayer(scene, {
      notes: this.notes,
      playfield,
      scrollSpeedPxPerSecond,
    });
  }

  renderTapCount(count: number): void {
    this.tapCount.setText(`${count} / ${CALIBRATION_TAP_COUNT}`);
    this.progress.render(count / CALIBRATION_TAP_COUNT);
  }

  placeNotes(
    statuses: Pick<GameplaySession, 'getNoteStatus'>,
    songTimeMs: number,
    trailMs: number,
  ): void {
    const fromIndex = this.spawnedCount;
    let next = this.notes[this.spawnedCount];
    while (next !== undefined && this.noteLayer.hasEntered(next.timeMs, songTimeMs)) {
      this.spawnedCount += 1;
      next = this.notes[this.spawnedCount];
    }
    this.noteLayer.spawn({
      fromIndex,
      toIndex: this.spawnedCount,
    });
    this.noteLayer.render(statuses, songTimeMs, trailMs);
  }

  clearNotes(): void {
    this.noteLayer.clear();
    this.spawnedCount = 0;
  }

  pressLane(lane: Lane): void {
    this.laneFx.press(lane);
    this.keyLabels.flash(lane);
  }

  hitNote(beatIndex: number): void {
    const { lane } = requireDefined(this.notes[beatIndex], 'Unknown calibration note', beatIndex);
    this.laneFx.judge({
      noteIndex: beatIndex,
      lane,
      kind: 'tap',
      judgment: 'perfect',
    });
  }
}
