import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GameSimulation } from '@shared/simulation';
import {
  Faction,
  GameCommand,
  PlayerFilteredGameView,
  ReplayFile,
} from '@shared/types';
import {
  fetchReplayById,
  fetchReplaysList,
  ReplaySummaryDto,
} from '../api';
import { TacticalCanvas } from '../canvas/TacticalCanvas';

export const ReplayPage: React.FC<{
  initialReplayId?: string | null;
  onToast: (msg: string) => void;
}> = ({ initialReplayId, onToast }) => {
  const [serverReplays, setServerReplays] = useState<ReplaySummaryDto[]>([]);
  const [loadedReplay, setLoadedReplay] = useState<ReplayFile | null>(null);
  const [perspective, setPerspective] = useState<Faction | 'god'>('god');
  const [playing, setPlaying] = useState(false);
  /** 支持正速快进 (0.5x ~ 8x) 与负速快退 (-1x, -2x, -4x) */
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [currentTick, setCurrentTick] = useState<number>(0);
  const [view, setView] = useState<PlayerFilteredGameView | null>(null);
  const [selectedUnitIds, setSelectedUnitIds] = useState<string[]>([]);

  const simRef = useRef<GameSimulation | null>(null);
  const commandMapRef = useRef<Map<number, GameCommand[]>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshList = () => {
    fetchReplaysList()
      .then((list) => setServerReplays(list))
      .catch((err) => onToast(`读取回放列表失败: ${(err as Error).message}`));
  };

  useEffect(() => {
    refreshList();
  }, []);

  useEffect(() => {
    if (initialReplayId) {
      loadServerReplay(initialReplayId);
    }
  }, [initialReplayId]);

  const initializeReplayEngine = (replay: ReplayFile) => {
    if (replay.format !== 'linbiaosim-replay-v1') {
      throw new Error('不支持的回放文件格式');
    }
    const cmdMap = new Map<number, GameCommand[]>();
    for (const fc of replay.frameCommands || []) {
      cmdMap.set(fc.tick, fc.commands);
    }
    commandMapRef.current = cmdMap;

    const sim = new GameSimulation(
      replay.lockedAttributes,
      replay.lockedMap,
      replay.initialSetup,
      replay.tickRate || 20
    );
    if (replay.snapshots && replay.snapshots.length > 0) {
      sim.restoreSnapshot(replay.snapshots[0]);
    }
    simRef.current = sim;
    setLoadedReplay(replay);
    setCurrentTick(0);
    setPlaying(false);
    setView(sim.getFilteredView(perspective));
  };

  const loadServerReplay = async (matchId: string) => {
    try {
      const data = await fetchReplayById(matchId);
      initializeReplayEngine(data);
    } catch (err) {
      onToast((err as Error).message);
    }
  };

  /**
   * 混合定位算法（定时快照 + 逐帧操作重演）：
   * 支持任意拖动进度条、逐帧快进与快退！
   */
  const seekToTick = (
    rawTargetTick: number,
    activePerspective: Faction | 'god' = perspective
  ) => {
    const sim = simRef.current;
    const replay = loadedReplay;
    if (!sim || !replay) return;

    const targetTick = Math.max(0, Math.min(replay.totalTicks, Math.round(rawTargetTick)));
    const curSimTick = sim.getRawState().tick;

    // 查找 <= targetTick 的最近关键帧快照
    let bestSnap = replay.snapshots[0];
    for (const snap of replay.snapshots) {
      if (snap.tick <= targetTick) {
        bestSnap = snap;
      } else {
        break;
      }
    }

    // 如果需要后退，或者跨度超过最近快照，则先恢复到最近快照
    if (targetTick < curSimTick || (bestSnap && bestSnap.tick > curSimTick)) {
      if (bestSnap) {
        sim.restoreSnapshot(bestSnap);
      }
    }

    while (sim.getRawState().tick < targetTick) {
      const nextTick = sim.getRawState().tick + 1;
      const cmds = commandMapRef.current.get(nextTick) ?? [];
      sim.step(cmds);
    }

    setCurrentTick(targetTick);
    setView(sim.getFilteredView(activePerspective));
  };

  // 切换红方 / 蓝方 / 上帝视角时立即重算过滤视图（即使在暂停状态也可自由切换分析！）
  useEffect(() => {
    if (simRef.current && loadedReplay) {
      setView(simRef.current.getFilteredView(perspective));
    }
  }, [perspective]);

  // 播放定时器（支持正速快进与负速快退）
  useEffect(() => {
    if (!playing || !loadedReplay) return;
    const tickRate = loadedReplay.tickRate || 20;
    const intervalMs = 50; // 20 Hz UI 更新
    let accumTicks = 0;

    const timer = window.setInterval(() => {
      const ticksPerStep = (tickRate * intervalMs * playbackSpeed) / 1000;
      accumTicks += ticksPerStep;
      const wholeDelta =
        accumTicks >= 0 ? Math.floor(accumTicks) : Math.ceil(accumTicks);
      if (wholeDelta === 0) return;
      accumTicks -= wholeDelta;

      const cur = simRef.current?.getRawState().tick ?? 0;
      const next = cur + wholeDelta;
      if (next >= loadedReplay.totalTicks) {
        seekToTick(loadedReplay.totalTicks);
        setPlaying(false);
      } else if (next <= 0) {
        seekToTick(0);
        setPlaying(false);
      } else {
        seekToTick(next);
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }, [playing, playbackSpeed, loadedReplay, perspective]);

  const handleImportLocalFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as ReplayFile;
        initializeReplayEngine(parsed);
        onToast(`已成功导入单文件对局录像：《${parsed.title}》`);
      } catch (err) {
        onToast(`解析回放文件失败: ${(err as Error).message}`);
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleExportCurrentReplay = () => {
    if (!loadedReplay) return;
    const blob = new Blob([JSON.stringify(loadedReplay, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${loadedReplay.matchId}.replay.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const formattedTime = useMemo(() => {
    if (!loadedReplay) return '00:00 / 00:00';
    const curSec = currentTick / (loadedReplay.tickRate || 20);
    const totSec = loadedReplay.durationSec;
    const fmt = (s: number) =>
      `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(
        Math.floor(s % 60)
      ).padStart(2, '0')}`;
    return `${fmt(curSec)} / ${fmt(totSec)}`;
  }, [currentTick, loadedReplay]);

  return (
    <div className="split-workspace">
      {/* 左侧：最近 30 场自动录制列表 + 单文件导入导出 */}
      <div className="sidebar-panel" style={{ width: 310 }}>
        <div className="panel-header">
          <span>最近对局录制 ({serverReplays.length}/30)</span>
          <button className="btn btn-sm" onClick={refreshList}>
            刷新
          </button>
        </div>
        <div
          style={{
            padding: 10,
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.replay.json"
            style={{ display: 'none' }}
            onChange={handleImportLocalFile}
          />
          <button
            className="btn btn-primary"
            onClick={() => fileInputRef.current?.click()}
          >
            导入本地单文件录像 (.replay.json)
          </button>
          {loadedReplay && (
            <button className="btn" onClick={handleExportCurrentReplay}>
              导出当前对局单文件以供分享
            </button>
          )}
        </div>

        <div className="panel-body">
          {serverReplays.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
              服务器暂无录制记录（完成任意对局后将自动录制保存最近 30 次对局；您也可以直接导入他人分享的 .replay.json 文件）。
            </div>
          ) : (
            serverReplays.map((item) => (
              <div
                key={item.matchId}
                className={`list-item ${
                  loadedReplay?.matchId === item.matchId ? 'selected' : ''
                }`}
                style={{ flexDirection: 'column', alignItems: 'stretch' }}
                onClick={() => loadServerReplay(item.matchId)}
              >
                <div className="font-serif" style={{ fontWeight: 700 }}>
                  {item.mapName}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  <span style={{ color: 'var(--red-faction)', fontWeight: 600 }}>
                    {item.redPlayerName}
                  </span>{' '}
                  vs{' '}
                  <span style={{ color: 'var(--blue-faction)', fontWeight: 600 }}>
                    {item.bluePlayerName}
                  </span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginTop: 4,
                    fontSize: 11,
                  }}
                >
                  <span
                    className={`tag ${
                      item.winner === 'red' ? 'tag-red' : 'tag-blue'
                    }`}
                  >
                    {item.winner === 'red' ? '红方胜' : '蓝方胜'} ·{' '}
                    {Math.round(item.durationSec)}s
                  </span>
                  <span style={{ color: 'var(--text-muted)' }}>
                    {(item.fileSizeBytes / 1024).toFixed(1)} KB
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 右侧：回放控制器与多视角战术画布 */}
      <div className="editor-main">
        {!loadedReplay || !view ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-muted)',
              padding: 24,
            }}
          >
            请从左侧选择一场服务器自动录制的对局，或导入他人分享的 `.replay.json` 单文件回放。
          </div>
        ) : (
          <>
            <div className="editor-toolbar" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <strong className="font-serif" style={{ fontSize: 15 }}>
                    {loadedReplay.title}
                  </strong>
                  <span className="tag tag-muted font-mono">
                    关键快照 {loadedReplay.snapshots.length} · 操作帧{' '}
                    {loadedReplay.frameCommands.length}
                  </span>
                </div>

                {/* 视角自由切换：红方玩家视角 / 蓝方玩家视角 / 上帝视角 */}
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    观察视角：
                  </span>
                  <button
                    className={`btn btn-sm ${
                      perspective === 'red' ? 'btn-danger' : ''
                    }`}
                    onClick={() => setPerspective('red')}
                  >
                    红方玩家视角（含静默/迷雾过滤）
                  </button>
                  <button
                    className={`btn btn-sm ${
                      perspective === 'blue' ? 'btn-primary' : ''
                    }`}
                    onClick={() => setPerspective('blue')}
                  >
                    蓝方玩家视角（含静默/迷雾过滤）
                  </button>
                  <button
                    className={`btn btn-sm ${
                      perspective === 'god' ? 'btn-success' : ''
                    }`}
                    onClick={() => setPerspective('god')}
                  >
                    上帝全知视角
                  </button>
                </div>
              </div>

              {/* 播放控制与进度条拖动 */}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setPlaying(false);
                    seekToTick(
                      currentTick - (loadedReplay.tickRate || 20) * 5
                    );
                  }}
                >
                  ⏪ 快退5s
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setPlaying(false);
                    seekToTick(currentTick - 1);
                  }}
                >
                  ◀ -1帧
                </button>
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    if (!playing && currentTick >= loadedReplay.totalTicks) {
                      seekToTick(0);
                    }
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? '⏸ 暂停' : '▶ 播放'}
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setPlaying(false);
                    seekToTick(currentTick + 1);
                  }}
                >
                  +1帧 ▶
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setPlaying(false);
                    seekToTick(
                      currentTick + (loadedReplay.tickRate || 20) * 5
                    );
                  }}
                >
                  快进5s ⏩
                </button>

                <select
                  className="select"
                  style={{ width: 112 }}
                  value={playbackSpeed}
                  onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
                >
                  <option value={-4}>-4x 倒放快退</option>
                  <option value={-2}>-2x 倒放快退</option>
                  <option value={-1}>-1x 倒放</option>
                  <option value={0.5}>0.5x 慢放</option>
                  <option value={1}>1x 正常速度</option>
                  <option value={2}>2x 快进</option>
                  <option value={4}>4x 快进</option>
                  <option value={8}>8x 极速快进</option>
                </select>

                <input
                  type="range"
                  min={0}
                  max={loadedReplay.totalTicks}
                  value={currentTick}
                  style={{ flex: 1, minWidth: 180 }}
                  onChange={(e) => {
                    seekToTick(Number(e.target.value));
                  }}
                />

                <span style={{ fontFamily: 'monospace', minWidth: 145 }}>
                  {formattedTime} (帧 {currentTick}/{loadedReplay.totalTicks})
                </span>
              </div>
            </div>

            <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
              <TacticalCanvas
                attributes={loadedReplay.lockedAttributes}
                map={loadedReplay.lockedMap}
                view={view}
                selectedUnitIds={selectedUnitIds}
                onSelectUnitIds={setSelectedUnitIds}
                pointerMode="normal"
                quality="high"
              />

              {/* 右侧视角状态摘要面板，便于暂停对比双方通信静默与视野态势 */}
              <div className="right-sidebar-panel" style={{ width: 270 }}>
                <div className="panel-header">
                  <span>
                    {perspective === 'god'
                      ? '上帝视角全场名册'
                      : perspective === 'red'
                      ? '红方视角可见态势'
                      : '蓝方视角可见态势'}
                  </span>
                </div>
                <div className="panel-body" style={{ fontSize: 12 }}>
                  {perspective !== 'god' && (
                    <div
                      className="font-mono"
                      style={{
                        marginBottom: 10,
                        padding: 9,
                        borderRadius: 4,
                        border: '1px solid var(--border)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <div>
                        通信带宽：{view.ownSummary.usedBandwidthMbps} /{' '}
                        {view.ownSummary.effectiveMaxBandwidthMbps} Mbps
                      </div>
                      <div>
                        动态后勤：{view.ownSummary.currentDynamicLogisticsLoad.toFixed(0)} /{' '}
                        {view.ownSummary.dynamicLogisticsCapacity}
                      </div>
                      <div>
                        当前侦测到敌军：{view.detectedEnemyUnits.length} 个单位
                      </div>
                    </div>
                  )}

                  {view.ownRoster.map((item) => {
                    const tpl = loadedReplay.lockedAttributes.units.find(
                      (u) => u.id === item.templateId
                    );
                    return (
                      <div
                        key={item.id}
                        className="list-item"
                        style={{
                          cursor: 'default',
                          opacity: item.alive ? 1 : 0.45,
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 600 }}>
                            <span
                              style={{
                                color:
                                  item.faction === 'red'
                                    ? 'var(--red-faction)'
                                    : 'var(--blue-faction)',
                              }}
                            >
                              [{item.faction === 'red' ? '红' : '蓝'}]
                            </span>{' '}
                            {tpl?.name ?? item.templateId}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            {item.telemetry
                              ? `HP ${Math.ceil(item.telemetry.hp)}/${
                                  item.telemetry.maxHp
                                } · (${Math.round(
                                  item.telemetry.position.x
                                )}m, ${Math.round(item.telemetry.position.y)}m)`
                              : '静默/失联：该视角无法获取位置与生命'}
                          </div>
                        </div>
                        <span className="tag tag-muted">{item.commsState}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
