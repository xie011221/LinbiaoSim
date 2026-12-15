import { AttributeBundle, MapData, ReplayFile } from '@shared/types';

export interface ReplaySummaryDto {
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

const ATTR_CACHE_KEY = 'linbiaosim_cached_attributes_v1';
const MAPS_CACHE_KEY = 'linbiaosim_cached_maps_v1';

export async function fetchAttributes(): Promise<AttributeBundle> {
  try {
    const res = await fetch('/api/attributes');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as AttributeBundle;
    try {
      localStorage.setItem(ATTR_CACHE_KEY, JSON.stringify(data));
    } catch {
      // ignore quota limits
    }
    return data;
  } catch (err) {
    const cached = localStorage.getItem(ATTR_CACHE_KEY);
    if (cached) {
      return JSON.parse(cached) as AttributeBundle;
    }
    throw err;
  }
}

export async function saveAttributesApi(
  bundle: AttributeBundle
): Promise<AttributeBundle> {
  const res = await fetch('/api/attributes', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bundle),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `保存失败 (${res.status})`);
  }
  const saved = (await res.json()) as AttributeBundle;
  try {
    localStorage.setItem(ATTR_CACHE_KEY, JSON.stringify(saved));
  } catch {
    // ignore
  }
  return saved;
}

export async function resetAttributesApi(): Promise<AttributeBundle> {
  const res = await fetch('/api/attributes/reset', { method: 'POST' });
  if (!res.ok) throw new Error(`重置失败 (${res.status})`);
  return (await res.json()) as AttributeBundle;
}

export async function fetchMaps(): Promise<MapData[]> {
  try {
    const res = await fetch('/api/maps');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as MapData[];
    try {
      localStorage.setItem(MAPS_CACHE_KEY, JSON.stringify(data));
    } catch {
      // ignore
    }
    return data;
  } catch (err) {
    const cached = localStorage.getItem(MAPS_CACHE_KEY);
    if (cached) {
      return JSON.parse(cached) as MapData[];
    }
    throw err;
  }
}

export async function saveMapApi(map: MapData): Promise<MapData[]> {
  const res = await fetch(`/api/maps/${encodeURIComponent(map.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(map),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `保存地图失败 (${res.status})`);
  }
  return (await res.json()) as MapData[];
}

export async function deleteMapApi(mapId: string): Promise<MapData[]> {
  const res = await fetch(`/api/maps/${encodeURIComponent(mapId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `删除地图失败 (${res.status})`);
  }
  return (await res.json()) as MapData[];
}

export async function fetchReplaysList(): Promise<ReplaySummaryDto[]> {
  const res = await fetch('/api/replays');
  if (!res.ok) throw new Error(`读取回放列表失败 (${res.status})`);
  return (await res.json()) as ReplaySummaryDto[];
}

export async function fetchReplayById(matchId: string): Promise<ReplayFile> {
  const res = await fetch(`/api/replays/${encodeURIComponent(matchId)}`);
  if (!res.ok) throw new Error(`读取回放详情失败 (${res.status})`);
  return (await res.json()) as ReplayFile;
}

export function getOrCreateClientId(): string {
  // 使用 sessionStorage 使同一浏览器打开两个标签页也能模拟 1v1 两名独立玩家对战！
  const key = 'linbiaosim_tab_client_id';
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = `cid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(key, id);
  }
  return id;
}

export function getSavedPlayerName(): string {
  return (
    sessionStorage.getItem('linbiaosim_player_name') ||
    localStorage.getItem('linbiaosim_player_name') ||
    `指挥员-${Math.floor(100 + Math.random() * 900)}`
  );
}

export function savePlayerName(name: string): void {
  sessionStorage.setItem('linbiaosim_player_name', name);
  localStorage.setItem('linbiaosim_player_name', name);
}

export function getWebSocketUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}
