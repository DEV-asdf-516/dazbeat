import type { i18n as I18n } from 'i18next';
import Phaser from 'phaser';
import { YouTubePlayer, loadYouTubeIframeApi } from '../../audio/YouTubePlayer.js';
import type { LocalSave } from '../../storage/LocalSave.js';
import { GAME_WIDTH } from '../app/config.js';
import { SCENE_KEYS, exitScene } from '../app/sceneRoutes.js';
import type { CalibrationSceneData, SceneRequest } from '../app/sceneRoutes.js';
import { STAYING } from '../app/sceneExit.js';
import type { SceneExit } from '../app/sceneExit.js';
import type { CelestialCatalog } from '../celestial/state/celestialCatalog.js';
import {
  addCelestialAtmosphere,
  getCelestialAtmosphereUses,
} from '../celestial/view/celestialAtmosphere.js';
import { queueCelestialTextures } from '../celestial/view/celestialSprites.js';
import { getGraphicsLevel } from '../ui/state/graphicsLevel.js';
import { LANE_EFFECT_IDS } from '../ui/state/judgmentEffects.js';
import { MOTION } from '../ui/state/motion.js';
import { pointButton } from '../ui/view/input/hoverTarget.js';
import { SoundEffects, queueSoundEffects } from '../ui/view/soundEffects.js';
import { queueImageLoads } from '../ui/view/textures/imageLoad.js';
import { addSkyScrim } from '../ui/view/textures/laneTextures.js';
import { COLORS, GAMEPLAY_DEPTH, SCREEN_LAYOUT, textStyle } from '../ui/view/theme.js';
import { LOADING_STAR_ID } from '../ui/view/widgets/LoadingStar.js';
import { NoticeText } from '../ui/view/widgets/NoticeText.js';
import { QUIET_PADDING_PX } from '../ui/view/widgets/Button.js';
import type { Button } from '../ui/view/widgets/Button.js';
import {
  createAuxiliaryButton,
  getFooterAuxiliaryCenterYPx,
} from '../ui/view/widgets/auxiliaryButton.js';
import { addHudText } from '../ui/view/widgets/hudObjects.js';
import { LANE_ORNAMENT_IMAGES } from '../ui/view/widgets/laneOrnaments.js';
import { CalibrationController } from './CalibrationController.js';
import type { CalibrationScreen } from './CalibrationController.js';
import { getCalibrationButtons, getShownTapCount } from './state/calibration.js';
import type { CalibrationPhase } from './state/calibration.js';
import {
  getCalibrationButtonViews,
  getChangedCalibrationRegions,
  isCalibrationLoading,
  isCalibrationMvVisible,
} from './state/calibrationScreen.js';
import { formatSignedOffset } from './state/settingsRowView.js';
import { CalibrationField } from './view/CalibrationField.js';
import { CalibrationPanel } from './view/CalibrationPanel.js';
import type { CalibrationPanelBody } from './view/CalibrationPanel.js';

const LOADING_Y_PX = 600;

export class CalibrationScene extends Phaser.Scene {
  private exit: SceneExit<SceneRequest> = STAYING;

  constructor(
    private readonly save: LocalSave,
    private readonly mvLayer: HTMLElement,
    private readonly i18n: I18n,
    private readonly celestial: CelestialCatalog,
    private readonly isSoftwareRendering: boolean,
  ) {
    super(SCENE_KEYS.calibration);
  }

  preload(): void {
    queueCelestialTextures(this, this.celestial, [
      ...getCelestialAtmosphereUses(this.celestial, 'gameplay'),
      ...[LOADING_STAR_ID, ...LANE_EFFECT_IDS].map((id) => this.celestial.atlasPresentations[id]),
    ]);
    queueImageLoads(this, LANE_ORNAMENT_IMAGES, 'lane ornament');
    queueSoundEffects(this);
  }

  create({ returnTo }: CalibrationSceneData): void {
    this.exit = STAYING;
    const settings = this.save.loadSettings();
    const { dataset } = this.mvLayer;
    dataset.mvMode = settings.mvMode;
    dataset.graphics = getGraphicsLevel(this.isSoftwareRendering);
    addCelestialAtmosphere(this, this.celestial, 'gameplay');
    addSkyScrim(this, GAME_WIDTH).setDepth(GAMEPLAY_DEPTH.world);
    this.cameras.main.fadeIn(MOTION.mediumMs);
    const field = new CalibrationField(this, this.celestial, settings);
    const soundEffects = new SoundEffects(this, settings);

    const screen: CalibrationScreen = {
      render: (previous, next) => {
        const { phase } = next;
        for (const region of getChangedCalibrationRegions(previous, next)) {
          switch (region) {
            case 'phase':
              loading.show(
                isCalibrationLoading(phase)
                  ? {
                      kind: 'loading',
                      text: this.i18n.t('gameplay.loading'),
                    }
                  : { kind: 'none' },
              );
              panel.render(
                phase.kind === 'measuring'
                  ? null
                  : {
                      body: this.getPanelBody(phase, settings.inputOffsetMs),
                      buttons: getCalibrationButtons(phase),
                      labels: {
                        cancel: this.i18n.t('settings.calibration.cancel'),
                        apply: this.i18n.t('settings.calibration.apply'),
                      },
                    },
              );
              break;
            case 'tapCount': {
              const tapCount = getShownTapCount(phase);
              if (tapCount !== null) {
                field.renderTapCount(tapCount);
              }
              break;
            }
            case 'mvVisible':
              if (isCalibrationMvVisible(phase)) {
                delete dataset.mvHidden;
              } else {
                dataset.mvHidden = '';
              }
              break;
            case 'buttons': {
              const views = getCalibrationButtonViews(next);
              const isMeasuring = phase.kind === 'measuring';
              retryButton
                .setVisible(isMeasuring && getCalibrationButtons(phase).includes('retry'))
                .render(views.retry);
              backButton.setVisible(isMeasuring).render(views.cancel);
              panel.renderButtons(views);
              break;
            }
          }
        }
      },
      placeNotes: (notes, songTimeMs, trailMs) => field.placeNotes(notes, songTimeMs, trailMs),
      clearNotes: () => field.clearNotes(),
      pressLane: (lane) => field.pressLane(lane),
      hitNote: (beatIndex) => field.hitNote(beatIndex),
      playBeat: (delayMs) => soundEffects.playHeardAfter('calibrationBeat', delayMs),
      playSound: (sound) => soundEffects.play(sound),
      leave: () => {
        this.exit = exitScene(this, this.exit, {
          key: 'settings',
          data: {
            returnTo,
            focusedRow: 'calibrate',
          },
        });
      },
    };
    const controller = new CalibrationController(
      {
        save: this.save,
        players: {
          loadApi: loadYouTubeIframeApi,
          create: (videoId, handlers) => new YouTubePlayer(this.mvLayer, videoId, handlers),
        },
        now: () => performance.now(),
      },
      screen,
      settings,
    );
    const pointers = {
      retry: pointButton(controller, 'retry'),
      cancel: pointButton(controller, 'cancel'),
      apply: pointButton(controller, 'apply'),
    };
    const loading = new NoticeText(
      this,
      this.celestial,
      addHudText(this, GAME_WIDTH / 2, LOADING_Y_PX, '', textStyle('meta', COLORS.textMuted)),
    );
    const addFooterButton = (label: string, rightXPx: number, button: 'retry' | 'cancel'): Button =>
      createAuxiliaryButton(this, 0, getFooterAuxiliaryCenterYPx(this), {
        label,
        pointer: pointers[button],
      })
        .alignX(rightXPx, 1)
        .setDepth(GAMEPLAY_DEPTH.text);
    const backButton = addFooterButton(
      'BACK',
      SCREEN_LAYOUT.rightXPx + QUIET_PADDING_PX.xPx,
      'cancel',
    );
    const retryButton = addFooterButton('RETRY', backButton.x, 'retry');
    const panel = new CalibrationPanel(this, pointers);

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code === 'Tab') {
        event.preventDefault();
      }
      if (this.exit.kind !== 'leaving') {
        controller.keyDown(event);
      }
    };
    const onUpdate = (): void => controller.tick();
    window.addEventListener('keydown', onKeyDown);
    this.events.on(Phaser.Scenes.Events.UPDATE, onUpdate);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      window.removeEventListener('keydown', onKeyDown);
      this.events.off(Phaser.Scenes.Events.UPDATE, onUpdate);
      controller.close();
      delete dataset.mvHidden;
      delete dataset.graphics;
    });
    controller.start();
  }

  private getPanelBody(
    phase: Exclude<CalibrationPhase, { kind: 'measuring' }>,
    currentMs: number,
  ): CalibrationPanelBody {
    switch (phase.kind) {
      case 'result':
        return {
          kind: 'result',
          recommendedValue: formatSignedOffset(phase.recommendedMs),
          currentMs,
          currentValue: formatSignedOffset(currentMs),
          differencesMs: phase.countedDifferencesMs,
          meanDifferenceMs: phase.meanDifferenceMs,
        };
      case 'tooFew':
        return {
          kind: 'message',
          message: this.i18n.t('settings.calibration.tooFew'),
        };
      case 'failed':
        return {
          kind: 'message',
          message: this.i18n.t('settings.calibration.failed'),
        };
    }
  }
}
