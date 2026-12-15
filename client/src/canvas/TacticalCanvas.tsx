import React, { useEffect, useRef, useState } from 'react';
import { distance } from '@shared/geometry';
import {
  AttributeBundle,
  Faction,
  MapData,
  PlayerFilteredGameView,
  UnitTemplate,
  Vec2,
} from '@shared/types';
import { drawCachedUnitIcon } from './unitIcons';

export type TacticalPointerMode = 'normal' | 'attack_ground' | 'aim_ew';
export type RenderQuality = 'high' | 'standard';

interface TacticalCanvasProps {
  attributes: AttributeBundle;
  map: MapData;
  view: PlayerFilteredGameView;
  selectedUnitIds: string[];
  onSelectUnitIds: (ids: string[]) => void;
  pointerMode: TacticalPointerMode;
  quality: RenderQuality;
  onRightClickOrder?: (
    worldPos: Vec2,
    clickedTargetId: string | null
  ) => void;
  onActionModeClick?: (worldPos: Vec2) => void;
}

const COMMS_BADGE_TEXT: Record<string, string> = {
  silent: '静默',
  jammed_reconnecting: '压制重连',
  lost: '失联',
  manual_reconnecting: '呼叫中',
};

const CANVAS_SANS =
  "'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif";
const CANVAS_SERIF =
  "'Georgia', 'Source Han Serif SC', 'Songti SC', 'SimSun', serif";

function drawHaloText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  haloWidthPx: number
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.lineWidth = haloWidthPx;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fillColor;
  ctx.fillText(text, x, y);
  ctx.restore();
}

export const TacticalCanvas: React.FC<TacticalCanvasProps> = ({
  attributes,
  map,
  view,
  selectedUnitIds,
  onSelectUnitIds,
  pointerMode,
  quality,
  onRightClickOrder,
  onActionModeClick,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [camera, setCamera] = useState({
    offsetX: 24,
    offsetY: 24,
    zoom: 0.3,
  });
  const initializedMapIdRef = useRef<string>('');

  const panRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });
  const boxSelectRef = useRef<{
    startScreen: Vec2;
    currScreen: Vec2;
  } | null>(null);
  const [boxOverlay, setBoxOverlay] = useState<{
    start: Vec2;
    curr: Vec2;
  } | null>(null);
  const [hoverWorld, setHoverWorld] = useState<Vec2 | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (initializedMapIdRef.current === map.id) return;
    const cw = container.clientWidth || 960;
    const ch = container.clientHeight || 640;
    const fitZoom = Math.min(
      (cw - 40) / map.widthMeters,
      (ch - 40) / map.heightMeters
    );
    const z = Math.max(0.1, Math.min(1.0, fitZoom));
    setCamera({
      zoom: z,
      offsetX: (cw - map.widthMeters * z) * 0.5,
      offsetY: (ch - map.heightMeters * z) * 0.5,
    });
    initializedMapIdRef.current = map.id;
  }, [map.id, map.widthMeters, map.heightMeters]);

  const fitMapToScreen = () => {
    const container = containerRef.current;
    if (!container) return;
    const cw = container.clientWidth || 960;
    const ch = container.clientHeight || 640;
    const z = Math.max(
      0.08,
      Math.min((cw - 40) / map.widthMeters, (ch - 40) / map.heightMeters)
    );
    setCamera({
      zoom: z,
      offsetX: (cw - map.widthMeters * z) * 0.5,
      offsetY: (ch - map.heightMeters * z) * 0.5,
    });
  };

  const screenToWorld = (clientX: number, clientY: number): Vec2 => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - camera.offsetX) / camera.zoom,
      y: (clientY - rect.top - camera.offsetY) / camera.zoom,
    };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const unitTplMap = new Map<string, UnitTemplate>();
    for (const u of attributes.units) unitTplMap.set(u.id, u);

    const draw = () => {
      const dpr =
        quality === 'high' ? Math.min(2, window.devicePixelRatio || 1) : 1;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (
        canvas.width !== Math.floor(cw * dpr) ||
        canvas.height !== Math.floor(ch * dpr)
      ) {
        canvas.width = Math.floor(cw * dpr);
        canvas.height = Math.floor(ch * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      // 绘图桌浅暖灰衬底
      ctx.fillStyle = '#e5e3dc';
      ctx.fillRect(0, 0, cw, ch);

      ctx.save();
      ctx.translate(camera.offsetX, camera.offsetY);
      ctx.scale(camera.zoom, camera.zoom);

      // 1. 军用纸质地形图白底平地
      ctx.fillStyle = '#faf9f5';
      ctx.fillRect(0, 0, map.widthMeters, map.heightMeters);

      if (quality === 'high') {
        ctx.strokeStyle = 'rgba(30, 41, 59, 0.075)';
        ctx.lineWidth = 1 / camera.zoom;
        for (let x = 0; x <= map.widthMeters; x += 200) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, map.heightMeters);
          ctx.stroke();
        }
        for (let y = 0; y <= map.heightMeters; y += 200) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(map.widthMeters, y);
          ctx.stroke();
        }
      }

      // 2. 森林与沼泽区域（素雅地形图着色）
      for (const area of map.terrains) {
        if (area.points.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(area.points[0].x, area.points[0].y);
        for (let i = 1; i < area.points.length; i++) {
          ctx.lineTo(area.points[i].x, area.points[i].y);
        }
        ctx.closePath();
        ctx.fillStyle =
          area.type === 'forest'
            ? 'rgba(86, 140, 98, 0.24)'
            : 'rgba(166, 138, 100, 0.24)';
        ctx.fill();
        ctx.strokeStyle =
          area.type === 'forest'
            ? 'rgba(46, 94, 58, 0.5)'
            : 'rgba(122, 94, 58, 0.5)';
        ctx.lineWidth = 1.4 / camera.zoom;
        ctx.stroke();
      }

      // 3. 不可通过河流（制图水系浅钢蓝）
      for (const rv of map.rivers) {
        if (rv.points.length < 2) continue;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(rv.points[0].x, rv.points[0].y);
        for (let i = 1; i < rv.points.length; i++) {
          ctx.lineTo(rv.points[i].x, rv.points[i].y);
        }
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#6b9bd2';
        ctx.lineWidth = rv.widthMeters + 4 / camera.zoom;
        ctx.stroke();
        ctx.strokeStyle = '#a5c8ed';
        ctx.lineWidth = rv.widthMeters;
        ctx.stroke();
        ctx.restore();
      }

      // 4. 公路与桥梁（路缘边线 + 浅灰路面 + 中心虚线）
      for (const rd of map.roads) {
        if (rd.points.length < 2) continue;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(rd.points[0].x, rd.points[0].y);
        for (let i = 1; i < rd.points.length; i++) {
          ctx.lineTo(rd.points[i].x, rd.points[i].y);
        }
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#7b8794';
        ctx.lineWidth = rd.widthMeters + 3 / camera.zoom;
        ctx.stroke();

        ctx.strokeStyle = '#d9dee4';
        ctx.lineWidth = rd.widthMeters;
        ctx.stroke();

        if (quality === 'high') {
          ctx.setLineDash([20, 18]);
          ctx.strokeStyle = '#52606d';
          ctx.lineWidth = 1.6 / camera.zoom;
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      // 5. 永久工事（有衬线地名标注 + 清晰占领进度环）
      for (const fort of view.fortifications) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(
          fort.position.x,
          fort.position.y,
          fort.radiusMeters,
          0,
          Math.PI * 2
        );
        if (fort.destroyed) {
          ctx.fillStyle = 'rgba(100, 116, 139, 0.14)';
          ctx.strokeStyle = '#94a3b8';
        } else if (fort.faction === 'red') {
          ctx.fillStyle = 'rgba(185, 28, 28, 0.12)';
          ctx.strokeStyle = '#b91c1c';
        } else if (fort.faction === 'blue') {
          ctx.fillStyle = 'rgba(29, 78, 216, 0.12)';
          ctx.strokeStyle = '#1d4ed8';
        } else {
          ctx.fillStyle = 'rgba(71, 85, 105, 0.1)';
          ctx.strokeStyle = '#475569';
        }
        ctx.fill();
        ctx.lineWidth = 2.2 / camera.zoom;
        ctx.stroke();

        const fontSize = Math.max(10, Math.round(11.5 / camera.zoom));
        ctx.font = `600 ${fontSize}px ${CANVAS_SERIF}`;
        const statusText = fort.destroyed
          ? `${fort.name} [已毁]`
          : `${fort.name} (${Math.ceil(fort.hp)}/${fort.maxHp})`;
        drawHaloText(
          ctx,
          statusText,
          fort.position.x - fort.radiusMeters,
          fort.position.y - fort.radiusMeters - 6 / camera.zoom,
          fort.destroyed ? '#64748b' : '#1f2937',
          3 / camera.zoom
        );

        if (!fort.destroyed && fort.capturingFaction && fort.captureProgressSec > 0) {
          const pct = Math.min(1, fort.captureProgressSec / fort.captureTimeSec);
          ctx.beginPath();
          ctx.arc(
            fort.position.x,
            fort.position.y,
            fort.radiusMeters + 6 / camera.zoom,
            -Math.PI / 2,
            -Math.PI / 2 + Math.PI * 2 * pct
          );
          ctx.strokeStyle =
            fort.capturingFaction === 'red' ? '#b91c1c' : '#1d4ed8';
          ctx.lineWidth = 3.5 / camera.zoom;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 6. 战略据点（守方核心地标：有衬线庄重标注）
      for (const sp of view.strongpoints) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(sp.position.x, sp.position.y, sp.radiusMeters, 0, Math.PI * 2);
        ctx.fillStyle = sp.destroyed
          ? 'rgba(100, 116, 139, 0.16)'
          : 'rgba(29, 78, 216, 0.15)';
        ctx.fill();
        ctx.strokeStyle = sp.destroyed ? '#64748b' : '#1e3a8a';
        ctx.lineWidth = 3 / camera.zoom;
        ctx.stroke();

        const fs = Math.max(11, Math.round(13 / camera.zoom));
        ctx.font = `bold ${fs}px ${CANVAS_SERIF}`;
        drawHaloText(
          ctx,
          sp.destroyed
            ? `★ ${sp.name} [已摧毁]`
            : `★ ${sp.name} [${Math.ceil(sp.hp)}/${sp.maxHp}]`,
          sp.position.x - sp.radiusMeters,
          sp.position.y - sp.radiusMeters - 10 / camera.zoom,
          sp.destroyed ? '#64748b' : '#1e3a8a',
          3.5 / camera.zoom
        );
        ctx.restore();
      }

      // 7. 电子干扰扇形区（克制素雅阴影扇区，无荧光）
      const drawEwSector = (
        origin: Vec2,
        dirRad: number,
        angleDeg: number,
        radius: number,
        faction: Faction,
        warmingUp: boolean
      ) => {
        ctx.save();
        const half = ((angleDeg * Math.PI) / 180) * 0.5;
        ctx.beginPath();
        ctx.moveTo(origin.x, origin.y);
        ctx.arc(origin.x, origin.y, radius, dirRad - half, dirRad + half);
        ctx.closePath();
        ctx.fillStyle = warmingUp
          ? 'rgba(180, 83, 9, 0.08)'
          : faction === 'red'
          ? 'rgba(185, 28, 28, 0.1)'
          : 'rgba(29, 78, 216, 0.1)';
        ctx.fill();
        ctx.setLineDash(warmingUp ? [12, 10] : [18, 8]);
        ctx.strokeStyle = warmingUp
          ? '#b45309'
          : faction === 'red'
          ? 'rgba(153, 27, 27, 0.65)'
          : 'rgba(30, 64, 175, 0.65)';
        ctx.lineWidth = 1.8 / camera.zoom;
        ctx.stroke();
        ctx.restore();
      };

      for (const u of view.visibleOwnUnits) {
        if (u.ew && (u.ew.state === 'active' || u.ew.state === 'warming_up')) {
          drawEwSector(
            u.position,
            u.ew.directionRad,
            u.ew.angleDeg,
            u.ew.radiusMeters,
            u.faction,
            u.ew.state === 'warming_up'
          );
        }
      }
      for (const eu of view.detectedEnemyUnits) {
        if (eu.ewActive) {
          drawEwSector(
            eu.position,
            eu.ewActive.directionRad,
            eu.ewActive.angleDeg,
            eu.ewActive.radiusMeters,
            eu.faction,
            false
          );
        }
      }

      // 8. 选中单位的机动路线与武器射程标尺圈
      for (const u of view.visibleOwnUnits) {
        if (!selectedUnitIds.includes(u.id)) continue;
        const tpl = unitTplMap.get(u.templateId);

        if (
          (u.order.type === 'move' || u.order.type === 'attack_unit') &&
          u.order.path.length > 0
        ) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(u.position.x, u.position.y);
          for (const pt of u.order.path) {
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.setLineDash([14, 10]);
          ctx.strokeStyle = '#1f6f43';
          ctx.lineWidth = 2.2 / camera.zoom;
          ctx.stroke();
          ctx.restore();
        } else if (u.order.type === 'attack_ground') {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(u.position.x, u.position.y);
          ctx.lineTo(u.order.target.x, u.order.target.y);
          ctx.setLineDash([12, 9]);
          ctx.strokeStyle = '#b45309';
          ctx.lineWidth = 2 / camera.zoom;
          ctx.stroke();
          ctx.restore();
        }

        if (tpl && tpl.weaponIds.length > 0) {
          let maxRange = 0;
          for (const wid of tpl.weaponIds) {
            const w = attributes.weapons.find((x) => x.id === wid);
            if (w && w.rangeMeters > maxRange) maxRange = w.rangeMeters;
          }
          if (maxRange > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(u.position.x, u.position.y, maxRange, 0, Math.PI * 2);
            ctx.setLineDash([10, 10]);
            ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
            ctx.lineWidth = 1.3 / camera.zoom;
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // 9. 绘制己方可见单位（或上帝视角全部存活单位）
      const iconWorldSize = Math.max(26 / camera.zoom, 42);

      for (const u of view.visibleOwnUnits) {
        const tpl = unitTplMap.get(u.templateId);
        if (!tpl) continue;
        const isSelected = selectedUnitIds.includes(u.id);

        if (isSelected) {
          ctx.beginPath();
          ctx.arc(
            u.position.x,
            u.position.y,
            iconWorldSize * 0.72,
            0,
            Math.PI * 2
          );
          ctx.strokeStyle = '#1f6f43';
          ctx.lineWidth = 2.5 / camera.zoom;
          ctx.stroke();
        }

        drawCachedUnitIcon(
          ctx,
          `${tpl.id}_v${attributes.version}`,
          tpl.icon,
          u.position.x,
          u.position.y,
          iconWorldSize,
          u.faction,
          view.perspective
        );

        // 清晰白底细框血条
        const barW = iconWorldSize * 1.05;
        const barH = Math.max(4, 5 / camera.zoom);
        const barX = u.position.x - barW * 0.5;
        const barY = u.position.y - iconWorldSize * 0.65 - barH;
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(barX, barY, barW, barH);
        const hpPct = Math.max(0, Math.min(1, u.hp / Math.max(1, u.maxHp)));
        ctx.fillStyle =
          hpPct > 0.5 ? '#1f6f43' : hpPct > 0.25 ? '#b45309' : '#b91c1c';
        ctx.fillRect(barX, barY, barW * hpPct, barH);
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.4)';
        ctx.lineWidth = 0.8 / camera.zoom;
        ctx.strokeRect(barX, barY, barW, barH);

        const labelParts: string[] = [tpl.name];
        if (u.posture === 'concealed') labelParts.push('[隐蔽]');
        if (u.commsState !== 'active') {
          labelParts.push(`[${COMMS_BADGE_TEXT[u.commsState] || u.commsState}]`);
        }

        ctx.font = `500 ${Math.max(10, Math.round(11 / camera.zoom))}px ${CANVAS_SANS}`;
        drawHaloText(
          ctx,
          labelParts.join(' '),
          barX,
          u.position.y + iconWorldSize * 0.65 + 12 / camera.zoom,
          u.commsState !== 'active' ? '#92400e' : '#111827',
          3 / camera.zoom
        );
      }

      // 10. 绘制侦察发现的敌方单位
      for (const eu of view.detectedEnemyUnits) {
        const tpl = unitTplMap.get(eu.templateId);
        if (!tpl) continue;

        drawCachedUnitIcon(
          ctx,
          `${tpl.id}_v${attributes.version}`,
          tpl.icon,
          eu.position.x,
          eu.position.y,
          iconWorldSize,
          eu.faction,
          view.perspective
        );

        if (eu.locatedByCounterBattery) {
          ctx.beginPath();
          ctx.arc(
            eu.position.x,
            eu.position.y,
            iconWorldSize * 0.85,
            0,
            Math.PI * 2
          );
          ctx.strokeStyle = '#b45309';
          ctx.lineWidth = 2.4 / camera.zoom;
          ctx.stroke();
        }

        const barW = iconWorldSize * 1.05;
        const barH = Math.max(4, 5 / camera.zoom);
        const barX = eu.position.x - barW * 0.5;
        const barY = eu.position.y - iconWorldSize * 0.65 - barH;
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(barX, barY, barW, barH);
        const hpPct = Math.max(0, Math.min(1, eu.hp / Math.max(1, eu.maxHp)));
        ctx.fillStyle = eu.faction === 'red' ? '#b91c1c' : '#1d4ed8';
        ctx.fillRect(barX, barY, barW * hpPct, barH);
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.4)';
        ctx.lineWidth = 0.8 / camera.zoom;
        ctx.strokeRect(barX, barY, barW, barH);

        ctx.font = `600 ${Math.max(10, Math.round(11 / camera.zoom))}px ${CANVAS_SANS}`;
        drawHaloText(
          ctx,
          `${tpl.name}${eu.locatedByCounterBattery ? ' [反炮兵已锁定]' : ''}`,
          barX,
          eu.position.y + iconWorldSize * 0.65 + 12 / camera.zoom,
          eu.faction === 'red' ? '#991b1b' : '#1e3a8a',
          3 / camera.zoom
        );
      }

      // 11. 反炮兵正在定位中的标绘圈
      for (const cb of view.counterBatteryTracks) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(
          cb.detectedPosition.x,
          cb.detectedPosition.y,
          48 / camera.zoom,
          0,
          Math.PI * 2
        );
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = cb.located ? '#b91c1c' : '#b45309';
        ctx.lineWidth = 2 / camera.zoom;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = `600 ${Math.round(11 / camera.zoom)}px ${CANVAS_SANS}`;
        drawHaloText(
          ctx,
          cb.located
            ? '反炮兵坐标已锁定'
            : `反炮兵测向中 (${cb.remainingLocateSec.toFixed(1)}s)`,
          cb.detectedPosition.x + 18 / camera.zoom,
          cb.detectedPosition.y - 16 / camera.zoom,
          cb.located ? '#991b1b' : '#92400e',
          3 / camera.zoom
        );
        ctx.restore();
      }

      // 12. 交火射界线与落弹标绘（克制深色线条）
      for (const fx of view.recentEffects) {
        const ageTicks = Math.max(0, view.tick - fx.tick);
        const alpha = Math.max(0.12, 1 - ageTicks / 24);
        ctx.save();
        ctx.globalAlpha = alpha;

        if (fx.type === 'shot' && fx.from) {
          ctx.beginPath();
          ctx.moveTo(fx.from.x, fx.from.y);
          ctx.lineTo(fx.to.x, fx.to.y);
          ctx.strokeStyle = fx.faction === 'red' ? '#b91c1c' : '#1d4ed8';
          ctx.lineWidth = 1.8 / camera.zoom;
          ctx.stroke();
        } else if (fx.type === 'explosion' || fx.type === 'artillery_shell') {
          if (fx.from && ageTicks < 8) {
            ctx.beginPath();
            ctx.moveTo(fx.from.x, fx.from.y);
            ctx.lineTo(fx.to.x, fx.to.y);
            ctx.setLineDash([12, 8]);
            ctx.strokeStyle = '#9a3412';
            ctx.lineWidth = 1.8 / camera.zoom;
            ctx.stroke();
            ctx.setLineDash([]);
          }
          const r = fx.radiusMeters ?? 80;
          ctx.beginPath();
          ctx.arc(fx.to.x, fx.to.y, r, 0, Math.PI * 2);
          ctx.fillStyle = fx.jammedReduction
            ? 'rgba(71, 85, 105, 0.15)'
            : 'rgba(180, 83, 9, 0.18)';
          ctx.fill();
          ctx.strokeStyle = fx.jammedReduction ? '#475569' : '#b45309';
          ctx.lineWidth = 2.2 / camera.zoom;
          ctx.stroke();
          if (fx.jammedReduction) {
            ctx.font = `bold ${Math.round(12 / camera.zoom)}px ${CANVAS_SANS}`;
            drawHaloText(
              ctx,
              '干扰重叠 -99%伤害',
              fx.to.x - r * 0.5,
              fx.to.y,
              '#334155',
              3 / camera.zoom
            );
          }
        } else if (fx.type === 'jam_blocked') {
          ctx.font = `bold ${Math.round(12.5 / camera.zoom)}px ${CANVAS_SANS}`;
          drawHaloText(
            ctx,
            '✕ 干扰区无法卫星定位，拒绝远程炮击',
            fx.to.x - 60 / camera.zoom,
            fx.to.y,
            '#92400e',
            3.5 / camera.zoom
          );
        }
        ctx.restore();
      }

      // 13. 轰击地面或电子干扰瞄准环
      if (hoverWorld && pointerMode !== 'normal') {
        ctx.save();
        ctx.beginPath();
        ctx.arc(
          hoverWorld.x,
          hoverWorld.y,
          pointerMode === 'attack_ground' ? 95 : 40,
          0,
          Math.PI * 2
        );
        ctx.strokeStyle =
          pointerMode === 'attack_ground' ? '#b45309' : '#243447';
        ctx.lineWidth = 2.2 / camera.zoom;
        ctx.stroke();
        ctx.restore();
      }

      // 地图图廓黑灰实线框
      ctx.strokeStyle = '#374151';
      ctx.lineWidth = 2 / camera.zoom;
      ctx.strokeRect(0, 0, map.widthMeters, map.heightMeters);

      ctx.restore();

      // 屏幕空间框选矩形
      if (boxOverlay) {
        const x = Math.min(boxOverlay.start.x, boxOverlay.curr.x);
        const y = Math.min(boxOverlay.start.y, boxOverlay.curr.y);
        const w = Math.abs(boxOverlay.curr.x - boxOverlay.start.x);
        const h = Math.abs(boxOverlay.curr.y - boxOverlay.start.y);
        ctx.fillStyle = 'rgba(36, 52, 71, 0.08)';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#243447';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, w, h);
      }

      ctx.restore();
    };

    draw();
  }, [
    attributes,
    map,
    view,
    camera,
    selectedUnitIds,
    boxOverlay,
    hoverWorld,
    pointerMode,
    quality,
  ]);

  const pickTargetEntityAt = (wp: Vec2): string | null => {
    const hitRadius = Math.max(45, 28 / camera.zoom);
    for (const eu of view.detectedEnemyUnits) {
      if (distance(wp, eu.position) <= hitRadius) return eu.id;
    }
    for (const sp of view.strongpoints) {
      if (!sp.destroyed && distance(wp, sp.position) <= sp.radiusMeters) {
        return sp.id;
      }
    }
    for (const f of view.fortifications) {
      if (
        !f.destroyed &&
        f.faction !== view.perspective &&
        distance(wp, f.position) <= f.radiusMeters
      ) {
        return f.id;
      }
    }
    return null;
  };

  return (
    <div
      ref={containerRef}
      className="canvas-container"
      style={{
        cursor:
          pointerMode === 'attack_ground' || pointerMode === 'aim_ew'
            ? 'crosshair'
            : 'default',
      }}
      onContextMenu={(e) => e.preventDefault()}
      onWheel={(e) => {
        e.preventDefault();
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.14 : 0.88;
        setCamera((prev) => {
          const nextZoom = Math.max(0.08, Math.min(2.2, prev.zoom * factor));
          const wx = (mx - prev.offsetX) / prev.zoom;
          const wy = (my - prev.offsetY) / prev.zoom;
          return {
            zoom: nextZoom,
            offsetX: mx - wx * nextZoom,
            offsetY: my - wy * nextZoom,
          };
        });
      }}
      onMouseDown={(e) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const wp = screenToWorld(e.clientX, e.clientY);

        if (e.button === 1 || (e.button === 2 && e.altKey)) {
          panRef.current = {
            active: true,
            lastX: e.clientX,
            lastY: e.clientY,
          };
          return;
        }

        if (e.button === 2) {
          if (selectedUnitIds.length > 0 && onRightClickOrder) {
            const targetId = pickTargetEntityAt(wp);
            onRightClickOrder(wp, targetId);
          } else {
            panRef.current = {
              active: true,
              lastX: e.clientX,
              lastY: e.clientY,
            };
          }
          return;
        }

        if (e.button === 0) {
          if (pointerMode !== 'normal' && onActionModeClick) {
            onActionModeClick(wp);
            return;
          }
          boxSelectRef.current = {
            startScreen: { x: sx, y: sy },
            currScreen: { x: sx, y: sy },
          };
          setBoxOverlay({ start: { x: sx, y: sy }, curr: { x: sx, y: sy } });
        }
      }}
      onMouseMove={(e) => {
        const wp = screenToWorld(e.clientX, e.clientY);
        setHoverWorld(wp);

        if (panRef.current.active) {
          const dx = e.clientX - panRef.current.lastX;
          const dy = e.clientY - panRef.current.lastY;
          panRef.current.lastX = e.clientX;
          panRef.current.lastY = e.clientY;
          setCamera((prev) => ({
            ...prev,
            offsetX: prev.offsetX + dx,
            offsetY: prev.offsetY + dy,
          }));
          return;
        }

        if (boxSelectRef.current && canvasRef.current) {
          const rect = canvasRef.current.getBoundingClientRect();
          const curr = {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
          };
          boxSelectRef.current.currScreen = curr;
          setBoxOverlay({ start: boxSelectRef.current.startScreen, curr });
        }
      }}
      onMouseUp={(e) => {
        panRef.current.active = false;
        if (e.button === 0 && boxSelectRef.current) {
          const { startScreen, currScreen } = boxSelectRef.current;
          boxSelectRef.current = null;
          setBoxOverlay(null);

          const dragDist = Math.hypot(
            currScreen.x - startScreen.x,
            currScreen.y - startScreen.y
          );

          if (dragDist < 6) {
            const wp = screenToWorld(e.clientX, e.clientY);
            const hitR = Math.max(42, 26 / camera.zoom);
            const hit = view.visibleOwnUnits.find(
              (u) =>
                u.commsState === 'active' && distance(wp, u.position) <= hitR
            );
            if (hit) {
              if (e.shiftKey) {
                onSelectUnitIds(
                  selectedUnitIds.includes(hit.id)
                    ? selectedUnitIds.filter((id) => id !== hit.id)
                    : [...selectedUnitIds, hit.id]
                );
              } else {
                onSelectUnitIds([hit.id]);
              }
            } else if (!e.shiftKey) {
              onSelectUnitIds([]);
            }
          } else {
            const minSx = Math.min(startScreen.x, currScreen.x);
            const maxSx = Math.max(startScreen.x, currScreen.x);
            const minSy = Math.min(startScreen.y, currScreen.y);
            const maxSy = Math.max(startScreen.y, currScreen.y);

            const picked = view.visibleOwnUnits
              .filter((u) => {
                if (u.commsState !== 'active') return false;
                const sx = u.position.x * camera.zoom + camera.offsetX;
                const sy = u.position.y * camera.zoom + camera.offsetY;
                return sx >= minSx && sx <= maxSx && sy >= minSy && sy <= maxSy;
              })
              .map((u) => u.id);

            onSelectUnitIds(picked);
          }
        }
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block' }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: 12,
          left: 12,
          display: 'flex',
          gap: 8,
          alignItems: 'center',
        }}
      >
        <button className="btn btn-sm" onClick={fitMapToScreen}>
          全局纸图视野 ({Math.round(camera.zoom * 100)}%)
        </button>
        {hoverWorld && (
          <span
            style={{
              background: 'rgba(255, 255, 255, 0.94)',
              padding: '4px 10px',
              borderRadius: 4,
              border: '1px solid var(--border-strong)',
              fontSize: 11.5,
              color: 'var(--text-secondary)',
              boxShadow: '0 1px 4px rgba(15, 23, 42, 0.06)',
            }}
          >
            <span className="font-mono">
              ({Math.round(hoverWorld.x)}m, {Math.round(hoverWorld.y)}m)
            </span>{' '}
            · 左键框选 · 右键机动/攻击(空选时右键移图) · 滚轮缩放
          </span>
        )}
      </div>
    </div>
  );
};
