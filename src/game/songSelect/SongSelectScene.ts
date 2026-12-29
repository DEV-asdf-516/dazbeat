import type { i18n as I18n } from 'i18next';
import Phaser from 'phaser';
import { publicAssetUrl } from '../../publicAsset.js';
import { YouTubePlayer, loadYouTubeIframeApi } from '../../audio/YouTubePlayer.js';
import type { CelestialAtlasId } from '../celestial/state/celestialCatalog.js';
import type { CelestialCatalog } from '../celestial/state/celestialCatalog.js';
import {
  getControlsCloseView,
  getControlsGuide,
  getControlsHelpButtonView,
  isControlsEntryHovered,
  isControlsHelpShown,
  isControlsPanelOpen,
} from '../app/controlsGuide.js';
import { SCENE_KEYS, exitScene } from '../app/sceneRoutes.js';
import type {
  PlayMode,
  SceneRequest,
  SongSelectRestore,
  SongSelectSceneData,
} from '../app/sceneRoutes.js';
import { SONG_FILTERS } from '../../data/songs.js';
import type { SongFilter } from '../../data/songs.js';
import type { SongFeeds } from '../app/SongFeed.js';
import type { LocalSave } from '../../storage/LocalSave.js';
import { DEFAULT_SETTINGS, getAudibleVolume } from '../../storage/settings.js';
import {
  LEVEL_SLIDER_LAYOUT,
  SONG_ROW_NODE_IDS,
  SONG_SELECT_ACTIONS,
  getActionAppearance,
  getChangedRegions,
  getChangedRowIndices,
  getListMotion,
  getDifficultyAccent,
  getFilterAppearance,
  getJacketRange,
  getLevelSliderFocus,
  getLevelSliderLevel,
  getLoadingMoreAnchor,
  getNoticeKind,
  getRecordsRetryButtonView,
  getSelectedLevel,
  getSelectedRecordView,
  getRankingButtonView,
  getLevelResetButtonView,
  getMaintenanceConfirmButtonView,
  getRetryButtonView,
  getBackButtonView,
  getSettingsButtonView,
  getShiftedRowIndices,
  isListScrolled,
  getSongDifficultyAppearance,
  getSongRow,
  openSongSelect,
  readSongSelectShortcut,
} from './state/songSelectState.js';
import { SongSelectController } from './SongSelectController.js';
import type { SongSelectPorts, SongSelectScreen } from './SongSelectController.js';
import { DIFFICULTY_TAB_ITEMS } from '../ui/state/difficultyAppearance.js';
import type { Difficulty } from '../../rhythm/types.js';
import { LevelConstellation } from './view/LevelConstellation.js';
import { LevelRangeSlider } from './view/LevelRangeSlider.js';
import { DRAG_CURSOR } from '../ui/view/input/cursor.js';
import { SongSelectJackets } from './view/SongSelectJackets.js';
import { renderZodiacFigure } from '../celestial/view/zodiacSign.js';
import {
  DETAIL_RIGHT_X_PX,
  DETAIL_X_PX,
  DIFFICULTY_TABS_LAYOUT,
  DIFFICULTY_TABS_STYLE,
  INFO_DIVIDER_GAP_PX,
  INFO_DIVIDER_HEIGHT_PX,
  INFO_VALUE_TYPE,
  INFO_X_PX,
  JACKET_SIZE_PX,
  JACKET_Y_PX,
  LIST_PANEL,
  addGlassPanel,
  PAGE_X_PX,
  ROW_WIDTH_PX,
  ROW_X_PX,
  TITLE_MAX_LINES,
  TITLE_MAX_WIDTH_PX,
  TITLE_Y_PX,
  UNSELECTED_WEIGHT,
  LIST_WHEEL_STEP_PX,
  MY_RANK_VALUE_WEIGHT,
  ROW_FILL_WIDTH_PX,
  ROW_FILL_X_PX,
  TITLE_CATEGORY_GAP_PX,
  ZODIAC_AREA_GAP_PX,
  ZODIAC_AREA_LEFT_X_PX,
  ZODIAC_MAX_SPAN_PX,
  LANE_STAR_ID,
  LEVEL_LABEL,
  addLaneMarks,
  fitSongTitle,
  renderLaneMarks,
} from '../ui/view/widgets/songDetailLayout.js';
import type { LaneMarks } from '../ui/view/widgets/songDetailLayout.js';
import { SONG_LIST_VISIBLE_ROWS } from '../ui/state/songListRows.js';
import { addVerticalDivider } from '../ui/view/widgets/verticalDivider.js';
import type { JacketTextures } from './view/SongSelectJackets.js';
import { STAYING } from '../app/sceneExit.js';
import type { SceneExit } from '../app/sceneExit.js';
import type {
  SongSelectAction,
  SongSelectButton,
  SongSelectNotice,
  SongSelectView,
} from './state/songSelectState.js';
import {
  getAccountPanelButtonView,
  getSignInFailureButtonView,
} from '../ui/state/accountIdentity.js';
import { ConfirmDialog } from '../ui/view/widgets/ConfirmDialog.js';
import {
  addSignInFailureDialog,
  getSignInFailureDialog,
} from '../ui/view/widgets/signInFailure.js';
import type { AccountSource } from '../ui/state/accountIdentity.js';
import { AccountCorner } from '../ui/view/widgets/accountCard.js';
import { MenuSceneChrome, getMenuSceneTextureUses } from '../ui/view/widgets/MenuSceneChrome.js';
import { createFooterAuxiliaryButtons } from '../ui/view/widgets/auxiliaryButton.js';
import { getResetIconTexture } from '../ui/view/widgets/listControlIcons.js';
import { Button } from '../ui/view/widgets/Button.js';
import { TOP_RANK_GLINT_ID, TopRankBadge } from '../ui/view/widgets/TopRankBadge.js';
import {
  addCelestialSprite,
  playCelestialOnce,
  queueCelestialTextures,
} from '../celestial/view/celestialSprites.js';
import {
  formatAccuracy,
  formatMaintenanceRange,
  formatMaintenanceTime,
  formatScore,
} from '../ui/state/format.js';
import { MaintenanceLine } from '../ui/view/widgets/MaintenanceLine.js';
import { getLanguage } from '../../i18n/language.js';
import {
  JacketView,
  getLoadedJacketSongIds,
  queueJacketLoads,
  removeJacketTextures,
} from '../ui/view/widgets/jacket.js';
import { setFittedText } from '../ui/view/widgets/fitText.js';
import { GradeLetter } from '../ui/view/widgets/GradeLetter.js';
import { queueImageLoads } from '../ui/view/textures/imageLoad.js';
import { ensureLightTextures } from '../ui/view/textures/lightTextures.js';
import { requireKeyboard } from '../ui/view/input/menuInput.js';
import { bindHoverTarget, pointButton } from '../ui/view/input/hoverTarget.js';
import type { ButtonPointer } from '../ui/view/input/hoverTarget.js';
import { TextTabs } from '../ui/view/widgets/TextTabs.js';
import type { TextTabsStyle } from '../ui/view/widgets/TextTabs.js';
import { SoundEffects, queueSoundEffects } from '../ui/view/soundEffects.js';
import { LOADING_STAR_ID } from '../ui/view/widgets/LoadingStar.js';
import { LoadFailurePanel } from '../ui/view/widgets/LoadFailurePanel.js';
import { NoticeText } from '../ui/view/widgets/NoticeText.js';
import type { Notice } from '../ui/view/widgets/NoticeText.js';
import {
  CATEGORY_COLORS,
  CELESTIAL_COLORS,
  COLORS,
  INDICATOR,
  LIST_ROW,
  RADIUS,
  SCREEN_LAYOUT,
  TYPE_SCALE,
  setTextColor,
  textStyle,
  typeStyle,
} from '../ui/view/theme.js';
import { addTextUnderline } from '../ui/view/widgets/cometUnderline.js';
import { MOTION } from '../ui/state/motion.js';
import {
  ListRowMarker,
  SELECTED_HALO_ID,
  SelectedRowHalo,
  slideSelectedRowContent,
} from '../ui/view/widgets/listRowFocus.js';
import { requireDefined } from '../../invariant.js';
import { clamp, getDistance, getProgress, isInRange } from '../../range.js';

const FILTER_GAP_PX = 48;
// 연습 모드는 기록이 남지 않으므로 화면 머리에 계속 보여 일반 플레이와 헷갈리지 않게 한다.
const MODE_LABEL_Y_PX = 48;
const MODE_LABEL_TYPE = {
  sizePx: 20,
  weight: 600,
} as const;
const MODE_LABEL_LETTER_SPACING_PX = 5;
const FILTER_X_PX = LIST_PANEL.xPx;
const ROW_TEXT_INSET_PX = 24;
const THUMBNAIL_INSET_PX = 8;
const THUMBNAIL_SIZE_PX = 56;
const THUMBNAIL_TITLE_GAP_PX = 16;
const ROW_TITLE_CATEGORY_GAP_PX = 24;
const ROW_TITLE_OFFSET_Y_PX = -13;
const ROW_LEVEL_OFFSET_Y_PX = 20;
const ROW_LEVEL_OFFSET_X_PX = -3;
const LEVEL_LABEL_GAP_PX = 8;
const UNSELECTED_THUMBNAIL_ALPHA = 0.5;
const SONG_ROW_HEIGHT_PX = 86;
const LIST_ROWS_HEIGHT_PX = SONG_ROW_HEIGHT_PX * SONG_LIST_VISIBLE_ROWS;
const LIST_ROW_GAP_Y_PX = (LIST_PANEL.heightPx - LIST_ROWS_HEIGHT_PX) / 2;
const LIST_ROW_TOP_Y_PX = LIST_PANEL.yPx + LIST_ROW_GAP_Y_PX;
const LIST_END_LINE_CENTER_Y_PX = LIST_ROW_TOP_Y_PX + LIST_ROWS_HEIGHT_PX + LIST_ROW_GAP_Y_PX / 2;
const ROW_BUNDLE_COUNT = SONG_LIST_VISIBLE_ROWS * 2 + 2;
const FILTER_TABS_STYLE: TextTabsStyle = {
  type: {
    sizePx: TYPE_SCALE.primary.sizePx,
    weight: UNSELECTED_WEIGHT,
  },
  selectedWeight: TYPE_SCALE.primary.weight,
  gapPx: FILTER_GAP_PX,
  normalColor: CELESTIAL_COLORS.textNeutral,
};
// 기록은 곡 정보와 한 묶음으로 읽히도록 카테고리 바로 아래에 둔다.
const RECORD_GROUP_GAP_PX = 40;
const RECORD_LABEL_GAP_PX = 8;
const RECORD_GRADE_GAP_PX = 24;
// 목록 패널과 아랫선을 맞춰 두 덩어리가 같은 바닥에 서 있게 한다.
const ACTION_BASELINE_Y_PX = LIST_PANEL.yPx + LIST_PANEL.heightPx;
// 두 버튼의 hitPaddingPx 합보다 넓혀 누르는 영역이 겹치지 않게 한다.
const RANDOM_PLAY_GAP_PX = 48;
const ACTION_STYLES: Record<
  SongSelectAction,
  {
    type: { sizePx: number; weight: number };
    idleColor: number;
    hoverColor: number;
    hitPaddingPx: number;
  }
> = {
  // PLAY 보다 작고 난이도 글자보다 크게 두어 PLAY 다음 동작으로 읽히게 하되, 굵기는 낮춰 PLAY 와 겨루지 않게 한다.
  random: {
    type: {
      sizePx: TYPE_SCALE.heading.sizePx,
      weight: 500,
    },
    idleColor: CELESTIAL_COLORS.textNeutral,
    hoverColor: COLORS.textPrimary,
    hitPaddingPx: 12,
  },
  play: {
    type: TYPE_SCALE.title,
    idleColor: COLORS.textPrimary,
    hoverColor: COLORS.primaryHover,
    hitPaddingPx: 24,
  },
};

const ROW_NODE_X_PX = ROW_X_PX - LIST_ROW.nodeOffsetXPx;
const ROW_NODE_INITIAL_ID = 'R15';
const ORBIT_ARC_ID = 'R30';
const ORBIT_ARC_POSITION_PX = {
  x: DETAIL_X_PX + JACKET_SIZE_PX + 90,
  y: JACKET_Y_PX + 110,
} as const;
const LOAD_FAILURE_INSET_X_PX = 80;
// 정보 열은 폭이 좁아 패널의 한 줄 안내가 영어, 일본어에서 화면 밖으로 넘치므로 재킷 아래 난이도 탭 밑에 둔다.
const RECORDS_FAILURE_CENTER_Y_PX = 860;
// 곡이 없을 때 제목, 분류, 기록이 놓일 자리를 윤곽으로 남겨 오른쪽이 비어 보이지 않게 한다.
const DETAIL_OUTLINES = [
  {
    offsetYPx: -10,
    widthPx: 340,
    heightPx: 48,
  },
  {
    offsetYPx: 66,
    widthPx: 200,
    heightPx: 22,
  },
  {
    offsetYPx: 130,
    widthPx: 120,
    heightPx: 22,
  },
] as const;
const JACKET_GLINT_ID = 'R28';
const JACKET_GLINT_POSITION_PX = {
  x: DETAIL_X_PX + JACKET_SIZE_PX + 30,
  y: JACKET_Y_PX - 14,
} as const;
const NAVIGATION_STAR_ID = 'R31';
const CELESTIAL_IDS: readonly CelestialAtlasId[] = [
  ROW_NODE_INITIAL_ID,
  ...SONG_ROW_NODE_IDS,
  SELECTED_HALO_ID,
  ORBIT_ARC_ID,
  JACKET_GLINT_ID,
  NAVIGATION_STAR_ID,
  LANE_STAR_ID,
  LOADING_STAR_ID,
  TOP_RANK_GLINT_ID,
];
const NAVIGATION_STAR_GAP_PX = 24;
const LEVEL_SLIDER_HANDLE_ID = 'R17';
// 손잡이 별과 위 숫자까지 누를 수 있게 레일보다 넉넉히 덮는다.
const LEVEL_SLIDER_HIT = {
  paddingXPx: 16,
  heightPx: 56,
} as const;
// 줄의 TOP 표시는 분류 글자 왼쪽 고정 열에 오른쪽 끝을 맞춘다.
const ROW_TOP_RANK_RIGHT_X_PX = 690;
const ROW_TOP_RANK_NUMBER_SIZE_PX = 34;
const ROW_TITLE_TOP_RANK_GAP_PX = 24;
const RANKING_ICON_TEXTURE_KEY = 'ui:song-select-ranking';
const RANKING_ICON_PATH = publicAssetUrl('/assets/ui/songSelect/ranking.png');
const RANKING_ICON_SIZE_PX = 48;
const RANKING_ICON_GAP_PX = 16;
const RANKING_TRAILING_WIDTH_PX = RANKING_ICON_GAP_PX + RANKING_ICON_SIZE_PX;
// 왕관 밑면은 48px 아이콘 가운데보다 14px 아래에 있다.
const RANKING_ICON_BOTTOM_PX = 14;
const LEVEL_RESET_ICON_SIZE_PX = 24;
// 레일 오른쪽 끝 손잡이를 누르는 자리와 겹치지 않게 여백을 줄인다.
const LEVEL_RESET_PADDING_X_PX = 6;
const LEVEL_RESET_OFFSET_X_PX = 16;
// 리셋 아이콘 원호의 밑면은 24px 아이콘 가운데보다 8px 아래에 있다.
const LEVEL_RESET_ARC_BOTTOM_PX = 8;
/** 아이콘 PNG 의 투명 여백만큼 당겨 획 시작을 곡 이름 끝에서 간격만큼 띄운다. */
const RANKING_ICON_MARGIN_X_PX = 4;
/** quiet 버튼의 안쪽 가로 여백만큼 당겨 내용을 곡 이름 끝 간격에 맞춘다. */
const QUIET_BUTTON_PADDING_X_PX = 16;

const MAINTENANCE_LINE_JACKET_GAP_PX = 16;

interface SongRow {
  bundle: Phaser.GameObjects.Container;
  marker: ListRowMarker;
  halo: SelectedRowHalo;
  content: Phaser.GameObjects.Container;
  thumbnail: JacketView;
  // 선택이 바뀔 때 굵기를 다시 굽지 않도록 굵기별 글자를 미리 두고 보이는 쪽만 바꾼다.
  titles: RowTextPair;
  categories: RowTextPair;
  topRank: TopRankBadge;
  level: LevelConstellation;
}

interface RowTextPair {
  selected: Phaser.GameObjects.Text;
  unselected: Phaser.GameObjects.Text;
}

interface ActionButton {
  text: Phaser.GameObjects.Text;
  underline: Phaser.GameObjects.Image;
  hitArea: Phaser.GameObjects.Rectangle;
}

interface SongSelectWidgets {
  chrome: MenuSceneChrome;
  maintenanceLine: MaintenanceLine;
  tabs: TextTabs<SongFilter>;
  levelSlider: LevelRangeSlider;
  rowList: Phaser.GameObjects.Container;
  rows: SongRow[];
  rowHitAreas: Phaser.GameObjects.Rectangle[];
  notice: NoticeText;
  loadFailure: LoadFailurePanel;
  recordsFailure: LoadFailurePanel;
  loadingMore: NoticeText;
  navigationStar: Phaser.GameObjects.Sprite;
  orbitArc: Phaser.GameObjects.Sprite;
  jacketGlint: Phaser.GameObjects.Sprite;
  jacket: JacketView;
  detailOutlines: readonly Phaser.GameObjects.Image[];
  titleText: Phaser.GameObjects.Text;
  categoryText: Phaser.GameObjects.Text;
  laneMarks: LaneMarks;
  levelDivider: Phaser.GameObjects.Image;
  levelLabel: Phaser.GameObjects.Text;
  levelValue: Phaser.GameObjects.Text;
  difficultyTabs: TextTabs<Difficulty>;
  recordLabel: Phaser.GameObjects.Text;
  recordValue: Phaser.GameObjects.Text;
  recordGrade: GradeLetter;
  noRecordText: Phaser.GameObjects.Text;
  zodiacStars: Phaser.GameObjects.Image;
  zodiacLines: Phaser.GameObjects.Image;
  actions: Record<SongSelectAction, ActionButton>;
  settingsButton: Button;
  backButton: Button;
  rankingButton: Button;
  levelResetButton: Button;
  signInFailure: ConfirmDialog;
  maintenanceConfirm: ConfirmDialog;
}

type HoverInput = Pick<SongSelectController, 'hover' | 'unhover'>;

export class SongSelectScene extends Phaser.Scene {
  private exit: SceneExit<SceneRequest> = STAYING;
  private mode: PlayMode = 'standard';
  private restore: SongSelectRestore | undefined;
  private readonly jacketTextures: JacketTextures = {
    loadedSongIds: getLoadedJacketSongIds.bind(null, this),
    queue: queueJacketLoads.bind(null, this),
    start: () => this.load.start(),
    remove: removeJacketTextures.bind(null, this),
  };
  private jackets = new SongSelectJackets(this.jacketTextures);

  constructor(
    private readonly save: LocalSave,
    private readonly mvLayer: HTMLElement,
    private readonly feeds: SongFeeds,
    private readonly i18n: I18n,
    private readonly celestial: CelestialCatalog,
    private readonly rankings: SongSelectPorts['rankings'],
    private readonly account: AccountSource,
    private readonly loadMaintenanceWindow: SongSelectPorts['loadMaintenanceWindow'],
  ) {
    super(SCENE_KEYS.songSelect);
  }

  init(data: SongSelectSceneData): void {
    this.restore = data.restore;
    this.jackets = new SongSelectJackets(this.jacketTextures);
  }

  preload(): void {
    // 재킷 범위는 곡 목록과 선택 위치로만 정해져 레인 수와 무관하므로 설정을 읽지 않는다.
    this.jackets.preload(
      getJacketRange(
        openSongSelect(
          this.feeds.catalog,
          DEFAULT_SETTINGS.laneMode,
          SONG_LIST_VISIBLE_ROWS,
          this.restore,
        ).state,
      ),
    );
    queueCelestialTextures(this, this.celestial, [
      ...getMenuSceneTextureUses(this.celestial, 'songSelect'),
      ...CELESTIAL_IDS.map((id) => this.celestial.atlasPresentations[id]),
    ]);
    queueImageLoads(
      this,
      [
        {
          key: RANKING_ICON_TEXTURE_KEY,
          url: RANKING_ICON_PATH,
        },
      ],
      'song select scene image',
    );
    queueSoundEffects(this);
  }

  create(data: SongSelectSceneData): void {
    this.exit = STAYING;
    this.mode = data.mode;
    // 미리듣기는 소리만 낸다.
    this.mvLayer.dataset.mvHidden = '';
    const screen: SongSelectScreen = {
      render: (previous, next) => {
        const { state, notice, isLoadingMore } = next;
        for (const region of getChangedRegions(previous, next)) {
          switch (region) {
            case 'filterTabs': {
              view.tabs.render((filter) => getFilterAppearance(state, filter), COLORS.textPrimary);
              const bounds = view.tabs.getBounds(state.filter);
              view.navigationStar.setPosition(bounds.left - NAVIGATION_STAR_GAP_PX, bounds.centerY);
              break;
            }
            case 'levelSlider':
              view.levelSlider.render({
                ...state.levelSlider.range,
                focus: getLevelSliderFocus(state),
              });
              break;
            case 'rows': {
              const { songs, topIndex } = state;
              const startTopIndex = getListStartTopIndex(view.rowList, previous, next);
              const firstIndex = Math.floor(Math.min(startTopIndex, topIndex));
              const endIndex = Math.min(
                Math.ceil(Math.max(startTopIndex, topIndex)) + SONG_LIST_VISIBLE_ROWS,
                songs.length,
              );
              for (const { bundle } of view.rows) {
                const index = bundle.y / SONG_ROW_HEIGHT_PX;
                if (bundle.visible && !isInRange(index, firstIndex, endIndex - 1)) {
                  bundle.setVisible(false);
                }
              }
              for (const [slot, hitArea] of view.rowHitAreas.entries()) {
                const hasSong = topIndex + slot < songs.length;
                if (hasSong === hitArea.input?.enabled) {
                  continue;
                }
                if (hasSong) {
                  hitArea.setInteractive();
                } else {
                  hitArea.disableInteractive(true);
                }
              }
              const changedIndices = getChangedRowIndices(previous, next);
              const shiftedIndices = getShiftedRowIndices(previous, next);
              for (let index = firstIndex; index < endIndex; index += 1) {
                const { bundle, marker, content, thumbnail, titles, categories, topRank, level } =
                  requireDefined(view.rows[index % ROW_BUNDLE_COUNT], 'Invalid song row', index);
                const redraw = getRowRedraw(bundle, index, shiftedIndices, changedIndices);
                if (redraw === null) {
                  continue;
                }
                const rowView = getSongRow(state, index);
                if (rowView.kind === 'empty') {
                  continue;
                }
                const { song } = rowView;
                const isSelected = rowView.appearance === 'selected';
                thumbnail.setSong(song).setAlpha(isSelected ? 1 : UNSELECTED_THUMBNAIL_ALPHA);
                // 숨는 쪽 글자는 그리지 않도록 보일 쪽에만 내용을 넣는다.
                let title = titles.unselected;
                let category = categories.unselected;
                if (isSelected) {
                  title = titles.selected;
                  category = categories.selected;
                }
                titles.selected.setVisible(isSelected);
                titles.unselected.setVisible(!isSelected);
                categories.selected.setVisible(isSelected);
                categories.unselected.setVisible(!isSelected);
                category.setText(song.category.toUpperCase());
                setTextColor(category, CATEGORY_COLORS[song.category]);
                topRank.render(rowView.topRank);
                level.render(rowView.level);
                const topRankLeftXPx = topRank.getLeftXPx();
                // 선택 행은 오른쪽으로 밀리므로 그만큼 빼야 선택돼도 분류나 TOP 표시와 겹치지 않는다.
                const titleRightXPx =
                  topRankLeftXPx === null
                    ? category.x - category.width - ROW_TITLE_CATEGORY_GAP_PX
                    : topRankLeftXPx - ROW_TITLE_TOP_RANK_GAP_PX;
                const titleMaxWidthPx = titleRightXPx - LIST_ROW.selectedShiftPx - title.x;
                setFittedText(title, song.title, titleMaxWidthPx);
                marker.render({
                  node: this.celestial.atlasPresentations[rowView.nodeId],
                  isSelected,
                });
                switch (redraw) {
                  case 'enter':
                    this.tweens.killTweensOf(content);
                    content.setX(isSelected ? LIST_ROW.selectedShiftPx : 0);
                    bundle.setY(index * SONG_ROW_HEIGHT_PX).setVisible(true);
                    break;
                  case 'shift':
                    slideSelectedRowContent(this, content, 0, isSelected);
                    break;
                  case 'update':
                    break;
                }
              }
              if (isListScrolled(previous, next)) {
                this.tweens.killTweensOf(view.rowList);
                view.rowList.setY(LIST_ROW_TOP_Y_PX - startTopIndex * SONG_ROW_HEIGHT_PX);
                if (startTopIndex !== topIndex) {
                  this.tweens.add({
                    targets: view.rowList,
                    y: LIST_ROW_TOP_Y_PX - topIndex * SONG_ROW_HEIGHT_PX,
                    duration: MOTION.fastMs,
                    ease: 'Cubic.Out',
                    onUpdate: () => renderRowAlphas(view.rows, getShownTopIndex(view.rowList)),
                  });
                }
              }
              renderRowAlphas(view.rows, getShownTopIndex(view.rowList));
              break;
            }
            case 'selectedHalo':
              for (const index of getShiftedRowIndices(previous, next)) {
                const { halo, marker } = requireDefined(
                  view.rows[index % ROW_BUNDLE_COUNT],
                  'Invalid song row',
                  index,
                );
                const rowView = getSongRow(state, index);
                halo.render(
                  rowView.kind === 'song' && rowView.appearance === 'selected' ? marker : null,
                );
              }
              break;
            case 'notice': {
              if (notice === 'loadFailed') {
                view.loadFailure.render({
                  title: this.i18n.t('songSelect.loadFailed'),
                  body: this.i18n.t('loadFailure.body'),
                });
                view.notice.show({ kind: 'none' });
                break;
              }
              const translateNotice = (notice: Exclude<SongSelectNotice, 'loadFailed'>): string => {
                // eslint-disable-next-line dazbeat/two-way-switch -- 목록 알림 종류는 늘어난다.
                switch (notice) {
                  case 'loading':
                    return this.i18n.t('songSelect.loading');
                  case 'noSongs':
                    return this.i18n.t('songSelect.noSongs');
                }
              };
              view.loadFailure.render(null);
              view.notice.show(
                notice === null
                  ? { kind: 'none' }
                  : {
                      kind: getNoticeKind(notice),
                      text: translateNotice(notice),
                    },
              );
              break;
            }
            case 'loadingMore': {
              const anchor = getLoadingMoreAnchor(state);
              const loadingMore: Notice = isLoadingMore
                ? {
                    kind: 'loading',
                    text: this.i18n.t('songSelect.loadingMore'),
                  }
                : { kind: 'none' };
              switch (anchor.kind) {
                case 'listEnd':
                  view.loadingMore.setPosition(
                    PAGE_X_PX + ROW_WIDTH_PX,
                    LIST_END_LINE_CENTER_Y_PX,
                    1,
                  );
                  view.loadingMore.show(loadingMore);
                  break;
                case 'row':
                  view.loadingMore.setPosition(
                    ROW_X_PX + ROW_WIDTH_PX / 2,
                    LIST_ROW_TOP_Y_PX + SONG_ROW_HEIGHT_PX * anchor.slot + SONG_ROW_HEIGHT_PX / 2,
                    0.5,
                  );
                  view.loadingMore.show(loadingMore);
                  break;
                case 'below':
                  view.loadingMore.show({ kind: 'none' });
                  break;
              }
              break;
            }
            case 'jacket':
              if (state.current.kind === 'song') {
                view.jacket.setSong(state.current.song, true);
                view.detailOutlines.forEach((outline) => outline.setVisible(false));
                view.orbitArc.setVisible(true);
              } else {
                view.jacket.setEmptySlot(true);
                view.detailOutlines.forEach((outline) => outline.setVisible(true));
                view.orbitArc.setVisible(false);
              }
              break;
            case 'songInfo':
              if (state.current.kind === 'song') {
                const { song } = state.current;
                const record = getSelectedRecordView(state);
                const level = getSelectedLevel(state);
                fitSongTitle(view.titleText, song.title);
                const titleLines = view.titleText.getWrappedText().slice(0, TITLE_MAX_LINES);
                const lastTitleLine = titleLines[titleLines.length - 1] ?? '';
                const titleMetrics = view.titleText.getTextMetrics();
                const titleLineHeightPx = titleMetrics.fontSize + view.titleText.lineSpacing;
                const titleLeftXPx = view.titleText.x + (view.titleText.padding.left ?? 0);
                const lastTitleLineEndXPx =
                  titleLeftXPx + view.titleText.context.measureText(lastTitleLine.trimEnd()).width;
                const isRankingWrapped =
                  lastTitleLineEndXPx + RANKING_TRAILING_WIDTH_PX > INFO_X_PX + TITLE_MAX_WIDTH_PX;
                const rankingLineIndex = titleLines.length - 1 + (isRankingWrapped ? 1 : 0);
                view.rankingButton
                  .setVisible(true)
                  .setPosition(
                    (isRankingWrapped ? titleLeftXPx : lastTitleLineEndXPx + RANKING_ICON_GAP_PX) -
                      QUIET_BUTTON_PADDING_X_PX -
                      RANKING_ICON_MARGIN_X_PX,
                    view.titleText.y +
                      (view.titleText.padding.top ?? 0) +
                      titleMetrics.ascent +
                      titleLineHeightPx * rankingLineIndex -
                      RANKING_ICON_BOTTOM_PX -
                      view.rankingButton.height / 2,
                  );
                setTextColor(view.categoryText, CATEGORY_COLORS[song.category]);
                view.categoryText
                  .setText(song.category.toUpperCase())
                  .setY(
                    view.titleText.y +
                      view.titleText.height +
                      (isRankingWrapped ? titleLineHeightPx : 0) +
                      TITLE_CATEGORY_GAP_PX,
                  );
                renderLaneMarks(view.laneMarks, view.categoryText, state.laneCount);
                const laneText = view.laneMarks.text;
                const dividerXPx = laneText.x + laneText.width + INFO_DIVIDER_GAP_PX;
                view.levelDivider.setPosition(dividerXPx, laneText.y).setVisible(true);
                view.levelLabel
                  .setPosition(dividerXPx + INFO_DIVIDER_GAP_PX, laneText.y)
                  .setVisible(true);
                view.levelValue
                  .setText(level === null ? '—' : String(level))
                  .setPosition(
                    view.levelLabel.x + view.levelLabel.width + LEVEL_LABEL_GAP_PX,
                    laneText.y,
                  )
                  .setVisible(true);
                const recordYPx =
                  view.categoryText.y + view.categoryText.height + RECORD_GROUP_GAP_PX;
                const hasRecord = record.kind === 'record';
                view.recordLabel.setY(recordYPx).setVisible(hasRecord);
                view.noRecordText.setY(recordYPx).setVisible(record.kind === 'none');
                view.recordValue
                  .setY(recordYPx + view.recordLabel.height + RECORD_LABEL_GAP_PX)
                  .setText(
                    hasRecord
                      ? `${formatScore(record.score)}   ${formatAccuracy(record.accuracy)}`
                      : '',
                  )
                  .setVisible(hasRecord);
                view.recordGrade.render(hasRecord ? record.grade : null);
                // 글자 크기가 달라 기준선을 맞춰야 한 줄로 읽힌다.
                view.recordGrade.place(
                  view.recordValue.x + view.recordValue.width + RECORD_GRADE_GAP_PX,
                  view.recordValue.y +
                    view.recordValue.getTextMetrics().ascent -
                    view.recordGrade.getAscentPx(),
                );
                view.recordsFailure.render(
                  record.kind === 'failed'
                    ? {
                        title: this.i18n.t('songSelect.recordsFailed'),
                        body: this.i18n.t('loadFailure.body'),
                      }
                    : null,
                );
                const recordBottom = hasRecord ? view.recordValue : view.noRecordText;
                // 별자리는 기록 아래부터 RANDOM, PLAY 위까지 남는 하늘에 그린다.
                renderZodiacFigure(
                  view.zodiacStars,
                  view.zodiacLines,
                  song.constellation,
                  {
                    leftXPx: ZODIAC_AREA_LEFT_X_PX,
                    rightXPx: DETAIL_RIGHT_X_PX,
                    topYPx: recordBottom.y + recordBottom.height + ZODIAC_AREA_GAP_PX,
                    bottomYPx: view.actions.random.text.y - ZODIAC_AREA_GAP_PX,
                  },
                  ZODIAC_MAX_SPAN_PX,
                );
              } else {
                view.titleText.setText('');
                view.categoryText.setText('');
                view.rankingButton.setVisible(false);
                renderLaneMarks(view.laneMarks, view.categoryText, null);
                view.levelDivider.setVisible(false);
                view.levelLabel.setVisible(false);
                view.levelValue.setVisible(false);
                view.recordLabel.setVisible(false);
                view.recordValue.setVisible(false);
                view.recordGrade.render(null);
                view.noRecordText.setVisible(false);
                view.recordsFailure.render(null);
                view.zodiacStars.setVisible(false);
                view.zodiacLines.setVisible(false);
              }
              break;
            case 'difficultyTabs':
              view.difficultyTabs.render(
                (difficulty) => getSongDifficultyAppearance(state, difficulty),
                getDifficultyAccent(state) ?? COLORS.textPrimary,
              );
              break;
            case 'actions':
              for (const action of SONG_SELECT_ACTIONS) {
                const { text, underline, hitArea } = view.actions[action];
                const { idleColor, hoverColor } = ACTION_STYLES[action];
                switch (getActionAppearance(state, action)) {
                  case 'disabled':
                    hitArea.disableInteractive(true);
                    setTextColor(text, COLORS.textDisabled);
                    underline.setVisible(false);
                    continue;
                  case 'hovered':
                    hitArea.setInteractive();
                    setTextColor(text, hoverColor);
                    underline.setTint(hoverColor).setVisible(true);
                    continue;
                  case 'idle':
                    hitArea.setInteractive();
                    setTextColor(text, idleColor);
                    underline.setTint(idleColor).setVisible(false);
                    continue;
                }
              }
              break;
            case 'jacketLoads':
              this.jackets.show(getJacketRange(state), getShownSongIds(view));
              break;
            case 'jacketGlint':
              playCelestialOnce(view.jacketGlint);
              break;
            case 'controls':
              view.chrome.controls.render(
                isControlsPanelOpen(next.state)
                  ? getControlsGuide(
                      this.i18n.t('controls', { returnObjects: true }),
                      this.save.loadSettings(),
                    )
                  : null,
              );
              break;
            case 'settingsButton':
              view.settingsButton.render(getSettingsButtonView(next));
              break;
            case 'backButton':
              view.backButton.render(getBackButtonView(next));
              break;
            case 'rankingButton':
              view.rankingButton.render(getRankingButtonView(next));
              break;
            case 'levelResetButton': {
              const resetView = getLevelResetButtonView(next);
              view.levelResetButton
                .setVisible(resetView.appearance !== 'disabled')
                .render(resetView);
              break;
            }
            case 'retryButton':
              view.loadFailure.renderRetry(getRetryButtonView(next));
              break;
            case 'recordsRetryButton':
              view.recordsFailure.renderRetry(getRecordsRetryButtonView(next));
              break;
            case 'controlsEntry':
              controlsEntry.render(isControlsEntryHovered(next.state.hover));
              break;
            case 'controlsClose':
              view.chrome.controls.closeButton.render(getControlsCloseView(next.state.hover));
              break;
            case 'controlsHelpCard':
              view.chrome.controls.helpCard.render(isControlsHelpShown(next.state));
              break;
            case 'controlsHelpButton':
              view.chrome.controls.renderHelpButton(getControlsHelpButtonView(next.state));
              break;
            case 'accountButton': {
              const views = getAccountPanelButtonView(next.state.hover);
              accountCorner.nameplate.renderButton(views.accountProfile);
              accountCorner.signInButton.render(views.accountSignIn);
              break;
            }
            case 'signInFailure':
              view.signInFailure.render(
                getSignInFailureDialog(
                  this.i18n.t('account.signInFailure', { returnObjects: true }),
                  next.state.signInFailure,
                ),
              );
              break;
            case 'signInFailureButtons': {
              const buttonView = getSignInFailureButtonView(next.state.hover);
              view.signInFailure.renderButtons(buttonView, buttonView);
              break;
            }
            case 'maintenanceLine':
              view.maintenanceLine.render(
                next.state.maintenance === null
                  ? null
                  : formatMaintenanceRange(next.state.maintenance, getLanguage(this.i18n)),
              );
              break;
            case 'maintenanceConfirm': {
              const { maintenanceConfirm } = next.state;
              view.maintenanceConfirm.render(
                maintenanceConfirm.kind === 'closed'
                  ? null
                  : {
                      title: this.i18n.t('songSelect.maintenanceConfirm.title'),
                      body: this.i18n.t('songSelect.maintenanceConfirm.body', {
                        time: formatMaintenanceTime(
                          maintenanceConfirm.startsAtMs,
                          getLanguage(this.i18n),
                        ),
                      }),
                      cancelLabel: this.i18n.t('songSelect.maintenanceConfirm.cancel'),
                      acceptLabel: this.i18n.t('songSelect.maintenanceConfirm.play'),
                      acceptTone: 'default',
                    },
              );
              break;
            }
            case 'maintenanceConfirmButtons':
              view.maintenanceConfirm.renderButtons(
                getMaintenanceConfirmButtonView(next.state, 'maintenanceCancel'),
                getMaintenanceConfirmButtonView(next.state, 'maintenancePlay'),
              );
              break;
          }
        }
      },
      play: (chart, restore) => {
        this.exit = exitScene(this, this.exit, {
          key: 'gameplay',
          data: {
            ...chart,
            origin: {
              kind: 'songSelect',
              mode: this.mode,
              quitKey: 'confirm',
              start: { kind: 'whole' },
              restore,
            },
          },
        });
      },
      openSettings: (restore) => {
        this.exit = exitScene(this, this.exit, {
          key: 'settings',
          data: {
            returnTo: {
              key: 'songSelect',
              data: {
                mode: this.mode,
                restore,
              },
            },
          },
        });
      },
      openRanking: (chart, restore) => {
        this.exit = exitScene(this, this.exit, {
          key: 'ranking',
          data: {
            mode: this.mode,
            restore,
            chart,
          },
        });
      },
      backToMain: () => {
        this.exit = exitScene(this, this.exit, {
          key: 'main',
          data: undefined,
        });
      },
      openProfile: (restore) => {
        this.exit = exitScene(this, this.exit, {
          key: 'profile',
          data: {
            returnTo: {
              key: 'songSelect',
              data: {
                mode: this.mode,
                restore,
              },
            },
          },
        });
      },
      renderAccount: () => {
        const identity = this.account.getIdentity();
        accountCorner.nameplate.render(identity);
        accountCorner.renderSignIn(identity);
      },
      playSound: (sound) => soundEffects.play(sound),
    };
    const settings = this.save.loadSettings();
    const controller = new SongSelectController(
      {
        feeds: this.feeds,
        random: Math.random,
        preview: {
          players: {
            loadApi: loadYouTubeIframeApi,
            create: (videoId, handlers) => new YouTubePlayer(this.mvLayer, videoId, handlers),
          },
          now: () => performance.now(),
          volume: getAudibleVolume(settings, 'musicVolume'),
        },
        rankings: this.rankings,
        loadLocalRecords: () => this.save.loadRecords(),
        loadMaintenanceWindow: this.loadMaintenanceWindow,
        clock: () => Date.now(),
        signIn: () => this.account.signIn(),
      },
      screen,
      SONG_LIST_VISIBLE_ROWS,
      settings.laneMode,
      this.restore,
      LIST_WHEEL_STEP_PX,
      this.mode,
    );
    const chrome = new MenuSceneChrome(
      this,
      {
        celestial: this.celestial,
        screen: 'songSelect',
      },
      {
        isLeaving: () => this.exit.kind === 'leaving',
        captureKey: (event) => controller.captureKey(event),
        handleControlsKey: (event) => controller.handleControlsKey(event),
        handleMenuKey: (action, event) => {
          if (controller.handleSongListKey(action, event)) {
            return;
          }
          if (controller.handleLevelSliderKey(action)) {
            return;
          }
          switch (action) {
            case 'left':
              controller.moveDifficulty('previous');
              return;
            case 'right':
              controller.moveDifficulty('next');
              return;
            case 'confirm':
              controller.play();
              return;
            case 'back':
              controller.back();
              return;
            case 'previousTab':
              controller.cycleFilter('previous');
              return;
            case 'nextTab':
              controller.cycleFilter('next');
              return;
            case 'up':
            case 'down':
            case null:
              break;
          }
          switch (readSongSelectShortcut(event)) {
            case 'openSettings':
              controller.openSettings();
              return;
            case 'selectRandomSong':
              controller.selectRandomSong();
              return;
            case 'openRanking':
              controller.openRanking();
              return;
            case 'resetLevelFilter':
              controller.resetLevelFilter();
              return;
            case null:
              return;
          }
        },
      },
      controller,
    );
    const accountCorner = new AccountCorner(this, this.account.catalog, controller);
    const identity = this.account.getIdentity();
    accountCorner.nameplate.render(identity);
    accountCorner.renderSignIn(identity);
    addGlassPanel(this, LIST_PANEL, RADIUS.smallPx);
    const keyboard = requireKeyboard(this);
    ensureLightTextures(this);
    this.cameras.main.fadeIn(MOTION.mediumMs);

    if (this.mode === 'practice') {
      this.add.text(FILTER_X_PX, MODE_LABEL_Y_PX, 'PRACTICE', {
        ...typeStyle(MODE_LABEL_TYPE, COLORS.textMuted),
        letterSpacing: MODE_LABEL_LETTER_SPACING_PX,
      });
    }
    const tabs = new TextTabs(
      this,
      SONG_FILTERS.map((filter) => ({
        key: filter,
        label: filter.toUpperCase(),
      })),
      {
        xPx: FILTER_X_PX,
        align: 'left',
        topYPx: SCREEN_LAYOUT.headerYPx,
      },
      FILTER_TABS_STYLE,
      {
        onSelect: controller.selectFilter.bind(controller),
        onHover: controller.hoverFilterTab.bind(controller),
        onUnhover: controller.unhoverFilterTab.bind(controller),
      },
    );
    // 레일을 고른 탭 밑줄과 같은 높이에 둔다.
    const levelSliderCenterYPx =
      tabs.getBounds('all').bottom +
      INDICATOR.underlineOffsetPx +
      INDICATOR.underlineThicknessPx / 2;
    const { railLeftXPx, railRightXPx } = LEVEL_SLIDER_LAYOUT;
    const levelSliderZone = this.add
      .zone(
        railLeftXPx - LEVEL_SLIDER_HIT.paddingXPx,
        levelSliderCenterYPx,
        railRightXPx - railLeftXPx + LEVEL_SLIDER_HIT.paddingXPx * 2,
        LEVEL_SLIDER_HIT.heightPx,
      )
      .setOrigin(0, 0.5)
      .setInteractive({ cursor: DRAG_CURSOR });
    this.input.setDraggable(levelSliderZone);
    levelSliderZone.on(
      Phaser.Input.Events.GAMEOBJECT_POINTER_DOWN,
      ({ x: xPx }: Phaser.Input.Pointer) => controller.pressLevelSlider(getLevelSliderLevel(xPx)),
    );
    levelSliderZone.on(Phaser.Input.Events.GAMEOBJECT_DRAG, ({ x: xPx }: Phaser.Input.Pointer) =>
      controller.dragLevelSlider(getLevelSliderLevel(xPx)),
    );
    // 끌기 끝은 슬라이더 밖에서 놓아도 온다.
    levelSliderZone.on(Phaser.Input.Events.GAMEOBJECT_DRAG_END, () =>
      controller.releaseLevelSlider(),
    );
    const detailOutlines = DETAIL_OUTLINES.map(({ offsetYPx, widthPx, heightPx }) =>
      addGlassPanel(
        this,
        {
          xPx: INFO_X_PX,
          yPx: TITLE_Y_PX + offsetYPx,
          widthPx,
          heightPx,
        },
        RADIUS.smallPx,
      ).setVisible(false),
    );
    const widgets: Omit<
      SongSelectWidgets,
      | 'settingsButton'
      | 'backButton'
      | 'rankingButton'
      | 'levelResetButton'
      | 'maintenanceLine'
      | 'signInFailure'
      | 'maintenanceConfirm'
    > = {
      chrome,
      tabs,
      levelSlider: new LevelRangeSlider(
        this,
        {
          handle: this.celestial.atlasPresentations[LEVEL_SLIDER_HANDLE_ID],
          halo: this.celestial.atlasPresentations[SELECTED_HALO_ID],
        },
        levelSliderCenterYPx,
        // Lv. 글자는 탭 글자와 한 줄로 읽히게 탭 글자 기준선에 얹는다.
        tabs.getBaselineYPx('all'),
      ),
      ...this.createSongRows(controller, controller.selectRow.bind(controller)),
      notice: new NoticeText(
        this,
        this.celestial,
        this.add
          .text(
            LIST_PANEL.xPx + LIST_PANEL.widthPx / 2,
            LIST_PANEL.yPx + LIST_PANEL.heightPx / 2,
            '',
            textStyle('secondary', CELESTIAL_COLORS.textNeutral),
          )
          .setOrigin(0.5),
      ),
      loadFailure: new LoadFailurePanel(
        this,
        {
          leftXPx: LIST_PANEL.xPx + LOAD_FAILURE_INSET_X_PX,
          centerYPx: LIST_PANEL.yPx + LIST_PANEL.heightPx / 2,
        },
        pointButton(controller, 'retry'),
      ),
      loadingMore: new NoticeText(
        this,
        this.celestial,
        this.add.text(0, 0, '', textStyle('secondary', CELESTIAL_COLORS.textNeutral)),
      ),
      navigationStar: addCelestialSprite(
        this,
        this.celestial.atlasPresentations[NAVIGATION_STAR_ID],
        0,
        0,
      ),
      orbitArc: addCelestialSprite(
        this,
        this.celestial.atlasPresentations[ORBIT_ARC_ID],
        ORBIT_ARC_POSITION_PX.x,
        ORBIT_ARC_POSITION_PX.y,
      ),
      zodiacStars: this.add.image(0, 0, '__DEFAULT').setBlendMode(Phaser.BlendModes.SCREEN),
      zodiacLines: this.add.image(0, 0, '__DEFAULT'),
      jacketGlint: addCelestialSprite(
        this,
        this.celestial.atlasPresentations[JACKET_GLINT_ID],
        JACKET_GLINT_POSITION_PX.x,
        JACKET_GLINT_POSITION_PX.y,
      ),
      jacket: new JacketView(this, DETAIL_X_PX, JACKET_Y_PX, JACKET_SIZE_PX),
      detailOutlines,
      titleText: this.add
        .text(INFO_X_PX, TITLE_Y_PX, '', textStyle('title', COLORS.textPrimary))
        .setMaxLines(TITLE_MAX_LINES),
      categoryText: this.add.text(
        INFO_X_PX,
        TITLE_Y_PX,
        '',
        textStyle('secondary', CELESTIAL_COLORS.textNeutral),
      ),
      laneMarks: addLaneMarks(this, this.celestial),
      levelDivider: addVerticalDivider(this, INFO_DIVIDER_HEIGHT_PX).setVisible(false),
      levelLabel: this.add
        .text(0, 0, 'Lv.', typeStyle(LEVEL_LABEL.type, CELESTIAL_COLORS.textNeutral))
        .setLetterSpacing(LEVEL_LABEL.letterSpacingPx)
        .setOrigin(0, 0.5)
        .setVisible(false),
      levelValue: this.add
        .text(0, 0, '', typeStyle(INFO_VALUE_TYPE, COLORS.textPrimary))
        .setOrigin(0, 0.5)
        .setVisible(false),
      difficultyTabs: new TextTabs(
        this,
        DIFFICULTY_TAB_ITEMS,
        DIFFICULTY_TABS_LAYOUT,
        DIFFICULTY_TABS_STYLE,
        {
          onSelect: controller.selectDifficulty.bind(controller),
          onHover: controller.hoverDifficultyTab.bind(controller),
          onUnhover: controller.unhoverDifficultyTab.bind(controller),
        },
      ),
      ...this.createRecordTexts(),
      recordsFailure: new LoadFailurePanel(
        this,
        {
          leftXPx: DETAIL_X_PX,
          centerYPx: RECORDS_FAILURE_CENTER_Y_PX,
        },
        pointButton(controller, 'recordsRetry'),
      ),
      actions: this.createActionButtons(controller, {
        random: controller.selectRandomSong.bind(controller),
        play: controller.play.bind(controller),
      }),
    };
    const [settingsButton, backButton] = createFooterAuxiliaryButtons(this, [
      {
        label: 'SETTINGS',
        pointer: pointButton(controller, 'settings'),
      },
      {
        label: 'BACK',
        pointer: pointButton(controller, 'back'),
      },
    ]);
    const view: SongSelectWidgets = {
      ...widgets,
      settingsButton: requireDefined(
        settingsButton,
        'Missing song select header button',
        'SETTINGS',
      ),
      backButton: requireDefined(backButton, 'Missing song select header button', 'BACK'),
      rankingButton: this.createRankingButton(controller),
      levelResetButton: this.createLevelResetButton(controller, levelSliderCenterYPx),
      maintenanceLine: new MaintenanceLine(this, {
        xPx: DETAIL_X_PX,
        yPx: JACKET_Y_PX - MAINTENANCE_LINE_JACKET_GAP_PX,
        anchor: 'bottom',
      }),
      // 화면 위젯을 모두 만든 뒤 만들어 그 위에 오게 한다.
      signInFailure: addSignInFailureDialog(this, pointButton(controller, 'signInFailureClose')),
      maintenanceConfirm: new ConfirmDialog(this, {
        cancel: pointButton(controller, 'maintenanceCancel'),
        accept: pointButton(controller, 'maintenancePlay'),
      }),
    };
    keyboard.addCapture('TAB');
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => keyboard.removeCapture('TAB'));
    const renderLoadedJackets = (): void => {
      this.jackets.complete(getShownSongIds(view));
      const { state } = controller.view;
      for (const { bundle, thumbnail } of view.rows) {
        if (bundle.visible) {
          const index = bundle.y / SONG_ROW_HEIGHT_PX;
          thumbnail.refreshTexture(requireDefined(state.songs[index], 'Invalid song row', index));
        }
      }
      if (state.current.kind === 'song') {
        view.jacket.refreshTexture(state.current.song, true);
      }
    };
    this.load.on(Phaser.Loader.Events.COMPLETE, renderLoadedJackets);
    const onUpdate = (): void => {
      if (this.exit.kind === 'leaving') {
        controller.endSongListHold();
      }
      controller.tick();
    };
    this.events.on(Phaser.Scenes.Events.UPDATE, onUpdate);
    keyboard.on('keyup', (event: KeyboardEvent) => controller.releaseSongListKey(event.code));
    const onBlur = (): void => controller.endSongListHold();
    this.game.events.on(Phaser.Core.Events.BLUR, onBlur);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.events.off(Phaser.Scenes.Events.UPDATE, onUpdate);
      this.game.events.off(Phaser.Core.Events.BLUR, onBlur);
      controller.close();
      this.load.off(Phaser.Loader.Events.COMPLETE, renderLoadedJackets);
      this.jackets.close();
      // mv-layer 는 게임플레이·채보 에디터도 쓰므로 가림을 남기지 않는다.
      delete this.mvLayer.dataset.mvHidden;
    });
    const soundEffects = new SoundEffects(this, settings);
    const controlsEntry = chrome.start(
      new Phaser.Geom.Rectangle(DETAIL_X_PX, JACKET_Y_PX, JACKET_SIZE_PX, JACKET_SIZE_PX),
    );
    // 상세 패널(PLAY 버튼) 위에서 휠이 살짝 움직여 선택 곡이 바뀌지 않도록 목록 위에서만 받는다.
    const listArea = new Phaser.Geom.Rectangle(
      ROW_X_PX,
      LIST_ROW_TOP_Y_PX,
      ROW_WIDTH_PX,
      LIST_ROWS_HEIGHT_PX,
    );
    this.input.on(
      Phaser.Input.Events.POINTER_WHEEL,
      (pointer: Phaser.Input.Pointer, _over: unknown, _deltaX: number, deltaY: number) => {
        if (this.exit.kind === 'leaving' || !listArea.contains(pointer.x, pointer.y)) {
          return;
        }
        controller.scrollByWheel(deltaY, this.time.now);
      },
    );
    controller.start();
  }

  private createSongRows(
    hoverInput: HoverInput,
    onSelect: (slot: number) => void,
  ): Pick<SongSelectWidgets, 'rowList' | 'rows' | 'rowHitAreas'> {
    const centerYPx = SONG_ROW_HEIGHT_PX / 2;
    const rows = Array.from({ length: ROW_BUNDLE_COUNT }, (): SongRow => {
      const marker = new ListRowMarker(
        this,
        {
          topYPx: 0,
          heightPx: SONG_ROW_HEIGHT_PX,
          nodeXPx: ROW_NODE_X_PX,
          fillXPx: ROW_FILL_X_PX,
          fillWidthPx: ROW_FILL_WIDTH_PX,
        },
        this.celestial.atlasPresentations[ROW_NODE_INITIAL_ID],
      );
      const halo = new SelectedRowHalo(this, this.celestial.atlasPresentations[SELECTED_HALO_ID]);
      halo.render(null);
      const thumbnailXPx = ROW_X_PX + THUMBNAIL_INSET_PX;
      const thumbnailYPx = centerYPx - THUMBNAIL_SIZE_PX / 2;
      const thumbnail = new JacketView(this, thumbnailXPx, thumbnailYPx, THUMBNAIL_SIZE_PX);
      const titleXPx = thumbnailXPx + THUMBNAIL_SIZE_PX + THUMBNAIL_TITLE_GAP_PX;
      const addTitle = (weight: number): Phaser.GameObjects.Text =>
        this.add
          .text(
            titleXPx,
            centerYPx + ROW_TITLE_OFFSET_Y_PX,
            '',
            textStyle('primary', COLORS.textPrimary, weight),
          )
          .setOrigin(0, 0.5);
      const addCategory = (weight: number): Phaser.GameObjects.Text =>
        this.add
          .text(
            ROW_X_PX + ROW_WIDTH_PX - ROW_TEXT_INSET_PX,
            centerYPx,
            '',
            textStyle('meta', CELESTIAL_COLORS.textNeutral, weight),
          )
          .setOrigin(1, 0.5);
      const titles = {
        selected: addTitle(TYPE_SCALE.primary.weight),
        unselected: addTitle(UNSELECTED_WEIGHT),
      };
      const categories = {
        selected: addCategory(TYPE_SCALE.meta.weight),
        unselected: addCategory(UNSELECTED_WEIGHT),
      };
      const level = new LevelConstellation(this)
        .setPosition(titleXPx + ROW_LEVEL_OFFSET_X_PX, centerYPx + ROW_LEVEL_OFFSET_Y_PX)
        .setVisible(false);
      const content = this.add.container(0, 0, [
        thumbnail,
        titles.selected,
        titles.unselected,
        level,
      ]);
      const topRank = new TopRankBadge(this, this.celestial, {
        xPx: ROW_TOP_RANK_RIGHT_X_PX,
        yPx: centerYPx,
        align: 'right',
        hasWord: true,
        numberSizePx: ROW_TOP_RANK_NUMBER_SIZE_PX,
      });
      const bundle = this.add
        .container(0, 0, [
          ...marker.getVisuals(),
          halo.sprite,
          content,
          categories.selected,
          categories.unselected,
          ...topRank.objects,
        ])
        .setVisible(false);
      return {
        bundle,
        marker,
        halo,
        content,
        thumbnail,
        titles,
        categories,
        level,
        topRank,
      };
    });
    const rowList = this.add.container(
      0,
      LIST_ROW_TOP_Y_PX,
      rows.map(({ bundle }) => bundle),
    );
    const rowHitAreas = Array.from({ length: SONG_LIST_VISIBLE_ROWS }, (_, slot) => {
      const hitArea = this.add
        .rectangle(
          ROW_X_PX,
          LIST_ROW_TOP_Y_PX + SONG_ROW_HEIGHT_PX * slot,
          ROW_WIDTH_PX,
          SONG_ROW_HEIGHT_PX,
        )
        .setOrigin(0, 0);
      bindHoverTarget(hitArea, {
        onOver: () =>
          hoverInput.hover({
            kind: 'row',
            slot,
          }),
        onOut: () =>
          hoverInput.unhover({
            kind: 'row',
            slot,
          }),
        onActivate: () => onSelect(slot),
      });
      return hitArea;
    });
    return {
      rowList,
      rows,
      rowHitAreas,
    };
  }

  private createRankingButton(pointer: ButtonPointer<SongSelectButton>): Button {
    const button = new Button(this, 0, 0, {
      kind: 'quiet',
      focus: 'slide',
      label: 'RANKING',
      pointer: pointButton(pointer, 'ranking'),
    });
    if (this.textures.exists(RANKING_ICON_TEXTURE_KEY)) {
      button.setContent({
        kind: 'icon',
        textureKey: RANKING_ICON_TEXTURE_KEY,
        sizePx: RANKING_ICON_SIZE_PX,
      });
    }
    return button;
  }

  // 둥근 획의 밑면을 레벨 레일에 맞춘다.
  private createLevelResetButton(
    pointer: ButtonPointer<SongSelectButton>,
    railYPx: number,
  ): Button {
    const button = new Button(this, 0, 0, {
      kind: 'quiet',
      focus: 'slide',
      label: '',
      pointer: pointButton(pointer, 'levelReset'),
      paddingXPx: LEVEL_RESET_PADDING_X_PX,
    }).setContent({
      kind: 'icon',
      textureKey: getResetIconTexture(this, LEVEL_RESET_ICON_SIZE_PX),
      sizePx: LEVEL_RESET_ICON_SIZE_PX,
    });
    return button
      .setPosition(
        LIST_PANEL.xPx +
          LIST_PANEL.widthPx +
          LEVEL_RESET_PADDING_X_PX +
          LEVEL_RESET_OFFSET_X_PX -
          button.width,
        railYPx - LEVEL_RESET_ARC_BOTTOM_PX - button.height / 2,
      )
      .setVisible(false);
  }

  private createRecordTexts(): Pick<
    SongSelectWidgets,
    'recordLabel' | 'recordValue' | 'recordGrade' | 'noRecordText'
  > {
    const recordLabel = this.add.text(
      INFO_X_PX,
      TITLE_Y_PX,
      'BEST',
      textStyle('meta', COLORS.textPrimary),
    );
    const recordValue = this.add.text(
      INFO_X_PX,
      TITLE_Y_PX,
      '',
      textStyle('secondary', COLORS.textPrimary),
    );
    // 등급 글자가 BEST 윗면부터 점수 기준선까지 차도록 실제 글자 높이로 크기를 정한다.
    const labelTopPx =
      recordLabel.getTextMetrics().ascent -
      recordLabel.context.measureText('BEST').actualBoundingBoxAscent;
    const valueBaselinePx =
      recordLabel.height + RECORD_LABEL_GAP_PX + recordValue.getTextMetrics().ascent;
    const recordGrade = new GradeLetter(this, this.celestial, {
      role: 'heading',
      glyphHeightPx: valueBaselinePx - labelTopPx,
    });
    recordGrade.playSheen();
    const noRecordText = this.add.text(
      INFO_X_PX,
      TITLE_Y_PX,
      this.i18n.t('songSelect.noRecord'),
      textStyle('meta', CELESTIAL_COLORS.textNeutral),
    );
    // RANKING 의 MY RANK 처럼 순위 숫자 한 줄의 세로 가운데에 오도록 그 줄 높이만큼 위아래를 띄운다.
    const rankLine = this.make.text(
      {
        text: '0',
        style: textStyle('primary', COLORS.textPrimary, MY_RANK_VALUE_WEIGHT),
      },
      false,
    );
    const linePaddingPx = (rankLine.height - noRecordText.height) / 2;
    rankLine.destroy();
    noRecordText.setPadding(0, linePaddingPx, 0, linePaddingPx);
    return {
      recordLabel,
      recordValue,
      recordGrade,
      noRecordText,
    };
  }

  private createActionButtons(
    hoverInput: HoverInput,
    handlers: Record<SongSelectAction, () => void>,
  ): Record<SongSelectAction, ActionButton> {
    const play = this.addActionText('play');
    play.setPosition(
      DETAIL_RIGHT_X_PX - play.width,
      ACTION_BASELINE_Y_PX - play.getTextMetrics().ascent,
    );
    const random = this.addActionText('random');
    // 글자 크기가 달라 기준선을 맞춰야 한 줄로 읽힌다.
    random.setPosition(
      play.x - RANDOM_PLAY_GAP_PX - random.width,
      ACTION_BASELINE_Y_PX - random.getTextMetrics().ascent,
    );
    return {
      random: this.bindActionButton(hoverInput, 'random', random, handlers.random),
      play: this.bindActionButton(hoverInput, 'play', play, handlers.play),
    };
  }

  private addActionText(action: SongSelectAction): Phaser.GameObjects.Text {
    const { type, idleColor } = ACTION_STYLES[action];
    return this.add.text(0, 0, action.toUpperCase(), typeStyle(type, idleColor));
  }

  private bindActionButton(
    hoverInput: HoverInput,
    action: SongSelectAction,
    text: Phaser.GameObjects.Text,
    onActivate: () => void,
  ): ActionButton {
    const { hitPaddingPx } = ACTION_STYLES[action];
    const hitArea = this.add
      .rectangle(
        text.x - hitPaddingPx,
        text.y - hitPaddingPx,
        text.width + hitPaddingPx * 2,
        text.height + hitPaddingPx * 2,
      )
      .setOrigin(0, 0);
    bindHoverTarget(hitArea, {
      onOver: () =>
        hoverInput.hover({
          kind: 'action',
          action,
        }),
      onOut: () =>
        hoverInput.unhover({
          kind: 'action',
          action,
        }),
      onActivate,
    });
    return {
      text,
      underline: addTextUnderline(this, text, COLORS.textPrimary),
      hitArea,
    };
  }
}

type RowRedraw = 'enter' | 'shift' | 'update';

function getRowRedraw(
  bundle: Phaser.GameObjects.Container,
  index: number,
  shiftedIndices: readonly number[],
  changedIndices: readonly number[],
): RowRedraw | null {
  if (!bundle.visible || bundle.y !== index * SONG_ROW_HEIGHT_PX) {
    return 'enter';
  }
  if (shiftedIndices.includes(index)) {
    return 'shift';
  }
  return changedIndices.includes(index) ? 'update' : null;
}

function getShownTopIndex(rowList: Phaser.GameObjects.Container): number {
  return (LIST_ROW_TOP_Y_PX - rowList.y) / SONG_ROW_HEIGHT_PX;
}

function getListStartTopIndex(
  rowList: Phaser.GameObjects.Container,
  previous: SongSelectView | null,
  next: SongSelectView,
): number {
  const { topIndex } = next.state;
  const shownTopIndex = getShownTopIndex(rowList);
  return getListMotion(previous, next) === 'jump' ||
    getDistance(shownTopIndex, topIndex) >= SONG_LIST_VISIBLE_ROWS
    ? topIndex
    : clamp(shownTopIndex, topIndex - 1, topIndex + 1);
}

function renderRowAlphas(rows: readonly SongRow[], shownTopIndex: number): void {
  for (const { bundle } of rows) {
    if (bundle.visible) {
      bundle.setAlpha(getRowAlpha(bundle.y / SONG_ROW_HEIGHT_PX, shownTopIndex));
    }
  }
}

function getRowAlpha(index: number, topIndex: number): number {
  const rowsFromTop = index - topIndex;
  const overflowPx =
    Math.max(0, -rowsFromTop * SONG_ROW_HEIGHT_PX) +
    Math.max(0, (rowsFromTop + 1 - SONG_LIST_VISIBLE_ROWS) * SONG_ROW_HEIGHT_PX);
  return getProgress(overflowPx, SONG_ROW_HEIGHT_PX / 2, 0);
}

function getShownSongIds(view: SongSelectWidgets): string[] {
  return [
    ...view.rows.flatMap(({ bundle, thumbnail }) => (bundle.visible ? thumbnail.shownSongIds : [])),
    ...view.jacket.shownSongIds,
  ];
}
