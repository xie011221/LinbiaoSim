import fs from 'fs';
import path from 'path';
import {
  AttributeBundle,
  createDefaultAttributes,
  createDefaultMaps,
  deepClone,
  MapData,
  ReplayFile,
} from '../../shared/src';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const ATTRIBUTES_FILE = path.join(DATA_DIR, 'attributes.json');
const MAPS_FILE = path.join(DATA_DIR, 'maps.json');
const REPLAYS_DIR = path.join(DATA_DIR, 'replays');

const MAX_AUTO_REPLAYS = 30;

export interface ReplaySummaryItem {
  matchId: string;
  fileName: string;
  title: string;
  createdAt: string;
  durationSec: number;
  winner: 'red' | 'blue' | null;
  winReason: string | null;
  mapName: string;
  redPlayerName: string;
  bluePlayerName: string;
  fileSizeBytes: number;
}

export class ServerStorage {
  private attributes: AttributeBundle;
  private maps: MapData[];

  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(REPLAYS_DIR, { recursive: true });

    this.attributes = this.loadOrInitAttributes();
    this.maps = this.loadOrInitMaps();
  }

  private loadOrInitAttributes(): AttributeBundle {
    if (fs.existsSync(ATTRIBUTES_FILE)) {
      try {
        const raw = fs.readFileSync(ATTRIBUTES_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as AttributeBundle;
        if (parsed && Array.isArray(parsed.units)) {
          return parsed;
        }
      } catch (err) {
        console.warn('读取 attributes.json 失败，使用默认模板:', err);
      }
    }
    const defaults = createDefaultAttributes();
    fs.writeFileSync(ATTRIBUTES_FILE, JSON.stringify(defaults, null, 2), 'utf-8');
    return defaults;
  }

  private loadOrInitMaps(): MapData[] {
    if (fs.existsSync(MAPS_FILE)) {
      try {
        const raw = fs.readFileSync(MAPS_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as MapData[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      } catch (err) {
        console.warn('读取 maps.json 失败，使用默认地图:', err);
      }
    }
    const defaults = createDefaultMaps();
    fs.writeFileSync(MAPS_FILE, JSON.stringify(defaults, null, 2), 'utf-8');
    return defaults;
  }

  /** 获取当前已保存的属性配置副本（仅供新建对局或编辑器初始读取） */
  public getAttributes(): AttributeBundle {
    return deepClone(this.attributes);
  }

  /** 显式保存属性配置：持久化到磁盘，仅影响保存后新建的对局 */
  public saveAttributes(next: AttributeBundle): AttributeBundle {
    const normalized: AttributeBundle = deepClone(next);
    normalized.version = (this.attributes.version || 0) + 1;
    normalized.updatedAt = new Date().toISOString();

    // 确保所有单位对新增伤害类型有默认抗性 0
    for (const unit of normalized.units) {
      if (!unit.resistances) unit.resistances = {};
      for (const dt of normalized.damageTypes) {
        if (typeof unit.resistances[dt.id] !== 'number') {
          unit.resistances[dt.id] = 0;
        }
      }
    }

    this.attributes = normalized;
    fs.writeFileSync(
      ATTRIBUTES_FILE,
      JSON.stringify(this.attributes, null, 2),
      'utf-8'
    );
    return this.getAttributes();
  }

  public resetAttributesToDefault(): AttributeBundle {
    const defaults = createDefaultAttributes();
    return this.saveAttributes(defaults);
  }

  public getMaps(): MapData[] {
    return deepClone(this.maps);
  }

  public getMapById(mapId: string): MapData | undefined {
    const found = this.maps.find((m) => m.id === mapId);
    return found ? deepClone(found) : undefined;
  }

  /** 显式保存全量地图列表或单张地图，仅影响保存后新建的对局 */
  public saveMaps(nextMaps: MapData[]): MapData[] {
    if (!Array.isArray(nextMaps) || nextMaps.length === 0) {
      throw new Error('地图列表不能为空');
    }
    this.maps = deepClone(nextMaps);
    fs.writeFileSync(MAPS_FILE, JSON.stringify(this.maps, null, 2), 'utf-8');
    return this.getMaps();
  }

  public upsertMap(map: MapData): MapData[] {
    const copy = deepClone(map);
    const idx = this.maps.findIndex((m) => m.id === copy.id);
    if (idx >= 0) {
      this.maps[idx] = copy;
    } else {
      this.maps.push(copy);
    }
    fs.writeFileSync(MAPS_FILE, JSON.stringify(this.maps, null, 2), 'utf-8');
    return this.getMaps();
  }

  public deleteMap(mapId: string): MapData[] {
    if (this.maps.length <= 1) {
      throw new Error('至少需要保留一张地图');
    }
    this.maps = this.maps.filter((m) => m.id !== mapId);
    fs.writeFileSync(MAPS_FILE, JSON.stringify(this.maps, null, 2), 'utf-8');
    return this.getMaps();
  }

  /**
   * 保存单场对局回放为独立自包含单文件 (.replay.json)，
   * 并自动维持默认最近 30 次对局容量上限
   */
  public saveReplay(replay: ReplayFile): string {
    const safeId = replay.matchId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = `${safeId}.replay.json`;
    const filePath = path.join(REPLAYS_DIR, fileName);
    fs.writeFileSync(filePath, JSON.stringify(replay), 'utf-8');
    this.pruneOldReplays(MAX_AUTO_REPLAYS);
    return safeId;
  }

  private pruneOldReplays(maxCount: number): void {
    const files = fs
      .readdirSync(REPLAYS_DIR)
      .filter((f) => f.endsWith('.replay.json'))
      .map((f) => {
        const full = path.join(REPLAYS_DIR, f);
        const stat = fs.statSync(full);
        return { file: f, full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (files.length > maxCount) {
      for (let i = maxCount; i < files.length; i++) {
        try {
          fs.unlinkSync(files[i].full);
        } catch {
          // ignore unlink errors
        }
      }
    }
  }

  public listReplays(): ReplaySummaryItem[] {
    if (!fs.existsSync(REPLAYS_DIR)) return [];
    const files = fs
      .readdirSync(REPLAYS_DIR)
      .filter((f) => f.endsWith('.replay.json'));

    const items: ReplaySummaryItem[] = [];
    for (const fileName of files) {
      const fullPath = path.join(REPLAYS_DIR, fileName);
      try {
        const stat = fs.statSync(fullPath);
        const raw = fs.readFileSync(fullPath, 'utf-8');
        const parsed = JSON.parse(raw) as ReplayFile;
        if (parsed.format !== 'linbiaosim-replay-v1') continue;
        items.push({
          matchId: parsed.matchId,
          fileName,
          title: parsed.title,
          createdAt: parsed.createdAt,
          durationSec: parsed.durationSec,
          winner: parsed.winner,
          winReason: parsed.winReason,
          mapName: parsed.lockedMap?.name ?? '未知地图',
          redPlayerName: parsed.redPlayerName,
          bluePlayerName: parsed.bluePlayerName,
          fileSizeBytes: stat.size,
        });
      } catch {
        // skip corrupted file
      }
    }

    items.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    return items;
  }

  public getReplay(matchId: string): ReplayFile | null {
    const safeId = matchId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const fullPath = path.join(REPLAYS_DIR, `${safeId}.replay.json`);
    if (!fs.existsSync(fullPath)) return null;
    try {
      const raw = fs.readFileSync(fullPath, 'utf-8');
      return JSON.parse(raw) as ReplayFile;
    } catch {
      return null;
    }
  }
}
