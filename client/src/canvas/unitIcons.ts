import { Faction, IconColorRole, UnitIconShape, UnitIconSpec } from '@shared/types';

export interface FactionPalette {
  faction: string;
  factionLight: string;
  accent: string;
  white: string;
  dark: string;
}

/**
 * 严肃军标敌我配色方案（适配白底纸面地形图）：
 * - 红方（攻方）采用沉稳军标朱红，蓝方（守方）采用军标靛蓝，无荧光色
 */
export function getUnitColorPalette(
  unitFaction: Faction,
  viewerPerspective: Faction | 'god' = 'god'
): FactionPalette {
  const isEnemy =
    viewerPerspective !== 'god' && viewerPerspective !== unitFaction;

  if (unitFaction === 'red') {
    return {
      faction: isEnemy ? '#991b1b' : '#b91c1c',
      factionLight: '#fecaca',
      accent: '#b45309',
      white: '#ffffff',
      dark: '#1f2937',
    };
  }
  return {
    faction: isEnemy ? '#1e3a8a' : '#1d4ed8',
    factionLight: '#bfdbfe',
    accent: '#334155',
    white: '#ffffff',
    dark: '#1f2937',
  };
}

function resolveColor(role: IconColorRole, palette: FactionPalette): string | null {
  if (role === 'none') return null;
  return palette[role];
}

export function drawUnitIconDirect(
  ctx: CanvasRenderingContext2D,
  icon: UnitIconSpec,
  sizePx: number,
  palette: FactionPalette
): void {
  const scale = sizePx / 100;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 在白底/浅色地形图上提供极细微的墨色边缘衬托，确保白色描边兵牌清晰分明
  ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
  ctx.shadowBlur = 2.5;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0.8;

  for (const shape of icon.shapes) {
    drawSinglePrimitive(ctx, shape, palette);
  }

  ctx.restore();
}

function drawSinglePrimitive(
  ctx: CanvasRenderingContext2D,
  s: UnitIconShape,
  palette: FactionPalette
): void {
  const fillStyle = resolveColor(s.fill, palette);
  const strokeStyle = resolveColor(s.stroke, palette);

  ctx.save();
  if (s.type !== 'line') {
    ctx.translate(s.x, s.y);
    if (s.rotationDeg) {
      ctx.rotate((s.rotationDeg * Math.PI) / 180);
    }
  }

  ctx.beginPath();
  const hw = s.width * 0.5;
  const hh = s.height * 0.5;

  switch (s.type) {
    case 'rect': {
      ctx.rect(-hw, -hh, s.width, s.height);
      break;
    }
    case 'circle': {
      ctx.ellipse(0, 0, Math.max(1, hw), Math.max(1, hh), 0, 0, Math.PI * 2);
      break;
    }
    case 'triangle': {
      ctx.moveTo(0, -hh);
      ctx.lineTo(hw, hh);
      ctx.lineTo(-hw, hh);
      ctx.closePath();
      break;
    }
    case 'diamond': {
      ctx.moveTo(0, -hh);
      ctx.lineTo(hw, 0);
      ctx.lineTo(0, hh);
      ctx.lineTo(-hw, 0);
      ctx.closePath();
      break;
    }
    case 'cross': {
      ctx.moveTo(-hw, -hh);
      ctx.lineTo(hw, hh);
      ctx.moveTo(hw, -hh);
      ctx.lineTo(-hw, hh);
      break;
    }
    case 'line': {
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x2 ?? s.x + 20, s.y2 ?? s.y);
      break;
    }
  }

  if (fillStyle && s.type !== 'line' && s.type !== 'cross') {
    ctx.fillStyle = fillStyle;
    ctx.fill();
  }
  if (strokeStyle && s.strokeWidth > 0) {
    // 内部细节图元绘制描边时关闭额外投影避免浑浊
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = s.strokeWidth;
    ctx.stroke();
  }

  ctx.restore();
}

// 离屏 Canvas 本地图标素材缓存，避免每帧重复解析矢量图元
const spriteCache = new Map<string, HTMLCanvasElement>();

export function clearIconSpriteCache(): void {
  spriteCache.clear();
}

export function drawCachedUnitIcon(
  ctx: CanvasRenderingContext2D,
  cacheKeyPrefix: string,
  icon: UnitIconSpec,
  centerX: number,
  centerY: number,
  sizePx: number,
  unitFaction: Faction,
  viewerPerspective: Faction | 'god'
): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pixelSize = Math.max(16, Math.round(sizePx * dpr));
  const key = `paper_${cacheKeyPrefix}_${unitFaction}_${viewerPerspective}_${pixelSize}`;

  let sprite = spriteCache.get(key);
  if (!sprite) {
    if (spriteCache.size > 400) {
      spriteCache.clear();
    }
    sprite = document.createElement('canvas');
    sprite.width = pixelSize;
    sprite.height = pixelSize;
    const sctx = sprite.getContext('2d');
    if (sctx) {
      drawUnitIconDirect(
        sctx,
        icon,
        pixelSize,
        getUnitColorPalette(unitFaction, viewerPerspective)
      );
    }
    spriteCache.set(key, sprite);
  }

  ctx.drawImage(
    sprite,
    centerX - sizePx * 0.5,
    centerY - sizePx * 0.5,
    sizePx,
    sizePx
  );
}
