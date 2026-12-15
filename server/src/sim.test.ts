import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import {
  createDefaultAttributes,
  createDefaultMaps,
  GameSimulation,
  isPointOnRoad,
  MatchDeploymentSetup,
  ShortestTimePathfinder,
} from '../../shared/src';
import { createAppServer } from './index';

async function runTests() {
  console.log('=== 开始执行《林彪模拟器》核心机制与服务端集成测试 ===');

  const attrs = createDefaultAttributes();
  const maps = createDefaultMaps();
  const bridgeMap = maps[0]; // 双桥走廊攻坚战
  const ringMap = maps[1]; // 环线高地争夺战

  // 1. 最短时间寻路：自动吸附公路与跨河桥梁
  {
    const pfBridge = new ShortestTimePathfinder(bridgeMap);
    const pathAcrossRiver = pfBridge.findShortestTimePath(
      { x: 260, y: 540 },
      { x: 2700, y: 980 }
    );
    assert.ok(pathAcrossRiver.length >= 2, '跨河寻路应找到有效路径');
    const roadWaypoints = pathAcrossRiver.filter((pt) =>
      isPointOnRoad(pt, bridgeMap)
    );
    assert.ok(
      roadWaypoints.length >= 2,
      '跨河最短时间路径应自动吸附并利用公路与桥梁'
    );

    // 环线公路绕开中央低速沼泽验证
    const pfRing = new ShortestTimePathfinder(ringMap);
    const pathAroundSwamp = pfRing.findShortestTimePath(
      { x: 260, y: 800 },
      { x: 2260, y: 800 }
    );
    const usesHighway = pathAroundSwamp.some((pt) => isPointOnRoad(pt, ringMap));
    assert.ok(usesHighway, '面对中央沼泽，最小时间寻路应自动吸附外围高速公路');
    console.log('[PASS] 1. 最小时间寻路自动吸附公路与跨河桥梁验证通过');
  }

  // 2. 循环制同帧互射伤害结算（基于帧初生命快照与向下取整公式）
  {
    const setup: MatchDeploymentSetup = {
      seed: 100,
      red: {
        hqId: 'hq_combined_arms',
        ready: true,
        placements: [
          {
            placementId: 'r1',
            templateId: 'unit_mbt',
            position: { x: 800, y: 800 },
          },
        ],
      },
      blue: {
        hqId: 'hq_combined_arms',
        ready: true,
        placements: [
          {
            placementId: 'b1',
            templateId: 'unit_mbt',
            position: { x: 1100, y: 800 }, // 距离 300m，双武器均在射程且可互相发现
          },
        ],
      },
    };

    const sim = new GameSimulation(attrs, ringMap, setup, 20);
    const raw = sim.getRawState();
    const redTank = raw.units.find((u) => u.faction === 'red')!;
    const blueTank = raw.units.find((u) => u.faction === 'blue')!;

    // 设定带小数的非满血值 160.9 / 320 -> int[160.9]/320 = 160/320 = 0.5
    redTank.hp = 160.9;
    blueTank.hp = 160.9;

    sim.step();

    // 125mm滑膛炮: 78 * (1 - 0.55) * 0.5 = 17.55
    // 并列重机枪: 14 * (1 - 0.90) * 0.5 = 0.70
    // 合计单帧首轮循环伤害 = 18.25 -> 剩余生命 160.9 - 18.25 = 142.65
    assert.ok(
      Math.abs(redTank.hp - blueTank.hp) < 1e-9,
      '同帧互射双方应严格基于帧初各自属性同步结算，结果完全对称'
    );
    assert.ok(
      Math.abs(redTank.hp - 142.65) < 1e-6,
      `伤害公式 int[当前生命]/总生命 结算结果应为 142.65，实际为 ${redTank.hp}`
    );
    console.log('[PASS] 2. 循环制帧初同步结算与向下取整伤害公式验证通过');
  }

  // 3. 侦察公式 X = R_d * R_s / D > 1 与三态发现半径
  {
    const setup: MatchDeploymentSetup = {
      seed: 101,
      red: {
        hqId: 'hq_combined_arms',
        ready: true,
        placements: [
          {
            placementId: 'r_obs',
            templateId: 'unit_mbt', // R_s = 22
            position: { x: 500, y: 500 },
          },
        ],
      },
      blue: {
        hqId: 'hq_combined_arms',
        ready: true,
        placements: [
          {
            placementId: 'b_inf',
            templateId: 'unit_mech_inf', // R_d: concealed=9, unconcealed=18, combat=28
            position: { x: 800, y: 500 }, // D = 300m
          },
        ],
      },
    };
    const sim = new GameSimulation(attrs, ringMap, setup, 20);
    const raw = sim.getRawState();
    const obs = raw.units[0];
    const inf = raw.units[1];

    // 解除隐蔽时: X = 18 * 22 / 300 = 396 / 300 = 1.32 > 1 -> 可发现
    inf.posture = 'unconcealed';
    assert.equal(sim.canUnitDetectEnemy(obs, inf), true);

    // 隐蔽姿态时: X = 9 * 22 / 300 = 198 / 300 = 0.66 <= 1 -> 不可发现
    inf.posture = 'concealed';
    assert.equal(sim.canUnitDetectEnemy(obs, inf), false);

    console.log('[PASS] 3. 侦察公式 X = R_d * R_s / D > 1 与隐蔽姿态验证通过');
  }

  // 4. 无线电静默、电子干扰预热压制、重连达上限转失联、手动重连、全频段压制
  {
    const setup: MatchDeploymentSetup = {
      seed: 102,
      red: {
        hqId: 'hq_info_warfare',
        ready: true,
        placements: [
          {
            placementId: 'r_ew',
            templateId: 'unit_ew_jammer',
            position: { x: 700, y: 800 },
          },
        ],
      },
      blue: {
        hqId: 'hq_info_warfare',
        ready: true,
        placements: [
          {
            placementId: 'b_target',
            templateId: 'unit_recon_veh',
            position: { x: 1100, y: 800 }, // 400m 处在干扰半径 950m 内
          },
        ],
      },
    };
    const testMap = {
      ...ringMap,
      reconnectIntervalSec: 1.0,
      maxReconnectAttempts: 2,
      reconnectDurationSec: 1.0,
      fullBandSuppressionBandwidthLossMbps: 12,
    };
    const sim = new GameSimulation(attrs, testMap, setup, 20);

    // 测试玩家主动静默：释放带宽且隐藏遥测信息
    const blueUnitId = sim.getRawState().units.find((u) => u.faction === 'blue')!.id;
    sim.step([
      {
        type: 'set_radio_state',
        faction: 'blue',
        unitId: blueUnitId,
        mode: 'silent',
      },
    ]);
    let blueView = sim.getFilteredView('blue');
    assert.equal(blueView.ownSummary.usedBandwidthMbps, 0);
    assert.equal(blueView.ownRoster[0].telemetry, null, '静默单位不应回传遥测');

    // 重新启用
    sim.step([
      {
        type: 'set_radio_state',
        faction: 'blue',
        unitId: blueUnitId,
        mode: 'active',
      },
    ]);
    assert.equal(sim.getFilteredView('blue').ownRoster[0].commsState, 'active');

    // 红方启动电子干扰 -> 需先预热 3.5s
    const redEwId = sim.getRawState().units.find((u) => u.faction === 'red')!.id;
    sim.step([
      {
        type: 'configure_ew',
        faction: 'red',
        unitId: redEwId,
        enabled: true,
        directionRad: 0,
        angleDeg: 60,
        radiusMeters: 900,
      },
    ]);
    assert.equal(
      sim.getRawState().units.find((u) => u.id === redEwId)!.ew!.state,
      'warming_up'
    );

    // 推进 4 秒完成预热，蓝方单位应进入 jammed_reconnecting（仍占带宽）
    for (let i = 0; i < 80; i++) sim.step();
    blueView = sim.getFilteredView('blue');
    assert.equal(blueView.ownRoster[0].commsState, 'jammed_reconnecting');
    assert.ok(blueView.ownSummary.usedBandwidthMbps > 0, '自动重连期间不释放带宽');
    assert.equal(blueView.ownRoster[0].telemetry, null, '被压制等效静默无遥测');

    // 再推进 2.5 秒超过 2 次重连上限，自动释放通信带宽并标记为 lost 失联
    for (let i = 0; i < 50; i++) sim.step();
    blueView = sim.getFilteredView('blue');
    assert.equal(blueView.ownRoster[0].commsState, 'lost');
    assert.equal(blueView.ownSummary.usedBandwidthMbps, 0, '失联后自动释放带宽');

    // 红方关闭电子干扰后，蓝方手动重连恢复指挥权
    sim.step([
      {
        type: 'configure_ew',
        faction: 'red',
        unitId: redEwId,
        enabled: false,
        directionRad: 0,
        angleDeg: 60,
        radiusMeters: 900,
      },
      {
        type: 'set_radio_state',
        faction: 'blue',
        unitId: blueUnitId,
        mode: 'reconnect',
      },
    ]);
    assert.equal(
      sim.getFilteredView('blue').ownRoster[0].commsState,
      'manual_reconnecting'
    );
    for (let i = 0; i < 25; i++) sim.step();
    assert.equal(
      sim.getFilteredView('blue').ownRoster[0].commsState,
      'active',
      '未被电子压制时手动重连应恢复指挥权'
    );

    // 全频段电子压制降低双方通信带宽上限
    const prevMax = sim.getFilteredView('blue').ownSummary.effectiveMaxBandwidthMbps;
    sim.step([
      { type: 'set_full_band_suppression', faction: 'red', active: true },
    ]);
    assert.equal(
      sim.getFilteredView('blue').ownSummary.effectiveMaxBandwidthMbps,
      prevMax - 12
    );
    assert.equal(
      sim.getFilteredView('red').ownSummary.effectiveMaxBandwidthMbps,
      prevMax - 12
    );
    console.log('[PASS] 4. 通信静默、电子干扰预热压制、失联重连与全频段压制验证通过');
  }

  // 5. 炮击与反炮击（干扰区禁打、重叠区域99%减伤、反炮兵定位自动调用己方远程火力反击）
  {
    const setup: MatchDeploymentSetup = {
      seed: 103,
      red: {
        hqId: 'hq_info_warfare',
        ready: true,
        placements: [
          {
            placementId: 'r_arty',
            templateId: 'unit_spg_155',
            position: { x: 400, y: 800 },
          },
        ],
      },
      blue: {
        hqId: 'hq_info_warfare',
        ready: true,
        placements: [
          {
            placementId: 'b_ew',
            templateId: 'unit_ew_jammer',
            position: { x: 1600, y: 800 },
          },
          {
            placementId: 'b_inf_jammed',
            templateId: 'unit_mech_inf',
            position: { x: 1450, y: 800 }, // 位于干扰扇形内
          },
          {
            placementId: 'b_inf_outside',
            templateId: 'unit_mech_inf',
            position: { x: 1350, y: 800 }, // 位于干扰扇形外，但在爆炸半径 120m 内！
          },
          {
            placementId: 'b_cb',
            templateId: 'unit_counter_battery',
            position: { x: 2100, y: 700 },
          },
          {
            placementId: 'b_arty',
            templateId: 'unit_spg_155',
            position: { x: 2200, y: 800 }, // 距红方火炮 1800m <= 2600m 射程内
          },
        ],
      },
    };

    const sim = new GameSimulation(attrs, ringMap, setup, 20);
    const raw = sim.getRawState();
    const redArty = raw.units.find((u) => u.templateId === 'unit_spg_155' && u.faction === 'red')!;
    const blueEw = raw.units.find((u) => u.templateId === 'unit_ew_jammer')!;
    const blueArty = raw.units.find((u) => u.templateId === 'unit_spg_155' && u.faction === 'blue')!;
    const infJammed = raw.units.find((u) => u.position.x === 1450)!;
    const infOutside = raw.units.find((u) => u.position.x === 1350)!;

    // 蓝方电子车朝左 (PI) 开启半径 200m 干扰（覆盖 x=1400..1600，故 1450 在干扰内，1350 在干扰外）
    sim.step([
      {
        type: 'configure_ew',
        faction: 'blue',
        unitId: blueEw.id,
        enabled: true,
        directionRad: Math.PI,
        angleDeg: 60,
        radiusMeters: 200,
      },
    ]);
    for (let i = 0; i < 80; i++) sim.step(); // 完成预热
    assert.equal(blueEw.ew!.state, 'active');

    // (a) 红方火炮尝试直接打击被干扰坐标 (1450, 800) -> 应被拒绝！
    sim.step([
      {
        type: 'issue_attack_ground',
        faction: 'red',
        unitIds: [redArty.id],
        target: { x: 1450, y: 800 },
      },
    ]);
    assert.notEqual(
      redArty.order.type,
      'attack_ground',
      '被电子干扰覆盖的区域不能被远程火力直接设定为打击目标'
    );

    // (b) 红方火炮打击干扰区边缘外侧 (1390, 800)（未受干扰，爆炸半径 120m 同时覆盖 1350 与 1450）
    const hpBeforeOut = infOutside.hp;
    const hpBeforeJam = infJammed.hp;
    sim.step([
      {
        type: 'issue_attack_ground',
        faction: 'red',
        unitIds: [redArty.id],
        target: { x: 1390, y: 800 },
      },
    ]);

    const lossOutside = hpBeforeOut - infOutside.hp;
    const lossJammed = hpBeforeJam - infJammed.hp;
    assert.ok(lossOutside > 50, '干扰区外目标应承受全额范围高爆伤害');
    assert.ok(
      Math.abs(lossJammed - lossOutside * 0.01) < 1e-5,
      `干扰重叠区域伤害应减免99%，期望 ${lossOutside * 0.01}，实际 ${lossJammed}`
    );

    // (c) 验证蓝方启用状态的反炮兵雷达经过 4.5s 定位后，自动调用蓝方远程榴弹炮反击红方火炮！
    assert.equal(raw.counterBatteryTracks.length, 1, '红方远程开火应触发蓝方反炮兵追踪');
    for (let i = 0; i < 100; i++) sim.step(); // 推进 5.0 秒
    assert.equal(
      blueArty.order.type,
      'attack_ground',
      '反炮兵定位完成后应自动调用射程内己方远程火力单位反击'
    );
    assert.ok(
      redArty.hp < redArty.maxHp,
      '己方远程火力应已对定位的敌方远程火炮造成反击伤害'
    );
    console.log('[PASS] 5. 炮击禁打区、干扰重叠99%减伤与反炮兵自动联动反击验证通过');
  }

  // 6. 服务端 HTTP + WebSocket + 30场单文件回放容量上限联调测试
  {
    const { server, storage, wss } = createAppServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const attrRes = await fetch(`${baseUrl}/api/attributes`);
      assert.equal(attrRes.status, 200);
      const attrJson = await attrRes.json();
      assert.ok(Array.isArray(attrJson.units));

      const mapRes = await fetch(`${baseUrl}/api/maps`);
      assert.equal(mapRes.status, 200);

      // 测试 WebSocket 建房与快照锁定
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
      const roomCreatedPromise = new Promise<any>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('WS timeout')), 5000);
        ws.on('open', () => {
          ws.send(
            JSON.stringify({
              type: 'hello',
              clientId: 'test_host',
              playerName: '测试房主',
            })
          );
          ws.send(
            JSON.stringify({
              type: 'create_room',
              roomName: '自动化测试房间',
              mapId: ringMap.id,
            })
          );
        });
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'room_state' && msg.room) {
            clearTimeout(timeout);
            resolve(msg.room);
          }
        });
      });

      const createdRoom = await roomCreatedPromise;
      assert.equal(createdRoom.name, '自动化测试房间');
      ws.close();

      // 验证回放单文件自包含保存与最近 30 场上限自动清理
      const replaysDir = path.resolve(process.cwd(), 'data/replays');
      const beforeFiles = fs
        .readdirSync(replaysDir)
        .filter((f) => f.endsWith('.replay.json'));

      for (let i = 0; i < 33; i++) {
        storage.saveReplay({
          format: 'linbiaosim-replay-v1',
          matchId: `autotest_match_${i}`,
          title: `测试录像 #${i}`,
          createdAt: new Date(Date.now() + i * 1000).toISOString(),
          durationSec: 12,
          totalTicks: 240,
          tickRate: 20,
          winner: 'red',
          winReason: '测试胜利',
          redPlayerName: '红方',
          bluePlayerName: '蓝方',
          lockedAttributes: attrs,
          lockedMap: ringMap,
          initialSetup: {
            seed: 1,
            red: { hqId: 'hq_combined_arms', placements: [], ready: true },
            blue: { hqId: 'hq_combined_arms', placements: [], ready: true },
          },
          snapshots: [],
          frameCommands: [],
        });
      }

      const listed = storage.listReplays();
      assert.equal(
        listed.length,
        30,
        `默认服务器自动保留最近 30 次对局内容，实际为 ${listed.length}`
      );

      // 清理测试生成的临时回放文件（保留原有真实回放）
      const afterFiles = fs
        .readdirSync(replaysDir)
        .filter((f) => f.startsWith('autotest_match_'));
      for (const f of afterFiles) {
        fs.unlinkSync(path.join(replaysDir, f));
      }
      assert.ok(beforeFiles.length >= 0);

      console.log('[PASS] 6. HTTP/WebSocket 服务端接口与最近 30 场单文件回放容量上限验证通过');
    } finally {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  console.log('=== 全部测试通过！ ===');
}

runTests().catch((err) => {
  console.error('测试失败:', err);
  process.exit(1);
});
