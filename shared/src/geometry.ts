import { MapData, RectZone, Vec2 } from './types';

export function distance(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

export function distanceSq(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function normalizeAngleRad(angle: number): number {
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function angleDiffRad(a: number, b: number): number {
  return Math.abs(normalizeAngleRad(a - b));
}

/** 点到线段的最短距离 */
export function pointToSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = p.x - a.x;
  const wy = p.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) {
    return distance(p, a);
  }
  const t = clamp((wx * vx + wy * vy) / lenSq, 0, 1);
  const projX = a.x + t * vx;
  const projY = a.y + t * vy;
  return Math.hypot(p.x - projX, p.y - projY);
}

/** 点到折线的最短距离 */
export function pointToPolylineDistance(p: Vec2, polyline: Vec2[]): number {
  if (polyline.length === 0) return Infinity;
  if (polyline.length === 1) return distance(p, polyline[0]);
  let minDist = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) {
    const d = pointToSegmentDistance(p, polyline[i], polyline[i + 1]);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

/** 射线法判断点是否在多边形内 */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInRect(p: Vec2, rect: RectZone): boolean {
  return (
    p.x >= rect.x &&
    p.x <= rect.x + rect.width &&
    p.y >= rect.y &&
    p.y <= rect.y + rect.height
  );
}

/** 判断点是否落在电子干扰扇形区域内 */
export function pointInSector(
  p: Vec2,
  origin: Vec2,
  directionRad: number,
  angleDeg: number,
  radiusMeters: number
): boolean {
  const d = distance(origin, p);
  if (d > radiusMeters) return false;
  if (d < 1e-5) return true;
  const angleToPoint = Math.atan2(p.y - origin.y, p.x - origin.x);
  const halfConeRad = ((angleDeg * Math.PI) / 180) * 0.5;
  return angleDiffRad(angleToPoint, directionRad) <= halfConeRad;
}

/** 判断点是否在地图任一公路带内（距离折线 <= width / 2） */
export function isPointOnRoad(p: Vec2, map: MapData): boolean {
  for (const road of map.roads) {
    if (pointToPolylineDistance(p, road.points) <= road.widthMeters * 0.5) {
      return true;
    }
  }
  return false;
}

/** 判断点是否在不可通过河流内（若公路跨越此处则视作桥梁可通行） */
export function isPointBlockedByRiver(p: Vec2, map: MapData): boolean {
  if (isPointOnRoad(p, map)) {
    return false;
  }
  for (const river of map.rivers) {
    if (pointToPolylineDistance(p, river.points) <= river.widthMeters * 0.5) {
      return true;
    }
  }
  return false;
}

/**
 * 查询地图某点的地形与综合速度系数（不含单位自身基础机动速度）
 * 优先级：公路（含跨河桥梁） > 不可通行河流(0) > 沼泽 > 森林 > 平地
 */
export function getMapTerrainAt(
  p: Vec2,
  map: MapData
): { terrain: 'road' | 'river' | 'swamp' | 'forest' | 'plain'; speedFactor: number } {
  if (
    p.x < 0 ||
    p.y < 0 ||
    p.x > map.widthMeters ||
    p.y > map.heightMeters
  ) {
    return { terrain: 'river', speedFactor: 0 };
  }

  if (isPointOnRoad(p, map)) {
    return {
      terrain: 'road',
      speedFactor: map.baseSpeedMultiplier * map.terrainSpeedMultipliers.road,
    };
  }

  for (const river of map.rivers) {
    if (pointToPolylineDistance(p, river.points) <= river.widthMeters * 0.5) {
      return { terrain: 'river', speedFactor: 0 };
    }
  }

  for (const area of map.terrains) {
    if (area.type === 'swamp' && pointInPolygon(p, area.points)) {
      return {
        terrain: 'swamp',
        speedFactor: map.baseSpeedMultiplier * map.terrainSpeedMultipliers.swamp,
      };
    }
  }

  for (const area of map.terrains) {
    if (area.type === 'forest' && pointInPolygon(p, area.points)) {
      return {
        terrain: 'forest',
        speedFactor: map.baseSpeedMultiplier * map.terrainSpeedMultipliers.forest,
      };
    }
  }

  return {
    terrain: 'plain',
    speedFactor: map.baseSpeedMultiplier * map.terrainSpeedMultipliers.plain,
  };
}

/** 检查线段 ab 上是否有不可通行河流阻断（分段采样校验） */
export function isSegmentPassable(a: Vec2, b: Vec2, map: MapData, stepMeters = 18): boolean {
  const dist = distance(a, b);
  const steps = Math.max(2, Math.ceil(dist / stepMeters));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    };
    if (isPointBlockedByRiver(p, map)) {
      return false;
    }
  }
  return true;
}

/** 计算沿直线段 ab 移动所需的归一化时间成本（米 / 速度倍率），不可通行则返回 Infinity */
export function computeSegmentNormalizedTime(
  a: Vec2,
  b: Vec2,
  map: MapData,
  sampleStepMeters = 20
): number {
  const dist = distance(a, b);
  if (dist < 1e-6) return 0;
  const steps = Math.max(2, Math.ceil(dist / sampleStepMeters));
  const segLen = dist / steps;
  let totalTime = 0;
  for (let i = 0; i < steps; i++) {
    const midT = (i + 0.5) / steps;
    const p = {
      x: a.x + (b.x - a.x) * midT,
      y: a.y + (b.y - a.y) * midT,
    };
    const { speedFactor } = getMapTerrainAt(p, map);
    if (speedFactor <= 1e-6) {
      return Infinity;
    }
    totalTime += segLen / speedFactor;
  }
  return totalTime;
}
