import React, { useEffect, useRef, useState } from 'react';
import {
  AttributeBundle,
  DamageCategory,
  DamageType,
  HeadquartersTemplate,
  IconColorRole,
  IconPrimitiveType,
  UnitIconShape,
  UnitIconSpec,
  UnitTemplate,
  WeaponTemplate,
} from '@shared/types';
import {
  fetchAttributes,
  resetAttributesApi,
  saveAttributesApi,
} from '../api';
import {
  clearIconSpriteCache,
  drawUnitIconDirect,
  getUnitColorPalette,
} from '../canvas/unitIcons';

type EditorSubTab = 'units' | 'weapons' | 'damageTypes' | 'headquarters';

const PRIMITIVE_LABELS: Record<IconPrimitiveType, string> = {
  rect: '矩形',
  circle: '圆形 / 椭圆',
  triangle: '三角形',
  diamond: '菱形',
  line: '直线段',
  cross: '交叉线 (X)',
};

const COLOR_ROLE_LABELS: Record<IconColorRole, string> = {
  faction: '阵营主色（区分敌我）',
  factionLight: '阵营浅色（区分敌我）',
  accent: '战术高亮色',
  white: '纯白',
  dark: '深色底',
  none: '透明 / 无',
};

const IconPreviewCanvas: React.FC<{
  icon: UnitIconSpec;
  faction: 'red' | 'blue';
  size?: number;
  interactiveShapeId?: string | null;
  onDragShape?: (dxNorm: number, dyNorm: number) => void;
}> = ({ icon, faction, size = 120, interactiveShapeId, onDragShape }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ lastX: number; lastY: number } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#faf9f5';
    ctx.fillRect(0, 0, size, size);

    // 纸面辅助参考坐标网格
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.09)';
    ctx.lineWidth = 1;
    for (let g = 25; g < 100; g += 25) {
      const p = (g / 100) * size;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    drawUnitIconDirect(ctx, icon, size, getUnitColorPalette(faction, 'red'));
    ctx.restore();
  }, [icon, faction, size]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: size,
        height: size,
        borderRadius: 4,
        border: '1px solid var(--border-strong)',
        cursor: interactiveShapeId && onDragShape ? 'move' : 'default',
      }}
      onMouseDown={(e) => {
        if (!interactiveShapeId || !onDragShape) return;
        dragRef.current = { lastX: e.clientX, lastY: e.clientY };
      }}
      onMouseMove={(e) => {
        if (!dragRef.current || !onDragShape) return;
        const dx = ((e.clientX - dragRef.current.lastX) / size) * 100;
        const dy = ((e.clientY - dragRef.current.lastY) / size) * 100;
        dragRef.current = { lastX: e.clientX, lastY: e.clientY };
        onDragShape(dx, dy);
      }}
      onMouseUp={() => {
        dragRef.current = null;
      }}
      onMouseLeave={() => {
        dragRef.current = null;
      }}
    />
  );
};

export const AttributeEditorPage: React.FC<{
  onToast: (msg: string) => void;
}> = ({ onToast }) => {
  const [bundle, setBundle] = useState<AttributeBundle | null>(null);
  const [subTab, setSubTab] = useState<EditorSubTab>('units');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [selectedUnitId, setSelectedUnitId] = useState<string>('');
  const [selectedWeaponId, setSelectedWeaponId] = useState<string>('');
  const [selectedHqId, setSelectedHqId] = useState<string>('');
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);

  useEffect(() => {
    fetchAttributes()
      .then((data) => {
        setBundle(data);
        setSelectedUnitId(data.units[0]?.id ?? '');
        setSelectedWeaponId(data.weapons[0]?.id ?? '');
        setSelectedHqId(data.headquarters[0]?.id ?? '');
        setSelectedShapeId(data.units[0]?.icon.shapes[0]?.id ?? null);
      })
      .catch((err) => onToast(`加载属性失败: ${(err as Error).message}`));
  }, []);

  const updateBundle = (updater: (draft: AttributeBundle) => void) => {
    setBundle((prev) => {
      if (!prev) return prev;
      const copy = JSON.parse(JSON.stringify(prev)) as AttributeBundle;
      updater(copy);
      return copy;
    });
    setDirty(true);
  };

  const handleSave = async () => {
    if (!bundle) return;
    setSaving(true);
    try {
      const saved = await saveAttributesApi(bundle);
      clearIconSpriteCache();
      setBundle(saved);
      setDirty(false);
      onToast(`属性已显式保存（版本 v${saved.version}），将对后续新建对局生效！`);
    } catch (err) {
      onToast((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = async () => {
    const fresh = await fetchAttributes();
    setBundle(fresh);
    setDirty(false);
    onToast('已还原至服务器上次保存的属性配置');
  };

  const handleResetDefaults = async () => {
    if (!window.confirm('确定将全部数值重置为示例初始模板并保存吗？')) return;
    const saved = await resetAttributesApi();
    clearIconSpriteCache();
    setBundle(saved);
    setSelectedUnitId(saved.units[0]?.id ?? '');
    setSelectedWeaponId(saved.weapons[0]?.id ?? '');
    setSelectedHqId(saved.headquarters[0]?.id ?? '');
    setDirty(false);
    onToast('已重置并保存默认属性模板');
  };

  if (!bundle) {
    return <div style={{ padding: 24 }}>正在读取服务器属性模板...</div>;
  }

  const currentUnit = bundle.units.find((u) => u.id === selectedUnitId);
  const currentWeapon = bundle.weapons.find((w) => w.id === selectedWeaponId);
  const currentHq = bundle.headquarters.find((h) => h.id === selectedHqId);

  const addUnit = () => {
    const id = `unit_${Date.now().toString(36)}`;
    const resistances: Record<string, number> = {};
    bundle.damageTypes.forEach((dt) => {
      resistances[dt.id] = 0;
    });
    const newUnit: UnitTemplate = {
      id,
      name: '新建作战单位',
      organizationCost: 2,
      trainingCost: 15,
      logisticsCost: 15,
      dynamicLogisticsCost: 3,
      weaponIds: bundle.weapons[0] ? [bundle.weapons[0].id] : [],
      resistances,
      detectionRadius: { concealed: 10, unconcealed: 20, combat: 32 },
      reconRadiusMeters: 24,
      communicationBandwidthMbps: 5,
      maxHp: 200,
      moveSpeedMps: 14,
      icon: {
        shapes: [
          {
            id: `sh_${Date.now().toString(36)}`,
            type: 'rect',
            x: 50,
            y: 50,
            width: 70,
            height: 50,
            fill: 'faction',
            stroke: 'white',
            strokeWidth: 4,
          },
        ],
      },
      isLongRangeArtillery: false,
    };
    updateBundle((d) => d.units.push(newUnit));
    setSelectedUnitId(id);
    setSelectedShapeId(newUnit.icon.shapes[0].id);
  };

  const addWeapon = () => {
    const id = `wpn_${Date.now().toString(36)}`;
    const newWpn: WeaponTemplate = {
      id,
      name: '新建武器',
      damageTypeId: bundle.damageTypes[0]?.id ?? '',
      damageCategory: 'single',
      blastRadiusMeters: 0,
      damage: 30,
      rangeMeters: 500,
      cycleTimeSec: 3.0,
      reloadTimeSec: 10.0,
      totalAmmo: 15,
      resupplyDynamicLogisticsCost: 4,
    };
    updateBundle((d) => d.weapons.push(newWpn));
    setSelectedWeaponId(id);
  };

  const addDamageType = () => {
    const id = `dt_${Date.now().toString(36)}`;
    const newDt: DamageType = { id, name: '新伤害类型' };
    updateBundle((d) => {
      d.damageTypes.push(newDt);
      // 新增武器伤害类型时，各单位对抗该类型的默认抗性为 0
      for (const u of d.units) {
        u.resistances[id] = 0;
      }
    });
  };

  const addHq = () => {
    const id = `hq_${Date.now().toString(36)}`;
    const newHq: HeadquartersTemplate = {
      id,
      name: '新建参谋部',
      maxOrganization: 16,
      maxTrainingPoints: 120,
      maxLogisticsPoints: 120,
      dynamicLogisticsCapacity: 45,
      communicationBandwidthMbps: 36,
    };
    updateBundle((d) => d.headquarters.push(newHq));
    setSelectedHqId(id);
  };

  return (
    <div className="editor-main">
      <div className="editor-toolbar">
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button
            className={`btn ${subTab === 'units' ? 'btn-primary' : ''}`}
            onClick={() => setSubTab('units')}
          >
            作战单位与图标 ({bundle.units.length})
          </button>
          <button
            className={`btn ${subTab === 'weapons' ? 'btn-primary' : ''}`}
            onClick={() => setSubTab('weapons')}
          >
            武器属性 ({bundle.weapons.length})
          </button>
          <button
            className={`btn ${subTab === 'damageTypes' ? 'btn-primary' : ''}`}
            onClick={() => setSubTab('damageTypes')}
          >
            伤害类型 ({bundle.damageTypes.length})
          </button>
          <button
            className={`btn ${subTab === 'headquarters' ? 'btn-primary' : ''}`}
            onClick={() => setSubTab('headquarters')}
          >
            参谋部 ({bundle.headquarters.length})
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {dirty ? (
            <span className="dirty-banner">
              有未保存更改（点击保存后对新建对局生效）
            </span>
          ) : (
            <span className="tag tag-green">已同步 v{bundle.version}</span>
          )}
          <button className="btn" onClick={handleResetDefaults}>
            重置默认模板
          </button>
          <button className="btn" disabled={!dirty} onClick={handleDiscard}>
            放弃未保存修改
          </button>
          <button
            className="btn btn-success"
            disabled={!dirty || saving}
            onClick={handleSave}
          >
            {saving ? '保存中...' : '显式保存至服务器'}
          </button>
        </div>
      </div>

      {/* ==================== 作战单位与图标编辑 ==================== */}
      {subTab === 'units' && (
        <div className="split-workspace">
          <div className="sidebar-panel">
            <div className="panel-header">
              <span>作战单位列表</span>
              <button className="btn btn-sm btn-primary" onClick={addUnit}>
                + 新增单位
              </button>
            </div>
            <div className="panel-body">
              {bundle.units.map((u) => (
                <div
                  key={u.id}
                  className={`list-item ${u.id === selectedUnitId ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedUnitId(u.id);
                    setSelectedShapeId(u.icon.shapes[0]?.id ?? null);
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{u.name}</div>
                    <div
                      className="font-mono"
                      style={{ fontSize: 11, color: 'var(--text-muted)' }}
                    >
                      编制 {u.organizationCost} · 带宽 {u.communicationBandwidthMbps}Mbps ·{' '}
                      {u.moveSpeedMps}m/s
                    </div>
                  </div>
                  <IconPreviewCanvas icon={u.icon} faction="red" size={34} />
                </div>
              ))}
            </div>
          </div>

          <div className="editor-scroll">
            {currentUnit ? (
              <>
                <div className="card-section">
                  <div className="card-title">
                    <span>作战单位基础属性（国际单位制：s / m / Mbps）</span>
                    <button
                      className="btn btn-sm btn-danger"
                      disabled={bundle.units.length <= 1}
                      onClick={() => {
                        updateBundle((d) => {
                          d.units = d.units.filter((x) => x.id !== currentUnit.id);
                        });
                        const next = bundle.units.find((x) => x.id !== currentUnit.id);
                        setSelectedUnitId(next?.id ?? '');
                      }}
                    >
                      删除该单位
                    </button>
                  </div>

                  <div className="form-grid">
                    <div className="form-field">
                      <label>单位名称</label>
                      <input
                        className="input"
                        value={currentUnit.name}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u) u.name = e.target.value;
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>生命值</label>
                      <input
                        type="number"
                        min={1}
                        className="input"
                        value={currentUnit.maxHp}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u) u.maxHp = Math.max(1, Number(e.target.value));
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>机动速度 (m/s)</label>
                      <input
                        type="number"
                        step={0.5}
                        min={0}
                        className="input"
                        value={currentUnit.moveSpeedMps}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u) u.moveSpeedMps = Math.max(0, Number(e.target.value));
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>通信带宽 (Mbps)</label>
                      <input
                        type="number"
                        step={0.5}
                        min={0}
                        className="input"
                        value={currentUnit.communicationBandwidthMbps}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u)
                              u.communicationBandwidthMbps = Math.max(
                                0,
                                Number(e.target.value)
                              );
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>占用编制</label>
                      <input
                        type="number"
                        min={0}
                        className="input"
                        value={currentUnit.organizationCost}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u)
                              u.organizationCost = Math.max(0, Number(e.target.value));
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>培养点数</label>
                      <input
                        type="number"
                        min={0}
                        className="input"
                        value={currentUnit.trainingCost}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u) u.trainingCost = Math.max(0, Number(e.target.value));
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>后勤点数</label>
                      <input
                        type="number"
                        min={0}
                        className="input"
                        value={currentUnit.logisticsCost}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u)
                              u.logisticsCost = Math.max(0, Number(e.target.value));
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>动态后勤消耗</label>
                      <input
                        type="number"
                        step={0.5}
                        min={0}
                        className="input"
                        value={currentUnit.dynamicLogisticsCost}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u)
                              u.dynamicLogisticsCost = Math.max(
                                0,
                                Number(e.target.value)
                              );
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>侦察半径 R_s (m)</label>
                      <input
                        type="number"
                        step={1}
                        min={0}
                        className="input"
                        value={currentUnit.reconRadiusMeters}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u)
                              u.reconRadiusMeters = Math.max(
                                0,
                                Number(e.target.value)
                              );
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>隐蔽发现半径 R_d (m)</label>
                      <input
                        type="number"
                        step={1}
                        min={0}
                        className="input"
                        value={currentUnit.detectionRadius.concealed}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u)
                              u.detectionRadius.concealed = Math.max(
                                0,
                                Number(e.target.value)
                              );
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>解除隐蔽发现半径 R_d (m)</label>
                      <input
                        type="number"
                        step={1}
                        min={0}
                        className="input"
                        value={currentUnit.detectionRadius.unconcealed}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u)
                              u.detectionRadius.unconcealed = Math.max(
                                0,
                                Number(e.target.value)
                              );
                          })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label>作战发现半径 R_d (m)</label>
                      <input
                        type="number"
                        step={1}
                        min={0}
                        className="input"
                        value={currentUnit.detectionRadius.combat}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u)
                              u.detectionRadius.combat = Math.max(
                                0,
                                Number(e.target.value)
                              );
                          })
                        }
                      />
                    </div>
                  </div>
                  <div
                    style={{
                      marginTop: 8,
                      fontSize: 12,
                      color: 'var(--text-muted)',
                    }}
                  >
                    侦察发现提示：A 发现 B 判据为 X = R_d(B) × R_s(A) / D &gt; 1（即有效发现距离
                    D &lt; R_d × R_s 米；例如当前单位在解除隐蔽时面对同型侦察可于{' '}
                    {Math.round(
                      currentUnit.detectionRadius.unconcealed *
                        currentUnit.reconRadiusMeters
                    )}
                    m 内被发现）。
                  </div>
                </div>

                {/* 武器挂载与防御抗性 */}
                <div className="card-section">
                  <div className="card-title">
                    <span>携带武器（可同时携带多种武器，各自独立循环结算）</span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                    {currentUnit.weaponIds.map((wid, idx) => {
                      const w = bundle.weapons.find((x) => x.id === wid);
                      return (
                        <span
                          key={`${wid}_${idx}`}
                          className="tag tag-blue"
                          style={{
                            padding: '4px 8px',
                            fontSize: 12,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          槽位#{idx + 1}: {w ? w.name : wid}
                          <button
                            className="btn btn-sm"
                            style={{ padding: '0 5px' }}
                            onClick={() =>
                              updateBundle((d) => {
                                const u = d.units.find((x) => x.id === currentUnit.id);
                                if (u) u.weaponIds.splice(idx, 1);
                              })
                            }
                          >
                            ×
                          </button>
                        </span>
                      );
                    })}
                    {currentUnit.weaponIds.length === 0 && (
                      <span style={{ color: 'var(--text-muted)' }}>
                        未挂载武器（无火力支援/侦察电战车辆）
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 8, maxWidth: 420 }}>
                    <select
                      id="add-weapon-select"
                      className="select"
                      defaultValue={bundle.weapons[0]?.id ?? ''}
                    >
                      {bundle.weapons.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}（射程{w.rangeMeters}m / 伤害{w.damage}）
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn btn-primary"
                      style={{ whiteSpace: 'nowrap' }}
                      onClick={() => {
                        const sel = document.getElementById(
                          'add-weapon-select'
                        ) as HTMLSelectElement | null;
                        if (!sel || !sel.value) return;
                        updateBundle((d) => {
                          const u = d.units.find((x) => x.id === currentUnit.id);
                          if (u) u.weaponIds.push(sel.value);
                        });
                      }}
                    >
                      + 挂载武器
                    </button>
                  </div>
                </div>

                <div className="card-section">
                  <div className="card-title">
                    <span>防御抗性（0 ~ 1，新增武器伤害类型默认抗性为 0）</span>
                  </div>
                  <div className="form-grid">
                    {bundle.damageTypes.map((dt) => {
                      const val = currentUnit.resistances[dt.id] ?? 0;
                      return (
                        <div key={dt.id} className="form-field">
                          <label>
                            {dt.name} ({Math.round(val * 100)}% 减免)
                          </label>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.05}
                              value={val}
                              style={{ flex: 1 }}
                              onChange={(e) =>
                                updateBundle((d) => {
                                  const u = d.units.find(
                                    (x) => x.id === currentUnit.id
                                  );
                                  if (u)
                                    u.resistances[dt.id] = Number(e.target.value);
                                })
                              }
                            />
                            <input
                              type="number"
                              min={0}
                              max={1}
                              step={0.05}
                              className="input"
                              style={{ width: 68 }}
                              value={val}
                              onChange={(e) =>
                                updateBundle((d) => {
                                  const u = d.units.find(
                                    (x) => x.id === currentUnit.id
                                  );
                                  if (u)
                                    u.resistances[dt.id] = Math.min(
                                      1,
                                      Math.max(0, Number(e.target.value))
                                    );
                                })
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 特有属性：远程火力、电子干扰、反炮兵 */}
                <div className="card-section">
                  <div className="card-title">
                    <span>特种兵种特有属性</span>
                  </div>

                  <div style={{ marginBottom: 12 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={currentUnit.isLongRangeArtillery}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (u) u.isLongRangeArtillery = e.target.checked;
                          })
                        }
                      />
                      <strong>远程火力单位特有属性</strong>
                      <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                        （勾选后受电子干扰禁打/重叠减伤99%规则约束，可被反炮兵定位或自动调用反击）
                      </span>
                    </label>
                  </div>

                  <div
                    style={{
                      paddingTop: 10,
                      borderTop: '1px solid var(--border)',
                      marginBottom: 12,
                    }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(currentUnit.ewSpec?.enabled)}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (!u) return;
                            u.ewSpec = {
                              enabled: e.target.checked,
                              maxJammingRadiusMeters:
                                u.ewSpec?.maxJammingRadiusMeters ?? 900,
                              maxJammingAngleDeg:
                                u.ewSpec?.maxJammingAngleDeg ?? 110,
                              minJammingAngleDeg:
                                u.ewSpec?.minJammingAngleDeg ?? 25,
                              maxPowerDurationSec:
                                u.ewSpec?.maxPowerDurationSec ?? 45,
                              warmupTimeSec: u.ewSpec?.warmupTimeSec ?? 3.5,
                            };
                          })
                        }
                      />
                      <strong>电子干扰单位特有属性</strong>
                    </label>
                    {currentUnit.ewSpec?.enabled && (
                      <div className="form-grid" style={{ marginTop: 8 }}>
                        <div className="form-field">
                          <label>最大干扰半径 (m)</label>
                          <input
                            type="number"
                            className="input"
                            value={currentUnit.ewSpec.maxJammingRadiusMeters}
                            onChange={(e) =>
                              updateBundle((d) => {
                                const u = d.units.find((x) => x.id === currentUnit.id);
                                if (u?.ewSpec)
                                  u.ewSpec.maxJammingRadiusMeters = Math.max(
                                    50,
                                    Number(e.target.value)
                                  );
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>最大干扰角度 (°)</label>
                          <input
                            type="number"
                            className="input"
                            value={currentUnit.ewSpec.maxJammingAngleDeg}
                            onChange={(e) =>
                              updateBundle((d) => {
                                const u = d.units.find((x) => x.id === currentUnit.id);
                                if (u?.ewSpec)
                                  u.ewSpec.maxJammingAngleDeg = Math.min(
                                    360,
                                    Math.max(5, Number(e.target.value))
                                  );
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>最小干扰角度 (°)</label>
                          <input
                            type="number"
                            className="input"
                            value={currentUnit.ewSpec.minJammingAngleDeg}
                            onChange={(e) =>
                              updateBundle((d) => {
                                const u = d.units.find((x) => x.id === currentUnit.id);
                                if (u?.ewSpec)
                                  u.ewSpec.minJammingAngleDeg = Math.min(
                                    360,
                                    Math.max(5, Number(e.target.value))
                                  );
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>最大功率下干扰时间 (s)</label>
                          <input
                            type="number"
                            step={0.5}
                            className="input"
                            value={currentUnit.ewSpec.maxPowerDurationSec}
                            onChange={(e) =>
                              updateBundle((d) => {
                                const u = d.units.find((x) => x.id === currentUnit.id);
                                if (u?.ewSpec)
                                  u.ewSpec.maxPowerDurationSec = Math.max(
                                    1,
                                    Number(e.target.value)
                                  );
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>预热时间 (s)</label>
                          <input
                            type="number"
                            step={0.5}
                            className="input"
                            value={currentUnit.ewSpec.warmupTimeSec}
                            onChange={(e) =>
                              updateBundle((d) => {
                                const u = d.units.find((x) => x.id === currentUnit.id);
                                if (u?.ewSpec)
                                  u.ewSpec.warmupTimeSec = Math.max(
                                    0,
                                    Number(e.target.value)
                                  );
                              })
                            }
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div style={{ paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(currentUnit.counterBatterySpec?.enabled)}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const u = d.units.find((x) => x.id === currentUnit.id);
                            if (!u) return;
                            u.counterBatterySpec = {
                              enabled: e.target.checked,
                              locateTimeSec:
                                u.counterBatterySpec?.locateTimeSec ?? 5.0,
                            };
                          })
                        }
                      />
                      <strong>反炮兵单位特有属性</strong>
                    </label>
                    {currentUnit.counterBatterySpec?.enabled && (
                      <div className="form-grid" style={{ marginTop: 8 }}>
                        <div className="form-field">
                          <label>定位时间 (s)</label>
                          <input
                            type="number"
                            step={0.5}
                            min={0.5}
                            className="input"
                            value={currentUnit.counterBatterySpec.locateTimeSec}
                            onChange={(e) =>
                              updateBundle((d) => {
                                const u = d.units.find((x) => x.id === currentUnit.id);
                                if (u?.counterBatterySpec)
                                  u.counterBatterySpec.locateTimeSec = Math.max(
                                    0.5,
                                    Number(e.target.value)
                                  );
                              })
                            }
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* 几何图形单位图标编辑器 + 敌我颜色对比预览 */}
                <div className="card-section">
                  <div className="card-title">
                    <span>几何单位图标编辑器（可拖拽画布图元 · 敌我阵营双色实时预览）</span>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        const newShape: UnitIconShape = {
                          id: `sh_${Date.now().toString(36)}`,
                          type: 'circle',
                          x: 50,
                          y: 50,
                          width: 30,
                          height: 30,
                          fill: 'white',
                          stroke: 'white',
                          strokeWidth: 3,
                        };
                        updateBundle((d) => {
                          const u = d.units.find((x) => x.id === currentUnit.id);
                          if (u) u.icon.shapes.push(newShape);
                        });
                        setSelectedShapeId(newShape.id);
                      }}
                    >
                      + 添加几何图形
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                      <div style={{ textAlign: 'center' }}>
                        <IconPreviewCanvas
                          icon={currentUnit.icon}
                          faction="red"
                          size={128}
                          interactiveShapeId={selectedShapeId}
                          onDragShape={(dx, dy) => {
                            if (!selectedShapeId) return;
                            updateBundle((d) => {
                              const u = d.units.find(
                                (x) => x.id === currentUnit.id
                              );
                              const sh = u?.icon.shapes.find(
                                (s) => s.id === selectedShapeId
                              );
                              if (!sh) return;
                              sh.x = Math.round(
                                Math.max(0, Math.min(100, sh.x + dx))
                              );
                              sh.y = Math.round(
                                Math.max(0, Math.min(100, sh.y + dy))
                              );
                              if (sh.type === 'line') {
                                sh.x2 = Math.round(
                                  Math.max(
                                    0,
                                    Math.min(100, (sh.x2 ?? 70) + dx)
                                  )
                                );
                                sh.y2 = Math.round(
                                  Math.max(
                                    0,
                                    Math.min(100, (sh.y2 ?? 50) + dy)
                                  )
                                );
                              }
                            });
                          }}
                        />
                        <div style={{ marginTop: 4, fontSize: 12 }}>
                          <span className="tag tag-red">红方（我方/攻方）预览</span>
                        </div>
                      </div>

                      <div style={{ textAlign: 'center' }}>
                        <IconPreviewCanvas
                          icon={currentUnit.icon}
                          faction="blue"
                          size={128}
                        />
                        <div style={{ marginTop: 4, fontSize: 12 }}>
                          <span className="tag tag-blue">蓝方（敌方/守方）预览</span>
                        </div>
                      </div>
                    </div>

                    <div style={{ flex: 1, minWidth: 280 }}>
                      <div style={{ marginBottom: 8, fontWeight: 600 }}>
                        图层列表（点击选择后可在左侧画布拖动位置）：
                      </div>
                      {currentUnit.icon.shapes.map((sh, idx) => (
                        <div
                          key={sh.id}
                          className={`list-item ${
                            sh.id === selectedShapeId ? 'selected' : ''
                          }`}
                          onClick={() => setSelectedShapeId(sh.id)}
                        >
                          <span>
                            #{idx + 1} {PRIMITIVE_LABELS[sh.type]} ({sh.x}, {sh.y})
                          </span>
                          <button
                            className="btn btn-sm btn-danger"
                            disabled={currentUnit.icon.shapes.length <= 1}
                            onClick={(e) => {
                              e.stopPropagation();
                              updateBundle((d) => {
                                const u = d.units.find(
                                  (x) => x.id === currentUnit.id
                                );
                                if (u)
                                  u.icon.shapes = u.icon.shapes.filter(
                                    (s) => s.id !== sh.id
                                  );
                              });
                            }}
                          >
                            删除
                          </button>
                        </div>
                      ))}

                      {(() => {
                        const activeShape = currentUnit.icon.shapes.find(
                          (s) => s.id === selectedShapeId
                        );
                        if (!activeShape) return null;
                        return (
                          <div className="form-grid" style={{ marginTop: 10 }}>
                            <div className="form-field">
                              <label>几何类型</label>
                              <select
                                className="select"
                                value={activeShape.type}
                                onChange={(e) =>
                                  updateBundle((d) => {
                                    const u = d.units.find(
                                      (x) => x.id === currentUnit.id
                                    );
                                    const s = u?.icon.shapes.find(
                                      (x) => x.id === activeShape.id
                                    );
                                    if (s) {
                                      s.type = e.target
                                        .value as IconPrimitiveType;
                                      if (s.type === 'line') {
                                        s.x2 = s.x2 ?? 75;
                                        s.y2 = s.y2 ?? 30;
                                      }
                                    }
                                  })
                                }
                              >
                                {Object.entries(PRIMITIVE_LABELS).map(
                                  ([k, label]) => (
                                    <option key={k} value={k}>
                                      {label}
                                    </option>
                                  )
                                )}
                              </select>
                            </div>
                            <div className="form-field">
                              <label>填充颜色角色</label>
                              <select
                                className="select"
                                value={activeShape.fill}
                                onChange={(e) =>
                                  updateBundle((d) => {
                                    const u = d.units.find(
                                      (x) => x.id === currentUnit.id
                                    );
                                    const s = u?.icon.shapes.find(
                                      (x) => x.id === activeShape.id
                                    );
                                    if (s)
                                      s.fill = e.target.value as IconColorRole;
                                  })
                                }
                              >
                                {Object.entries(COLOR_ROLE_LABELS).map(
                                  ([k, label]) => (
                                    <option key={k} value={k}>
                                      {label}
                                    </option>
                                  )
                                )}
                              </select>
                            </div>
                            <div className="form-field">
                              <label>描边颜色角色</label>
                              <select
                                className="select"
                                value={activeShape.stroke}
                                onChange={(e) =>
                                  updateBundle((d) => {
                                    const u = d.units.find(
                                      (x) => x.id === currentUnit.id
                                    );
                                    const s = u?.icon.shapes.find(
                                      (x) => x.id === activeShape.id
                                    );
                                    if (s)
                                      s.stroke = e.target.value as IconColorRole;
                                  })
                                }
                              >
                                {Object.entries(COLOR_ROLE_LABELS).map(
                                  ([k, label]) => (
                                    <option key={k} value={k}>
                                      {label}
                                    </option>
                                  )
                                )}
                              </select>
                            </div>
                            <div className="form-field">
                              <label>线宽 (0~16)</label>
                              <input
                                type="number"
                                min={0}
                                max={16}
                                className="input"
                                value={activeShape.strokeWidth}
                                onChange={(e) =>
                                  updateBundle((d) => {
                                    const u = d.units.find(
                                      (x) => x.id === currentUnit.id
                                    );
                                    const s = u?.icon.shapes.find(
                                      (x) => x.id === activeShape.id
                                    );
                                    if (s)
                                      s.strokeWidth = Number(e.target.value);
                                  })
                                }
                              />
                            </div>
                            <div className="form-field">
                              <label>中心/起点 X (0~100)</label>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                className="input"
                                value={activeShape.x}
                                onChange={(e) =>
                                  updateBundle((d) => {
                                    const u = d.units.find(
                                      (x) => x.id === currentUnit.id
                                    );
                                    const s = u?.icon.shapes.find(
                                      (x) => x.id === activeShape.id
                                    );
                                    if (s) s.x = Number(e.target.value);
                                  })
                                }
                              />
                            </div>
                            <div className="form-field">
                              <label>中心/起点 Y (0~100)</label>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                className="input"
                                value={activeShape.y}
                                onChange={(e) =>
                                  updateBundle((d) => {
                                    const u = d.units.find(
                                      (x) => x.id === currentUnit.id
                                    );
                                    const s = u?.icon.shapes.find(
                                      (x) => x.id === activeShape.id
                                    );
                                    if (s) s.y = Number(e.target.value);
                                  })
                                }
                              />
                            </div>
                            {activeShape.type === 'line' ? (
                              <>
                                <div className="form-field">
                                  <label>终点 X2 (0~100)</label>
                                  <input
                                    type="number"
                                    min={0}
                                    max={100}
                                    className="input"
                                    value={activeShape.x2 ?? 75}
                                    onChange={(e) =>
                                      updateBundle((d) => {
                                        const u = d.units.find(
                                          (x) => x.id === currentUnit.id
                                        );
                                        const s = u?.icon.shapes.find(
                                          (x) => x.id === activeShape.id
                                        );
                                        if (s) s.x2 = Number(e.target.value);
                                      })
                                    }
                                  />
                                </div>
                                <div className="form-field">
                                  <label>终点 Y2 (0~100)</label>
                                  <input
                                    type="number"
                                    min={0}
                                    max={100}
                                    className="input"
                                    value={activeShape.y2 ?? 30}
                                    onChange={(e) =>
                                      updateBundle((d) => {
                                        const u = d.units.find(
                                          (x) => x.id === currentUnit.id
                                        );
                                        const s = u?.icon.shapes.find(
                                          (x) => x.id === activeShape.id
                                        );
                                        if (s) s.y2 = Number(e.target.value);
                                      })
                                    }
                                  />
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="form-field">
                                  <label>宽度 (2~100)</label>
                                  <input
                                    type="number"
                                    min={2}
                                    max={100}
                                    className="input"
                                    value={activeShape.width}
                                    onChange={(e) =>
                                      updateBundle((d) => {
                                        const u = d.units.find(
                                          (x) => x.id === currentUnit.id
                                        );
                                        const s = u?.icon.shapes.find(
                                          (x) => x.id === activeShape.id
                                        );
                                        if (s) s.width = Number(e.target.value);
                                      })
                                    }
                                  />
                                </div>
                                <div className="form-field">
                                  <label>高度 (2~100)</label>
                                  <input
                                    type="number"
                                    min={2}
                                    max={100}
                                    className="input"
                                    value={activeShape.height}
                                    onChange={(e) =>
                                      updateBundle((d) => {
                                        const u = d.units.find(
                                          (x) => x.id === currentUnit.id
                                        );
                                        const s = u?.icon.shapes.find(
                                          (x) => x.id === activeShape.id
                                        );
                                        if (s) s.height = Number(e.target.value);
                                      })
                                    }
                                  />
                                </div>
                                <div className="form-field">
                                  <label>旋转角度 (°)</label>
                                  <input
                                    type="number"
                                    className="input"
                                    value={activeShape.rotationDeg ?? 0}
                                    onChange={(e) =>
                                      updateBundle((d) => {
                                        const u = d.units.find(
                                          (x) => x.id === currentUnit.id
                                        );
                                        const s = u?.icon.shapes.find(
                                          (x) => x.id === activeShape.id
                                        );
                                        if (s)
                                          s.rotationDeg = Number(e.target.value);
                                      })
                                    }
                                  />
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div>请从左侧选择一个作战单位</div>
            )}
          </div>
        </div>
      )}

      {/* ==================== 武器属性编辑 ==================== */}
      {subTab === 'weapons' && (
        <div className="split-workspace">
          <div className="sidebar-panel">
            <div className="panel-header">
              <span>武器列表</span>
              <button className="btn btn-sm btn-primary" onClick={addWeapon}>
                + 新增武器
              </button>
            </div>
            <div className="panel-body">
              {bundle.weapons.map((w) => (
                <div
                  key={w.id}
                  className={`list-item ${
                    w.id === selectedWeaponId ? 'selected' : ''
                  }`}
                  onClick={() => setSelectedWeaponId(w.id)}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{w.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {w.damageCategory === 'area' ? '范围伤害' : '单体伤害'} · 射程{' '}
                      {w.rangeMeters}m · 伤害 {w.damage}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="editor-scroll">
            {currentWeapon && (
              <div className="card-section">
                <div className="card-title">
                  <span>武器属性模板</span>
                  <button
                    className="btn btn-sm btn-danger"
                    disabled={bundle.weapons.length <= 1}
                    onClick={() => {
                      updateBundle((d) => {
                        d.weapons = d.weapons.filter(
                          (x) => x.id !== currentWeapon.id
                        );
                        d.units.forEach((u) => {
                          u.weaponIds = u.weaponIds.filter(
                            (wid) => wid !== currentWeapon.id
                          );
                        });
                      });
                      const next = bundle.weapons.find(
                        (x) => x.id !== currentWeapon.id
                      );
                      setSelectedWeaponId(next?.id ?? '');
                    }}
                  >
                    删除武器
                  </button>
                </div>

                <div className="form-grid">
                  <div className="form-field">
                    <label>武器名称</label>
                    <input
                      className="input"
                      value={currentWeapon.name}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w) w.name = e.target.value;
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>伤害类型</label>
                    <select
                      className="select"
                      value={currentWeapon.damageTypeId}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w) w.damageTypeId = e.target.value;
                        })
                      }
                    >
                      {bundle.damageTypes.map((dt) => (
                        <option key={dt.id} value={dt.id}>
                          {dt.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-field">
                    <label>伤害大类</label>
                    <select
                      className="select"
                      value={currentWeapon.damageCategory}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w) {
                            w.damageCategory = e.target.value as DamageCategory;
                            if (
                              w.damageCategory === 'area' &&
                              w.blastRadiusMeters <= 0
                            ) {
                              w.blastRadiusMeters = 80;
                            }
                          }
                        })
                      }
                    >
                      <option value="single">单体伤害</option>
                      <option value="area">范围伤害</option>
                    </select>
                  </div>
                  {currentWeapon.damageCategory === 'area' && (
                    <div className="form-field">
                      <label>范围伤害半径 (m)</label>
                      <input
                        type="number"
                        min={5}
                        className="input"
                        value={currentWeapon.blastRadiusMeters}
                        onChange={(e) =>
                          updateBundle((d) => {
                            const w = d.weapons.find(
                              (x) => x.id === currentWeapon.id
                            );
                            if (w)
                              w.blastRadiusMeters = Math.max(
                                5,
                                Number(e.target.value)
                              );
                          })
                        }
                      />
                    </div>
                  )}
                  <div className="form-field">
                    <label>伤害</label>
                    <input
                      type="number"
                      min={0}
                      className="input"
                      value={currentWeapon.damage}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w) w.damage = Math.max(0, Number(e.target.value));
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>射程 (m)</label>
                    <input
                      type="number"
                      min={10}
                      className="input"
                      value={currentWeapon.rangeMeters}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w)
                            w.rangeMeters = Math.max(10, Number(e.target.value));
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>循环时间 (s)</label>
                    <input
                      type="number"
                      step={0.1}
                      min={0.1}
                      className="input"
                      value={currentWeapon.cycleTimeSec}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w)
                            w.cycleTimeSec = Math.max(
                              0.1,
                              Number(e.target.value)
                            );
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>重新装填时间 (s)</label>
                    <input
                      type="number"
                      step={0.5}
                      min={0.1}
                      className="input"
                      value={currentWeapon.reloadTimeSec}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w)
                            w.reloadTimeSec = Math.max(
                              0.1,
                              Number(e.target.value)
                            );
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>总弹药数量</label>
                    <input
                      type="number"
                      min={1}
                      className="input"
                      value={currentWeapon.totalAmmo}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w)
                            w.totalAmmo = Math.max(1, Number(e.target.value));
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>补给动态后勤消耗</label>
                    <input
                      type="number"
                      step={0.5}
                      min={0}
                      className="input"
                      value={currentWeapon.resupplyDynamicLogisticsCost}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const w = d.weapons.find(
                            (x) => x.id === currentWeapon.id
                          );
                          if (w)
                            w.resupplyDynamicLogisticsCost = Math.max(
                              0,
                              Number(e.target.value)
                            );
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== 伤害类型编辑 ==================== */}
      {subTab === 'damageTypes' && (
        <div className="editor-scroll">
          <div className="card-section" style={{ maxWidth: 680 }}>
            <div className="card-title">
              <span>伤害类型列表（新增类型时，所有单位默认抗性自动设为 0）</span>
              <button className="btn btn-sm btn-primary" onClick={addDamageType}>
                + 新增伤害类型
              </button>
            </div>
            {bundle.damageTypes.map((dt) => (
              <div
                key={dt.id}
                style={{
                  display: 'flex',
                  gap: 10,
                  marginBottom: 8,
                  alignItems: 'center',
                }}
              >
                <input
                  className="input"
                  value={dt.name}
                  onChange={(e) =>
                    updateBundle((d) => {
                      const target = d.damageTypes.find((x) => x.id === dt.id);
                      if (target) target.name = e.target.value;
                    })
                  }
                />
                <button
                  className="btn btn-sm btn-danger"
                  disabled={bundle.damageTypes.length <= 1}
                  onClick={() =>
                    updateBundle((d) => {
                      d.damageTypes = d.damageTypes.filter((x) => x.id !== dt.id);
                    })
                  }
                >
                  删除
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ==================== 参谋部编辑 ==================== */}
      {subTab === 'headquarters' && (
        <div className="split-workspace">
          <div className="sidebar-panel">
            <div className="panel-header">
              <span>参谋部模板</span>
              <button className="btn btn-sm btn-primary" onClick={addHq}>
                + 新增参谋部
              </button>
            </div>
            <div className="panel-body">
              {bundle.headquarters.map((hq) => (
                <div
                  key={hq.id}
                  className={`list-item ${
                    hq.id === selectedHqId ? 'selected' : ''
                  }`}
                  onClick={() => setSelectedHqId(hq.id)}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{hq.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      编制 {hq.maxOrganization} · 带宽{' '}
                      {hq.communicationBandwidthMbps}Mbps
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="editor-scroll">
            {currentHq && (
              <div className="card-section">
                <div className="card-title">
                  <span>参谋部约束属性</span>
                  <button
                    className="btn btn-sm btn-danger"
                    disabled={bundle.headquarters.length <= 1}
                    onClick={() => {
                      updateBundle((d) => {
                        d.headquarters = d.headquarters.filter(
                          (x) => x.id !== currentHq.id
                        );
                      });
                      const next = bundle.headquarters.find(
                        (x) => x.id !== currentHq.id
                      );
                      setSelectedHqId(next?.id ?? '');
                    }}
                  >
                    删除参谋部
                  </button>
                </div>

                <div className="form-grid">
                  <div className="form-field">
                    <label>参谋部名称</label>
                    <input
                      className="input"
                      value={currentHq.name}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const h = d.headquarters.find(
                            (x) => x.id === currentHq.id
                          );
                          if (h) h.name = e.target.value;
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>总编制数</label>
                    <input
                      type="number"
                      min={1}
                      className="input"
                      value={currentHq.maxOrganization}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const h = d.headquarters.find(
                            (x) => x.id === currentHq.id
                          );
                          if (h)
                            h.maxOrganization = Math.max(
                              1,
                              Number(e.target.value)
                            );
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>总培养点数</label>
                    <input
                      type="number"
                      min={1}
                      className="input"
                      value={currentHq.maxTrainingPoints}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const h = d.headquarters.find(
                            (x) => x.id === currentHq.id
                          );
                          if (h)
                            h.maxTrainingPoints = Math.max(
                              1,
                              Number(e.target.value)
                            );
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>总后勤点数</label>
                    <input
                      type="number"
                      min={1}
                      className="input"
                      value={currentHq.maxLogisticsPoints}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const h = d.headquarters.find(
                            (x) => x.id === currentHq.id
                          );
                          if (h)
                            h.maxLogisticsPoints = Math.max(
                              1,
                              Number(e.target.value)
                            );
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>动态后勤能力</label>
                    <input
                      type="number"
                      min={1}
                      className="input"
                      value={currentHq.dynamicLogisticsCapacity}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const h = d.headquarters.find(
                            (x) => x.id === currentHq.id
                          );
                          if (h)
                            h.dynamicLogisticsCapacity = Math.max(
                              1,
                              Number(e.target.value)
                            );
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label>通信带宽 (Mbps)</label>
                    <input
                      type="number"
                      min={1}
                      className="input"
                      value={currentHq.communicationBandwidthMbps}
                      onChange={(e) =>
                        updateBundle((d) => {
                          const h = d.headquarters.find(
                            (x) => x.id === currentHq.id
                          );
                          if (h)
                            h.communicationBandwidthMbps = Math.max(
                              1,
                              Number(e.target.value)
                            );
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
