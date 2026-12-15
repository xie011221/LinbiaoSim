import React, { useEffect, useRef, useState } from 'react';
import { clamp } from '@shared/geometry';
import { validateFactionLoadout } from '@shared/simulation';
import {
  Faction,
  FactionLoadout,
  GameCommand,
  MapData,
  PlayerFilteredGameView,
  RoomDetailState,
  RoomSummary,
} from '@shared/types';
import {
  fetchMaps,
  getOrCreateClientId,
  getSavedPlayerName,
  getWebSocketUrl,
  savePlayerName,
} from '../api';
import {
  RenderQuality,
  TacticalCanvas,
  TacticalPointerMode,
} from '../canvas/TacticalCanvas';

export const LobbyAndGamePage: React.FC<{
  onToast: (msg: string) => void;
  onOpenReplay: (replayId: string) => void;
}> = ({ onToast, onOpenReplay }) => {
  const clientIdRef = useRef<string>(getOrCreateClientId());
  const wsRef = useRef<WebSocket | null>(null);

  const [connected, setConnected] = useState(false);
  const [playerName, setPlayerName] = useState(getSavedPlayerName());
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [maps, setMaps] = useState<MapData[]>([]);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomMapId, setNewRoomMapId] = useState('');
  const [newRoomDual, setNewRoomDual] = useState(false);

  const [room, setRoom] = useState<RoomDetailState | null>(null);
  const [editingDeployFaction, setEditingDeployFaction] =
    useState<Faction>('red');
  const [selectedPlacementId, setSelectedPlacementId] = useState<string | null>(
    null
  );

  // 对局运行态
  const [gameView, setGameView] = useState<PlayerFilteredGameView | null>(null);
  const [selectedUnitIds, setSelectedUnitIds] = useState<string[]>([]);
  const [pointerMode, setPointerMode] = useState<TacticalPointerMode>('normal');
  const [quality, setQuality] = useState<RenderQuality>('high');
  const [ewDraftAngle, setEwDraftAngle] = useState<number>(60);
  const [ewDraftRadius, setEwDraftRadius] = useState<number>(900);

  const deployPreviewRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    fetchMaps()
      .then((list) => {
        setMaps(list);
        if (list[0]) setNewRoomMapId(list[0].id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const ws = new WebSocket(getWebSocketUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        ws.send(
          JSON.stringify({
            type: 'hello',
            clientId: clientIdRef.current,
            playerName,
          })
        );
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'rooms_list') {
            setRooms(msg.rooms || []);
          } else if (msg.type === 'room_state') {
            const nextRoom = msg.room as RoomDetailState | null;
            setRoom(nextRoom);
            if (!nextRoom || nextRoom.phase === 'lobby') {
              setGameView(null);
              setSelectedUnitIds([]);
              setPointerMode('normal');
            }
            if (nextRoom) {
              const mySlot = nextRoom.players.find(
                (p) => p.clientId === clientIdRef.current
              );
              if (mySlot && !nextRoom.sandboxDualControl) {
                setEditingDeployFaction(mySlot.faction);
              }
            }
          } else if (msg.type === 'game_view') {
            setGameView(msg.view as PlayerFilteredGameView);
          } else if (msg.type === 'match_finished') {
            onToast(
              `对局结束：${msg.winReason || ''}（已自动录制保存回放）`
            );
          } else if (msg.type === 'error_toast') {
            onToast(msg.message);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  const sendWs = (payload: unknown) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    } else {
      onToast('尚未连接到服务器，正在重连...');
    }
  };

  const sendGameCommand = (command: GameCommand) => {
    sendWs({ type: 'game_command', command });
  };

  // 部署阶段小地图渲染
  useEffect(() => {
    const canvas = deployPreviewRef.current;
    if (!canvas || !room || room.phase !== 'lobby') return;
    const map = room.lockedMap;
    const w = 540;
    const h = Math.round((w * map.heightMeters) / map.widthMeters);
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scale = w / map.widthMeters;
    ctx.save();
    ctx.scale(scale, scale);

    ctx.fillStyle = '#faf9f5';
    ctx.fillRect(0, 0, map.widthMeters, map.heightMeters);

    for (const tr of map.terrains) {
      if (tr.points.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(tr.points[0].x, tr.points[0].y);
      tr.points.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.closePath();
      ctx.fillStyle =
        tr.type === 'forest'
          ? 'rgba(86, 140, 98, 0.25)'
          : 'rgba(166, 138, 100, 0.25)';
      ctx.fill();
    }

    for (const rv of map.rivers) {
      if (rv.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(rv.points[0].x, rv.points[0].y);
      rv.points.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.strokeStyle = '#93bbe6';
      ctx.lineWidth = rv.widthMeters;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    for (const rd of map.roads) {
      if (rd.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(rd.points[0].x, rd.points[0].y);
      rd.points.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = rd.widthMeters;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // 部署区
    ctx.fillStyle = 'rgba(185, 28, 28, 0.08)';
    ctx.fillRect(
      map.redDeployZone.x,
      map.redDeployZone.y,
      map.redDeployZone.width,
      map.redDeployZone.height
    );
    ctx.strokeStyle = '#b91c1c';
    ctx.lineWidth = 1.8 / scale;
    ctx.strokeRect(
      map.redDeployZone.x,
      map.redDeployZone.y,
      map.redDeployZone.width,
      map.redDeployZone.height
    );

    ctx.fillStyle = 'rgba(29, 78, 216, 0.08)';
    ctx.fillRect(
      map.blueDeployZone.x,
      map.blueDeployZone.y,
      map.blueDeployZone.width,
      map.blueDeployZone.height
    );
    ctx.strokeStyle = '#1d4ed8';
    ctx.strokeRect(
      map.blueDeployZone.x,
      map.blueDeployZone.y,
      map.blueDeployZone.width,
      map.blueDeployZone.height
    );

    // 战略据点
    for (const sp of map.strongpoints) {
      ctx.beginPath();
      ctx.arc(sp.position.x, sp.position.y, sp.radiusMeters, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(29, 78, 216, 0.16)';
      ctx.fill();
      ctx.strokeStyle = '#1e3a8a';
      ctx.stroke();
    }

    // 绘制当前正在部署一方的己方单位位置（不泄露敌方真实布阵，除非开启了单人双控）
    const visibleDeployFactions: Faction[] = room.sandboxDualControl
      ? ['red', 'blue']
      : [editingDeployFaction];

    for (const fac of visibleDeployFactions) {
      for (const pl of room.loadouts[fac].placements) {
        const isSel = pl.placementId === selectedPlacementId;
        ctx.beginPath();
        ctx.arc(
          pl.position.x,
          pl.position.y,
          isSel ? 46 : 34,
          0,
          Math.PI * 2
        );
        ctx.fillStyle = fac === 'red' ? '#b91c1c' : '#1d4ed8';
        ctx.fill();
        ctx.strokeStyle = isSel ? '#111827' : '#ffffff';
        ctx.lineWidth = (isSel ? 3 : 1.8) / scale;
        ctx.stroke();
      }
    }

    ctx.restore();
  }, [room, editingDeployFaction, selectedPlacementId]);

  // ==================== 1. 未进入房间：1v1 房间大厅 ====================
  if (!room) {
    return (
      <div className="editor-main">
        <div className="editor-toolbar">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <span className={`tag ${connected ? 'tag-green' : 'tag-amber'}`}>
              {connected ? '服务器在线' : '连接中...'}
            </span>
            <span>指挥员代号：</span>
            <input
              className="input"
              style={{ width: 170 }}
              value={playerName}
              onChange={(e) => {
                setPlayerName(e.target.value);
                savePlayerName(e.target.value);
              }}
              onBlur={() =>
                sendWs({
                  type: 'hello',
                  clientId: clientIdRef.current,
                  playerName,
                })
              }
            />
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            提示：可打开两个浏览器窗口进行真实 1v1 迷雾对战，也可建房后添加 AI 对手或开启单人双控推演
          </div>
        </div>

        <div className="editor-scroll" style={{ maxWidth: 1080, margin: '0 auto', width: '100%' }}>
          <div className="card-section">
            <div className="card-title">
              <span>创建 1v1 标准对局房间（使用当前已保存的属性与地图版本）</span>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div className="form-field" style={{ flex: 1, minWidth: 180 }}>
                <label>房间名称</label>
                <input
                  className="input"
                  placeholder={`${playerName}的作战室`}
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                />
              </div>
              <div className="form-field" style={{ width: 220 }}>
                <label>作战地图</label>
                <select
                  className="select"
                  value={newRoomMapId}
                  onChange={(e) => setNewRoomMapId(e.target.value)}
                >
                  {maps.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.timeLimitSec}s)
                    </option>
                  ))}
                </select>
              </div>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  paddingBottom: 6,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={newRoomDual}
                  onChange={(e) => setNewRoomDual(e.target.checked)}
                />
                <span>开启单人红蓝双控沙盘模式</span>
              </label>
              <button
                className="btn btn-primary"
                onClick={() =>
                  sendWs({
                    type: 'create_room',
                    roomName: newRoomName,
                    mapId: newRoomMapId,
                    sandboxDualControl: newRoomDual,
                  })
                }
              >
                + 创建作战房间
              </button>
            </div>
          </div>

          <div className="card-section">
            <div className="card-title">
              <span>当前活跃作战房间 ({rooms.length})</span>
            </div>
            {rooms.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', padding: '16px 0' }}>
                当前暂无房间，请在上方创建一个 1v1 对局房间。
              </div>
            ) : (
              rooms.map((r) => (
                <div key={r.roomId} className="list-item" style={{ cursor: 'default' }}>
                  <div>
                    <div className="font-serif" style={{ fontWeight: 700, fontSize: 15 }}>
                      {r.name}{' '}
                      <span className="tag tag-blue">{r.mapName}</span>{' '}
                      {r.sandboxDualControl && (
                        <span className="tag tag-amber">单人双控</span>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                      玩家 ({r.players.length}/2)：
                      {r.players
                        .map(
                          (p) =>
                            `${p.name} [${
                              p.faction === 'red' ? '红方·攻' : '蓝方·守'
                            }]`
                        )
                        .join('  vs  ')}
                    </div>
                  </div>
                  <button
                    className="btn btn-primary"
                    disabled={r.phase !== 'lobby' || r.players.length >= 2}
                    onClick={() =>
                      sendWs({ type: 'join_room', roomId: r.roomId })
                    }
                  >
                    {r.phase === 'lobby'
                      ? r.players.length >= 2
                        ? '已满员'
                        : '加入房间'
                      : '对局进行中'}
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  const mySlot = room.players.find((p) => p.clientId === clientIdRef.current);
  const isHost = Boolean(mySlot?.isHost);

  // ==================== 2. 房间开局前：阵营分配与参谋部配兵部署 ====================
  if (room.phase === 'lobby') {
    const activeFac: Faction = room.sandboxDualControl
      ? editingDeployFaction
      : mySlot?.faction ?? 'red';
    const loadout = room.loadouts[activeFac];
    const hq =
      room.lockedAttributes.headquarters.find((h) => h.id === loadout.hqId) ??
      room.lockedAttributes.headquarters[0];
    const validation = validateFactionLoadout(
      loadout.hqId,
      loadout.placements.map((p) => p.templateId),
      room.lockedAttributes
    );

    const updateMyLoadout = (mutator: (draft: FactionLoadout) => void) => {
      const draft = JSON.parse(JSON.stringify(loadout)) as FactionLoadout;
      mutator(draft);
      sendWs({
        type: 'update_loadout',
        faction: activeFac,
        loadout: draft,
      });
    };

    return (
      <div className="editor-main">
        <div className="editor-toolbar">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong className="font-serif" style={{ fontSize: 15 }}>
              作战室：{room.name}
            </strong>
            <span className="tag tag-muted">
              锁定属性版本 v{room.lockedAttributes.version}
            </span>
            {isHost ? (
              <select
                className="select"
                style={{ width: 200 }}
                value={room.lockedMap.id}
                onChange={(e) =>
                  sendWs({ type: 'change_room_map', mapId: e.target.value })
                }
              >
                {maps.map((m) => (
                  <option key={m.id} value={m.id}>
                    地图：{m.name} ({m.timeLimitSec}s)
                  </option>
                ))}
              </select>
            ) : (
              <span className="tag tag-blue">地图：{room.lockedMap.name}</span>
            )}
            {isHost && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={room.sandboxDualControl}
                  onChange={(e) =>
                    sendWs({
                      type: 'toggle_dual_control',
                      enabled: e.target.checked,
                    })
                  }
                />
                <span>单人双控模式</span>
              </label>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn"
              onClick={() => sendWs({ type: 'leave_room' })}
            >
              退出房间
            </button>
            {isHost && (
              <button
                className="btn btn-success"
                onClick={() => sendWs({ type: 'start_match' })}
              >
                立即开始对局
              </button>
            )}
          </div>
        </div>

        <div className="editor-scroll">
          {/* 阵营席位与房主自由调配 */}
          <div className="card-section">
            <div className="card-title">
              <span>
                1v1 阵营分配（红方为攻方：限时摧毁战略据点；蓝方为守方：限时保卫战略据点）
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                {isHost && room.players.length < 2 && (
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => sendWs({ type: 'add_ai' })}
                  >
                    + 添加战术AI对手
                  </button>
                )}
                {isHost && room.players.some((p) => p.isAi) && (
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => sendWs({ type: 'remove_ai' })}
                  >
                    移除AI对手
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              {(['red', 'blue'] as Faction[]).map((fac) => {
                const occupant = room.players.find((p) => p.faction === fac);
                return (
                  <div
                    key={fac}
                    style={{
                      padding: 14,
                      borderRadius: 4,
                      border: `1px solid ${
                        fac === 'red'
                          ? 'var(--red-border)'
                          : 'var(--blue-border)'
                      }`,
                      borderLeft: `4px solid ${
                        fac === 'red'
                          ? 'var(--red-faction)'
                          : 'var(--blue-faction)'
                      }`,
                      background:
                        fac === 'red' ? 'var(--red-bg)' : 'var(--blue-bg)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <div>
                      <div
                        className="font-serif"
                        style={{
                          fontWeight: 700,
                          fontSize: 15,
                          color:
                            fac === 'red'
                              ? 'var(--red-faction)'
                              : 'var(--blue-faction)',
                        }}
                      >
                        {fac === 'red' ? '红方（进攻方）' : '蓝方（防守方）'}
                      </div>
                      <div style={{ marginTop: 4 }}>
                        指挥官：
                        <strong>
                          {occupant
                            ? `${occupant.name}${occupant.isHost ? ' (房主)' : ''}`
                            : '等待玩家加入...'}
                        </strong>
                      </div>
                    </div>

                    {isHost && occupant && (
                      <button
                        className="btn btn-sm"
                        onClick={() =>
                          sendWs({
                            type: 'assign_faction',
                            targetClientId: occupant.clientId,
                            faction: fac === 'red' ? 'blue' : 'red',
                          })
                        }
                      >
                        调换至{fac === 'red' ? '蓝方(守)' : '红方(攻)'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 参谋部选择与兵力编成部署 */}
          <div className="card-section">
            <div className="card-title">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span>
                  参谋部选择与作战单位编成（当前配置：
                  {activeFac === 'red' ? '红方·攻方' : '蓝方·守方'}）
                </span>
                {room.sandboxDualControl && (
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      className={`btn btn-sm ${
                        editingDeployFaction === 'red' ? 'btn-primary' : ''
                      }`}
                      onClick={() => setEditingDeployFaction('red')}
                    >
                      编辑红方配兵
                    </button>
                    <button
                      className={`btn btn-sm ${
                        editingDeployFaction === 'blue' ? 'btn-primary' : ''
                      }`}
                      onClick={() => setEditingDeployFaction('blue')}
                    >
                      编辑蓝方配兵
                    </button>
                  </div>
                )}
              </div>
              <button
                className="btn btn-sm"
                onClick={() =>
                  sendWs({ type: 'auto_fill_loadout', faction: activeFac })
                }
              >
                一键均衡预设配兵
              </button>
            </div>

            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 320 }}>
                <div className="form-field" style={{ marginBottom: 12 }}>
                  <label>选择参谋部（决定编制、培养、后勤、动态后勤与通信带宽上限）</label>
                  <select
                    className="select"
                    value={loadout.hqId}
                    onChange={(e) =>
                      updateMyLoadout((d) => {
                        d.hqId = e.target.value;
                      })
                    }
                  >
                    {room.lockedAttributes.headquarters.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name}（编制:{h.maxOrganization} / 培养:
                        {h.maxTrainingPoints} / 后勤:{h.maxLogisticsPoints} / 带宽:
                        {h.communicationBandwidthMbps}Mbps）
                      </option>
                    ))}
                  </select>
                </div>

                {hq && (
                  <div
                    className="font-mono"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, 1fr)',
                      gap: 10,
                      marginBottom: 14,
                      padding: 12,
                      borderRadius: 4,
                      border: '1px solid var(--border)',
                      background: 'var(--bg-subtle)',
                      fontSize: 12.5,
                    }}
                  >
                    <div>
                      编制：{validation.totals.organization} / {hq.maxOrganization}
                    </div>
                    <div>
                      培养：{validation.totals.training} / {hq.maxTrainingPoints}
                    </div>
                    <div>
                      后勤：{validation.totals.logistics} / {hq.maxLogisticsPoints}
                    </div>
                    <div>
                      常态动态后勤：{validation.totals.dynamicLogistics} /{' '}
                      {hq.dynamicLogisticsCapacity}
                    </div>
                    <div style={{ gridColumn: 'span 2' }}>
                      全部启用所需带宽：{validation.totals.bandwidth} /{' '}
                      {hq.communicationBandwidthMbps} Mbps（超出部分入场自动静默）
                    </div>
                  </div>
                )}

                {!validation.valid && (
                  <div className="dirty-banner" style={{ marginBottom: 10 }}>
                    {validation.errors.join('；')}
                  </div>
                )}

                <div style={{ fontWeight: 600, marginBottom: 6 }}>
                  点击下方兵种添加入编队：
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
                  {room.lockedAttributes.units.map((u) => (
                    <button
                      key={u.id}
                      className="btn btn-sm"
                      onClick={() => {
                        const zone =
                          activeFac === 'red'
                            ? room.lockedMap.redDeployZone
                            : room.lockedMap.blueDeployZone;
                        const pid = `pl_${activeFac}_${Date.now().toString(
                          36
                        )}_${Math.random().toString(36).slice(2, 5)}`;
                        updateMyLoadout((d) => {
                          d.placements.push({
                            placementId: pid,
                            templateId: u.id,
                            position: {
                              x: Math.round(
                                zone.x + zone.width * (0.25 + Math.random() * 0.5)
                              ),
                              y: Math.round(
                                zone.y + zone.height * (0.15 + Math.random() * 0.7)
                              ),
                            },
                          });
                        });
                        setSelectedPlacementId(pid);
                      }}
                    >
                      + {u.name} (编{u.organizationCost}/培{u.trainingCost}/勤
                      {u.logisticsCost})
                    </button>
                  ))}
                </div>

                <div style={{ fontWeight: 600, marginBottom: 6 }}>
                  已部署单位 ({loadout.placements.length})（选中后点击右侧地图调整初始坐标）：
                </div>
                <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                  {loadout.placements.map((pl, idx) => {
                    const tpl = room.lockedAttributes.units.find(
                      (u) => u.id === pl.templateId
                    );
                    return (
                      <div
                        key={pl.placementId}
                        className={`list-item ${
                          pl.placementId === selectedPlacementId ? 'selected' : ''
                        }`}
                        onClick={() => setSelectedPlacementId(pl.placementId)}
                      >
                        <span>
                          #{idx + 1} {tpl?.name ?? pl.templateId} ({pl.position.x}m,{' '}
                          {pl.position.y}m)
                        </span>
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateMyLoadout((d) => {
                              d.placements = d.placements.filter(
                                (x) => x.placementId !== pl.placementId
                              );
                            });
                          }}
                        >
                          移除
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 右侧部署位置预览画布 */}
              <div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
                  部署地图（点击己方色框区域将当前选中单位放置到对应位置）：
                </div>
                <canvas
                  ref={deployPreviewRef}
                  style={{
                    borderRadius: 4,
                    border: '1px solid var(--border-strong)',
                    cursor: selectedPlacementId ? 'crosshair' : 'pointer',
                    maxWidth: '100%',
                  }}
                  onClick={(e) => {
                    const canvas = deployPreviewRef.current;
                    if (!canvas) return;
                    const rect = canvas.getBoundingClientRect();
                    const wx = Math.round(
                      ((e.clientX - rect.left) / rect.width) *
                        room.lockedMap.widthMeters
                    );
                    const wy = Math.round(
                      ((e.clientY - rect.top) / rect.height) *
                        room.lockedMap.heightMeters
                    );
                    if (!selectedPlacementId) return;
                    const zone =
                      activeFac === 'red'
                        ? room.lockedMap.redDeployZone
                        : room.lockedMap.blueDeployZone;
                    updateMyLoadout((d) => {
                      const target = d.placements.find(
                        (p) => p.placementId === selectedPlacementId
                      );
                      if (target) {
                        target.position = {
                          x: clamp(wx, zone.x + 10, zone.x + zone.width - 10),
                          y: clamp(wy, zone.y + 10, zone.y + zone.height - 10),
                        };
                      }
                    });
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== 3. 实时对局战术指挥台 ====================
  if (!gameView) {
    return <div style={{ padding: 24 }}>正在同步战场态势...</div>;
  }

  const controllingFaction: Faction =
    gameView.perspective === 'blue' ? 'blue' : 'red';
  const summary = gameView.ownSummary;
  const singleSelectedUnit =
    selectedUnitIds.length === 1
      ? gameView.visibleOwnUnits.find((u) => u.id === selectedUnitIds[0]) ?? null
      : null;
  const singleSelectedTpl = singleSelectedUnit
    ? room.lockedAttributes.units.find(
        (t) => t.id === singleSelectedUnit.templateId
      ) ?? null
    : null;

  const hasSelectedAreaWeapon = selectedUnitIds.some((uid) => {
    const u = gameView.visibleOwnUnits.find((x) => x.id === uid);
    if (!u) return false;
    return u.weapons.some((ws) => {
      const wt = room.lockedAttributes.weapons.find((w) => w.id === ws.weaponId);
      return wt?.damageCategory === 'area';
    });
  });

  return (
    <div className="split-workspace">
      {/* 中央战场 Canvas */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <div className="editor-toolbar" style={{ padding: '6px 14px' }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span
              className={`tag ${
                controllingFaction === 'red' ? 'tag-red' : 'tag-blue'
              }`}
              style={{ fontSize: 13, padding: '3px 8px' }}
            >
              {controllingFaction === 'red'
                ? '红方指挥席（进攻方）'
                : '蓝方指挥席（防守方）'}
            </span>

            {room.sandboxDualControl && (
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  className={`btn btn-sm ${
                    controllingFaction === 'red' ? 'btn-primary' : ''
                  }`}
                  onClick={() => {
                    setSelectedUnitIds([]);
                    sendWs({ type: 'switch_view_faction', faction: 'red' });
                  }}
                >
                  切至红方视角
                </button>
                <button
                  className={`btn btn-sm ${
                    controllingFaction === 'blue' ? 'btn-primary' : ''
                  }`}
                  onClick={() => {
                    setSelectedUnitIds([]);
                    sendWs({ type: 'switch_view_faction', faction: 'blue' });
                  }}
                >
                  切至蓝方视角
                </button>
              </div>
            )}

            <span>
              剩余时间：
              <strong
                className="font-mono"
                style={{
                  color:
                    gameView.remainingSec < 60
                      ? 'var(--red-faction)'
                      : 'var(--text-main)',
                  fontSize: 15,
                }}
              >
                {Math.floor(gameView.remainingSec / 60)}:
                {String(Math.floor(gameView.remainingSec % 60)).padStart(2, '0')}
              </strong>
            </span>

            <span>
              无线电带宽：
              <strong
                className="font-mono"
                style={{
                  color:
                    summary.usedBandwidthMbps > summary.effectiveMaxBandwidthMbps
                      ? 'var(--red-faction)'
                      : 'var(--primary)',
                }}
              >
                {summary.usedBandwidthMbps} / {summary.effectiveMaxBandwidthMbps}{' '}
                Mbps
              </strong>
              {summary.effectiveMaxBandwidthMbps < summary.maxBandwidthMbps && (
                <span style={{ color: 'var(--red-faction)', fontSize: 11.5 }}>
                  {' '}
                  (全频段压制 -{room.lockedMap.fullBandSuppressionBandwidthLossMbps})
                </span>
              )}
            </span>

            <span>
              动态后勤：
              <strong className="font-mono">
                {summary.currentDynamicLogisticsLoad.toFixed(0)} /{' '}
                {summary.dynamicLogisticsCapacity} (补给效率{' '}
                {Math.round(summary.logisticsEfficiency * 100)}%)
              </strong>
            </span>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              className={`btn btn-sm ${
                summary.fullBandSuppressionActive ? 'btn-danger' : ''
              }`}
              onClick={() =>
                sendGameCommand({
                  type: 'set_full_band_suppression',
                  faction: controllingFaction,
                  active: !summary.fullBandSuppressionActive,
                })
              }
            >
              {summary.fullBandSuppressionActive
                ? '已开启全频段电子压制（点击关闭）'
                : `启动全频段压制(双方-${room.lockedMap.fullBandSuppressionBandwidthLossMbps}Mbps)`}
            </button>

            <select
              className="select"
              style={{ width: 95 }}
              value={quality}
              onChange={(e) => setQuality(e.target.value as RenderQuality)}
            >
              <option value="high">高画质</option>
              <option value="standard">标准画质</option>
            </select>

            {room.phase === 'in_game' && (
              <button
                className="btn btn-sm btn-danger"
                onClick={() => {
                  if (window.confirm('确定主动结束当前战斗吗？')) {
                    sendWs({
                      type: 'surrender_or_end',
                      faction: controllingFaction,
                    });
                  }
                }}
              >
                结束战斗
              </button>
            )}
          </div>
        </div>

        <div style={{ flex: 1, position: 'relative', display: 'flex', minHeight: 0 }}>
          <TacticalCanvas
            attributes={room.lockedAttributes}
            map={room.lockedMap}
            view={gameView}
            selectedUnitIds={selectedUnitIds}
            onSelectUnitIds={(ids) => {
              setSelectedUnitIds(ids);
              setPointerMode('normal');
            }}
            pointerMode={pointerMode}
            quality={quality}
            onRightClickOrder={(worldPos, targetId) => {
              if (selectedUnitIds.length === 0) return;
              if (targetId) {
                sendGameCommand({
                  type: 'issue_attack_unit',
                  faction: controllingFaction,
                  unitIds: selectedUnitIds,
                  targetUnitId: targetId,
                });
              } else {
                sendGameCommand({
                  type: 'issue_move',
                  faction: controllingFaction,
                  unitIds: selectedUnitIds,
                  target: worldPos,
                });
              }
            }}
            onActionModeClick={(worldPos) => {
              if (pointerMode === 'attack_ground' && selectedUnitIds.length > 0) {
                sendGameCommand({
                  type: 'issue_attack_ground',
                  faction: controllingFaction,
                  unitIds: selectedUnitIds,
                  target: worldPos,
                });
                setPointerMode('normal');
              } else if (
                pointerMode === 'aim_ew' &&
                singleSelectedUnit &&
                singleSelectedTpl?.ewSpec?.enabled
              ) {
                const dir = Math.atan2(
                  worldPos.y - singleSelectedUnit.position.y,
                  worldPos.x - singleSelectedUnit.position.x
                );
                sendGameCommand({
                  type: 'configure_ew',
                  faction: controllingFaction,
                  unitId: singleSelectedUnit.id,
                  enabled: true,
                  directionRad: dir,
                  angleDeg: ewDraftAngle,
                  radiusMeters: ewDraftRadius,
                });
                setPointerMode('normal');
              }
            }}
          />

          {/* 胜负结算公报弹层 */}
          {gameView.status === 'finished' && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                background: 'rgba(244, 245, 247, 0.84)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 30,
              }}
            >
              <div
                className="card-section"
                style={{
                  width: 450,
                  textAlign: 'center',
                  borderColor: 'var(--border-strong)',
                  borderTop: '4px solid var(--primary)',
                  padding: '26px 24px',
                  boxShadow: '0 10px 30px rgba(15, 23, 42, 0.14)',
                }}
              >
                <h2
                  className="font-serif"
                  style={{
                    margin: '0 0 10px 0',
                    fontSize: 22,
                    color:
                      gameView.winner === 'red'
                        ? 'var(--red-faction)'
                        : 'var(--blue-faction)',
                  }}
                >
                  {gameView.winner === 'red'
                    ? '红方（攻方）胜利'
                    : '蓝方（守方）胜利'}
                </h2>
                <p style={{ color: 'var(--text-main)', marginBottom: 18 }}>
                  {gameView.winReason}
                </p>
                <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                  {room.lastReplayId && (
                    <>
                      <button
                        className="btn btn-primary"
                        onClick={() => onOpenReplay(room.lastReplayId!)}
                      >
                        打开本局三视角回放
                      </button>
                      <a
                        className="btn"
                        style={{ textDecoration: 'none' }}
                        href={`/api/replays/${encodeURIComponent(
                          room.lastReplayId
                        )}/download`}
                        download
                      >
                        下载单文件录像 (.replay.json)
                      </a>
                    </>
                  )}
                  {isHost && (
                    <button
                      className="btn btn-success"
                      onClick={() => sendWs({ type: 'return_to_lobby' })}
                    >
                      返回房间准备下一局
                    </button>
                  )}
                  <button
                    className="btn"
                    onClick={() => sendWs({ type: 'leave_room' })}
                  >
                    返回大厅
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 右侧：战术指令面板与参谋部无线电通联名册 */}
      <div className="right-sidebar-panel">
        <div className="panel-header">
          <span>当前选中战术指令 ({selectedUnitIds.length})</span>
        </div>
        <div
          style={{
            padding: 13,
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-subtle)',
          }}
        >
          {selectedUnitIds.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
              左键点击或框选处于【启用】状态的己方单位下达指令；右键点击地图自动按最小时间吸附公路机动。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    sendGameCommand({
                      type: 'issue_hold',
                      faction: controllingFaction,
                      unitIds: selectedUnitIds,
                    })
                  }
                >
                  原地驻守停止
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    const anyNotConcealed = selectedUnitIds.some((id) => {
                      const u = gameView.visibleOwnUnits.find((x) => x.id === id);
                      return u && !u.concealmentRequested;
                    });
                    sendGameCommand({
                      type: 'set_concealment',
                      faction: controllingFaction,
                      unitIds: selectedUnitIds,
                      concealed: anyNotConcealed,
                    });
                  }}
                >
                  切换隐蔽姿态
                </button>
                {hasSelectedAreaWeapon && (
                  <button
                    className={`btn btn-sm ${
                      pointerMode === 'attack_ground' ? 'btn-primary' : ''
                    }`}
                    onClick={() =>
                      setPointerMode((m) =>
                        m === 'attack_ground' ? 'normal' : 'attack_ground'
                      )
                    }
                  >
                    {pointerMode === 'attack_ground'
                      ? '请点击目标坐标...'
                      : '远程火力轰击坐标'}
                  </button>
                )}
              </div>

              {/* 单个单位详情：武器装填与电子干扰操控 */}
              {singleSelectedUnit && singleSelectedTpl && (
                <div style={{ fontSize: 12, marginTop: 4 }}>
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>
                    {singleSelectedTpl.name} · HP {Math.ceil(singleSelectedUnit.hp)}/
                    {singleSelectedUnit.maxHp} · 姿态:{' '}
                    {singleSelectedUnit.posture === 'concealed'
                      ? '隐蔽'
                      : singleSelectedUnit.posture === 'combat'
                      ? '作战暴露'
                      : '解除隐蔽'}
                  </div>

                  {singleSelectedUnit.weapons.map((ws) => {
                    const wt = room.lockedAttributes.weapons.find(
                      (w) => w.id === ws.weaponId
                    );
                    if (!wt) return null;
                    return (
                      <div
                        key={ws.slotIndex}
                        style={{ color: 'var(--text-muted)', marginBottom: 2 }}
                      >
                        • {wt.name}: 弹药 {ws.ammoRemaining}/{wt.totalAmmo}{' '}
                        {ws.reloadRemainingSec > 0
                          ? `(装填中 ${ws.reloadRemainingSec.toFixed(1)}s)`
                          : ws.cycleCooldownSec > 0
                          ? `(循环冷却 ${ws.cycleCooldownSec.toFixed(1)}s)`
                          : '(就绪)'}
                      </div>
                    );
                  })}

                  {singleSelectedTpl.ewSpec?.enabled && singleSelectedUnit.ew && (
                    <div
                      style={{
                        marginTop: 8,
                        padding: 9,
                        borderRadius: 4,
                        border: '1px solid var(--border-strong)',
                        background: 'var(--bg-surface)',
                      }}
                    >
                      <div style={{ fontWeight: 600, color: 'var(--primary)' }}>
                        电子干扰系统 (
                        {singleSelectedUnit.ew.state === 'active'
                          ? '干扰生效中'
                          : singleSelectedUnit.ew.state === 'warming_up'
                          ? `预热中 ${singleSelectedUnit.ew.warmupRemainingSec.toFixed(
                              1
                            )}s`
                          : '待机'}
                        ) · 电容 {singleSelectedUnit.ew.energySecRemaining.toFixed(0)}s
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
                        <span>角度:</span>
                        <input
                          type="range"
                          min={singleSelectedTpl.ewSpec.minJammingAngleDeg}
                          max={singleSelectedTpl.ewSpec.maxJammingAngleDeg}
                          value={ewDraftAngle}
                          onChange={(e) => setEwDraftAngle(Number(e.target.value))}
                          style={{ flex: 1 }}
                        />
                        <span>{ewDraftAngle}°</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
                        <span>半径:</span>
                        <input
                          type="range"
                          min={100}
                          max={singleSelectedTpl.ewSpec.maxJammingRadiusMeters}
                          value={Math.min(
                            ewDraftRadius,
                            singleSelectedTpl.ewSpec.maxJammingRadiusMeters
                          )}
                          onChange={(e) => setEwDraftRadius(Number(e.target.value))}
                          style={{ flex: 1 }}
                        />
                        <span>
                          {Math.min(
                            ewDraftRadius,
                            singleSelectedTpl.ewSpec.maxJammingRadiusMeters
                          )}
                          m
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                        <button
                          className={`btn btn-sm ${
                            pointerMode === 'aim_ew' ? 'btn-primary' : ''
                          }`}
                          onClick={() => {
                            setEwDraftRadius(
                              Math.min(
                                ewDraftRadius,
                                singleSelectedTpl.ewSpec!.maxJammingRadiusMeters
                              )
                            );
                            setPointerMode((m) =>
                              m === 'aim_ew' ? 'normal' : 'aim_ew'
                            );
                          }}
                        >
                          {pointerMode === 'aim_ew'
                            ? '点击地图干扰方向...'
                            : '定向预热启动干扰'}
                        </button>
                        {singleSelectedUnit.ew.state !== 'off' && (
                          <button
                            className="btn btn-sm btn-danger"
                            onClick={() =>
                              sendGameCommand({
                                type: 'configure_ew',
                                faction: controllingFaction,
                                unitId: singleSelectedUnit.id,
                                enabled: false,
                                directionRad: singleSelectedUnit.ew!.directionRad,
                                angleDeg: singleSelectedUnit.ew!.angleDeg,
                                radiusMeters: singleSelectedUnit.ew!.radiusMeters,
                              })
                            }
                          >
                            关闭干扰
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 无线电通联控制面板（启用/静默/被压制重连/失联手动重连） */}
        <div className="panel-header">
          <span>参谋部无线电通联名册 ({gameView.ownRoster.length})</span>
        </div>
        <div className="panel-body">
          {gameView.ownRoster.map((item) => {
            const tpl = room.lockedAttributes.units.find(
              (u) => u.id === item.templateId
            );
            const isSelected = selectedUnitIds.includes(item.id);

            if (!item.alive && item.commsState === 'active') {
              return (
                <div
                  key={item.id}
                  className="list-item"
                  style={{ opacity: 0.45, cursor: 'default' }}
                >
                  <span>{tpl?.name ?? item.templateId}</span>
                  <span className="tag tag-red">已阵亡</span>
                </div>
              );
            }

            return (
              <div
                key={item.id}
                className={`list-item ${isSelected ? 'selected' : ''}`}
                style={{ flexDirection: 'column', alignItems: 'stretch' }}
                onClick={() => {
                  if (item.commsState === 'active' && item.telemetry) {
                    setSelectedUnitIds([item.id]);
                  }
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <strong>{tpl?.name ?? item.templateId}</strong>
                  {item.commsState === 'active' && (
                    <span className="tag tag-green">
                      启用 ({item.bandwidthCostMbps}Mbps)
                    </span>
                  )}
                  {item.commsState === 'silent' && (
                    <span className="tag tag-muted">无线电静默 (0Mbps)</span>
                  )}
                  {item.commsState === 'jammed_reconnecting' && (
                    <span className="tag tag-amber">
                      被压制重连 ({item.reconnectAttemptsUsed}/
                      {room.lockedMap.maxReconnectAttempts}) · 占{item.bandwidthCostMbps}Mbps
                    </span>
                  )}
                  {item.commsState === 'lost' && (
                    <span className="tag tag-red">失联 (已释放带宽)</span>
                  )}
                  {item.commsState === 'manual_reconnecting' && (
                    <span className="tag tag-blue">
                      尝试联系中 ({item.bandwidthCostMbps}Mbps)
                    </span>
                  )}
                </div>

                {/* 仅启用状态才显示位置与生命值遥测；静默/压制/失联严格隐藏所有单位信息！ */}
                {item.commsState === 'active' && item.telemetry ? (
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginTop: 6,
                      fontSize: 12,
                    }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>
                      HP {Math.ceil(item.telemetry.hp)}/{item.telemetry.maxHp} · (
                      {Math.round(item.telemetry.position.x)}m,{' '}
                      {Math.round(item.telemetry.position.y)}m)
                    </span>
                    <button
                      className="btn btn-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedUnitIds((prev) =>
                          prev.filter((id) => id !== item.id)
                        );
                        sendGameCommand({
                          type: 'set_radio_state',
                          faction: controllingFaction,
                          unitId: item.id,
                          mode: 'silent',
                        });
                      }}
                    >
                      设为静默
                    </button>
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginTop: 6,
                      fontSize: 11,
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span>遥测中断：位置/生命/视野未知</span>
                    {item.commsState === 'silent' && (
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          sendGameCommand({
                            type: 'set_radio_state',
                            faction: controllingFaction,
                            unitId: item.id,
                            mode: 'active',
                          });
                        }}
                      >
                        设为启用 (+{item.bandwidthCostMbps}M)
                      </button>
                    )}
                    {item.commsState === 'lost' && (
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          sendGameCommand({
                            type: 'set_radio_state',
                            faction: controllingFaction,
                            unitId: item.id,
                            mode: 'reconnect',
                          });
                        }}
                      >
                        手动重连 (+{item.bandwidthCostMbps}M)
                      </button>
                    )}
                    {item.commsState === 'jammed_reconnecting' && (
                      <button
                        className="btn btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          sendGameCommand({
                            type: 'set_radio_state',
                            faction: controllingFaction,
                            unitId: item.id,
                            mode: 'silent',
                          });
                        }}
                      >
                        放弃重连转静默
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
