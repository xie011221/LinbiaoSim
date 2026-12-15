import { WebSocket } from 'ws';
import {
  AttributeBundle,
  clamp,
  DEFAULT_TICK_RATE,
  deepClone,
  DeployedUnitPlacement,
  distance,
  Faction,
  FactionLoadout,
  FullGameStateSnapshot,
  GameCommand,
  GameSimulation,
  MapData,
  MatchDeploymentSetup,
  pointInRect,
  RecordedFrameCommands,
  ReplayFile,
  RoomDetailState,
  RoomPlayerSlot,
  RoomSummary,
  validateFactionLoadout,
} from '../../shared/src';
import { ServerStorage } from './storage';

interface ConnectedClient {
  ws: WebSocket;
  clientId: string;
  playerName: string;
  roomId: string | null;
  /** 仅当房间开启 sandboxDualControl 时允许单人切换当前观察/操控视角 */
  preferredDualFaction: Faction;
}

interface ActiveRoom {
  roomId: string;
  name: string;
  phase: 'lobby' | 'in_game' | 'finished';
  players: RoomPlayerSlot[];
  sandboxDualControl: boolean;
  lockedAttributes: AttributeBundle;
  lockedMap: MapData;
  loadouts: Record<Faction, FactionLoadout>;
  lastReplayId?: string;

  // 对局运行态
  sim: GameSimulation | null;
  initialSetup: MatchDeploymentSetup | null;
  pendingCommands: GameCommand[];
  recordedFrames: RecordedFrameCommands[];
  snapshots: FullGameStateSnapshot[];
  tickTimer: NodeJS.Timeout | null;
  matchStartedAtIso: string | null;
}

const SNAPSHOT_INTERVAL_TICKS = DEFAULT_TICK_RATE * 2; // 每 2 秒记录一次游戏快照

export function buildBalancedLoadout(
  faction: Faction,
  attributes: AttributeBundle,
  map: MapData
): FactionLoadout {
  const hq = attributes.headquarters[0];
  const zone = faction === 'red' ? map.redDeployZone : map.blueDeployZone;
  const placements: DeployedUnitPlacement[] = [];

  if (!hq || attributes.units.length === 0) {
    return { hqId: hq?.id ?? '', placements: [], ready: false };
  }

  // 按顺序挑选多样化兵种直到接近参谋部约束上限
  const preferredOrder = [
    'unit_mbt',
    'unit_mech_inf',
    'unit_recon_veh',
    'unit_spg_155',
    'unit_ew_jammer',
    'unit_counter_battery',
    'unit_mbt',
    'unit_mech_inf',
  ];

  let org = 0;
  let train = 0;
  let logi = 0;
  let seq = 1;

  const candidateUnits = [
    ...preferredOrder
      .map((id) => attributes.units.find((u) => u.id === id))
      .filter((u): u is NonNullable<typeof u> => Boolean(u)),
    ...attributes.units,
  ];

  for (const tpl of candidateUnits) {
    if (placements.length >= 7) break;
    if (
      org + tpl.organizationCost > hq.maxOrganization ||
      train + tpl.trainingCost > hq.maxTrainingPoints ||
      logi + tpl.logisticsCost > hq.maxLogisticsPoints
    ) {
      continue;
    }

    const row = placements.length;
    const isRearSupport =
      tpl.isLongRangeArtillery ||
      Boolean(tpl.counterBatterySpec?.enabled) ||
      Boolean(tpl.ewSpec?.enabled);

    const relX =
      faction === 'red'
        ? isRearSupport
          ? 0.25
          : 0.72
        : isRearSupport
        ? 0.75
        : 0.28;
    const relY = clamp(0.16 + row * 0.115, 0.1, 0.9);

    placements.push({
      placementId: `pl_${faction}_${seq++}`,
      templateId: tpl.id,
      position: {
        x: Math.round(zone.x + zone.width * relX),
        y: Math.round(zone.y + zone.height * relY),
      },
    });

    org += tpl.organizationCost;
    train += tpl.trainingCost;
    logi += tpl.logisticsCost;
  }

  return {
    hqId: hq.id,
    placements,
    ready: false,
  };
}

export class RoomManager {
  private readonly storage: ServerStorage;
  private readonly clients = new Map<WebSocket, ConnectedClient>();
  private readonly rooms = new Map<string, ActiveRoom>();

  constructor(storage: ServerStorage) {
    this.storage = storage;
  }

  public getRoomSummaries(): RoomSummary[] {
    return Array.from(this.rooms.values()).map((r) => this.toSummary(r));
  }

  private toSummary(room: ActiveRoom): RoomSummary {
    return {
      roomId: room.roomId,
      name: room.name,
      mapId: room.lockedMap.id,
      mapName: room.lockedMap.name,
      phase: room.phase,
      players: deepClone(room.players),
      sandboxDualControl: room.sandboxDualControl,
    };
  }

  private toDetail(room: ActiveRoom): RoomDetailState {
    return {
      ...this.toSummary(room),
      lockedAttributes: deepClone(room.lockedAttributes),
      lockedMap: deepClone(room.lockedMap),
      loadouts: deepClone(room.loadouts),
      lastReplayId: room.lastReplayId,
    };
  }

  public handleConnection(ws: WebSocket): void {
    const placeholderId = `c_${Math.random().toString(36).slice(2, 10)}`;
    this.clients.set(ws, {
      ws,
      clientId: placeholderId,
      playerName: '指挥员',
      roomId: null,
      preferredDualFaction: 'red',
    });

    this.sendJson(ws, {
      type: 'rooms_list',
      rooms: this.getRoomSummaries(),
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        this.handleMessage(ws, msg);
      } catch (err) {
        this.sendError(ws, `消息格式错误: ${(err as Error).message}`);
      }
    });

    ws.on('close', () => {
      const client = this.clients.get(ws);
      this.clients.delete(ws);
      if (client && client.roomId) {
        // 检查同一 clientId 是否还有重连中的连接
        const stillConnected = Array.from(this.clients.values()).some(
          (c) => c.clientId === client.clientId && c.roomId === client.roomId
        );
        if (!stillConnected) {
          this.removePlayerFromRoom(client.clientId, client.roomId);
        }
      }
    });
  }

  private sendJson(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private sendError(ws: WebSocket, message: string): void {
    this.sendJson(ws, { type: 'error_toast', message });
  }

  private broadcastRoomList(): void {
    const payload = {
      type: 'rooms_list',
      rooms: this.getRoomSummaries(),
    };
    for (const client of this.clients.values()) {
      this.sendJson(client.ws, payload);
    }
  }

  private broadcastRoomState(room: ActiveRoom): void {
    const detail = this.toDetail(room);
    for (const client of this.clients.values()) {
      if (client.roomId === room.roomId) {
        this.sendJson(client.ws, {
          type: 'room_state',
          room: detail,
        });
      }
    }
    this.broadcastRoomList();
  }

  private handleMessage(ws: WebSocket, msg: any): void {
    const client = this.clients.get(ws);
    if (!client) return;

    switch (msg.type) {
      case 'hello': {
        if (typeof msg.clientId === 'string' && msg.clientId.trim()) {
          client.clientId = msg.clientId.trim();
        }
        if (typeof msg.playerName === 'string' && msg.playerName.trim()) {
          client.playerName = msg.playerName.trim().slice(0, 24);
        }
        // 检查是否已在某个房间内（断线重连）
        for (const room of this.rooms.values()) {
          const slot = room.players.find((p) => p.clientId === client.clientId);
          if (slot) {
            slot.name = client.playerName;
            client.roomId = room.roomId;
            this.sendJson(ws, { type: 'room_state', room: this.toDetail(room) });
            if (room.sim && room.phase === 'in_game') {
              const fac = room.sandboxDualControl
                ? client.preferredDualFaction
                : slot.faction;
              this.sendJson(ws, {
                type: 'game_view',
                roomId: room.roomId,
                view: room.sim.getFilteredView(fac),
              });
            }
            break;
          }
        }
        this.sendJson(ws, { type: 'rooms_list', rooms: this.getRoomSummaries() });
        break;
      }

      case 'create_room': {
        if (client.roomId) {
          this.removePlayerFromRoom(client.clientId, client.roomId);
        }
        // 新建房间时读取当前已显式保存的属性与地图快照！
        const lockedAttributes = this.storage.getAttributes();
        const maps = this.storage.getMaps();
        const chosenMap =
          maps.find((m) => m.id === msg.mapId) ?? maps[0];
        if (!chosenMap) {
          this.sendError(ws, '服务端尚无可用地图');
          return;
        }

        const roomId = `room_${Date.now().toString(36)}_${Math.random()
          .toString(36)
          .slice(2, 6)}`;

        const room: ActiveRoom = {
          roomId,
          name:
            typeof msg.roomName === 'string' && msg.roomName.trim()
              ? msg.roomName.trim().slice(0, 32)
              : `${client.playerName}的作战室`,
          phase: 'lobby',
          players: [
            {
              clientId: client.clientId,
              name: client.playerName,
              faction: 'red',
              isHost: true,
              isAi: false,
            },
          ],
          sandboxDualControl: Boolean(msg.sandboxDualControl),
          lockedAttributes,
          lockedMap: deepClone(chosenMap),
          loadouts: {
            red: buildBalancedLoadout('red', lockedAttributes, chosenMap),
            blue: buildBalancedLoadout('blue', lockedAttributes, chosenMap),
          },
          sim: null,
          initialSetup: null,
          pendingCommands: [],
          recordedFrames: [],
          snapshots: [],
          tickTimer: null,
          matchStartedAtIso: null,
        };

        this.rooms.set(roomId, room);
        client.roomId = roomId;
        client.preferredDualFaction = 'red';
        this.broadcastRoomState(room);
        break;
      }

      case 'join_room': {
        const room = this.rooms.get(msg.roomId);
        if (!room) {
          this.sendError(ws, '房间不存在或已解散');
          return;
        }
        const existing = room.players.find((p) => p.clientId === client.clientId);
        if (!existing) {
          if (room.phase !== 'lobby') {
            this.sendError(ws, '对局已经开始，无法中途加入');
            return;
          }
          if (room.players.length >= 2) {
            this.sendError(ws, '标准 1v1 房间已满（2/2）');
            return;
          }
          const takenFaction = room.players[0]?.faction ?? 'red';
          const freeFaction: Faction = takenFaction === 'red' ? 'blue' : 'red';
          room.players.push({
            clientId: client.clientId,
            name: client.playerName,
            faction: freeFaction,
            isHost: room.players.length === 0,
            isAi: false,
          });
        }
        client.roomId = room.roomId;
        this.broadcastRoomState(room);
        break;
      }

      case 'leave_room': {
        if (client.roomId) {
          const oldRoomId = client.roomId;
          client.roomId = null;
          this.removePlayerFromRoom(client.clientId, oldRoomId);
          this.sendJson(ws, { type: 'room_state', room: null });
        }
        break;
      }

      case 'add_ai': {
        const room = this.getClientHostLobbyRoom(ws, client);
        if (!room) return;
        if (room.players.length >= 2) {
          this.sendError(ws, '房间已有 2 名玩家');
          return;
        }
        const hostFaction = room.players[0]?.faction ?? 'red';
        const aiFaction: Faction = hostFaction === 'red' ? 'blue' : 'red';
        room.players.push({
          clientId: `ai_${room.roomId}`,
          name: '战术参谋AI',
          faction: aiFaction,
          isHost: false,
          isAi: true,
        });
        room.loadouts[aiFaction].ready = true;
        this.broadcastRoomState(room);
        break;
      }

      case 'remove_ai': {
        const room = this.getClientHostLobbyRoom(ws, client);
        if (!room) return;
        room.players = room.players.filter((p) => !p.isAi);
        this.broadcastRoomState(room);
        break;
      }

      case 'assign_faction': {
        // 房主在游戏前可自由选择进入房间玩家的阵营（红方攻方 / 蓝方守方）
        const room = this.getClientHostLobbyRoom(ws, client);
        if (!room) return;
        const targetFaction: Faction = msg.faction === 'blue' ? 'blue' : 'red';
        const targetSlot = room.players.find(
          (p) => p.clientId === msg.targetClientId
        );
        if (!targetSlot) return;
        if (targetSlot.faction !== targetFaction) {
          const otherSlot = room.players.find(
            (p) => p.clientId !== targetSlot.clientId
          );
          const prevFaction = targetSlot.faction;
          targetSlot.faction = targetFaction;
          if (otherSlot && otherSlot.faction === targetFaction) {
            otherSlot.faction = prevFaction;
          }
          // 重置准备状态以便双方确认各自新阵营兵力部署
          room.loadouts.red.ready = room.players.some(
            (p) => p.isAi && p.faction === 'red'
          );
          room.loadouts.blue.ready = room.players.some(
            (p) => p.isAi && p.faction === 'blue'
          );
          this.broadcastRoomState(room);
        }
        break;
      }

      case 'change_room_map': {
        const room = this.getClientHostLobbyRoom(ws, client);
        if (!room) return;
        // 切换地图或刷新新建对局配置时，同步最新保存的属性与目标地图
        const nextMap = this.storage.getMapById(msg.mapId);
        if (!nextMap) {
          this.sendError(ws, '所选地图不存在');
          return;
        }
        room.lockedAttributes = this.storage.getAttributes();
        room.lockedMap = nextMap;
        room.loadouts = {
          red: buildBalancedLoadout('red', room.lockedAttributes, nextMap),
          blue: buildBalancedLoadout('blue', room.lockedAttributes, nextMap),
        };
        for (const p of room.players) {
          if (p.isAi) room.loadouts[p.faction].ready = true;
        }
        this.broadcastRoomState(room);
        break;
      }

      case 'toggle_dual_control': {
        const room = this.getClientHostLobbyRoom(ws, client);
        if (!room) return;
        room.sandboxDualControl = Boolean(msg.enabled);
        this.broadcastRoomState(room);
        break;
      }

      case 'update_loadout': {
        const room = client.roomId ? this.rooms.get(client.roomId) : null;
        if (!room || room.phase !== 'lobby') return;
        const faction: Faction = msg.faction === 'blue' ? 'blue' : 'red';
        if (!this.canClientControlFactionInRoom(client, room, faction)) {
          this.sendError(ws, '您无权修改对方阵营的部署方案');
          return;
        }

        const incoming = msg.loadout as FactionLoadout;
        const zone =
          faction === 'red'
            ? room.lockedMap.redDeployZone
            : room.lockedMap.blueDeployZone;

        // 限制所有部署坐标必须在所属阵营初始部署区内
        const sanitizedPlacements: DeployedUnitPlacement[] = (
          incoming.placements || []
        ).map((pl, idx) => {
          const clampedPos = {
            x: clamp(pl.position.x, zone.x + 8, zone.x + zone.width - 8),
            y: clamp(pl.position.y, zone.y + 8, zone.y + zone.height - 8),
          };
          return {
            placementId: pl.placementId || `pl_${faction}_${idx + 1}`,
            templateId: pl.templateId,
            position: clampedPos,
          };
        });

        const check = validateFactionLoadout(
          incoming.hqId,
          sanitizedPlacements.map((p) => p.templateId),
          room.lockedAttributes
        );
        if (!check.valid && incoming.ready) {
          this.sendError(ws, `配兵不符合参谋部约束：${check.errors.join('；')}`);
          return;
        }

        room.loadouts[faction] = {
          hqId: incoming.hqId,
          placements: sanitizedPlacements,
          ready: Boolean(incoming.ready) && check.valid,
        };
        this.broadcastRoomState(room);
        break;
      }

      case 'auto_fill_loadout': {
        const room = client.roomId ? this.rooms.get(client.roomId) : null;
        if (!room || room.phase !== 'lobby') return;
        const faction: Faction = msg.faction === 'blue' ? 'blue' : 'red';
        if (!this.canClientControlFactionInRoom(client, room, faction)) return;
        room.loadouts[faction] = buildBalancedLoadout(
          faction,
          room.lockedAttributes,
          room.lockedMap
        );
        this.broadcastRoomState(room);
        break;
      }

      case 'start_match': {
        const room = this.getClientHostLobbyRoom(ws, client);
        if (!room) return;

        if (!room.sandboxDualControl && room.players.length < 2) {
          this.sendError(
            ws,
            '标准 1v1 对局需要 2 名玩家（您也可以点击“添加战术AI对手”或开启“单人双控推演”）'
          );
          return;
        }

        for (const fac of ['red', 'blue'] as Faction[]) {
          const lo = room.loadouts[fac];
          const check = validateFactionLoadout(
            lo.hqId,
            lo.placements.map((p) => p.templateId),
            room.lockedAttributes
          );
          if (!check.valid) {
            this.sendError(
              ws,
              `${fac === 'red' ? '红方' : '蓝方'}兵力配置不合法：${check.errors.join('；')}`
            );
            return;
          }
          for (const pl of lo.placements) {
            const zone =
              fac === 'red'
                ? room.lockedMap.redDeployZone
                : room.lockedMap.blueDeployZone;
            if (!pointInRect(pl.position, zone)) {
              this.sendError(
                ws,
                `${fac === 'red' ? '红方' : '蓝方'}存在超出部署区的单位`
              );
              return;
            }
          }
        }

        this.startRoomMatch(room);
        break;
      }

      case 'return_to_lobby': {
        const room = client.roomId ? this.rooms.get(client.roomId) : null;
        if (!room || room.phase !== 'finished') return;
        const isHost = room.players.some(
          (p) => p.clientId === client.clientId && p.isHost
        );
        if (!isHost) return;
        // 返回大厅准备新一局时，重新加载最新显式保存的属性与地图！
        room.phase = 'lobby';
        room.lockedAttributes = this.storage.getAttributes();
        room.lockedMap =
          this.storage.getMapById(room.lockedMap.id) ??
          this.storage.getMaps()[0] ??
          room.lockedMap;
        room.loadouts.red.ready = room.players.some(
          (p) => p.isAi && p.faction === 'red'
        );
        room.loadouts.blue.ready = room.players.some(
          (p) => p.isAi && p.faction === 'blue'
        );
        this.broadcastRoomState(room);
        break;
      }

      case 'switch_view_faction': {
        const room = client.roomId ? this.rooms.get(client.roomId) : null;
        if (!room || !room.sandboxDualControl) return;
        client.preferredDualFaction = msg.faction === 'blue' ? 'blue' : 'red';
        if (room.sim) {
          this.sendJson(ws, {
            type: 'game_view',
            roomId: room.roomId,
            view: room.sim.getFilteredView(client.preferredDualFaction),
          });
        }
        break;
      }

      case 'game_command': {
        const room = client.roomId ? this.rooms.get(client.roomId) : null;
        if (!room || room.phase !== 'in_game' || !room.sim) return;
        const cmd = msg.command as GameCommand;
        if (!cmd || (cmd.faction !== 'red' && cmd.faction !== 'blue')) return;
        if (!this.canClientControlFactionInRoom(client, room, cmd.faction)) {
          this.sendError(ws, '无权向敌方阵营下达指令');
          return;
        }
        room.pendingCommands.push(cmd);
        break;
      }

      case 'surrender_or_end': {
        const room = client.roomId ? this.rooms.get(client.roomId) : null;
        if (!room || room.phase !== 'in_game' || !room.sim) return;
        const slot = room.players.find((p) => p.clientId === client.clientId);
        if (!slot) return;
        const surrenderFaction: Faction = room.sandboxDualControl
          ? msg.faction === 'blue'
            ? 'blue'
            : 'red'
          : slot.faction;
        const raw = room.sim.getRawState();
        raw.status = 'finished';
        raw.winner = surrenderFaction === 'red' ? 'blue' : 'red';
        raw.winReason = `${
          surrenderFaction === 'red' ? '红方' : '蓝方'
        }主动结束战斗，${raw.winner === 'red' ? '红方' : '蓝方'}获胜`;
        this.finishRoomMatch(room);
        break;
      }
    }
  }

  private getClientHostLobbyRoom(
    ws: WebSocket,
    client: ConnectedClient
  ): ActiveRoom | null {
    if (!client.roomId) {
      this.sendError(ws, '当前不在任何房间中');
      return null;
    }
    const room = this.rooms.get(client.roomId);
    if (!room) return null;
    const slot = room.players.find((p) => p.clientId === client.clientId);
    if (!slot || !slot.isHost) {
      this.sendError(ws, '只有房主可以执行此操作');
      return null;
    }
    if (room.phase !== 'lobby') {
      this.sendError(ws, '只能在开局前执行此操作');
      return null;
    }
    return room;
  }

  private canClientControlFactionInRoom(
    client: ConnectedClient,
    room: ActiveRoom,
    faction: Faction
  ): boolean {
    if (room.sandboxDualControl) {
      return room.players.some((p) => p.clientId === client.clientId);
    }
    return room.players.some(
      (p) => p.clientId === client.clientId && p.faction === faction && !p.isAi
    );
  }

  private startRoomMatch(room: ActiveRoom): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }

    const setup: MatchDeploymentSetup = {
      red: deepClone(room.loadouts.red),
      blue: deepClone(room.loadouts.blue),
      seed: (Date.now() & 0x7fffffff) || 42,
    };

    room.sim = new GameSimulation(
      room.lockedAttributes,
      room.lockedMap,
      setup,
      DEFAULT_TICK_RATE
    );
    room.initialSetup = setup;
    room.pendingCommands = [];
    room.recordedFrames = [];
    room.snapshots = [room.sim.getSnapshot()];
    room.phase = 'in_game';
    room.matchStartedAtIso = new Date().toISOString();

    this.broadcastRoomState(room);
    this.broadcastFilteredViews(room);

    const tickIntervalMs = Math.round(1000 / DEFAULT_TICK_RATE);
    room.tickTimer = setInterval(() => {
      this.tickRoom(room);
    }, tickIntervalMs);
  }

  private tickRoom(room: ActiveRoom): void {
    if (!room.sim || room.phase !== 'in_game') return;

    // 若有 AI 玩家，每 30 帧 (1.5s) 生成一次战术指令并走同一指令录制通道
    const currentTick = room.sim.getRawState().tick;
    if (currentTick % 30 === 5) {
      for (const p of room.players) {
        if (p.isAi) {
          const aiCmds = this.computeAiCommands(room.sim, p.faction);
          room.pendingCommands.push(...aiCmds);
        }
      }
    }

    const cmdsThisTick = room.pendingCommands.splice(0, room.pendingCommands.length);
    const nextTickNumber = currentTick + 1;

    if (cmdsThisTick.length > 0) {
      room.recordedFrames.push({
        tick: nextTickNumber,
        commands: deepClone(cmdsThisTick),
      });
    }

    room.sim.step(cmdsThisTick);

    const raw = room.sim.getRawState();
    if (raw.tick % SNAPSHOT_INTERVAL_TICKS === 0 || raw.status === 'finished') {
      room.snapshots.push(room.sim.getSnapshot());
    }

    // 每 2 帧 (10 Hz) 或结束帧向客户端推送视野过滤后的状态，降低网络带宽同时保持丝滑响应
    if (raw.tick % 2 === 0 || raw.status === 'finished') {
      this.broadcastFilteredViews(room);
    }

    if (raw.status === 'finished') {
      this.finishRoomMatch(room);
    }
  }

  private computeAiCommands(sim: GameSimulation, aiFaction: Faction): GameCommand[] {
    const view = sim.getFilteredView(aiFaction);
    const cmds: GameCommand[] = [];
    const activeUnits = view.visibleOwnUnits;
    if (activeUnits.length === 0) return cmds;

    // 1. 若有失联单位且剩余带宽充足，尝试手动重连
    const freeBw =
      view.ownSummary.effectiveMaxBandwidthMbps -
      view.ownSummary.usedBandwidthMbps;
    for (const item of view.ownRoster) {
      if (item.commsState === 'lost' && freeBw >= item.bandwidthCostMbps) {
        cmds.push({
          type: 'set_radio_state',
          faction: aiFaction,
          unitId: item.id,
          mode: 'reconnect',
        });
        break;
      }
    }

    // 2. 电子干扰车自动朝敌军方向或桥头方向开启干扰
    for (const u of activeUnits) {
      const tpl = sim.attributes.units.find((t) => t.id === u.templateId);
      if (!tpl?.ewSpec?.enabled || !u.ew) continue;
      if (u.ew.state === 'off' && u.ew.energySecRemaining > 15) {
        const targetPos =
          view.detectedEnemyUnits[0]?.position ??
          (aiFaction === 'red'
            ? view.strongpoints[0]?.position
            : sim.map.fortifications[0]?.position) ?? {
            x: sim.map.widthMeters * 0.5,
            y: sim.map.heightMeters * 0.5,
          };
        const dir = Math.atan2(
          targetPos.y - u.position.y,
          targetPos.x - u.position.x
        );
        cmds.push({
          type: 'configure_ew',
          faction: aiFaction,
          unitId: u.id,
          enabled: true,
          directionRad: dir,
          angleDeg: clamp(
            65,
            tpl.ewSpec.minJammingAngleDeg,
            tpl.ewSpec.maxJammingAngleDeg
          ),
          radiusMeters: tpl.ewSpec.maxJammingRadiusMeters,
        });
      }
    }

    // 3. 远程火炮轰击已发现敌军或敌方战略据点
    for (const u of activeUnits) {
      const tpl = sim.attributes.units.find((t) => t.id === u.templateId);
      if (!tpl?.isLongRangeArtillery) continue;
      const targetEnemy = view.detectedEnemyUnits.find(
        (e) => !sim.isPointInActiveJammingZone(e.position)
      );
      if (targetEnemy) {
        cmds.push({
          type: 'issue_attack_ground',
          faction: aiFaction,
          unitIds: [u.id],
          target: targetEnemy.position,
        });
      } else if (aiFaction === 'red') {
        const sp = view.strongpoints.find(
          (s) => !s.destroyed && !sim.isPointInActiveJammingZone(s.position)
        );
        if (sp) {
          const maxR = Math.max(
            ...tpl.weaponIds.map(
              (wid) =>
                sim.attributes.weapons.find((w) => w.id === wid)?.rangeMeters ?? 0
            ),
            0
          );
          if (distance(u.position, sp.position) <= maxR) {
            cmds.push({
              type: 'issue_attack_ground',
              faction: aiFaction,
              unitIds: [u.id],
              target: sp.position,
            });
          } else if (u.order.type === 'hold') {
            cmds.push({
              type: 'issue_move',
              faction: aiFaction,
              unitIds: [u.id],
              target: {
                x: sim.map.widthMeters * 0.42,
                y: u.position.y,
              },
            });
          }
        }
      }
    }

    // 4. 机动战斗单位推进或防守反击
    const frontlineIds = activeUnits
      .filter((u) => {
        const tpl = sim.attributes.units.find((t) => t.id === u.templateId);
        return (
          tpl &&
          !tpl.isLongRangeArtillery &&
          !tpl.ewSpec?.enabled &&
          !tpl.counterBatterySpec?.enabled &&
          u.order.type === 'hold'
        );
      })
      .map((u) => u.id);

    if (frontlineIds.length > 0) {
      if (aiFaction === 'red') {
        const sp = view.strongpoints.find((s) => !s.destroyed);
        if (sp) {
          cmds.push({
            type: 'issue_attack_unit',
            faction: 'red',
            unitIds: frontlineIds,
            targetUnitId: sp.id,
          });
        }
      } else {
        // 蓝方守方：若有被发现的进犯红军则迎击，否则驻防工事周边
        if (view.detectedEnemyUnits.length > 0) {
          cmds.push({
            type: 'issue_attack_unit',
            faction: 'blue',
            unitIds: frontlineIds.slice(0, 2),
            targetUnitId: view.detectedEnemyUnits[0].id,
          });
        } else if (view.fortifications.length > 0) {
          frontlineIds.forEach((uid, idx) => {
            const fort = view.fortifications[idx % view.fortifications.length];
            if (!fort.destroyed) {
              cmds.push({
                type: 'issue_move',
                faction: 'blue',
                unitIds: [uid],
                target: {
                  x: fort.position.x + 40,
                  y: fort.position.y + (idx % 2 === 0 ? -35 : 35),
                },
              });
            }
          });
        }
      }
    }

    return cmds;
  }

  private broadcastFilteredViews(room: ActiveRoom): void {
    if (!room.sim) return;
    const redView = room.sim.getFilteredView('red');
    const blueView = room.sim.getFilteredView('blue');

    for (const client of this.clients.values()) {
      if (client.roomId !== room.roomId) continue;
      const slot = room.players.find((p) => p.clientId === client.clientId);
      if (!slot) continue;
      const viewFaction = room.sandboxDualControl
        ? client.preferredDualFaction
        : slot.faction;
      this.sendJson(client.ws, {
        type: 'game_view',
        roomId: room.roomId,
        view: viewFaction === 'blue' ? blueView : redView,
      });
    }
  }

  private finishRoomMatch(room: ActiveRoom): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }
    if (!room.sim || !room.initialSetup) return;

    room.phase = 'finished';
    const finalState = room.sim.getRawState();

    // 确保最后一帧快照已记录
    const lastSnap = room.snapshots[room.snapshots.length - 1];
    if (!lastSnap || lastSnap.tick !== finalState.tick) {
      room.snapshots.push(room.sim.getSnapshot());
    }

    const redPlayer =
      room.players.find((p) => p.faction === 'red')?.name ?? '红方指挥员';
    const bluePlayer =
      room.players.find((p) => p.faction === 'blue')?.name ?? '蓝方指挥员';

    const matchId = `match_${Date.now()}_${Math.random()
      .toString(36)
      .slice(2, 6)}`;

    const replay: ReplayFile = {
      format: 'linbiaosim-replay-v1',
      matchId,
      title: `${room.lockedMap.name} - ${redPlayer} vs ${bluePlayer}`,
      createdAt: room.matchStartedAtIso ?? new Date().toISOString(),
      durationSec: finalState.elapsedSec,
      totalTicks: finalState.tick,
      tickRate: room.sim.tickRate,
      winner: finalState.winner,
      winReason: finalState.winReason,
      redPlayerName: redPlayer,
      bluePlayerName: bluePlayer,
      lockedAttributes: deepClone(room.lockedAttributes),
      lockedMap: deepClone(room.lockedMap),
      initialSetup: deepClone(room.initialSetup),
      snapshots: room.snapshots,
      frameCommands: room.recordedFrames,
    };

    const savedId = this.storage.saveReplay(replay);
    room.lastReplayId = savedId;

    this.broadcastFilteredViews(room);
    this.broadcastRoomState(room);

    for (const client of this.clients.values()) {
      if (client.roomId === room.roomId) {
        this.sendJson(client.ws, {
          type: 'match_finished',
          roomId: room.roomId,
          winner: finalState.winner,
          winReason: finalState.winReason,
          replayId: savedId,
        });
      }
    }
  }

  private removePlayerFromRoom(clientId: string, roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    room.players = room.players.filter((p) => p.clientId !== clientId);
    const humanPlayers = room.players.filter((p) => !p.isAi);

    if (humanPlayers.length === 0) {
      if (room.tickTimer) {
        clearInterval(room.tickTimer);
        room.tickTimer = null;
      }
      this.rooms.delete(roomId);
      this.broadcastRoomList();
      return;
    }

    if (!room.players.some((p) => p.isHost)) {
      humanPlayers[0].isHost = true;
    }
    this.broadcastRoomState(room);
  }
}
