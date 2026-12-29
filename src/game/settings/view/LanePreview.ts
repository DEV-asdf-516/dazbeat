import type Phaser from 'phaser';
import { GAME_WIDTH } from '../../app/config.js';
import { getNoteY } from '../../../rhythm/notePosition.js';
import { SETTINGS_LIMITS } from '../../../storage/settings.js';
import { secToMs } from '../../../time.js';
import { NOTE_PLATE_WIDTH_RATIO } from '../../ui/state/noteLook.js';
import {
  getLaneBoundaryXPx,
  getNotePlateTopYPx,
  getPerspectiveYPx,
  getPlayfieldLayout,
  getPlayfieldXAtY,
} from '../../ui/state/playfieldGeometry.js';
import {
  ensureJudgeLineTexture,
  ensureStarButtonTextures,
} from '../../ui/view/textures/noteTextures.js';
import type { StarButtonTextures } from '../../ui/view/textures/noteTextures.js';
import { MODAL } from '../../ui/view/theme.js';
import { TAP_LANE_LOOK } from '../../ui/view/widgets/ControlsHelpCard.js';
import { HELP_TIP_PADDING_PX } from '../../ui/view/widgets/HelpTip.js';
import { ModalPanel } from '../../ui/view/widgets/ModalPanel.js';
import { DEMO_NOTE_LANES } from '../state/demoNoteLanes.js';
import type { LanePreviewView, OpenLanePreviewView } from '../state/settingsEditorState.js';
import { ensureLanePreviewTexture } from './settingsTextures.js';
import { requireDefined } from '../../../invariant.js';

const LANE_COUNT = 4;
const FIELD_SCALE = 0.25;
const FIELD_BELOW_JUDGE_PX = 36;
const SPEED_NOTE_INTERVAL_MS = 250;
const NOTE_LANES = DEMO_NOTE_LANES[LANE_COUNT];
const NOTE_EMERGE_PX = 220;
const OFFSET_BEAT_INTERVAL_MS = 600;
const FLASH_MS = 170;
const JUDGE_LINE_HEIGHT_PX = 8;
const JUDGE_LINE_IDLE_ALPHA = 0.55;
const BEAT_DASH_COUNT = 12;
const BEAT_DASH_HEIGHT_PX = 4;
const BEAT_DASH_ALPHA = 0.7;
const PREVIEW_DEPTH = MODAL.depth - 2;

const LAYOUT = getPlayfieldLayout(GAME_WIDTH, LANE_COUNT);
const FIELD_BOTTOM_PX = LAYOUT.judgeLineYPx + FIELD_BELOW_JUDGE_PX;
const FIELD_RIGHT_PX = LAYOUT.leftPx + LAYOUT.widthPx;
const FIELD_BOTTOM_LEFT_PX = getPlayfieldXAtY(LAYOUT, LAYOUT.leftPx, FIELD_BOTTOM_PX);
const FIELD_BOTTOM_WIDTH_PX =
  getPlayfieldXAtY(LAYOUT, FIELD_RIGHT_PX, FIELD_BOTTOM_PX) - FIELD_BOTTOM_LEFT_PX;
const MAX_VISIBLE_MS = secToMs(FIELD_BOTTOM_PX / SETTINGS_LIMITS.scrollSpeedPxPerSecond.min);
const NOTE_POOL_SIZE = Math.ceil(MAX_VISIBLE_MS / SPEED_NOTE_INTERVAL_MS) + 2;
const BEAT_LINE_POOL_SIZE = Math.ceil(MAX_VISIBLE_MS / OFFSET_BEAT_INTERVAL_MS) + 2;

export class LanePreview {
  readonly container: Phaser.GameObjects.Container;
  readonly widthPx: number;
  readonly heightPx: number;
  private readonly judgeLine: Phaser.GameObjects.Image;
  private readonly notes: readonly Phaser.GameObjects.Image[];
  private readonly beatLines: readonly (readonly Phaser.GameObjects.Rectangle[])[];
  private readonly noteTextures: StarButtonTextures;

  constructor(scene: Phaser.Scene) {
    const panel = new ModalPanel(scene);
    this.widthPx = FIELD_BOTTOM_WIDTH_PX * FIELD_SCALE + HELP_TIP_PADDING_PX * 2;
    this.heightPx = FIELD_BOTTOM_PX * FIELD_SCALE + HELP_TIP_PADDING_PX * 2;
    panel.setSize(this.widthPx, this.heightPx);
    this.noteTextures = ensureStarButtonTextures(scene);
    const lanes = scene.add
      .image(
        HELP_TIP_PADDING_PX,
        HELP_TIP_PADDING_PX,
        ensureLanePreviewTexture(scene, {
          widthPx: FIELD_BOTTOM_WIDTH_PX * FIELD_SCALE,
          heightPx: FIELD_BOTTOM_PX * FIELD_SCALE,
          boundaries: Array.from({ length: LANE_COUNT + 1 }, (_, boundary) => {
            const boundaryXPx = getLaneBoundaryXPx(LAYOUT, boundary);
            const getTextureXPx = (yPx: number): number =>
              (getPlayfieldXAtY(LAYOUT, boundaryXPx, yPx) - FIELD_BOTTOM_LEFT_PX) * FIELD_SCALE;
            return {
              topXPx: getTextureXPx(0),
              bottomXPx: getTextureXPx(FIELD_BOTTOM_PX),
            };
          }),
        }),
      )
      .setOrigin(0, 0);
    this.beatLines = Array.from({ length: BEAT_LINE_POOL_SIZE }, () =>
      Array.from({ length: BEAT_DASH_COUNT }, () =>
        scene.add
          .rectangle(0, 0, 0, BEAT_DASH_HEIGHT_PX, TAP_LANE_LOOK.edgeColor, BEAT_DASH_ALPHA)
          .setVisible(false),
      ),
    );
    this.judgeLine = scene.add
      .image(LAYOUT.centerXPx, LAYOUT.judgeLineYPx, ensureJudgeLineTexture(scene))
      .setDisplaySize(LAYOUT.widthPx, JUDGE_LINE_HEIGHT_PX);
    this.notes = Array.from({ length: NOTE_POOL_SIZE }, () =>
      scene.add.image(0, 0, this.noteTextures.key).setVisible(false),
    );
    const field = scene.add
      .container(HELP_TIP_PADDING_PX - FIELD_BOTTOM_LEFT_PX * FIELD_SCALE, HELP_TIP_PADDING_PX, [
        ...this.beatLines.flat(),
        this.judgeLine,
        ...this.notes,
      ])
      .setScale(FIELD_SCALE);
    this.container = scene.add
      .container(0, 0, [...panel.objects, lanes, field])
      .setDepth(PREVIEW_DEPTH)
      .setVisible(false);
  }

  render(view: LanePreviewView): void {
    if (view.kind === 'closed') {
      this.container.setVisible(false);
      return;
    }
    this.container.setVisible(true);
    const isBeatShown = view.kind === 'offset';
    this.beatLines.forEach((dashes) => dashes.forEach((dash) => dash.setVisible(isBeatShown)));
  }

  update(motion: OpenLanePreviewView, nowMs: number): void {
    if (motion.kind === 'speed') {
      this.placeNotes(nowMs, motion.pxPerSecond, SPEED_NOTE_INTERVAL_MS);
      this.judgeLine.setAlpha(1);
      return;
    }
    const { pxPerSecond, offsetMs } = motion;
    this.placeNotes(nowMs + offsetMs, pxPerSecond, OFFSET_BEAT_INTERVAL_MS);
    this.placeBeatLines(nowMs, pxPerSecond);
    const flashPhaseMs = positiveModulo(nowMs + Math.max(offsetMs, 0), OFFSET_BEAT_INTERVAL_MS);
    this.judgeLine.setAlpha(flashPhaseMs < FLASH_MS ? 1 : JUDGE_LINE_IDLE_ALPHA);
  }

  private placeNotes(songTimeMs: number, pxPerSecond: number, intervalMs: number): void {
    const firstIndex = getFirstVisibleIndex(songTimeMs, pxPerSecond, intervalMs);
    const halfWidthPx = (LAYOUT.laneWidthPx * NOTE_PLATE_WIDTH_RATIO) / 2;
    for (const [slot, note] of this.notes.entries()) {
      const index = firstIndex + slot;
      const flatYPx = getNoteY(index * intervalMs, songTimeMs, LAYOUT.judgeLineYPx, pxPerSecond);
      const bottomYPx = getPerspectiveYPx(LAYOUT, flatYPx);
      if (flatYPx < 0 || bottomYPx > LAYOUT.judgeLineYPx) {
        note.setVisible(false);
        continue;
      }
      const topYPx = getNotePlateTopYPx(bottomYPx);
      const middleYPx = (topYPx + bottomYPx) / 2;
      const centerXPx = requireDefined(
        LAYOUT.laneCenterXPx[
          requireDefined(
            NOTE_LANES[positiveModulo(index, NOTE_LANES.length)],
            'Missing preview note',
            index,
          )
        ],
        'Missing preview lane',
        index,
      );
      const widthPx =
        getPlayfieldXAtY(LAYOUT, centerXPx + halfWidthPx, middleYPx) -
        getPlayfieldXAtY(LAYOUT, centerXPx - halfWidthPx, middleYPx);
      note
        .setVisible(true)
        .setAlpha(Math.min(1, bottomYPx / NOTE_EMERGE_PX))
        .setPosition(getPlayfieldXAtY(LAYOUT, centerXPx, middleYPx), middleYPx)
        .setDisplaySize(
          widthPx * this.noteTextures.widthScale,
          (bottomYPx - topYPx) * this.noteTextures.heightScale,
        );
    }
  }

  private placeBeatLines(nowMs: number, pxPerSecond: number): void {
    const firstIndex = getFirstVisibleIndex(nowMs, pxPerSecond, OFFSET_BEAT_INTERVAL_MS);
    for (const [slot, dashes] of this.beatLines.entries()) {
      const flatYPx = getNoteY(
        (firstIndex + slot) * OFFSET_BEAT_INTERVAL_MS,
        nowMs,
        LAYOUT.judgeLineYPx,
        pxPerSecond,
      );
      const yPx = getPerspectiveYPx(LAYOUT, flatYPx);
      const isShown = flatYPx >= 0 && yPx <= FIELD_BOTTOM_PX;
      const leftXPx = getPlayfieldXAtY(LAYOUT, LAYOUT.leftPx, yPx);
      const dashStridePx =
        (getPlayfieldXAtY(LAYOUT, FIELD_RIGHT_PX, yPx) - leftXPx) / BEAT_DASH_COUNT;
      dashes.forEach((dash, dashIndex) =>
        dash
          .setVisible(isShown)
          .setPosition(leftXPx + dashStridePx * (dashIndex + 0.5), yPx)
          .setSize(dashStridePx / 2, BEAT_DASH_HEIGHT_PX),
      );
    }
  }
}

function getFirstVisibleIndex(songTimeMs: number, pxPerSecond: number, intervalMs: number): number {
  return Math.ceil((songTimeMs - secToMs(FIELD_BELOW_JUDGE_PX / pxPerSecond)) / intervalMs);
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}
