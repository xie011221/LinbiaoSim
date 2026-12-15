import React, { useEffect, useRef, useState } from 'react';
import {
  distance,
  pointInPolygon,
  pointToPolylineDistance,
} from '@shared/geometry';
import { ShortestTimePathfinder } from '@shared/pathfinding';
import {
  Faction,
  FortificationElement,
  MapData,
  RiverElement,
  RoadElement,
  StrongpointElement,
  TerrainPolygonElement,
  Vec2,
} from '@shared/types';
import { deleteMapApi, fetchMaps, saveMapApi } from '../api';

type MapTool =
  | 'select'
  | 'road'
  | 'river'
  | 'forest'
  | 'swamp'
  | 'fortification'
  | 'strongpoint'
  | 'red_zone'
  | 'blue_zone'
  | 'path_test';

type SelectedMapEntity =
  | { kind: 'road'; id: string }
  | { kind: 'river'; id: string }
  | { kind: 'terrain'; id: string }
  | { kind: 'fortification'; id: string }
  | { kind: 'strongpoint'; id: string }
  | null;

export const MapEditorPage: React.FC<{
  onToast: (msg: string) => void;
}> = ({ onToast }) => {
  const [maps, setMaps] = useState<MapData[]>([]);
  const [currentMap, setCurrentMap] = useState<MapData | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [tool, setTool] = useState<MapTool>('select');
  const [draftPoints, setDraftPoints] = useState<Vec2[]>([]);
  const [newWidthMeters, setNewWidthMeters] = useState<number>(50);
  const [selectedEntity, setSelectedEntity] = useState<SelectedMapEntity>(null);

  const [pathTestStart, setPathTestStart] = useState<Vec2 | null>(null);
  const [pathTestPreview, setPathTestPreview] = useState<Vec2[]>([]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [camera, setCamera] = useState({ offsetX: 30, offsetY: 30, zoom: 0.24 });
  const panRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });
  const zoneDragRef = useRef<{ startWorld: Vec2 } | null>(null);

  useEffect(() => {
    fetchMaps()
      .then((list) => {
        setMaps(list);
        if (list[0]) {
          setCurrentMap(JSON.parse(JSON.stringify(list[0])));
        }
      })
      .catch((err) => onToast(`加载地图失败: ${(err as Error).message}`));
  }, []);

  const mutateMap = (updater: (m: MapData) => void) => {
    setCurrentMap((prev) => {
      if (!prev) return prev;
      const copy = JSON.parse(JSON.stringify(prev)) as MapData;
      updater(copy);
      return copy;
    });
    setDirty(true);
  };

  const screenToWorld = (clientX: number, clientY: number): Vec2 => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: Math.round((sx - camera.offsetX) / camera.zoom),
      y: Math.round((sy - camera.offsetY) / camera.zoom),
    };
  };

  const finishActiveDraft = () => {
    if (!currentMap) return;
    if ((tool === 'road' || tool === 'river') && draftPoints.length >= 2) {
      if (tool === 'road') {
        const newRoad: RoadElement = {
          id: `road_${Date.now().toString(36)}`,
          name: `公路 #${currentMap.roads.length + 1}`,
          points: [...draftPoints],
          widthMeters: Math.max(12, newWidthMeters),
        };
        mutateMap((m) => m.roads.push(newRoad));
        setSelectedEntity({ kind: 'road', id: newRoad.id });
      } else {
        const newRiver: RiverElement = {
          id: `river_${Date.now().toString(36)}`,
          name: `河流 #${currentMap.rivers.length + 1}`,
          points: [...draftPoints],
          widthMeters: Math.max(20, newWidthMeters),
        };
        mutateMap((m) => m.rivers.push(newRiver));
        setSelectedEntity({ kind: 'river', id: newRiver.id });
      }
    } else if (
      (tool === 'forest' || tool === 'swamp') &&
      draftPoints.length >= 3
    ) {
      const newPoly: TerrainPolygonElement = {
        id: `${tool}_${Date.now().toString(36)}`,
        name: `${tool === 'forest' ? '森林' : '沼泽'} #${
          currentMap.terrains.length + 1
        }`,
        type: tool,
        points: [...draftPoints],
      };
      mutateMap((m) => m.terrains.push(newPoly));
      setSelectedEntity({ kind: 'terrain', id: newPoly.id });
    }
    setDraftPoints([]);
  };

  // 绘制地图编辑器画布
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || !currentMap) return;

    const render = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#e5e3dc';
      ctx.fillRect(0, 0, w, h);

      ctx.translate(camera.offsetX, camera.offsetY);
      ctx.scale(camera.zoom, camera.zoom);

      // 1. 军用纸质地形图白底平地
      ctx.fillStyle = '#faf9f5';
      ctx.fillRect(0, 0, currentMap.widthMeters, currentMap.heightMeters);

      // 百米战术坐标网格
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.075)';
      ctx.lineWidth = 1 / camera.zoom;
      for (let gx = 0; gx <= currentMap.widthMeters; gx += 200) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, currentMap.heightMeters);
        ctx.stroke();
      }
      for (let gy = 0; gy <= currentMap.heightMeters; gy += 200) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(currentMap.widthMeters, gy);
        ctx.stroke();
      }

      // 2. 森林与沼泽多边形
      for (const area of currentMap.terrains) {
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
        const isSel =
          selectedEntity?.kind === 'terrain' && selectedEntity.id === area.id;
        ctx.strokeStyle = isSel
          ? '#243447'
          : area.type === 'forest'
          ? '#2e5e3a'
          : '#7a5e3a';
        ctx.lineWidth = (isSel ? 3 : 1.5) / camera.zoom;
        ctx.stroke();
      }

      // 3. 河流（不可通过）
      for (const river of currentMap.rivers) {
        if (river.points.length < 2) continue;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(river.points[0].x, river.points[0].y);
        for (let i = 1; i < river.points.length; i++) {
          ctx.lineTo(river.points[i].x, river.points[i].y);
        }
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#6b9bd2';
        ctx.lineWidth = river.widthMeters + 4 / camera.zoom;
        ctx.stroke();
        ctx.strokeStyle = '#a5c8ed';
        ctx.lineWidth = river.widthMeters;
        ctx.stroke();

        if (
          selectedEntity?.kind === 'river' &&
          selectedEntity.id === river.id
        ) {
          ctx.strokeStyle = '#243447';
          ctx.lineWidth = 3 / camera.zoom;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 4. 公路（带宽度，跨河段即为桥梁）
      for (const road of currentMap.roads) {
        if (road.points.length < 2) continue;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(road.points[0].x, road.points[0].y);
        for (let i = 1; i < road.points.length; i++) {
          ctx.lineTo(road.points[i].x, road.points[i].y);
        }
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#7b8794';
        ctx.lineWidth = road.widthMeters + 3 / camera.zoom;
        ctx.stroke();
        ctx.strokeStyle = '#d9dee4';
        ctx.lineWidth = road.widthMeters;
        ctx.stroke();

        // 公路中心虚线
        ctx.setLineDash([20, 18]);
        ctx.strokeStyle = '#52606d';
        ctx.lineWidth = Math.max(1.5, 1.6 / camera.zoom);
        ctx.stroke();
        ctx.setLineDash([]);

        if (selectedEntity?.kind === 'road' && selectedEntity.id === road.id) {
          ctx.strokeStyle = '#243447';
          ctx.lineWidth = 3.5 / camera.zoom;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 5. 红蓝初始部署区
      const drawZone = (
        z: MapData['redDeployZone'],
        color: string,
        label: string
      ) => {
        const isRed = label.includes('红');
        ctx.save();
        ctx.fillStyle = color;
        ctx.fillRect(z.x, z.y, z.width, z.height);
        ctx.setLineDash([16, 10]);
        ctx.strokeStyle = isRed ? '#b91c1c' : '#1d4ed8';
        ctx.lineWidth = 1.8 / camera.zoom;
        ctx.strokeRect(z.x, z.y, z.width, z.height);
        ctx.setLineDash([]);
        ctx.fillStyle = isRed ? '#991b1b' : '#1e3a8a';
        ctx.font = `bold ${Math.round(13.5 / camera.zoom)}px Georgia, SimSun, serif`;
        ctx.fillText(label, z.x + 12, z.y + 24 / camera.zoom);
        ctx.restore();
      };
      drawZone(
        currentMap.redDeployZone,
        'rgba(185, 28, 28, 0.06)',
        '红方（攻方）部署区'
      );
      drawZone(
        currentMap.blueDeployZone,
        'rgba(29, 78, 216, 0.06)',
        '蓝方（守方）部署区'
      );

      // 6. 永久工事
      for (const fort of currentMap.fortifications) {
        const isSel =
          selectedEntity?.kind === 'fortification' &&
          selectedEntity.id === fort.id;
        ctx.beginPath();
        ctx.arc(
          fort.position.x,
          fort.position.y,
          fort.radiusMeters,
          0,
          Math.PI * 2
        );
        ctx.fillStyle =
          fort.initialFaction === 'red'
            ? 'rgba(185, 28, 28, 0.14)'
            : fort.initialFaction === 'blue'
            ? 'rgba(29, 78, 216, 0.14)'
            : 'rgba(100, 116, 139, 0.14)';
        ctx.fill();
        ctx.strokeStyle = isSel ? '#243447' : '#475569';
        ctx.lineWidth = (isSel ? 3.5 : 2) / camera.zoom;
        ctx.stroke();

        ctx.fillStyle = '#1f2937';
        ctx.font = `600 ${Math.round(12 / camera.zoom)}px Georgia, SimSun, serif`;
        ctx.fillText(
          `[工事] ${fort.name}`,
          fort.position.x - fort.radiusMeters,
          fort.position.y - fort.radiusMeters - 6 / camera.zoom
        );
      }

      // 7. 守方战略据点
      for (const sp of currentMap.strongpoints) {
        const isSel =
          selectedEntity?.kind === 'strongpoint' && selectedEntity.id === sp.id;
        ctx.beginPath();
        ctx.arc(sp.position.x, sp.position.y, sp.radiusMeters, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(29, 78, 216, 0.16)';
        ctx.fill();
        ctx.strokeStyle = isSel ? '#b91c1c' : '#1e3a8a';
        ctx.lineWidth = (isSel ? 4 : 3) / camera.zoom;
        ctx.stroke();

        ctx.fillStyle = '#1e3a8a';
        ctx.font = `bold ${Math.round(13 / camera.zoom)}px Georgia, SimSun, serif`;
        ctx.fillText(
          `★ ${sp.name} (HP:${sp.maxHp})`,
          sp.position.x - sp.radiusMeters,
          sp.position.y - sp.radiusMeters - 8 / camera.zoom
        );
      }

      // 8. 正在绘制的草稿折线/多边形
      if (draftPoints.length > 0) {
        ctx.beginPath();
        ctx.moveTo(draftPoints[0].x, draftPoints[0].y);
        for (let i = 1; i < draftPoints.length; i++) {
          ctx.lineTo(draftPoints[i].x, draftPoints[i].y);
        }
        ctx.strokeStyle = '#243447';
        ctx.lineWidth =
          tool === 'road' || tool === 'river'
            ? newWidthMeters
            : 2.5 / camera.zoom;
        ctx.globalAlpha = 0.55;
        ctx.stroke();
        ctx.globalAlpha = 1;
        for (const pt of draftPoints) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 5.5 / camera.zoom, 0, Math.PI * 2);
          ctx.fillStyle = '#b91c1c';
          ctx.fill();
        }
      }

      // 9. 最短时间寻路测试预览线
      if (pathTestStart) {
        ctx.beginPath();
        ctx.arc(pathTestStart.x, pathTestStart.y, 8 / camera.zoom, 0, Math.PI * 2);
        ctx.fillStyle = '#1f6f43';
        ctx.fill();
      }
      if (pathTestStart && pathTestPreview.length > 0) {
        ctx.beginPath();
        ctx.moveTo(pathTestStart.x, pathTestStart.y);
        for (const p of pathTestPreview) {
          ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = '#1f6f43';
        ctx.lineWidth = 3 / camera.zoom;
        ctx.stroke();
      }

      // 地图外框
      ctx.strokeStyle = '#374151';
      ctx.lineWidth = 2 / camera.zoom;
      ctx.strokeRect(0, 0, currentMap.widthMeters, currentMap.heightMeters);

      ctx.restore();
    };

    render();
    const obs = new ResizeObserver(render);
    obs.observe(container);
    return () => obs.disconnect();
  }, [
    currentMap,
    camera,
    draftPoints,
    tool,
    newWidthMeters,
    selectedEntity,
    pathTestStart,
    pathTestPreview,
  ]);

  const handleSaveMap = async () => {
    if (!currentMap) return;
    if (currentMap.strongpoints.length === 0) {
      onToast('地图至少需要包含 1 个守方战略据点！');
      return;
    }
    setSaving(true);
    try {
      const list = await saveMapApi(currentMap);
      setMaps(list);
      setDirty(false);
      onToast(`地图《${currentMap.name}》已显式保存，将对后续新建对局生效！`);
    } catch (err) {
      onToast((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateNewMap = () => {
    const id = `map_${Date.now().toString(36)}`;
    const blank: MapData = {
      id,
      name: `新建战术地图 #${maps.length + 1}`,
      widthMeters: 2800,
      heightMeters: 1800,
      timeLimitSec: 540,
      baseSpeedMultiplier: 1.0,
      terrainSpeedMultipliers: {
        plain: 1.0,
        road: 2.2,
        forest: 0.65,
        swamp: 0.4,
      },
      reconnectDurationSec: 3.0,
      maxReconnectAttempts: 3,
      reconnectIntervalSec: 4.0,
      fullBandSuppressionBandwidthLossMbps: 10,
      redDeployZone: { x: 80, y: 180, width: 480, height: 1440 },
      blueDeployZone: { x: 2140, y: 180, width: 580, height: 1440 },
      roads: [],
      rivers: [],
      terrains: [],
      fortifications: [],
      strongpoints: [
        {
          id: `sp_${Date.now().toString(36)}`,
          name: '守方核心战略据点',
          position: { x: 2450, y: 900 },
          radiusMeters: 105,
          maxHp: 1200,
          resistances: {
            dt_kinetic: 0.35,
            dt_explosive: 0.3,
            dt_small_arms: 0.85,
          },
        },
      ],
    };
    setCurrentMap(blank);
    setSelectedEntity(null);
    setDraftPoints([]);
    setDirty(true);
  };

  if (!currentMap) {
    return <div style={{ padding: 24 }}>正在加载地图编辑器...</div>;
  }

  return (
    <div className="editor-main">
      <div className="editor-toolbar">
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            className="select"
            style={{ width: 200 }}
            value={currentMap.id}
            onChange={(e) => {
              const found = maps.find((m) => m.id === e.target.value);
              if (found) {
                setCurrentMap(JSON.parse(JSON.stringify(found)));
                setDirty(false);
                setSelectedEntity(null);
                setDraftPoints([]);
              }
            }}
          >
            {maps.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
            {!maps.some((m) => m.id === currentMap.id) && (
              <option value={currentMap.id}>{currentMap.name} (未保存)</option>
            )}
          </select>
          <button className="btn btn-sm" onClick={handleCreateNewMap}>
            + 新建地图
          </button>

          <span style={{ color: 'var(--border-strong)' }}>|</span>

          {(
            [
              ['select', '选择/属性'],
              ['road', '+ 公路(有宽度)'],
              ['river', '+ 河流(禁行)'],
              ['forest', '+ 森林'],
              ['swamp', '+ 沼泽'],
              ['fortification', '+ 永久工事'],
              ['strongpoint', '+ 战略据点'],
              ['red_zone', '红方部署区'],
              ['blue_zone', '蓝方部署区'],
              ['path_test', '测算公路寻路'],
            ] as Array<[MapTool, string]>
          ).map(([t, label]) => (
            <button
              key={t}
              className={`btn btn-sm ${tool === t ? 'btn-primary' : ''}`}
              onClick={() => {
                setTool(t);
                setDraftPoints([]);
              }}
            >
              {label}
            </button>
          ))}

          {(tool === 'road' || tool === 'river') && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>宽度(m):</span>
              <input
                type="number"
                min={10}
                max={300}
                className="input"
                style={{ width: 70 }}
                value={newWidthMeters}
                onChange={(e) => setNewWidthMeters(Number(e.target.value))}
              />
            </div>
          )}

          {draftPoints.length >= 2 && (
            <button className="btn btn-sm btn-success" onClick={finishActiveDraft}>
              完成当前绘制 ({draftPoints.length}点)
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {dirty && <span className="dirty-banner">未保存修改</span>}
          <button
            className="btn btn-sm btn-danger"
            disabled={maps.length <= 1 || !maps.some((m) => m.id === currentMap.id)}
            onClick={async () => {
              if (!window.confirm(`确定删除地图《${currentMap.name}》吗？`)) return;
              try {
                const list = await deleteMapApi(currentMap.id);
                setMaps(list);
                setCurrentMap(JSON.parse(JSON.stringify(list[0])));
                setDirty(false);
                onToast('已删除地图');
              } catch (err) {
                onToast((err as Error).message);
              }
            }}
          >
            删除地图
          </button>
          <button
            className="btn btn-success"
            disabled={!dirty || saving}
            onClick={handleSaveMap}
          >
            {saving ? '保存中...' : '显式保存地图'}
          </button>
        </div>
      </div>

      <div className="split-workspace">
        <div
          ref={containerRef}
          className="canvas-container"
          onContextMenu={(e) => e.preventDefault()}
          onWheel={(e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.12 : 0.89;
            setCamera((prev) => ({
              ...prev,
              zoom: Math.max(0.08, Math.min(1.8, prev.zoom * factor)),
            }));
          }}
          onMouseDown={(e) => {
            if (e.button === 1 || e.button === 2) {
              panRef.current = {
                active: true,
                lastX: e.clientX,
                lastY: e.clientY,
              };
              return;
            }
            if (e.button !== 0) return;

            const wp = screenToWorld(e.clientX, e.clientY);

            if (tool === 'red_zone' || tool === 'blue_zone') {
              zoneDragRef.current = { startWorld: wp };
              return;
            }

            if (tool === 'path_test') {
              if (!pathTestStart) {
                setPathTestStart(wp);
                setPathTestPreview([]);
              } else {
                const pf = new ShortestTimePathfinder(currentMap);
                const path = pf.findShortestTimePath(pathTestStart, wp);
                setPathTestPreview(path);
              }
              return;
            }

            if (
              tool === 'road' ||
              tool === 'river' ||
              tool === 'forest' ||
              tool === 'swamp'
            ) {
              setDraftPoints((prev) => [...prev, wp]);
              return;
            }

            if (tool === 'fortification') {
              const fort: FortificationElement = {
                id: `fort_${Date.now().toString(36)}`,
                name: `永备工事 #${currentMap.fortifications.length + 1}`,
                position: wp,
                radiusMeters: 85,
                maxHp: 650,
                initialFaction: 'blue',
                captureTimeSec: 12,
                coverBonus: 0.35,
                resistances: {
                  dt_kinetic: 0.35,
                  dt_explosive: 0.4,
                  dt_small_arms: 0.8,
                },
              };
              mutateMap((m) => m.fortifications.push(fort));
              setSelectedEntity({ kind: 'fortification', id: fort.id });
              setTool('select');
              return;
            }

            if (tool === 'strongpoint') {
              const sp: StrongpointElement = {
                id: `sp_${Date.now().toString(36)}`,
                name: `战略据点 #${currentMap.strongpoints.length + 1}`,
                position: wp,
                radiusMeters: 105,
                maxHp: 1300,
                resistances: {
                  dt_kinetic: 0.35,
                  dt_explosive: 0.3,
                  dt_small_arms: 0.85,
                },
              };
              mutateMap((m) => m.strongpoints.push(sp));
              setSelectedEntity({ kind: 'strongpoint', id: sp.id });
              setTool('select');
              return;
            }

            // select 模式：拾取点击的地图元素
            for (const sp of currentMap.strongpoints) {
              if (distance(wp, sp.position) <= sp.radiusMeters) {
                setSelectedEntity({ kind: 'strongpoint', id: sp.id });
                return;
              }
            }
            for (const f of currentMap.fortifications) {
              if (distance(wp, f.position) <= f.radiusMeters) {
                setSelectedEntity({ kind: 'fortification', id: f.id });
                return;
              }
            }
            for (const r of currentMap.roads) {
              if (pointToPolylineDistance(wp, r.points) <= r.widthMeters * 0.6) {
                setSelectedEntity({ kind: 'road', id: r.id });
                return;
              }
            }
            for (const rv of currentMap.rivers) {
              if (pointToPolylineDistance(wp, rv.points) <= rv.widthMeters * 0.6) {
                setSelectedEntity({ kind: 'river', id: rv.id });
                return;
              }
            }
            for (const tr of currentMap.terrains) {
              if (pointInPolygon(wp, tr.points)) {
                setSelectedEntity({ kind: 'terrain', id: tr.id });
                return;
              }
            }
            setSelectedEntity(null);
          }}
          onDoubleClick={() => {
            if (
              tool === 'road' ||
              tool === 'river' ||
              tool === 'forest' ||
              tool === 'swamp'
            ) {
              finishActiveDraft();
            } else if (tool === 'path_test') {
              setPathTestStart(null);
              setPathTestPreview([]);
            }
          }}
          onMouseMove={(e) => {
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
            if (
              zoneDragRef.current &&
              (tool === 'red_zone' || tool === 'blue_zone')
            ) {
              const wp = screenToWorld(e.clientX, e.clientY);
              const s = zoneDragRef.current.startWorld;
              const rect = {
                x: Math.min(s.x, wp.x),
                y: Math.min(s.y, wp.y),
                width: Math.max(120, Math.abs(wp.x - s.x)),
                height: Math.max(120, Math.abs(wp.y - s.y)),
              };
              mutateMap((m) => {
                if (tool === 'red_zone') m.redDeployZone = rect;
                else m.blueDeployZone = rect;
              });
            }
          }}
          onMouseUp={() => {
            panRef.current.active = false;
            zoneDragRef.current = null;
          }}
        >
          <canvas
            ref={canvasRef}
            style={{ width: '100%', height: '100%', display: 'block' }}
          />
          <div className="hud-overlay-top">
            <div className="hud-pill" style={{ fontSize: 12 }}>
              <span>滚轮缩放 · 右键拖拽平移</span>
              {tool === 'path_test' && (
                <span style={{ color: 'var(--green-ok)', fontWeight: 600 }}>
                  点击起点再点击目标点预览最短时间自动吸附公路路径（双击重置）
                </span>
              )}
              {(tool === 'road' ||
                tool === 'river' ||
                tool === 'forest' ||
                tool === 'swamp') && (
                <span style={{ color: 'var(--primary)', fontWeight: 600 }}>
                  左键依次点击节点，双击或点击顶部“完成当前绘制”闭合提交
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 右侧：地图全局数值与选中元素属性 */}
        <div className="right-sidebar-panel">
          <div className="panel-header">
            <span>地图数值属性与元素编辑</span>
          </div>
          <div className="panel-body">
            {selectedEntity && (
              <div
                className="card-section"
                style={{ borderColor: 'var(--primary)', padding: 12 }}
              >
                <div className="card-title" style={{ fontSize: 13 }}>
                  <span>当前选中地图元素</span>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => {
                      mutateMap((m) => {
                        if (selectedEntity.kind === 'road') {
                          m.roads = m.roads.filter(
                            (x) => x.id !== selectedEntity.id
                          );
                        } else if (selectedEntity.kind === 'river') {
                          m.rivers = m.rivers.filter(
                            (x) => x.id !== selectedEntity.id
                          );
                        } else if (selectedEntity.kind === 'terrain') {
                          m.terrains = m.terrains.filter(
                            (x) => x.id !== selectedEntity.id
                          );
                        } else if (selectedEntity.kind === 'fortification') {
                          m.fortifications = m.fortifications.filter(
                            (x) => x.id !== selectedEntity.id
                          );
                        } else if (selectedEntity.kind === 'strongpoint') {
                          m.strongpoints = m.strongpoints.filter(
                            (x) => x.id !== selectedEntity.id
                          );
                        }
                      });
                      setSelectedEntity(null);
                    }}
                  >
                    删除该元素
                  </button>
                </div>

                {selectedEntity.kind === 'road' &&
                  (() => {
                    const r = currentMap.roads.find(
                      (x) => x.id === selectedEntity.id
                    );
                    if (!r) return null;
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div className="form-field">
                          <label>公路名称</label>
                          <input
                            className="input"
                            value={r.name}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.roads.find((x) => x.id === r.id);
                                if (t) t.name = e.target.value;
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>公路宽度 (m)</label>
                          <input
                            type="number"
                            min={10}
                            className="input"
                            value={r.widthMeters}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.roads.find((x) => x.id === r.id);
                                if (t)
                                  t.widthMeters = Math.max(
                                    10,
                                    Number(e.target.value)
                                  );
                              })
                            }
                          />
                        </div>
                      </div>
                    );
                  })()}

                {selectedEntity.kind === 'river' &&
                  (() => {
                    const rv = currentMap.rivers.find(
                      (x) => x.id === selectedEntity.id
                    );
                    if (!rv) return null;
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div className="form-field">
                          <label>河流名称</label>
                          <input
                            className="input"
                            value={rv.name}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.rivers.find((x) => x.id === rv.id);
                                if (t) t.name = e.target.value;
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>河流宽度 (m)</label>
                          <input
                            type="number"
                            min={15}
                            className="input"
                            value={rv.widthMeters}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.rivers.find((x) => x.id === rv.id);
                                if (t)
                                  t.widthMeters = Math.max(
                                    15,
                                    Number(e.target.value)
                                  );
                              })
                            }
                          />
                        </div>
                      </div>
                    );
                  })()}

                {selectedEntity.kind === 'fortification' &&
                  (() => {
                    const f = currentMap.fortifications.find(
                      (x) => x.id === selectedEntity.id
                    );
                    if (!f) return null;
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div className="form-field">
                          <label>永久工事名称</label>
                          <input
                            className="input"
                            value={f.name}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.fortifications.find(
                                  (x) => x.id === f.id
                                );
                                if (t) t.name = e.target.value;
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>生命值</label>
                          <input
                            type="number"
                            min={50}
                            className="input"
                            value={f.maxHp}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.fortifications.find(
                                  (x) => x.id === f.id
                                );
                                if (t) t.maxHp = Math.max(50, Number(e.target.value));
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>初始控制方</label>
                          <select
                            className="select"
                            value={f.initialFaction}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.fortifications.find(
                                  (x) => x.id === f.id
                                );
                                if (t)
                                  t.initialFaction = e.target.value as
                                    | Faction
                                    | 'neutral';
                              })
                            }
                          >
                            <option value="blue">蓝方（守方）</option>
                            <option value="red">红方（攻方）</option>
                            <option value="neutral">中立</option>
                          </select>
                        </div>
                        <div className="form-field">
                          <label>占领耗时 (s)</label>
                          <input
                            type="number"
                            min={1}
                            className="input"
                            value={f.captureTimeSec}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.fortifications.find(
                                  (x) => x.id === f.id
                                );
                                if (t)
                                  t.captureTimeSec = Math.max(
                                    1,
                                    Number(e.target.value)
                                  );
                              })
                            }
                          />
                        </div>
                      </div>
                    );
                  })()}

                {selectedEntity.kind === 'strongpoint' &&
                  (() => {
                    const sp = currentMap.strongpoints.find(
                      (x) => x.id === selectedEntity.id
                    );
                    if (!sp) return null;
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div className="form-field">
                          <label>守方战略据点名称</label>
                          <input
                            className="input"
                            value={sp.name}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.strongpoints.find(
                                  (x) => x.id === sp.id
                                );
                                if (t) t.name = e.target.value;
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>生命值</label>
                          <input
                            type="number"
                            min={100}
                            className="input"
                            value={sp.maxHp}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.strongpoints.find(
                                  (x) => x.id === sp.id
                                );
                                if (t)
                                  t.maxHp = Math.max(100, Number(e.target.value));
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>据点半径 (m)</label>
                          <input
                            type="number"
                            min={30}
                            className="input"
                            value={sp.radiusMeters}
                            onChange={(e) =>
                              mutateMap((m) => {
                                const t = m.strongpoints.find(
                                  (x) => x.id === sp.id
                                );
                                if (t)
                                  t.radiusMeters = Math.max(
                                    30,
                                    Number(e.target.value)
                                  );
                              })
                            }
                          />
                        </div>
                      </div>
                    );
                  })()}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="form-field">
                <label>地图名称</label>
                <input
                  className="input"
                  value={currentMap.name}
                  onChange={(e) => mutateMap((m) => (m.name = e.target.value))}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="form-field">
                  <label>宽度 (m)</label>
                  <input
                    type="number"
                    min={800}
                    className="input"
                    value={currentMap.widthMeters}
                    onChange={(e) =>
                      mutateMap(
                        (m) => (m.widthMeters = Math.max(800, Number(e.target.value)))
                      )
                    }
                  />
                </div>
                <div className="form-field">
                  <label>高度 (m)</label>
                  <input
                    type="number"
                    min={800}
                    className="input"
                    value={currentMap.heightMeters}
                    onChange={(e) =>
                      mutateMap(
                        (m) => (m.heightMeters = Math.max(800, Number(e.target.value)))
                      )
                    }
                  />
                </div>
              </div>

              <div className="form-field">
                <label>对局规定时间 (s)</label>
                <input
                  type="number"
                  min={60}
                  className="input"
                  value={currentMap.timeLimitSec}
                  onChange={(e) =>
                    mutateMap(
                      (m) => (m.timeLimitSec = Math.max(60, Number(e.target.value)))
                    )
                  }
                />
              </div>

              <div className="section-subhead">
                移动速度系数（决定最小时间寻路权重）
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="form-field">
                  <label>地图基础移动速度倍率</label>
                  <input
                    type="number"
                    step={0.1}
                    min={0.1}
                    className="input"
                    value={currentMap.baseSpeedMultiplier}
                    onChange={(e) =>
                      mutateMap(
                        (m) =>
                          (m.baseSpeedMultiplier = Math.max(
                            0.1,
                            Number(e.target.value)
                          ))
                      )
                    }
                  />
                </div>
                <div className="form-field">
                  <label>平地速度倍率</label>
                  <input
                    type="number"
                    step={0.1}
                    min={0.1}
                    className="input"
                    value={currentMap.terrainSpeedMultipliers.plain}
                    onChange={(e) =>
                      mutateMap(
                        (m) =>
                          (m.terrainSpeedMultipliers.plain = Math.max(
                            0.1,
                            Number(e.target.value)
                          ))
                      )
                    }
                  />
                </div>
                <div className="form-field">
                  <label>公路速度倍率</label>
                  <input
                    type="number"
                    step={0.1}
                    min={0.1}
                    className="input"
                    value={currentMap.terrainSpeedMultipliers.road}
                    onChange={(e) =>
                      mutateMap(
                        (m) =>
                          (m.terrainSpeedMultipliers.road = Math.max(
                            0.1,
                            Number(e.target.value)
                          ))
                      )
                    }
                  />
                </div>
                <div className="form-field">
                  <label>森林速度倍率</label>
                  <input
                    type="number"
                    step={0.05}
                    min={0.1}
                    className="input"
                    value={currentMap.terrainSpeedMultipliers.forest}
                    onChange={(e) =>
                      mutateMap(
                        (m) =>
                          (m.terrainSpeedMultipliers.forest = Math.max(
                            0.1,
                            Number(e.target.value)
                          ))
                      )
                    }
                  />
                </div>
                <div className="form-field">
                  <label>沼泽速度倍率</label>
                  <input
                    type="number"
                    step={0.05}
                    min={0.05}
                    className="input"
                    value={currentMap.terrainSpeedMultipliers.swamp}
                    onChange={(e) =>
                      mutateMap(
                        (m) =>
                          (m.terrainSpeedMultipliers.swamp = Math.max(
                            0.05,
                            Number(e.target.value)
                          ))
                      )
                    }
                  />
                </div>
              </div>

              <div className="section-subhead">
                通信重连与全频段电子压制参数
              </div>

              <div className="form-field">
                <label>通信重连时间 (s)（手动联系失联单位耗时）</label>
                <input
                  type="number"
                  step={0.5}
                  min={0.5}
                  className="input"
                  value={currentMap.reconnectDurationSec}
                  onChange={(e) =>
                    mutateMap(
                      (m) =>
                        (m.reconnectDurationSec = Math.max(
                          0.5,
                          Number(e.target.value)
                        ))
                    )
                  }
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="form-field">
                  <label>重连等待间隔 (s)</label>
                  <input
                    type="number"
                    step={0.5}
                    min={0.5}
                    className="input"
                    value={currentMap.reconnectIntervalSec}
                    onChange={(e) =>
                      mutateMap(
                        (m) =>
                          (m.reconnectIntervalSec = Math.max(
                            0.5,
                            Number(e.target.value)
                          ))
                      )
                    }
                  />
                </div>
                <div className="form-field">
                  <label>重连次数上限</label>
                  <input
                    type="number"
                    min={1}
                    className="input"
                    value={currentMap.maxReconnectAttempts}
                    onChange={(e) =>
                      mutateMap(
                        (m) =>
                          (m.maxReconnectAttempts = Math.max(
                            1,
                            Math.round(Number(e.target.value))
                          ))
                      )
                    }
                  />
                </div>
              </div>

              <div className="form-field">
                <label>全频段电子压制带宽损失 (Mbps)</label>
                <input
                  type="number"
                  step={1}
                  min={0}
                  className="input"
                  value={currentMap.fullBandSuppressionBandwidthLossMbps}
                  onChange={(e) =>
                    mutateMap(
                      (m) =>
                        (m.fullBandSuppressionBandwidthLossMbps = Math.max(
                          0,
                          Number(e.target.value)
                        ))
                    )
                  }
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
