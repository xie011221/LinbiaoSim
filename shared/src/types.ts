export type Faction = 'red' | 'blue';

export interface Vec2 {
  x: number;
  y: number;
}

export interface RectZone {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ==================== 数值模板：伤害类型与武器 ====================

export interface DamageType {
  id: string;
  name: string;
}

export type DamageCategory = 'single' | 'area';

export interface WeaponTemplate {
  id: string;
  name: string;
  damageTypeId: string;
  damageCategory: DamageCategory;
  /** 范围伤害半径 (m)，单体伤害时为 0 */
  blastRadiusMeters: number;
  damage: number;
  /** 射程 (m) */
  rangeMeters: number;
  /** 循环时间 (s) */
  cycleTimeSec: number;
  /** 重新装填时间 (s) */
  reloadTimeSec: number;
  /** 总弹药数量 */
  totalAmmo: number;
  /** 补给动态后勤消耗 */
  resupplyDynamicLogisticsCost: number;
}

// ==================== 数值模板：几何单位图标 ====================

export type IconPrimitiveType =
  | 'rect'
  | 'circle'
  | 'triangle'
  | 'diamond'
  | 'line'
  | 'cross';

export type IconColorRole = 'faction' | 'factionLight' | 'white' | 'dark' | 'accent' | 'none';

export interface UnitIconShape {
  id: string;
  type: IconPrimitiveType;
  /** 归一化画布坐标 0~100 */
  x: number;
  y: number;
  width: number;
  height: number;
  /** line 终点坐标 (0~100) */
  x2?: number;
  y2?: number;
  rotationDeg?: number;
  fill: IconColorRole;
  stroke: IconColorRole;
  strokeWidth: number;
}

export interface UnitIconSpec {
  shapes: UnitIconShape[];
}

// ==================== 数值模板：参谋部 ====================

export interface HeadquartersTemplate {
  id: string;
  name: string;
  /** 总编制数 */
  maxOrganization: number;
  /** 总培养点数 */
  maxTrainingPoints: number;
  /** 总后勤点数 */
  maxLogisticsPoints: number;
  /** 动态后勤能力 */
  dynamicLogisticsCapacity: number;
  /** 通信带宽 (Mbps) */
  communicationBandwidthMbps: number;
}

// ==================== 数值模板：作战单位 ====================

export interface DetectionRadiusSpec {
  /** 隐蔽发现半径 (m) */
  concealed: number;
  /** 解除隐蔽发现半径 (m) */
  unconcealed: number;
  /** 作战发现半径 (m) */
  combat: number;
}

export interface ElectronicWarfareSpec {
  enabled: boolean;
  /** 最大干扰半径 (m) */
  maxJammingRadiusMeters: number;
  /** 最大干扰角度 (deg) */
  maxJammingAngleDeg: number;
  /** 最小干扰角度 (deg) */
  minJammingAngleDeg: number;
  /** 最大功率下干扰时间 (s) */
  maxPowerDurationSec: number;
  /** 预热时间 (s) */
  warmupTimeSec: number;
}

export interface CounterBatterySpec {
  enabled: boolean;
  /** 定位时间 (s) */
  locateTimeSec: number;
}

export interface UnitTemplate {
  id: string;
  name: string;
  /** 占用编制 */
  organizationCost: number;
  /** 培养点数 */
  trainingCost: number;
  /** 后勤点数 */
  logisticsCost: number;
  /** 动态后勤消耗 */
  dynamicLogisticsCost: number;
  /** 携带武器列表（同一单位可携带多种武器，互不冲突） */
  weaponIds: string[];
  /** 防御抗性 (0-1)，键为 DamageType.id，缺省为 0 */
  resistances: Record<string, number>;
  /** 发现半径 (m) */
  detectionRadius: DetectionRadiusSpec;
  /** 侦察半径 (m) */
  reconRadiusMeters: number;
  /** 通信带宽 (Mbps) */
  communicationBandwidthMbps: number;
  /** 生命值 */
  maxHp: number;
  /** 机动速度 (m/s) */
  moveSpeedMps: number;
  /** 单位几何图标 */
  icon: UnitIconSpec;
  /** 电子干扰单位特有属性 */
  ewSpec?: ElectronicWarfareSpec;
  /** 反炮兵单位特有属性 */
  counterBatterySpec?: CounterBatterySpec;
  /** 远程火力单位特有属性（仅用于判定是否属于远程火力单位） */
  isLongRangeArtillery: boolean;
}

export interface AttributeBundle {
  version: number;
  updatedAt: string;
  damageTypes: DamageType[];
  weapons: WeaponTemplate[];
  headquarters: HeadquartersTemplate[];
  units: UnitTemplate[];
}

// ==================== 地图与地形元素 ====================

export interface RoadElement {
  id: string;
  name: string;
  points: Vec2[];
  /** 公路宽度 (m) */
  widthMeters: number;
}

export interface RiverElement {
  id: string;
  name: string;
  points: Vec2[];
  /** 河流宽度 (m) */
  widthMeters: number;
}

export type TerrainAreaType = 'swamp' | 'forest';

export interface TerrainPolygonElement {
  id: string;
  name: string;
  type: TerrainAreaType;
  points: Vec2[];
}

export interface FortificationElement {
  id: string;
  name: string;
  position: Vec2;
  radiusMeters: number;
  maxHp: number;
  initialFaction: Faction | 'neutral';
  /** 占领所需时间 (s) */
  captureTimeSec: number;
  /** 工事内友军额外伤害减免 (0~0.8) */
  coverBonus: number;
  resistances: Record<string, number>;
}

export interface StrongpointElement {
  id: string;
  name: string;
  position: Vec2;
  radiusMeters: number;
  maxHp: number;
  resistances: Record<string, number>;
}

export interface TerrainSpeedMultipliers {
  plain: number;
  road: number;
  swamp: number;
  forest: number;
}

export interface MapData {
  id: string;
  name: string;
  /** 地图宽度 (m) */
  widthMeters: number;
  /** 地图高度 (m) */
  heightMeters: number;
  /** 规定对局时间 (s) */
  timeLimitSec: number;
  /** 地图的基础移动速度系数 (无量纲倍率，作用于全部单位机动速度；平地基准倍率) */
  baseSpeedMultiplier: number;
  /** 各基本地形相对移动速度倍率 */
  terrainSpeedMultipliers: TerrainSpeedMultipliers;
  /** 通信重连时间 (s)：单次尝试联系/重连耗时 */
  reconnectDurationSec: number;
  /** 自动重连次数上限 */
  maxReconnectAttempts: number;
  /** 两次重连等待间隔 (s) */
  reconnectIntervalSec: number;
  /** 全频段电子压制带宽损失 (Mbps) */
  fullBandSuppressionBandwidthLossMbps: number;
  redDeployZone: RectZone;
  blueDeployZone: RectZone;
  roads: RoadElement[];
  rivers: RiverElement[];
  terrains: TerrainPolygonElement[];
  fortifications: FortificationElement[];
  strongpoints: StrongpointElement[];
}

// ==================== 对局运行时状态 ====================

/**
 * 单位通信状态：
 * - active: 启用状态，消耗带宽，可指挥、回传自身信息与侦察视野
 * - silent: 玩家主动设为静默，不消耗带宽，不可指挥、不回传任何信息，继续执行原指令与自动攻击
 * - jammed_reconnecting: 被电子压制等效静默，参谋部自动尝试重连中（仍占用通信带宽，直到重连次数达上限转为 lost）
 * - lost: 重连达上限后的失联状态（已释放带宽，需玩家手动重连）
 * - manual_reconnecting: 玩家对失联单位发起手动联系中（消耗带宽，计时结束若未被压制则恢复 active，否则退回 lost）
 */
export type RadioCommsState =
  | 'active'
  | 'silent'
  | 'jammed_reconnecting'
  | 'lost'
  | 'manual_reconnecting';

export type DetectionPosture = 'concealed' | 'unconcealed' | 'combat';

export type EwOperatingState = 'off' | 'warming_up' | 'active';

export interface WeaponRuntimeState {
  slotIndex: number;
  weaponId: string;
  ammoRemaining: number;
  /** 距离下一次攻击循环开始结算的剩余冷却时间 (s) */
  cycleCooldownSec: number;
  /** 重新装填剩余时间 (s)，>0 表示正在补给装填 */
  reloadRemainingSec: number;
}

export interface EwRuntimeState {
  state: EwOperatingState;
  directionRad: number;
  angleDeg: number;
  radiusMeters: number;
  warmupRemainingSec: number;
  /** 剩余最大功率等效干扰时间 (s) */
  energySecRemaining: number;
}

export type UnitOrder =
  | { type: 'hold' }
  | { type: 'move'; target: Vec2; path: Vec2[] }
  | { type: 'attack_unit'; targetId: string; path: Vec2[] }
  | { type: 'attack_ground'; target: Vec2 };

export interface UnitRuntimeState {
  id: string;
  templateId: string;
  faction: Faction;
  position: Vec2;
  headingRad: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  /** 玩家是否开启隐蔽姿态（静止且未开火时生效为 concealed） */
  concealmentRequested: boolean;
  /** 作战暴露剩余时间 (s)，开火或干扰后一段时间内发现半径处于 combat */
  combatExposureSec: number;
  posture: DetectionPosture;
  commsState: RadioCommsState;
  reconnectAttemptsUsed: number;
  reconnectTimerSec: number;
  order: UnitOrder;
  weapons: WeaponRuntimeState[];
  ew?: EwRuntimeState;
}

export interface FortificationRuntimeState {
  id: string;
  name: string;
  position: Vec2;
  radiusMeters: number;
  hp: number;
  maxHp: number;
  destroyed: boolean;
  faction: Faction | 'neutral';
  capturingFaction: Faction | null;
  captureProgressSec: number;
  captureTimeSec: number;
  coverBonus: number;
}

export interface StrongpointRuntimeState {
  id: string;
  name: string;
  position: Vec2;
  radiusMeters: number;
  hp: number;
  maxHp: number;
  destroyed: boolean;
}

export interface CounterBatteryTrack {
  id: string;
  /** 侦测方（拥有反炮兵单位的一方） */
  detectorFaction: Faction;
  counterBatteryUnitId: string;
  enemyArtilleryUnitId: string;
  /** 敌方开火瞬间或当前被锁定的位置 */
  detectedPosition: Vec2;
  remainingLocateSec: number;
  located: boolean;
  autoStrikeTriggered: boolean;
  expireSec: number;
}

export interface CombatEffectEvent {
  id: string;
  tick: number;
  type: 'shot' | 'explosion' | 'artillery_shell' | 'jam_blocked' | 'counter_battery_ping';
  from?: Vec2;
  to: Vec2;
  radiusMeters?: number;
  damageCategory?: DamageCategory;
  jammedReduction?: boolean;
  faction: Faction;
}

export interface FactionRuntimeSummary {
  faction: Faction;
  hqId: string;
  fullBandSuppressionActive: boolean;
  maxBandwidthMbps: number;
  effectiveMaxBandwidthMbps: number;
  usedBandwidthMbps: number;
  dynamicLogisticsCapacity: number;
  currentDynamicLogisticsLoad: number;
  logisticsEfficiency: number;
}

export interface FullGameStateSnapshot {
  tick: number;
  elapsedSec: number;
  remainingSec: number;
  status: 'running' | 'finished';
  winner: Faction | null;
  winReason: string | null;
  rngState: number;
  factions: Record<Faction, FactionRuntimeSummary>;
  units: UnitRuntimeState[];
  fortifications: FortificationRuntimeState[];
  strongpoints: StrongpointRuntimeState[];
  counterBatteryTracks: CounterBatteryTrack[];
  recentEffects: CombatEffectEvent[];
}

// ==================== 视野与静默过滤后的客户端视图 ====================

export interface FilteredOwnUnitRosterItem {
  id: string;
  templateId: string;
  faction: Faction;
  alive: boolean;
  commsState: RadioCommsState;
  reconnectAttemptsUsed: number;
  bandwidthCostMbps: number;
  /** 仅当 commsState === 'active' 时才可获取遥测信息；静默/被压制/失联时为 null */
  telemetry: UnitRuntimeState | null;
}

export interface PerceivedEnemyUnit {
  id: string;
  templateId: string;
  faction: Faction;
  position: Vec2;
  headingRad: number;
  hp: number;
  maxHp: number;
  posture: DetectionPosture;
  ewActive?: {
    directionRad: number;
    angleDeg: number;
    radiusMeters: number;
  };
  locatedByCounterBattery?: boolean;
}

export interface PlayerFilteredGameView {
  perspective: Faction | 'god';
  tick: number;
  elapsedSec: number;
  remainingSec: number;
  status: 'running' | 'finished';
  winner: Faction | null;
  winReason: string | null;
  ownSummary: FactionRuntimeSummary;
  enemyFullBandSuppressionActive: boolean;
  /** 己方全部编制名册（静默/被压制/失联单位仅显示名册与通信状态，telemetry 为 null） */
  ownRoster: FilteredOwnUnitRosterItem[];
  /** 当前界面可见的单位实体（上帝视角为全部存活单位；玩家视角为己方 active 单位） */
  visibleOwnUnits: UnitRuntimeState[];
  /** 当前被己方 active 单位侦察发现（或反炮兵已定位）的敌方单位 */
  detectedEnemyUnits: PerceivedEnemyUnit[];
  fortifications: FortificationRuntimeState[];
  strongpoints: StrongpointRuntimeState[];
  counterBatteryTracks: CounterBatteryTrack[];
  recentEffects: CombatEffectEvent[];
}

// ==================== 玩家操作指令（逐帧记录） ====================

export type GameCommand =
  | {
      type: 'issue_move';
      faction: Faction;
      unitIds: string[];
      target: Vec2;
    }
  | {
      type: 'issue_attack_unit';
      faction: Faction;
      unitIds: string[];
      targetUnitId: string;
    }
  | {
      type: 'issue_attack_ground';
      faction: Faction;
      unitIds: string[];
      target: Vec2;
    }
  | {
      type: 'issue_hold';
      faction: Faction;
      unitIds: string[];
    }
  | {
      type: 'set_radio_state';
      faction: Faction;
      unitId: string;
      mode: 'active' | 'silent' | 'reconnect';
    }
  | {
      type: 'set_concealment';
      faction: Faction;
      unitIds: string[];
      concealed: boolean;
    }
  | {
      type: 'configure_ew';
      faction: Faction;
      unitId: string;
      enabled: boolean;
      directionRad: number;
      angleDeg: number;
      radiusMeters: number;
    }
  | {
      type: 'set_full_band_suppression';
      faction: Faction;
      active: boolean;
    };

export interface RecordedFrameCommands {
  tick: number;
  commands: GameCommand[];
}

// ==================== 自包含单文件回放格式 ====================

export interface ReplayFile {
  format: 'linbiaosim-replay-v1';
  matchId: string;
  title: string;
  createdAt: string;
  durationSec: number;
  totalTicks: number;
  tickRate: number;
  winner: Faction | null;
  winReason: string | null;
  redPlayerName: string;
  bluePlayerName: string;
  /** 开局锁定的属性与地图完整快照，确保单文件独立分享不依赖外部本地配置 */
  lockedAttributes: AttributeBundle;
  lockedMap: MapData;
  initialSetup: MatchDeploymentSetup;
  /** 定时游戏快照（关键帧，支持拖动进度条与快进快退） */
  snapshots: FullGameStateSnapshot[];
  /** 逐帧记录的玩家操作 */
  frameCommands: RecordedFrameCommands[];
}

// ==================== 房间与配兵部署 ====================

export interface DeployedUnitPlacement {
  placementId: string;
  templateId: string;
  position: Vec2;
}

export interface FactionLoadout {
  hqId: string;
  placements: DeployedUnitPlacement[];
  ready: boolean;
}

export interface MatchDeploymentSetup {
  red: FactionLoadout;
  blue: FactionLoadout;
  seed: number;
}

export interface RoomPlayerSlot {
  clientId: string;
  name: string;
  faction: Faction;
  isHost: boolean;
  isAi: boolean;
}

export interface RoomSummary {
  roomId: string;
  name: string;
  mapId: string;
  mapName: string;
  phase: 'lobby' | 'deploying' | 'in_game' | 'finished';
  players: RoomPlayerSlot[];
  /** 是否允许单人同时操控红蓝双方（方便本地战术推演测试） */
  sandboxDualControl: boolean;
}

export interface RoomDetailState extends RoomSummary {
  lockedAttributes: AttributeBundle;
  lockedMap: MapData;
  loadouts: Record<Faction, FactionLoadout>;
  lastReplayId?: string;
}
