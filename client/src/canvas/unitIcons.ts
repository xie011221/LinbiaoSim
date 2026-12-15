import { Faction, IconColorRole, UnitIconShape, UnitIconSpec } from '@shared/types';

export interface FactionPalette {
  faction: string;
  factionLight: string;
  accent: string;
  white: string;
  dark: string;
}

/**
 * 敌我颜色区分方案：
 * - 支持按阵营固有颜色（红方攻方 / 蓝方守方）或按观察者“友军 vs 敌军”高亮区分
 */
export function getUnitColorPalette(
  unitFaction: Faction,
  viewerPerspective: Faction | 'god' = 'god'
): FactionPalette {
  // 红方攻方采用绯红系，蓝方守方采用湛蓝系；若是敌我视角，敌方边缘与高亮加强警示感
  const isEnemy =
    viewerPerspective !== 'god' && viewerPerspective !== unitFaction;

  if (unitFaction === 'red') {
    return {
      faction: isEnemy ? '#dc2626' : '#ef4444',
      factionLight: '#fca5a5',
      accent: '#facc15',
      white: '#f8fafc',
      dark: '#0f172a',
    };
  }
  return {
    faction: isEnemy ? '#2563eb' : '#3b82f6',
    factionLight: '#93c5fd',
    accent: '#38bdf8',
    white: '#f8fafc',
    dark: '#0f172a',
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
  const key = `${cacheKeyPrefix}_${unitFaction}_${viewerPerspective}_${pixelSize}`;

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
