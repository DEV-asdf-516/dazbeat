import type Phaser from 'phaser';
import { requireDefined } from '../../../invariant.js';
import type { ButtonView } from '../../ui/state/buttonPointer.js';
import { HOVER_CURSOR } from '../../ui/view/input/cursor.js';
import { bindPointer } from '../../ui/view/input/hoverTarget.js';
import type { PointerActions } from '../../ui/view/input/hoverTarget.js';
import { getBrushRectTexture } from '../../ui/view/textures/brushRect.js';
import { createCanvasTexture } from '../../ui/view/textures/canvasTexture.js';
import { Button, QUIET_PADDING_PX } from '../../ui/view/widgets/Button.js';
import { createCloseIconButton } from '../../ui/view/widgets/closeIcon.js';
import {
  CONFIRM_ACCEPT_BUTTON,
  CONFIRM_CANCEL_BUTTON,
} from '../../ui/view/widgets/ConfirmDialog.js';
import { ModalFrame } from '../../ui/view/widgets/ModalFrame.js';
import { ScrollBar } from '../../ui/view/widgets/ScrollBar.js';
import { CELESTIAL_COLORS, cssColor, typeStyle } from '../../ui/view/theme.js';
import { NOTICE_VIEWPORT_HEIGHT_PX } from '../state/noticeBoard.js';
import type { NoticeBodyPart, NoticeLinkAppearance } from '../state/noticeBoard.js';

export interface NoticeBoardItem {
  readonly title: string;
  readonly dateLabel: string;
  readonly body: readonly NoticeBodyPart[];
}

interface PlacedPiece {
  readonly object: Phaser.GameObjects.Text | Phaser.GameObjects.Image;
  readonly baseYPx: number;
}

interface LinkPieces {
  readonly underline: Phaser.GameObjects.Image;
  readonly copyIcon: Phaser.GameObjects.Image;
  readonly checkIcon: Phaser.GameObjects.Image;
}

const PANEL_WIDTH_PX = 920;
const PANEL_HEIGHT_PX = 720;
const PADDING_PX = 40;
const HEADER_TOP_PX = 40;
const HEADER_DIVIDER_Y_PX = 84;
const VIEWPORT_TOP_PX = 108;
const VIEWPORT_BOTTOM_PX = VIEWPORT_TOP_PX + NOTICE_VIEWPORT_HEIGHT_PX;
const ACTIONS_TOP_PX = 636;
const SCROLLBAR_X_PX = PANEL_WIDTH_PX - PADDING_PX - 2;
const SCROLLBAR_GAP_PX = 24;
const CONTENT_WIDTH_PX = SCROLLBAR_X_PX - SCROLLBAR_GAP_PX - PADDING_PX;
const DIVIDER_WIDTH_PX = PANEL_WIDTH_PX - PADDING_PX * 2;
const DIVIDER_ALPHA = 0.5;
const BUTTON_GAP_PX = 12;
const HEADER_TYPE = {
  sizePx: 24,
  weight: 700,
} as const;
const TITLE_TYPE = {
  sizePx: 22,
  weight: 700,
} as const;
const DATE_TYPE = {
  sizePx: 14,
  weight: 500,
} as const;
const BODY_TYPE = {
  sizePx: 16,
  weight: 400,
} as const;
const BODY_LINE_SPACING_PX = 9;
const TITLE_DATE_GAP_PX = 8;
const DATE_BODY_GAP_PX = 12;
const ITEM_DIVIDER_GAP_PX = 28;
const LINK_ICON_SIZE_PX = 14;
const LINK_ICON_GAP_PX = 10;
const LINK_ICON_IDLE_ALPHA = 0.55;
const LINK_ICON_GRID_UNITS = 14;
const COPY_ICON_LINE_WIDTH = 1.5;
const LINK_ICON_APPEARANCE_ALPHA: Readonly<Record<NoticeLinkAppearance, number>> = {
  idle: LINK_ICON_IDLE_ALPHA,
  hovered: 1,
  copied: 0,
};
const CHECK_ICON_LINE_WIDTH = 1.8;

export class NoticeBoard {
  private readonly scene: Phaser.Scene;
  private readonly frame: ModalFrame;
  private readonly scrollBar: ScrollBar;
  private readonly dismiss: Button;
  private readonly close: Button;
  private readonly closeIcon: Button;
  private readonly linkPointer: (index: number) => PointerActions;
  // 배치 결과다. 공지가 도착할 때 한 번 만들고 스크롤은 기준 y 에서 옮기기만 한다.
  private pieces: readonly PlacedPiece[] = [];
  private links: readonly LinkPieces[] = [];

  constructor(
    scene: Phaser.Scene,
    pointer: {
      dismiss: PointerActions;
      close: PointerActions;
      closeIcon: PointerActions;
      link: (index: number) => PointerActions;
    },
  ) {
    this.scene = scene;
    this.linkPointer = pointer.link;
    this.frame = new ModalFrame(scene, null);
    this.frame.panel.setSize(PANEL_WIDTH_PX, PANEL_HEIGHT_PX);
    this.frame.placePanel(PANEL_WIDTH_PX, PANEL_HEIGHT_PX);
    // 대문자 게임 키워드라 번역하지 않는다.
    const header = scene.add.text(
      PADDING_PX,
      HEADER_TOP_PX,
      'NOTICE',
      typeStyle(HEADER_TYPE, CELESTIAL_COLORS.textPrimary),
    );
    const addDivider = (yPx: number): Phaser.GameObjects.Image =>
      scene.add.image(PADDING_PX, yPx, this.getDividerTexture()).setOrigin(0, 0);
    this.scrollBar = new ScrollBar(scene, SCROLLBAR_X_PX);
    this.dismiss = new Button(scene, 0, ACTIONS_TOP_PX, {
      ...CONFIRM_CANCEL_BUTTON,
      label: '',
      pointer: pointer.dismiss,
    });
    this.close = new Button(scene, 0, ACTIONS_TOP_PX, {
      ...CONFIRM_ACCEPT_BUTTON,
      label: '',
      pointer: pointer.close,
    });
    this.closeIcon = createCloseIconButton(
      scene,
      header.y + header.height / 2,
      pointer.closeIcon,
    ).alignX(PANEL_WIDTH_PX - PADDING_PX + QUIET_PADDING_PX.xPx, 1);
    this.frame.container.add([
      header,
      addDivider(HEADER_DIVIDER_Y_PX),
      addDivider(VIEWPORT_BOTTOM_PX),
      ...this.scrollBar.objects,
      this.dismiss,
      this.close,
      this.closeIcon,
    ]);
  }

  layout(items: readonly NoticeBoardItem[]): {
    readonly contentHeightPx: number;
    readonly links: readonly string[];
  } {
    this.pieces.forEach(({ object }) => object.destroy());
    const pieces: PlacedPiece[] = [];
    const links: LinkPieces[] = [];
    const linkTexts: string[] = [];
    let yPx = 0;
    const place = (object: PlacedPiece['object']): void => {
      pieces.push({
        object,
        baseYPx: yPx,
      });
      yPx += object.displayHeight;
    };
    const addText = (
      text: string,
      type: { readonly sizePx: number; readonly weight: number },
      color: number,
      lineSpacingPx: number,
    ): Phaser.GameObjects.Text =>
      this.scene.add.text(PADDING_PX, 0, text, {
        ...typeStyle(type, color),
        lineSpacing: lineSpacingPx,
        wordWrap: {
          width: CONTENT_WIDTH_PX,
          useAdvancedWrap: true,
        },
      });
    for (const [index, item] of items.entries()) {
      if (index > 0) {
        yPx += ITEM_DIVIDER_GAP_PX;
        place(
          this.scene.add
            .image(PADDING_PX, 0, this.getDividerTexture(CONTENT_WIDTH_PX))
            .setOrigin(0, 0),
        );
        yPx += ITEM_DIVIDER_GAP_PX;
      }
      place(addText(item.title, TITLE_TYPE, CELESTIAL_COLORS.textPrimary, 0));
      yPx += TITLE_DATE_GAP_PX;
      place(addText(item.dateLabel, DATE_TYPE, CELESTIAL_COLORS.textSecondary, 0));
      yPx += DATE_BODY_GAP_PX;
      for (const [partIndex, part] of item.body.entries()) {
        if (partIndex > 0) {
          yPx += BODY_LINE_SPACING_PX;
        }
        const text = addText(
          part.text,
          BODY_TYPE,
          CELESTIAL_COLORS.textNeutral,
          BODY_LINE_SPACING_PX,
        );
        if (part.kind === 'text') {
          place(text);
          continue;
        }
        const pointer = this.linkPointer(links.length);
        const iconXPx = PADDING_PX + text.width + LINK_ICON_GAP_PX;
        const iconYPx = yPx + (text.height - LINK_ICON_SIZE_PX) / 2;
        const addIcon = (textureKey: string): Phaser.GameObjects.Image => {
          const icon = this.scene.add.image(iconXPx, 0, textureKey).setOrigin(0, 0);
          pieces.push({
            object: icon,
            baseYPx: iconYPx,
          });
          return icon;
        };
        const underline = this.scene.add
          .image(PADDING_PX, 0, this.getUnderlineTexture(Math.ceil(text.width)))
          .setOrigin(0, 0)
          .setAlpha(0);
        pieces.push({
          object: underline,
          baseYPx: yPx + text.height,
        });
        const copyIcon = addIcon(this.getCopyIconTexture()).setAlpha(LINK_ICON_IDLE_ALPHA);
        const checkIcon = addIcon(this.getCheckIconTexture()).setAlpha(0);
        for (const target of [text, copyIcon]) {
          target.setInteractive({ cursor: HOVER_CURSOR });
          bindPointer(target, pointer);
        }
        linkTexts.push(part.text);
        links.push({
          underline,
          copyIcon,
          checkIcon,
        });
        place(text);
      }
    }
    this.pieces = pieces;
    this.links = links;
    this.frame.container.add(pieces.map(({ object }) => object));
    return {
      contentHeightPx: yPx,
      links: linkTexts,
    };
  }

  render(labels: { readonly dismiss: string; readonly close: string } | null): void {
    if (labels === null) {
      this.frame.render(false);
      return;
    }
    this.close.setContent({
      kind: 'label',
      label: labels.close,
    });
    this.dismiss.setContent({
      kind: 'label',
      label: labels.dismiss,
    });
    const closeXPx = PANEL_WIDTH_PX - PADDING_PX - this.close.width;
    this.close.setX(closeXPx);
    this.dismiss.setX(closeXPx - BUTTON_GAP_PX - this.dismiss.width);
    if (!this.frame.container.visible) {
      this.frame.render(true);
    }
  }

  renderButtons(dismiss: ButtonView, close: ButtonView, closeIcon: ButtonView): void {
    this.dismiss.render(dismiss);
    this.close.render(close);
    this.closeIcon.render(closeIcon);
  }

  renderScroll(scrollPx: number, contentHeightPx: number): void {
    // Canvas 렌더러에서도 같은 모양이 되도록 마스크 대신 영역에 걸친 글을 잘라 보인다.
    for (const { object, baseYPx } of this.pieces) {
      const topYPx = VIEWPORT_TOP_PX + baseYPx - scrollPx;
      const heightPx = object.displayHeight;
      const visibleTopYPx = Math.max(topYPx, VIEWPORT_TOP_PX);
      const visibleBottomYPx = Math.min(topYPx + heightPx, VIEWPORT_BOTTOM_PX);
      object.setY(topYPx).setVisible(visibleBottomYPx > visibleTopYPx);
      const frameHeightPx = object.frame.height;
      object.setCrop(
        0,
        ((visibleTopYPx - topYPx) / heightPx) * frameHeightPx,
        object.frame.width,
        (Math.max(0, visibleBottomYPx - visibleTopYPx) / heightPx) * frameHeightPx,
      );
    }
    this.scrollBar.render(
      contentHeightPx > NOTICE_VIEWPORT_HEIGHT_PX
        ? {
            kind: 'thumb',
            firstIndex: scrollPx,
            visibleCount: NOTICE_VIEWPORT_HEIGHT_PX,
            totalCount: contentHeightPx,
          }
        : { kind: 'hidden' },
      {
        topYPx: VIEWPORT_TOP_PX,
        heightPx: NOTICE_VIEWPORT_HEIGHT_PX,
      },
    );
  }

  renderLinks(appearances: readonly NoticeLinkAppearance[]): void {
    for (const [index, { underline, copyIcon, checkIcon }] of this.links.entries()) {
      const appearance = requireDefined(
        appearances[index],
        'Missing notice link appearance',
        index,
      );
      underline.setAlpha(appearance === 'idle' ? 0 : 1);
      copyIcon.setAlpha(LINK_ICON_APPEARANCE_ALPHA[appearance]);
      checkIcon.setAlpha(appearance === 'copied' ? 1 : 0);
    }
  }

  private getUnderlineTexture(widthPx: number): string {
    return getBrushRectTexture(this.scene, {
      widthPx,
      heightPx: 1,
      radiusPx: 0,
      fillColor: CELESTIAL_COLORS.textNeutral,
      fillAlpha: 1,
      border: null,
    });
  }

  private getCopyIconTexture(): string {
    const key = `notice-copy-icon:${LINK_ICON_SIZE_PX}`;
    createCanvasTexture(
      this.scene,
      {
        key,
        widthPx: LINK_ICON_SIZE_PX,
        heightPx: LINK_ICON_SIZE_PX,
      },
      (context) => {
        const scale = LINK_ICON_SIZE_PX / LINK_ICON_GRID_UNITS;
        context.scale(scale, scale);
        context.strokeStyle = cssColor(CELESTIAL_COLORS.textNeutral);
        context.lineWidth = COPY_ICON_LINE_WIDTH;
        context.strokeRect(4.5, 4.5, 8, 8);
        context.beginPath();
        context.moveTo(2, 9.5);
        context.lineTo(2, 1.5);
        context.lineTo(9.5, 1.5);
        context.stroke();
      },
    );
    return key;
  }

  private getCheckIconTexture(): string {
    const key = `notice-check-icon:${LINK_ICON_SIZE_PX}`;
    createCanvasTexture(
      this.scene,
      {
        key,
        widthPx: LINK_ICON_SIZE_PX,
        heightPx: LINK_ICON_SIZE_PX,
      },
      (context) => {
        const scale = LINK_ICON_SIZE_PX / LINK_ICON_GRID_UNITS;
        context.scale(scale, scale);
        context.strokeStyle = cssColor(CELESTIAL_COLORS.textNeutral);
        context.lineWidth = CHECK_ICON_LINE_WIDTH;
        context.lineCap = 'square';
        context.beginPath();
        context.moveTo(1.8, 7.4);
        context.lineTo(5.4, 11);
        context.lineTo(12.2, 3.4);
        context.stroke();
      },
    );
    return key;
  }

  private getDividerTexture(widthPx = DIVIDER_WIDTH_PX): string {
    return getBrushRectTexture(this.scene, {
      widthPx,
      heightPx: 1,
      radiusPx: 0,
      fillColor: CELESTIAL_COLORS.border,
      fillAlpha: DIVIDER_ALPHA,
      border: null,
    });
  }
}
