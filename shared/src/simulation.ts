import {
  clamp,
  distance,
  getMapTerrainAt,
  pointInSector,
} from './geometry';
import { ShortestTimePathfinder } from './pathfinding';
import {
  AttributeBundle,
  CombatEffectEvent,
  CounterBatteryTrack,
  DetectionPosture,
  Faction,
  FactionRuntimeSummary,
  FilteredOwnUnitRosterItem,
  FortificationRuntimeState,
  FullGameStateSnapshot,
  GameCommand,
  HeadquartersTemplate,
  MapData,
  MatchDeploymentSetup,
  PerceivedEnemyUnit,
  PlayerFilteredGameView,
  StrongpointRuntimeState,
  UnitRuntimeState,
  UnitTemplate,
  Vec2,
  WeaponTemplate,
} from './types';

export const DEFAULT_TICK_RATE = 20;

export function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

export class GameSimulation {
  public readonly attributes: AttributeBundle;
  public readonly map: MapData;
  public readonly tickRate: number;
  public readonly dt: number;
  public readonly pathfinder: ShortestTimePathfinder;

  private readonly unitTemplates = new Map<string, UnitTemplate>();
  private readonly weaponTemplates = new Map<string, WeaponTemplate>();
  private readonly hqTemplates = new Map<string, HeadquartersTemplate>();

  private state: FullGameStateSnapshot;

  constructor(
    attributes: AttributeBundle,
    map: MapData,
    setup: MatchDeploymentSetup,
    tickRate = DEFAULT_TICK_RATE
  ) {
    this.attributes = deepClone(attributes);
    this.map = deepClone(map);
    this.tickRate = tickRate;
    this.dt = 1 / tickRate;
    this.pathfinder = new ShortestTimePathfinder(this.map);

    for (const u of this.attributes.units) this.unitTemplates.set(u.id, u);
    for (const w of this.attributes.weapons) this.weaponTemplates.set(w.id, w);
    for (const h of this.attributes.headquarters) this.hqTemplates.set(h.id, h);

    this.state = this.createInitialState(setup);
    this.recalculateFactionResources();
  }

  private createInitialState(setup: MatchDeploymentSetup): FullGameStateSnapshot {
    const redHq =
      this.hqTemplates.get(setup.red.hqId) ?? this.attributes.headquarters[0];
    const blueHq =
      this.hqTemplates.get(setup.blue.hqId) ?? this.attributes.headquarters[0];

    const units: UnitRuntimeState[] = [];
    let unitSeq = 1;

    const spawnFactionUnits = (faction: Faction) => {
      const loadout = setup[faction];
      const hq = faction === 'red' ? redHq : blueHq;
      let usedBw = 0;

      for (const placement of loadout.placements) {
        const tpl = this.unitTemplates.get(placement.templateId);
        if (!tpl) continue;
        const pos = this.pathfinder.resolveNearestPassablePoint(placement.position);
        const canActivate =
          usedBw + tpl.communicationBandwidthMbps <= hq.communicationBandwidthMbps;
        if (canActivate) {
          usedBw += tpl.communicationBandwidthMbps;
        }

        units.push({
          id: `u_${faction}_${unitSeq++}`,
          templateId: tpl.id,
          faction,
          position: pos,
          headingRad: faction === 'red' ? 0 : Math.PI,
          hp: tpl.maxHp,
          maxHp: tpl.maxHp,
          alive: true,
          concealmentRequested: false,
          combatExposureSec: 0,
          posture: 'unconcealed',
          commsState: canActivate ? 'active' : 'silent',
          reconnectAttemptsUsed: 0,
          reconnectTimerSec: 0,
          order: { type: 'hold' },
          weapons: tpl.weaponIds.map((wId, idx) => {
            const wTpl = this.weaponTemplates.get(wId);
            return {
              slotIndex: idx,
              weaponId: wId,
              ammoRemaining: wTpl ? wTpl.totalAmmo : 0,
              cycleCooldownSec: 0,
              reloadRemainingSec: 0,
            };
          }),
          ew:
            tpl.ewSpec && tpl.ewSpec.enabled
              ? {
                  state: 'off',
                  directionRad: faction === 'red' ? 0 : Math.PI,
                  angleDeg: clamp(
                    60,
                    tpl.ewSpec.minJammingAngleDeg,
                    tpl.ewSpec.maxJammingAngleDeg
                  ),
                  radiusMeters: tpl.ewSpec.maxJammingRadiusMeters,
                  warmupRemainingSec: 0,
                  energySecRemaining: tpl.ewSpec.maxPowerDurationSec,
                }
              : undefined,
        });
      }
    };

    spawnFactionUnits('red');
    spawnFactionUnits('blue');

    const fortifications: FortificationRuntimeState[] = this.map.fortifications.map(
      (f) => ({
        id: f.id,
        name: f.name,
        position: { ...f.position },
        radiusMeters: f.radiusMeters,
        hp: f.maxHp,
        maxHp: f.maxHp,
        destroyed: false,
        faction: f.initialFaction,
        capturingFaction: null,
        captureProgressSec: 0,
        captureTimeSec: f.captureTimeSec,
        coverBonus: f.coverBonus,
      })
    );

    const strongpoints: StrongpointRuntimeState[] = this.map.strongpoints.map(
      (sp) => ({
        id: sp.id,
        name: sp.name,
        position: { ...sp.position },
        radiusMeters: sp.radiusMeters,
        hp: sp.maxHp,
        maxHp: sp.maxHp,
        destroyed: false,
      })
    );

    return {
      tick: 0,
      elapsedSec: 0,
      remainingSec: this.map.timeLimitSec,
      status: 'running',
      winner: null,
      winReason: null,
      rngState: (setup.seed >>> 0) || 123456789,
      factions: {
        red: {
          faction: 'red',
          hqId: redHq.id,
          fullBandSuppressionActive: false,
          maxBandwidthMbps: redHq.communicationBandwidthMbps,
          effectiveMaxBandwidthMbps: redHq.communicationBandwidthMbps,
          usedBandwidthMbps: 0,
          dynamicLogisticsCapacity: redHq.dynamicLogisticsCapacity,
          currentDynamicLogisticsLoad: 0,
          logisticsEfficiency: 1,
        },
        blue: {
          faction: 'blue',
          hqId: blueHq.id,
          fullBandSuppressionActive: false,
          maxBandwidthMbps: blueHq.communicationBandwidthMbps,
          effectiveMaxBandwidthMbps: blueHq.communicationBandwidthMbps,
          usedBandwidthMbps: 0,
          dynamicLogisticsCapacity: blueHq.dynamicLogisticsCapacity,
          currentDynamicLogisticsLoad: 0,
          logisticsEfficiency: 1,
        },
      },
      units,
      fortifications,
      strongpoints,
      counterBatteryTracks: [],
      recentEffects: [],
    };
  }

  public getSnapshot(): FullGameStateSnapshot {
    return deepClone(this.state);
  }

  public restoreSnapshot(snapshot: FullGameStateSnapshot): void {
    this.state = deepClone(snapshot);
  }

  public getRawState(): FullGameStateSnapshot {
    return this.state;
  }

  /** 判断某单位是否可控（仅启用状态且未被压制/失联的单位能接收玩家新指令） */
  private isUnitCommandable(unit: UnitRuntimeState, faction: Faction): boolean {
    return (
      unit.alive &&
      unit.faction === faction &&
      unit.commsState === 'active'
    );
  }

  /** 判断某坐标是否处于指定阵营（或不限阵营）激活的电子干扰扇形内 */
  public isPointInActiveJammingZone(
    pos: Vec2,
    jammerFactionFilter?: Faction
  ): boolean {
    for (const u of this.state.units) {
      if (!u.alive || !u.ew || u.ew.state !== 'active') continue;
      if (jammerFactionFilter && u.faction !== jammerFactionFilter) continue;
      if (
        pointInSector(
          pos,
          u.position,
          u.ew.directionRad,
          u.ew.angleDeg,
          u.ew.radiusMeters
        )
      ) {
        return true;
      }
    }
    return false;
  }

  /** 判断单位是否正受到敌方电子压制 */
  private isUnitElectronicallySuppressed(unit: UnitRuntimeState): boolean {
    const enemyFaction: Faction = unit.faction === 'red' ? 'blue' : 'red';
    return this.isPointInActiveJammingZone(unit.position, enemyFaction);
  }

  /** 判断某单位当前通信状态是否占用参谋部通信带宽 */
  private doesCommsStateConsumeBandwidth(state: UnitRuntimeState['commsState']): boolean {
    return (
      state === 'active' ||
      state === 'jammed_reconnecting' ||
      state === 'manual_reconnecting'
    );
  }

  /** 重新计算双方通信带宽与动态后勤负载，并在超出有效上限时强制裁剪 */
  private recalculateFactionResources(): void {
    const anyFullBand =
      this.state.factions.red.fullBandSuppressionActive ||
      this.state.factions.blue.fullBandSuppressionActive;
    const loss = anyFullBand
      ? this.map.fullBandSuppressionBandwidthLossMbps
      : 0;

    for (const faction of ['red', 'blue'] as Faction[]) {
      const summary = this.state.factions[faction];
      const hq = this.hqTemplates.get(summary.hqId);
      const baseMaxBw = hq ? hq.communicationBandwidthMbps : summary.maxBandwidthMbps;
      const effectiveMaxBw = Math.max(0, baseMaxBw - loss);
      summary.maxBandwidthMbps = baseMaxBw;
      summary.effectiveMaxBandwidthMbps = effectiveMaxBw;

      const factionUnits = this.state.units.filter(
        (u) => u.alive && u.faction === faction
      );

      let usedBw = 0;
      for (const u of factionUnits) {
        if (this.doesCommsStateConsumeBandwidth(u.commsState)) {
          const tpl = this.unitTemplates.get(u.templateId);
          usedBw += tpl ? tpl.communicationBandwidthMbps : 0;
        }
      }

      // 若全频段压制开启后导致当前占用超出上限，从后往前自动降级释放带宽
      if (usedBw > effectiveMaxBw) {
        for (let i = factionUnits.length - 1; i >= 0 && usedBw > effectiveMaxBw; i--) {
          const u = factionUnits[i];
          if (!this.doesCommsStateConsumeBandwidth(u.commsState)) continue;
          const tpl = this.unitTemplates.get(u.templateId);
          const cost = tpl ? tpl.communicationBandwidthMbps : 0;
          if (u.commsState === 'manual_reconnecting' || u.commsState === 'jammed_reconnecting') {
            u.commsState = 'lost';
          } else {
            u.commsState = 'silent';
          }
          u.reconnectTimerSec = 0;
          usedBw -= cost;
        }
      }

      summary.usedBandwidthMbps = Math.max(0, usedBw);

      // 计算动态后勤负载：存活单位基础动态后勤消耗 + 正在重新装填武器的补给动态后勤消耗
      let dynLoad = 0;
      for (const u of factionUnits) {
        const tpl = this.unitTemplates.get(u.templateId);
        if (tpl) dynLoad += tpl.dynamicLogisticsCost;
        for (const wState of u.weapons) {
          if (wState.reloadRemainingSec > 0) {
            const wTpl = this.weaponTemplates.get(wState.weaponId);
            if (wTpl) dynLoad += wTpl.resupplyDynamicLogisticsCost;
          }
        }
      }
      summary.currentDynamicLogisticsLoad = dynLoad;
      summary.logisticsEfficiency =
        dynLoad <= summary.dynamicLogisticsCapacity || dynLoad <= 1e-6
          ? 1.0
          : clamp(summary.dynamicLogisticsCapacity / dynLoad, 0.15, 1.0);
    }
  }

  /** 应用单条玩家指令 */
  public applyCommand(cmd: GameCommand): void {
    if (this.state.status !== 'running') return;

    switch (cmd.type) {
      case 'issue_move': {
        for (const id of cmd.unitIds) {
          const u = this.state.units.find((x) => x.id === id);
          if (!u || !this.isUnitCommandable(u, cmd.faction)) continue;
          const path = this.pathfinder.findShortestTimePath(u.position, cmd.target);
          if (path.length > 0) {
            u.order = {
              type: 'move',
              target: path[path.length - 1],
              path,
            };
          }
        }
        break;
      }

      case 'issue_attack_unit': {
        for (const id of cmd.unitIds) {
          const u = this.state.units.find((x) => x.id === id);
          if (!u || !this.isUnitCommandable(u, cmd.faction)) continue;
          const targetPos = this.findEntityPosition(cmd.targetUnitId);
          const maxRange = this.getUnitMaxWeaponRange(u);
          let path: Vec2[] = [];
          if (targetPos && maxRange > 0 && distance(u.position, targetPos) > maxRange * 0.92) {
            path = this.pathfinder.findShortestTimePath(u.position, targetPos);
          }
          u.order = {
            type: 'attack_unit',
            targetId: cmd.targetUnitId,
            path,
          };
        }
        break;
      }

      case 'issue_attack_ground': {
        for (const id of cmd.unitIds) {
          const u = this.state.units.find((x) => x.id === id);
          if (!u || !this.isUnitCommandable(u, cmd.faction)) continue;
          const tpl = this.unitTemplates.get(u.templateId);
          if (!tpl) continue;
          // 被电子干扰的区域无法被卫星定位获得精确坐标，不能被远程火力打击
          if (tpl.isLongRangeArtillery && this.isPointInActiveJammingZone(cmd.target)) {
            this.pushEffect({
              type: 'jam_blocked',
              from: { ...u.position },
              to: { ...cmd.target },
              faction: u.faction,
            });
            continue;
          }
          u.order = {
            type: 'attack_ground',
            target: { ...cmd.target },
          };
        }
        break;
      }

      case 'issue_hold': {
        for (const id of cmd.unitIds) {
          const u = this.state.units.find((x) => x.id === id);
          if (!u || !this.isUnitCommandable(u, cmd.faction)) continue;
          u.order = { type: 'hold' };
        }
        break;
      }

      case 'set_concealment': {
        for (const id of cmd.unitIds) {
          const u = this.state.units.find((x) => x.id === id);
          if (!u || !this.isUnitCommandable(u, cmd.faction)) continue;
          u.concealmentRequested = cmd.concealed;
        }
        break;
      }

      case 'set_radio_state': {
        const u = this.state.units.find(
          (x) => x.id === cmd.unitId && x.alive && x.faction === cmd.faction
        );
        if (!u) break;
        const tpl = this.unitTemplates.get(u.templateId);
        const bwCost = tpl ? tpl.communicationBandwidthMbps : 0;
        const summary = this.state.factions[cmd.faction];
        const freeBw = summary.effectiveMaxBandwidthMbps - summary.usedBandwidthMbps;

        if (cmd.mode === 'silent') {
          // 玩家主动将启用状态（或正在重连中）的单位切换为静默以释放带宽
          if (
            u.commsState === 'active' ||
            u.commsState === 'jammed_reconnecting' ||
            u.commsState === 'manual_reconnecting'
          ) {
            u.commsState = 'silent';
            u.reconnectTimerSec = 0;
            u.reconnectAttemptsUsed = 0;
            this.recalculateFactionResources();
          }
        } else if (cmd.mode === 'active') {
          // 控制面板主动将静默单位重新设为启用状态
          if (u.commsState === 'silent' && freeBw >= bwCost) {
            if (this.isUnitElectronicallySuppressed(u)) {
              u.commsState = 'jammed_reconnecting';
              u.reconnectAttemptsUsed = 0;
              u.reconnectTimerSec = this.map.reconnectIntervalSec;
            } else {
              u.commsState = 'active';
              u.reconnectAttemptsUsed = 0;
              u.reconnectTimerSec = 0;
            }
            this.recalculateFactionResources();
          }
        } else if (cmd.mode === 'reconnect') {
          // 手动联系“失联”状态的单位，尝试联系过程消耗对应通信带宽
          if (u.commsState === 'lost' && freeBw >= bwCost) {
            u.commsState = 'manual_reconnecting';
            u.reconnectTimerSec = Math.max(0.2, this.map.reconnectDurationSec);
            this.recalculateFactionResources();
          }
        }
        break;
      }

      case 'configure_ew': {
        const u = this.state.units.find((x) => x.id === cmd.unitId);
        if (!u || !this.isUnitCommandable(u, cmd.faction) || !u.ew) break;
        const tpl = this.unitTemplates.get(u.templateId);
        if (!tpl || !tpl.ewSpec || !tpl.ewSpec.enabled) break;

        u.ew.directionRad = cmd.directionRad;
        u.ew.angleDeg = clamp(
          cmd.angleDeg,
          tpl.ewSpec.minJammingAngleDeg,
          tpl.ewSpec.maxJammingAngleDeg
        );
        u.ew.radiusMeters = clamp(
          cmd.radiusMeters,
          50,
          tpl.ewSpec.maxJammingRadiusMeters
        );

        if (!cmd.enabled) {
          u.ew.state = 'off';
          u.ew.warmupRemainingSec = 0;
        } else if (u.ew.state === 'off' && u.ew.energySecRemaining > 0.5) {
          // 电子干扰单位使用前需预热，预热后启动干扰
          u.ew.state = 'warming_up';
          u.ew.warmupRemainingSec = tpl.ewSpec.warmupTimeSec;
        }
        break;
      }

      case 'set_full_band_suppression': {
        this.state.factions[cmd.faction].fullBandSuppressionActive = cmd.active;
        this.recalculateFactionResources();
        break;
      }
    }
  }

  /** 推进一帧权威游戏逻辑 */
  public step(commands: GameCommand[] = []): void {
    if (this.state.status !== 'running') return;

    for (const cmd of commands) {
      this.applyCommand(cmd);
    }

    this.state.tick += 1;
    this.state.elapsedSec = Number((this.state.tick * this.dt).toFixed(4));
    this.state.remainingSec = Math.max(
      0,
      Number((this.map.timeLimitSec - this.state.elapsedSec).toFixed(4))
    );

    // 清理超过 1.2 秒的历史战斗视觉特效
    const minEffectTick = this.state.tick - Math.ceil(1.2 * this.tickRate);
    this.state.recentEffects = this.state.recentEffects.filter(
      (e) => e.tick >= minEffectTick
    );

    // 1. 更新电子干扰预热与能量消耗
    this.updateElectronicWarfare();

    // 2. 更新无线电通信压制、自动重连、失联与带宽资源
    this.updateRadioCommunications();
    this.recalculateFactionResources();

    // 3. 更新单位移动与发现半径姿态 (隐蔽 / 解除隐蔽 / 作战)
    this.updateMovementAndPosture();

    // 4. 更新反炮兵定位计时器与自动反炮击调度
    this.updateCounterBatteryTracks();

    // 5. 循环制攻击结算（严格基于本帧开始时各自生命值快照同步计算）
    this.resolveCombatCycles();

    // 6. 更新永久工事占领进度
    this.updateFortificationCapture();

    // 7. 判定胜负条件
    this.checkVictoryConditions();
  }

  private pushEffect(
    partial: Omit<CombatEffectEvent, 'id' | 'tick'>
  ): void {
    this.state.recentEffects.push({
      ...partial,
      id: `fx_${this.state.tick}_${this.state.recentEffects.length}`,
      tick: this.state.tick,
    });
  }

  private updateElectronicWarfare(): void {
    for (const u of this.state.units) {
      if (!u.alive || !u.ew) continue;
      const tpl = this.unitTemplates.get(u.templateId);
      if (!tpl || !tpl.ewSpec || !tpl.ewSpec.enabled) continue;

      if (u.ew.state === 'warming_up') {
        u.ew.warmupRemainingSec -= this.dt;
        if (u.ew.warmupRemainingSec <= 0) {
          u.ew.warmupRemainingSec = 0;
          u.ew.state = 'active';
        }
      } else if (u.ew.state === 'active') {
        const radiusRatio =
          u.ew.radiusMeters / Math.max(1, tpl.ewSpec.maxJammingRadiusMeters);
        const angleRatio =
          u.ew.angleDeg / Math.max(1, tpl.ewSpec.maxJammingAngleDeg);
        const powerDraw = clamp(radiusRatio * angleRatio, 0.25, 1.0);
        u.ew.energySecRemaining -= this.dt * powerDraw;
        u.combatExposureSec = Math.max(u.combatExposureSec, 2.0);
        if (u.ew.energySecRemaining <= 0) {
          u.ew.energySecRemaining = 0;
          u.ew.state = 'off';
        }
      } else {
        // 关闭状态下缓慢恢复电容
        u.ew.energySecRemaining = Math.min(
          tpl.ewSpec.maxPowerDurationSec,
          u.ew.energySecRemaining + this.dt * 0.35
        );
      }
    }
  }

  private updateRadioCommunications(): void {
    for (const u of this.state.units) {
      if (!u.alive) continue;
      const jammed = this.isUnitElectronicallySuppressed(u);

      if (u.commsState === 'active') {
        if (jammed) {
          u.commsState = 'jammed_reconnecting';
          u.reconnectAttemptsUsed = 0;
          u.reconnectTimerSec = Math.max(0.2, this.map.reconnectIntervalSec);
        }
      } else if (u.commsState === 'jammed_reconnecting') {
        u.reconnectTimerSec -= this.dt;
        if (u.reconnectTimerSec <= 0) {
          if (!jammed) {
            u.commsState = 'active';
            u.reconnectAttemptsUsed = 0;
            u.reconnectTimerSec = 0;
          } else {
            u.reconnectAttemptsUsed += 1;
            if (u.reconnectAttemptsUsed >= this.map.maxReconnectAttempts) {
              // 重连次数到达上限，参谋部自动释放通信资源，标记为“失联”状态
              u.commsState = 'lost';
              u.reconnectTimerSec = 0;
            } else {
              u.reconnectTimerSec = Math.max(0.2, this.map.reconnectIntervalSec);
            }
          }
        }
      } else if (u.commsState === 'manual_reconnecting') {
        u.reconnectTimerSec -= this.dt;
        if (u.reconnectTimerSec <= 0) {
          if (!jammed) {
            u.commsState = 'active';
            u.reconnectAttemptsUsed = 0;
            u.reconnectTimerSec = 0;
          } else {
            u.commsState = 'lost';
            u.reconnectTimerSec = 0;
          }
        }
      }
    }
  }

  private getUnitMaxWeaponRange(unit: UnitRuntimeState): number {
    let maxR = 0;
    for (const ws of unit.weapons) {
      const wt = this.weaponTemplates.get(ws.weaponId);
      if (wt && wt.rangeMeters > maxR) maxR = wt.rangeMeters;
    }
    return maxR;
  }

  private findEntityPosition(entityId: string): Vec2 | null {
    const u = this.state.units.find((x) => x.id === entityId && x.alive);
    if (u) return u.position;
    const f = this.state.fortifications.find(
      (x) => x.id === entityId && !x.destroyed
    );
    if (f) return f.position;
    const sp = this.state.strongpoints.find(
      (x) => x.id === entityId && !x.destroyed
    );
    if (sp) return sp.position;
    return null;
  }

  private updateMovementAndPosture(): void {
    for (const u of this.state.units) {
      if (!u.alive) continue;
      const tpl = this.unitTemplates.get(u.templateId);
      if (!tpl) continue;

      if (u.combatExposureSec > 0) {
        u.combatExposureSec = Math.max(0, u.combatExposureSec - this.dt);
      }

      let movedThisTick = false;

      if (u.order.type === 'attack_unit') {
        const targetPos = this.findEntityPosition(u.order.targetId);
        if (!targetPos) {
          u.order = { type: 'hold' };
        } else {
          const maxRange = this.getUnitMaxWeaponRange(u);
          const distToTarget = distance(u.position, targetPos);
          if (maxRange > 0 && distToTarget <= maxRange * 0.92) {
            u.headingRad = Math.atan2(
              targetPos.y - u.position.y,
              targetPos.x - u.position.x
            );
            u.order.path = [];
          } else {
            // 若路径为空或目标偏移较大则重新规划最短时间路径
            const pathEnd =
              u.order.path.length > 0
                ? u.order.path[u.order.path.length - 1]
                : null;
            if (!pathEnd || distance(pathEnd, targetPos) > 120) {
              u.order.path = this.pathfinder.findShortestTimePath(
                u.position,
                targetPos
              );
            }
            movedThisTick = this.advanceUnitAlongPath(u, tpl, u.order.path);
          }
        }
      } else if (u.order.type === 'move') {
        movedThisTick = this.advanceUnitAlongPath(u, tpl, u.order.path);
        if (u.order.path.length === 0) {
          u.order = { type: 'hold' };
        }
      } else if (u.order.type === 'attack_ground') {
        u.headingRad = Math.atan2(
          u.order.target.y - u.position.y,
          u.order.target.x - u.position.x
        );
      }

      // 更新发现半径姿态：作战 > 隐蔽（请求隐蔽且静止） > 解除隐蔽
      if (u.combatExposureSec > 0) {
        u.posture = 'combat';
      } else if (u.concealmentRequested && !movedThisTick) {
        u.posture = 'concealed';
      } else {
        u.posture = 'unconcealed';
      }
    }
  }

  private advanceUnitAlongPath(
    unit: UnitRuntimeState,
    tpl: UnitTemplate,
    path: Vec2[]
  ): boolean {
    if (path.length === 0) return false;
    const terrain = getMapTerrainAt(unit.position, this.map);
    const effectiveSpeed = tpl.moveSpeedMps * Math.max(0.15, terrain.speedFactor);
    let remainingMove = effectiveSpeed * this.dt;
    let moved = false;

    while (remainingMove > 1e-4 && path.length > 0) {
      const nextPt = path[0];
      const dx = nextPt.x - unit.position.x;
      const dy = nextPt.y - unit.position.y;
      const dist = Math.hypot(dx, dy);

      if (dist <= remainingMove) {
        unit.position = { x: nextPt.x, y: nextPt.y };
        if (dist > 1e-4) {
          unit.headingRad = Math.atan2(dy, dx);
          moved = true;
        }
        remainingMove -= dist;
        path.shift();
      } else {
        const ratio = remainingMove / dist;
        unit.position = {
          x: unit.position.x + dx * ratio,
          y: unit.position.y + dy * ratio,
        };
        unit.headingRad = Math.atan2(dy, dx);
        moved = true;
        remainingMove = 0;
      }
    }
    return moved;
  }

  /**
   * 严格按设计文档侦察公式判断 observer(A) 是否能发现 target(B)：
   * 判据 X = R_d * R_s / D，当 X > 1 时判定为发现
   */
  public canUnitDetectEnemy(
    observer: UnitRuntimeState,
    target: UnitRuntimeState
  ): boolean {
    if (!observer.alive || !target.alive) return false;
    if (observer.faction === target.faction) return true;

    const obsTpl = this.unitTemplates.get(observer.templateId);
    const tgtTpl = this.unitTemplates.get(target.templateId);
    if (!obsTpl || !tgtTpl) return false;

    const rs = obsTpl.reconRadiusMeters;
    const rd = tgtTpl.detectionRadius[target.posture];
    const d = distance(observer.position, target.position);
    if (d <= 1e-6) return true;

    const x = (rd * rs) / d;
    return x > 1;
  }

  /** 计算某方通过当前处于 active 启用状态的单位（及反炮兵定位）所能感知到的敌方单位 ID 集合 */
  private computeFactionSharedDetectedEnemies(faction: Faction): Set<string> {
    const detected = new Set<string>();
    const activeObservers = this.state.units.filter(
      (u) => u.alive && u.faction === faction && u.commsState === 'active'
    );
    const enemies = this.state.units.filter(
      (u) => u.alive && u.faction !== faction
    );

    for (const enemy of enemies) {
      for (const obs of activeObservers) {
        if (this.canUnitDetectEnemy(obs, enemy)) {
          detected.add(enemy.id);
          break;
        }
      }
    }

    // 反炮兵已成功定位的敌方远程火炮同样对启用通信网可见
    for (const track of this.state.counterBatteryTracks) {
      if (track.detectorFaction === faction && track.located) {
        const cbUnit = this.state.units.find(
          (u) => u.id === track.counterBatteryUnitId && u.alive && u.commsState === 'active'
        );
        if (cbUnit) {
          detected.add(track.enemyArtilleryUnitId);
        }
      }
    }

    return detected;
  }

  private updateCounterBatteryTracks(): void {
    const remainingTracks: CounterBatteryTrack[] = [];

    for (const track of this.state.counterBatteryTracks) {
      const cbUnit = this.state.units.find(
        (u) => u.id === track.counterBatteryUnitId && u.alive
      );
      const enemyArty = this.state.units.find(
        (u) => u.id === track.enemyArtilleryUnitId && u.alive
      );

      if (!cbUnit || !enemyArty) {
        continue;
      }

      // 反炮兵单位必须处于启用状态才能工作并联动己方远程火力
      if (cbUnit.commsState !== 'active') {
        continue;
      }

      if (!track.located) {
        track.remainingLocateSec -= this.dt;
        if (track.remainingLocateSec <= 0) {
          track.remainingLocateSec = 0;
          track.located = true;
          track.detectedPosition = { ...enemyArty.position };
          this.pushEffect({
            type: 'counter_battery_ping',
            from: { ...cbUnit.position },
            to: { ...enemyArty.position },
            faction: track.detectorFaction,
          });
        }
      } else {
        track.expireSec -= this.dt;
        if (track.expireSec <= 0) {
          continue;
        }
      }

      // 定位完成后，若尚未触发自动反击，自动调用射程内己方启用状态的远程火力单位实施打击
      if (track.located && !track.autoStrikeTriggered) {
        const targetPos = { ...enemyArty.position };
        if (!this.isPointInActiveJammingZone(targetPos)) {
          const friendlyArtillery = this.state.units.filter((u) => {
            if (!u.alive || u.faction !== track.detectorFaction) return false;
            if (u.commsState !== 'active') return false;
            const tpl = this.unitTemplates.get(u.templateId);
            if (!tpl || !tpl.isLongRangeArtillery) return false;
            const maxRange = this.getUnitMaxWeaponRange(u);
            return distance(u.position, targetPos) <= maxRange;
          });

          if (friendlyArtillery.length > 0) {
            // 优先选择空闲或距离最近的己方远程火力单位自动反击
            friendlyArtillery.sort((a, b) => {
              const aIdle = a.order.type === 'hold' ? 0 : 1;
              const bIdle = b.order.type === 'hold' ? 0 : 1;
              if (aIdle !== bIdle) return aIdle - bIdle;
              return (
                distance(a.position, targetPos) - distance(b.position, targetPos)
              );
            });
            friendlyArtillery[0].order = {
              type: 'attack_ground',
              target: targetPos,
            };
            track.autoStrikeTriggered = true;
          }
        }
      }

      remainingTracks.push(track);
    }

    this.state.counterBatteryTracks = remainingTracks;
  }

  private triggerEnemyCounterBatteryDetection(
    firingArtillery: UnitRuntimeState
  ): void {
    const detectorFaction: Faction =
      firingArtillery.faction === 'red' ? 'blue' : 'red';

    const activeCbUnits = this.state.units.filter((u) => {
      if (!u.alive || u.faction !== detectorFaction) return false;
      if (u.commsState !== 'active') return false;
      const tpl = this.unitTemplates.get(u.templateId);
      return Boolean(tpl?.counterBatterySpec?.enabled);
    });

    if (activeCbUnits.length === 0) return;

    // 选择定位时间最短的启用反炮兵单位
    activeCbUnits.sort((a, b) => {
      const ta =
        this.unitTemplates.get(a.templateId)?.counterBatterySpec?.locateTimeSec ??
        999;
      const tb =
        this.unitTemplates.get(b.templateId)?.counterBatterySpec?.locateTimeSec ??
        999;
      return ta - tb;
    });

    const bestCb = activeCbUnits[0];
    const locateTimeSec =
      this.unitTemplates.get(bestCb.templateId)?.counterBatterySpec
        ?.locateTimeSec ?? 5;

    const existing = this.state.counterBatteryTracks.find(
      (t) =>
        t.detectorFaction === detectorFaction &&
        t.enemyArtilleryUnitId === firingArtillery.id
    );

    if (existing) {
      if (existing.located) {
        // 已定位目标再次开炮：刷新坐标并允许再次触发反炮兵打击
        existing.detectedPosition = { ...firingArtillery.position };
        existing.expireSec = 14;
        existing.autoStrikeTriggered = false;
      }
    } else {
      this.state.counterBatteryTracks.push({
        id: `cb_${this.state.tick}_${firingArtillery.id}`,
        detectorFaction,
        counterBatteryUnitId: bestCb.id,
        enemyArtilleryUnitId: firingArtillery.id,
        detectedPosition: { ...firingArtillery.position },
        remainingLocateSec: locateTimeSec,
        located: false,
        autoStrikeTriggered: false,
        expireSec: 14,
      });
    }
  }

  /**
   * 循环制攻击结算：
   * 1. 锁存本帧开始时所有单位的生命值快照 (tickStartHp)
   * 2. 所有就绪武器在循环开始时依据 tickStartHp 计算伤害并写入待结算队列
   * 3. 全部单位结算完毕后统一扣血，确保同帧互射完全不受先后遍历顺序影响
   */
  private resolveCombatCycles(): void {
    const tickStartHp = new Map<string, number>();
    for (const u of this.state.units) {
      if (u.alive) tickStartHp.set(u.id, u.hp);
    }

    const sharedRedVision = this.computeFactionSharedDetectedEnemies('red');
    const sharedBlueVision = this.computeFactionSharedDetectedEnemies('blue');

    const pendingUnitDamage = new Map<string, number>();
    const pendingFortDamage = new Map<string, number>();
    const pendingStrongpointDamage = new Map<string, number>();

    const addDamage = (map: Map<string, number>, id: string, dmg: number) => {
      if (dmg <= 0) return;
      map.set(id, (map.get(id) ?? 0) + dmg);
    };

    for (const attacker of this.state.units) {
      if (!attacker.alive) continue;
      const attackerTpl = this.unitTemplates.get(attacker.templateId);
      if (!attackerTpl) continue;

      const startHp = tickStartHp.get(attacker.id) ?? attacker.hp;
      // int[发起攻击单位当前生命] / 发起攻击单位总生命
      const hpRatio = Math.floor(Math.max(0, startHp)) / Math.max(1, attacker.maxHp);
      const logisticsEff =
        this.state.factions[attacker.faction].logisticsEfficiency;

      // 判断攻击者可见的敌方单位集合：
      // 若攻击者处于 active 启用状态，可共享参谋部侦察网；
      // 若处于静默/被压制/失联状态，只能自动攻击能被其自身发现的目标！
      const canUseSharedNetwork = attacker.commsState === 'active';
      const sharedSet =
        attacker.faction === 'red' ? sharedRedVision : sharedBlueVision;

      for (const wState of attacker.weapons) {
        const wTpl = this.weaponTemplates.get(wState.weaponId);
        if (!wTpl) continue;

        if (wState.cycleCooldownSec > 0) {
          wState.cycleCooldownSec = Math.max(0, wState.cycleCooldownSec - this.dt);
        }

        if (wState.reloadRemainingSec > 0) {
          wState.reloadRemainingSec = Math.max(
            0,
            wState.reloadRemainingSec - this.dt * logisticsEff
          );
          if (wState.reloadRemainingSec <= 0) {
            wState.ammoRemaining = wTpl.totalAmmo;
          }
          continue;
        }

        if (wState.ammoRemaining <= 0) {
          wState.reloadRemainingSec = Math.max(0.1, wTpl.reloadTimeSec);
          continue;
        }

        if (wState.cycleCooldownSec > 0) {
          continue;
        }

        // 寻找本次循环打击目标
        const targetResolution = this.selectWeaponTarget(
          attacker,
          attackerTpl,
          wTpl,
          canUseSharedNetwork ? sharedSet : null
        );

        if (!targetResolution) {
          continue;
        }

        // 启动一次新的攻击循环并在循环开始瞬间结算伤害！
        wState.ammoRemaining -= 1;
        wState.cycleCooldownSec = Math.max(this.dt, wTpl.cycleTimeSec);
        if (wState.ammoRemaining <= 0) {
          wState.reloadRemainingSec = Math.max(0.1, wTpl.reloadTimeSec);
        }
        attacker.combatExposureSec = Math.max(attacker.combatExposureSec, 4.0);
        attacker.headingRad = Math.atan2(
          targetResolution.aimPoint.y - attacker.position.y,
          targetResolution.aimPoint.x - attacker.position.x
        );

        // 若为远程火力单位开火，触发敌方启用状态反炮兵雷达的定位流程
        if (attackerTpl.isLongRangeArtillery) {
          this.triggerEnemyCounterBatteryDetection(attacker);
        }

        if (wTpl.damageCategory === 'single') {
          if (targetResolution.kind === 'unit') {
            const victim = targetResolution.unit;
            const victimTpl = this.unitTemplates.get(victim.templateId);
            const res = clamp(
              victimTpl?.resistances[wTpl.damageTypeId] ?? 0,
              0,
              1
            );
            const dmg = wTpl.damage * (1 - res) * hpRatio;
            addDamage(pendingUnitDamage, victim.id, dmg);
          } else if (targetResolution.kind === 'fortification') {
            const mapFort = this.map.fortifications.find(
              (f) => f.id === targetResolution.fort.id
            );
            const res = clamp(
              mapFort?.resistances[wTpl.damageTypeId] ?? 0,
              0,
              1
            );
            const dmg = wTpl.damage * (1 - res) * hpRatio;
            addDamage(pendingFortDamage, targetResolution.fort.id, dmg);
          } else if (targetResolution.kind === 'strongpoint') {
            const mapSp = this.map.strongpoints.find(
              (s) => s.id === targetResolution.sp.id
            );
            const res = clamp(
              mapSp?.resistances[wTpl.damageTypeId] ?? 0,
              0,
              1
            );
            const dmg = wTpl.damage * (1 - res) * hpRatio;
            addDamage(pendingStrongpointDamage, targetResolution.sp.id, dmg);
          }

          this.pushEffect({
            type: 'shot',
            from: { ...attacker.position },
            to: { ...targetResolution.aimPoint },
            damageCategory: 'single',
            faction: attacker.faction,
          });
        } else {
          // 范围伤害：对范围内所有敌方单体造成同类型、同大小的基础伤害，并按各自抗性减免
          const impact = targetResolution.aimPoint;
          const radius = Math.max(10, wTpl.blastRadiusMeters);
          let anyJammedOverlap = false;

          for (const victim of this.state.units) {
            if (!victim.alive || victim.faction === attacker.faction) continue;
            if (distance(victim.position, impact) <= radius) {
              const victimTpl = this.unitTemplates.get(victim.templateId);
              const res = clamp(
                victimTpl?.resistances[wTpl.damageTypeId] ?? 0,
                0,
                1
              );
              let dmg = wTpl.damage * (1 - res) * hpRatio;
              // 远程火力打击伤害范围与电子干扰重叠的区域，伤害减免 99%
              if (
                attackerTpl.isLongRangeArtillery &&
                this.isPointInActiveJammingZone(victim.position)
              ) {
                dmg *= 0.01;
                anyJammedOverlap = true;
              }
              addDamage(pendingUnitDamage, victim.id, dmg);
            }
          }

          for (const fort of this.state.fortifications) {
            if (fort.destroyed || fort.faction === attacker.faction) continue;
            if (distance(fort.position, impact) <= radius + fort.radiusMeters * 0.6) {
              const mapFort = this.map.fortifications.find((f) => f.id === fort.id);
              const res = clamp(
                mapFort?.resistances[wTpl.damageTypeId] ?? 0,
                0,
                1
              );
              let dmg = wTpl.damage * (1 - res) * hpRatio;
              if (
                attackerTpl.isLongRangeArtillery &&
                this.isPointInActiveJammingZone(fort.position)
              ) {
                dmg *= 0.01;
                anyJammedOverlap = true;
              }
              addDamage(pendingFortDamage, fort.id, dmg);
            }
          }

          if (attacker.faction === 'red') {
            for (const sp of this.state.strongpoints) {
              if (sp.destroyed) continue;
              if (distance(sp.position, impact) <= radius + sp.radiusMeters * 0.6) {
                const mapSp = this.map.strongpoints.find((s) => s.id === sp.id);
                const res = clamp(
                  mapSp?.resistances[wTpl.damageTypeId] ?? 0,
                  0,
                  1
                );
                let dmg = wTpl.damage * (1 - res) * hpRatio;
                if (
                  attackerTpl.isLongRangeArtillery &&
                  this.isPointInActiveJammingZone(sp.position)
                ) {
                  dmg *= 0.01;
                  anyJammedOverlap = true;
                }
                addDamage(pendingStrongpointDamage, sp.id, dmg);
              }
            }
          }

          this.pushEffect({
            type: attackerTpl.isLongRangeArtillery
              ? 'artillery_shell'
              : 'explosion',
            from: { ...attacker.position },
            to: { ...impact },
            radiusMeters: radius,
            damageCategory: 'area',
            jammedReduction: anyJammedOverlap,
            faction: attacker.faction,
          });
        }
      }
    }

    // 同步结算全部扣血
    for (const [unitId, dmg] of pendingUnitDamage.entries()) {
      const u = this.state.units.find((x) => x.id === unitId);
      if (!u || !u.alive) continue;
      u.hp = Math.max(0, u.hp - dmg);
      if (u.hp <= 0) {
        u.hp = 0;
        u.alive = false;
        if (u.ew) u.ew.state = 'off';
      }
    }

    for (const [fortId, dmg] of pendingFortDamage.entries()) {
      const f = this.state.fortifications.find((x) => x.id === fortId);
      if (!f || f.destroyed) continue;
      f.hp = Math.max(0, f.hp - dmg);
      if (f.hp <= 0) {
        f.hp = 0;
        f.destroyed = true;
      }
    }

    for (const [spId, dmg] of pendingStrongpointDamage.entries()) {
      const sp = this.state.strongpoints.find((x) => x.id === spId);
      if (!sp || sp.destroyed) continue;
      sp.hp = Math.max(0, sp.hp - dmg);
      if (sp.hp <= 0) {
        sp.hp = 0;
        sp.destroyed = true;
      }
    }
  }

  private selectWeaponTarget(
    attacker: UnitRuntimeState,
    attackerTpl: UnitTemplate,
    weapon: WeaponTemplate,
    sharedDetectedSet: Set<string> | null
  ):
    | { kind: 'ground'; aimPoint: Vec2 }
    | { kind: 'unit'; unit: UnitRuntimeState; aimPoint: Vec2 }
    | { kind: 'fortification'; fort: FortificationRuntimeState; aimPoint: Vec2 }
    | { kind: 'strongpoint'; sp: StrongpointRuntimeState; aimPoint: Vec2 }
    | null {
    const canSeeEnemyUnit = (enemy: UnitRuntimeState): boolean => {
      if (sharedDetectedSet && sharedDetectedSet.has(enemy.id)) return true;
      return this.canUnitDetectEnemy(attacker, enemy);
    };

    const canSeeEnemyStructure = (pos: Vec2, radiusMeters: number): boolean => {
      const structureRd = Math.max(24, radiusMeters * 0.32);
      const checkObserver = (obs: UnitRuntimeState): boolean => {
        const obsTpl = this.unitTemplates.get(obs.templateId);
        if (!obsTpl) return false;
        const d = distance(obs.position, pos);
        if (d <= 1e-6) return true;
        return (structureRd * obsTpl.reconRadiusMeters) / d > 1;
      };
      if (checkObserver(attacker)) return true;
      if (sharedDetectedSet) {
        for (const u of this.state.units) {
          if (
            u.alive &&
            u.faction === attacker.faction &&
            u.commsState === 'active' &&
            checkObserver(u)
          ) {
            return true;
          }
        }
      }
      return false;
    };

    const isTargetBlockedForLongRange = (pos: Vec2): boolean => {
      return (
        attackerTpl.isLongRangeArtillery &&
        this.isPointInActiveJammingZone(pos)
      );
    };

    // 1. 显式轰击地面指令
    if (attacker.order.type === 'attack_ground' && weapon.damageCategory === 'area') {
      const tgt = attacker.order.target;
      if (isTargetBlockedForLongRange(tgt)) {
        return null;
      }
      if (distance(attacker.position, tgt) <= weapon.rangeMeters) {
        return { kind: 'ground', aimPoint: tgt };
      }
      return null;
    }

    // 2. 显式指定目标实体攻击
    if (attacker.order.type === 'attack_unit') {
      const tid = attacker.order.targetId;
      const enemyUnit = this.state.units.find(
        (x) => x.id === tid && x.alive && x.faction !== attacker.faction
      );
      if (
        enemyUnit &&
        canSeeEnemyUnit(enemyUnit) &&
        !isTargetBlockedForLongRange(enemyUnit.position) &&
        distance(attacker.position, enemyUnit.position) <= weapon.rangeMeters
      ) {
        return {
          kind: 'unit',
          unit: enemyUnit,
          aimPoint: enemyUnit.position,
        };
      }

      const fort = this.state.fortifications.find(
        (f) => f.id === tid && !f.destroyed && f.faction !== attacker.faction
      );
      if (
        fort &&
        canSeeEnemyStructure(fort.position, fort.radiusMeters) &&
        !isTargetBlockedForLongRange(fort.position) &&
        distance(attacker.position, fort.position) <=
          weapon.rangeMeters + fort.radiusMeters * 0.5
      ) {
        return { kind: 'fortification', fort, aimPoint: fort.position };
      }

      if (attacker.faction === 'red') {
        const sp = this.state.strongpoints.find(
          (s) => s.id === tid && !s.destroyed
        );
        if (
          sp &&
          canSeeEnemyStructure(sp.position, sp.radiusMeters) &&
          !isTargetBlockedForLongRange(sp.position) &&
          distance(attacker.position, sp.position) <=
            weapon.rangeMeters + sp.radiusMeters * 0.5
        ) {
          return { kind: 'strongpoint', sp, aimPoint: sp.position };
        }
      }
    }

    // 3. 自动索敌：攻击射程内最近的可发现敌方单位 -> 已侦察发现的战略据点 -> 已侦察发现的敌方工事
    let bestUnit: UnitRuntimeState | null = null;
    let bestDist = Infinity;

    for (const enemy of this.state.units) {
      if (!enemy.alive || enemy.faction === attacker.faction) continue;
      if (!canSeeEnemyUnit(enemy)) continue;
      if (isTargetBlockedForLongRange(enemy.position)) continue;
      const d = distance(attacker.position, enemy.position);
      if (d <= weapon.rangeMeters && d < bestDist) {
        bestDist = d;
        bestUnit = enemy;
      }
    }

    if (bestUnit) {
      return { kind: 'unit', unit: bestUnit, aimPoint: bestUnit.position };
    }

    if (attacker.faction === 'red') {
      for (const sp of this.state.strongpoints) {
        if (sp.destroyed) continue;
        if (!canSeeEnemyStructure(sp.position, sp.radiusMeters)) continue;
        if (isTargetBlockedForLongRange(sp.position)) continue;
        const d = distance(attacker.position, sp.position);
        if (d <= weapon.rangeMeters + sp.radiusMeters * 0.5) {
          return { kind: 'strongpoint', sp, aimPoint: sp.position };
        }
      }
    }

    for (const fort of this.state.fortifications) {
      if (fort.destroyed || fort.faction !== (attacker.faction === 'red' ? 'blue' : 'red')) {
        continue;
      }
      if (!canSeeEnemyStructure(fort.position, fort.radiusMeters)) continue;
      if (isTargetBlockedForLongRange(fort.position)) continue;
      const d = distance(attacker.position, fort.position);
      if (d <= weapon.rangeMeters + fort.radiusMeters * 0.5) {
        return { kind: 'fortification', fort, aimPoint: fort.position };
      }
    }

    return null;
  }

  private updateFortificationCapture(): void {
    for (const fort of this.state.fortifications) {
      if (fort.destroyed) continue;
      const capRadius = fort.radiusMeters + 25;
      let redPresent = false;
      let bluePresent = false;

      for (const u of this.state.units) {
        if (!u.alive) continue;
        if (distance(u.position, fort.position) <= capRadius) {
          if (u.faction === 'red') redPresent = true;
          else bluePresent = true;
        }
      }

      if (redPresent && !bluePresent && fort.faction !== 'red') {
        if (fort.capturingFaction !== 'red') {
          fort.capturingFaction = 'red';
          fort.captureProgressSec = 0;
        }
        fort.captureProgressSec += this.dt;
        if (fort.captureProgressSec >= fort.captureTimeSec) {
          fort.faction = 'red';
          fort.capturingFaction = null;
          fort.captureProgressSec = 0;
        }
      } else if (bluePresent && !redPresent && fort.faction !== 'blue') {
        if (fort.capturingFaction !== 'blue') {
          fort.capturingFaction = 'blue';
          fort.captureProgressSec = 0;
        }
        fort.captureProgressSec += this.dt;
        if (fort.captureProgressSec >= fort.captureTimeSec) {
          fort.faction = 'blue';
          fort.capturingFaction = null;
          fort.captureProgressSec = 0;
        }
      } else if (!redPresent && !bluePresent) {
        fort.captureProgressSec = Math.max(0, fort.captureProgressSec - this.dt * 0.5);
        if (fort.captureProgressSec <= 0) {
          fort.capturingFaction = null;
        }
      }
    }
  }

  private checkVictoryConditions(): void {
    if (this.state.status !== 'running') return;

    const hasStrongpoints = this.state.strongpoints.length > 0;
    const allStrongpointsDestroyed =
      hasStrongpoints && this.state.strongpoints.every((sp) => sp.destroyed);

    if (allStrongpointsDestroyed) {
      this.state.status = 'finished';
      this.state.winner = 'red';
      this.state.winReason = '红方在规定时间内摧毁了战略据点！';
      return;
    }

    if (this.state.elapsedSec >= this.map.timeLimitSec) {
      this.state.status = 'finished';
      this.state.winner = 'blue';
      this.state.winReason = '规定时间结束，蓝方成功守住战略据点！';
    }
  }

  /**
   * 生成经过通信静默规则与侦察迷雾过滤后的客户端视图（支持红方视角、蓝方视角、上帝视角）
   */
  public getFilteredView(perspective: Faction | 'god'): PlayerFilteredGameView {
    if (perspective === 'god') {
      const ownRoster: FilteredOwnUnitRosterItem[] = this.state.units.map((u) => {
        const tpl = this.unitTemplates.get(u.templateId);
        return {
          id: u.id,
          templateId: u.templateId,
          faction: u.faction,
          alive: u.alive,
          commsState: u.commsState,
          reconnectAttemptsUsed: u.reconnectAttemptsUsed,
          bandwidthCostMbps: tpl ? tpl.communicationBandwidthMbps : 0,
          telemetry: deepClone(u),
        };
      });

      return {
        perspective: 'god',
        tick: this.state.tick,
        elapsedSec: this.state.elapsedSec,
        remainingSec: this.state.remainingSec,
        status: this.state.status,
        winner: this.state.winner,
        winReason: this.state.winReason,
        ownSummary: deepClone(this.state.factions.red),
        enemyFullBandSuppressionActive:
          this.state.factions.blue.fullBandSuppressionActive,
        ownRoster,
        visibleOwnUnits: deepClone(this.state.units.filter((u) => u.alive)),
        detectedEnemyUnits: [],
        fortifications: deepClone(this.state.fortifications),
        strongpoints: deepClone(this.state.strongpoints),
        counterBatteryTracks: deepClone(this.state.counterBatteryTracks),
        recentEffects: deepClone(this.state.recentEffects),
      };
    }

    const enemyFaction: Faction = perspective === 'red' ? 'blue' : 'red';
    const ownUnits = this.state.units.filter((u) => u.faction === perspective);

    // 静默 / 被压制重连 / 失联 / 手动重连中的单位：玩家无法获取单位的所有实时遥测信息（位置、生命值等）！
    const ownRoster: FilteredOwnUnitRosterItem[] = ownUnits.map((u) => {
      const tpl = this.unitTemplates.get(u.templateId);
      const canReceiveTelemetry = u.alive && u.commsState === 'active';
      return {
        id: u.id,
        templateId: u.templateId,
        faction: u.faction,
        alive: canReceiveTelemetry ? true : u.commsState === 'active' ? u.alive : true,
        commsState: u.commsState,
        reconnectAttemptsUsed: u.reconnectAttemptsUsed,
        bandwidthCostMbps: tpl ? tpl.communicationBandwidthMbps : 0,
        telemetry: canReceiveTelemetry ? deepClone(u) : null,
      };
    });

    const visibleOwnUnits = deepClone(
      ownUnits.filter((u) => u.alive && u.commsState === 'active')
    );

    const detectedIds = this.computeFactionSharedDetectedEnemies(perspective);
    const locatedByCbIds = new Set(
      this.state.counterBatteryTracks
        .filter((t) => t.detectorFaction === perspective && t.located)
        .map((t) => t.enemyArtilleryUnitId)
    );

    const detectedEnemyUnits: PerceivedEnemyUnit[] = this.state.units
      .filter((u) => u.alive && u.faction === enemyFaction && detectedIds.has(u.id))
      .map((u) => ({
        id: u.id,
        templateId: u.templateId,
        faction: u.faction,
        position: { ...u.position },
        headingRad: u.headingRad,
        hp: u.hp,
        maxHp: u.maxHp,
        posture: u.posture,
        ewActive:
          u.ew && u.ew.state === 'active'
            ? {
                directionRad: u.ew.directionRad,
                angleDeg: u.ew.angleDeg,
                radiusMeters: u.ew.radiusMeters,
              }
            : undefined,
        locatedByCounterBattery: locatedByCbIds.has(u.id),
      }));

    // 过滤特效：仅显示己方可见区域附近的战斗特效
    const visibleEffects = this.state.recentEffects.filter((fx) => {
      if (fx.faction === perspective) {
        return visibleOwnUnits.some(
          (ou) =>
            (fx.from && distance(ou.position, fx.from) < 1200) ||
            distance(ou.position, fx.to) < 1200
        );
      }
      return visibleOwnUnits.some((ou) => distance(ou.position, fx.to) < 1200);
    });

    return {
      perspective,
      tick: this.state.tick,
      elapsedSec: this.state.elapsedSec,
      remainingSec: this.state.remainingSec,
      status: this.state.status,
      winner: this.state.winner,
      winReason: this.state.winReason,
      ownSummary: deepClone(this.state.factions[perspective]),
      enemyFullBandSuppressionActive:
        this.state.factions[enemyFaction].fullBandSuppressionActive,
      ownRoster,
      visibleOwnUnits,
      detectedEnemyUnits,
      fortifications: deepClone(this.state.fortifications),
      strongpoints: deepClone(this.state.strongpoints),
      counterBatteryTracks: deepClone(
        this.state.counterBatteryTracks.filter(
          (t) => t.detectorFaction === perspective
        )
      ),
      recentEffects: deepClone(visibleEffects),
    };
  }
}

/** 校验某阵营在参谋部约束下的配兵方案是否合法 */
export function validateFactionLoadout(
  hqId: string,
  templateIds: string[],
  attributes: AttributeBundle
): {
  valid: boolean;
  errors: string[];
  totals: {
    organization: number;
    training: number;
    logistics: number;
    dynamicLogistics: number;
    bandwidth: number;
  };
} {
  const hq = attributes.headquarters.find((h) => h.id === hqId);
  const errors: string[] = [];
  const totals = {
    organization: 0,
    training: 0,
    logistics: 0,
    dynamicLogistics: 0,
    bandwidth: 0,
  };

  if (!hq) {
    return { valid: false, errors: ['未找到所选参谋部'], totals };
  }

  for (const tid of templateIds) {
    const u = attributes.units.find((x) => x.id === tid);
    if (!u) {
      errors.push(`未知单位模板: ${tid}`);
      continue;
    }
    totals.organization += u.organizationCost;
    totals.training += u.trainingCost;
    totals.logistics += u.logisticsCost;
    totals.dynamicLogistics += u.dynamicLogisticsCost;
    totals.bandwidth += u.communicationBandwidthMbps;
  }

  if (templateIds.length === 0) {
    errors.push('至少需要部署 1 个作战单位');
  }
  if (totals.organization > hq.maxOrganization) {
    errors.push(
      `占用编制 (${totals.organization}) 超出参谋部上限 (${hq.maxOrganization})`
    );
  }
  if (totals.training > hq.maxTrainingPoints) {
    errors.push(
      `培养点数 (${totals.training}) 超出参谋部上限 (${hq.maxTrainingPoints})`
    );
  }
  if (totals.logistics > hq.maxLogisticsPoints) {
    errors.push(
      `后勤点数 (${totals.logistics}) 超出参谋部上限 (${hq.maxLogisticsPoints})`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    totals,
  };
}
