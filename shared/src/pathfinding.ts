import {
  clamp,
  computeSegmentNormalizedTime,
  distance,
  getMapTerrainAt,
  isPointBlockedByRiver,
} from './geometry';
import { MapData, Vec2 } from './types';

interface NavEdge {
  to: number;
  /** 归一化时间成本 (m / terrainSpeedFactor) */
  normTimeCost: number;
}

interface NavNode {
  id: number;
  pos: Vec2;
  isRoadNode: boolean;
  edges: NavEdge[];
}

/**
 * 最短时间寻路导航图：
 * 结合连续地形网格采样节点 + 公路中心线加密路网节点，
 * 边权为归一化通行时间 (距离 / 速度系数)，A* 启发式使用地图最高速度倍率保证可采纳性，
 * 从而让单位寻路严格以最小时间为准，并自动吸附和沿公路机动（含跨河公路桥梁通行）。
 */
export class ShortestTimePathfinder {
  private readonly map: MapData;
  private readonly nodes: NavNode[] = [];
  private readonly gridCols: number;
  private readonly gridRows: number;
  private readonly cellSize: number;
  private readonly gridNodeIndex: number[];
  private readonly maxSpeedFactor: number;

  constructor(map: MapData, targetGridStepMeters = 80) {
    this.map = map;
    this.cellSize = Math.max(
      45,
      Math.min(
        targetGridStepMeters,
        Math.max(map.widthMeters, map.heightMeters) / 28
      )
    );
    this.gridCols = Math.ceil(map.widthMeters / this.cellSize) + 1;
    this.gridRows = Math.ceil(map.heightMeters / this.cellSize) + 1;
    this.gridNodeIndex = new Array(this.gridCols * this.gridRows).fill(-1);

    const ts = map.terrainSpeedMultipliers;
    this.maxSpeedFactor = Math.max(
      0.1,
      map.baseSpeedMultiplier *
        Math.max(ts.plain, ts.road, ts.forest, ts.swamp)
    );

    this.buildGraph();
  }

  private addNode(pos: Vec2, isRoadNode: boolean): number {
    const id = this.nodes.length;
    this.nodes.push({
      id,
      pos: {
        x: clamp(pos.x, 1, this.map.widthMeters - 1),
        y: clamp(pos.y, 1, this.map.heightMeters - 1),
      },
      isRoadNode,
      edges: [],
    });
    return id;
  }

  private addUndirectedEdge(aId: number, bId: number, forceRoadCost = false): void {
    if (aId === bId || aId < 0 || bId < 0) return;
    const a = this.nodes[aId];
    const b = this.nodes[bId];

    // 避免重复边，保留更低时间成本
    let cost: number;
    if (forceRoadCost) {
      const roadSpeed =
        this.map.baseSpeedMultiplier * this.map.terrainSpeedMultipliers.road;
      cost = roadSpeed > 1e-6 ? distance(a.pos, b.pos) / roadSpeed : Infinity;
    } else {
      cost = computeSegmentNormalizedTime(a.pos, b.pos, this.map, 16);
    }

    if (!Number.isFinite(cost)) return;

    const upsert = (from: NavNode, to: number, c: number) => {
      const existing = from.edges.find((e) => e.to === to);
      if (existing) {
        if (c < existing.normTimeCost) existing.normTimeCost = c;
      } else {
        from.edges.push({ to, normTimeCost: c });
      }
    };

    upsert(a, bId, cost);
    upsert(b, aId, cost);
  }

  private buildGraph(): void {
    // 1. 生成均匀地形网格节点（跳过不可通过河流内部）
    for (let r = 0; r < this.gridRows; r++) {
      for (let c = 0; c < this.gridCols; c++) {
        const pos = {
          x: Math.min(this.map.widthMeters - 4, Math.max(4, c * this.cellSize)),
          y: Math.min(this.map.heightMeters - 4, Math.max(4, r * this.cellSize)),
        };
        if (isPointBlockedByRiver(pos, this.map)) {
          continue;
        }
        const nodeId = this.addNode(pos, false);
        this.gridNodeIndex[r * this.gridCols + c] = nodeId;
      }
    }

    // 2. 连接 16 邻域网格边（8方向 + 马步方向，使越野路径平滑自然）
    const offsets: Array<[number, number]> = [
      [1, 0],
      [0, 1],
      [1, 1],
      [1, -1],
      [2, 1],
      [1, 2],
      [2, -1],
      [1, -2],
    ];

    for (let r = 0; r < this.gridRows; r++) {
      for (let c = 0; c < this.gridCols; c++) {
        const u = this.gridNodeIndex[r * this.gridCols + c];
        if (u < 0) continue;
        for (const [dc, dr] of offsets) {
          const nc = c + dc;
          const nr = r + dr;
          if (nc < 0 || nc >= this.gridCols || nr < 0 || nr >= this.gridRows) {
            continue;
          }
          const v = this.gridNodeIndex[nr * this.gridCols + nc];
          if (v < 0) continue;
          this.addUndirectedEdge(u, v, false);
        }
      }
    }

    // 3. 精确加密所有公路中心线节点，并串联成高速路网（自动兼容跨河大桥与公路交叉口）
    const roadStep = Math.max(35, this.cellSize * 0.6);
    const roadNodeIds: number[] = [];

    for (const road of this.map.roads) {
      if (road.points.length < 2) continue;
      let prevRoadNodeId = -1;
      for (let i = 0; i < road.points.length - 1; i++) {
        const p0 = road.points[i];
        const p1 = road.points[i + 1];
        const segLen = distance(p0, p1);
        const steps = Math.max(1, Math.ceil(segLen / roadStep));
        for (let s = 0; s <= steps; s++) {
          if (i > 0 && s === 0) continue;
          const t = s / steps;
          const pt = {
            x: p0.x + (p1.x - p0.x) * t,
            y: p0.y + (p1.y - p0.y) * t,
          };
          const nodeId = this.addNode(pt, true);
          roadNodeIds.push(nodeId);
          if (prevRoadNodeId >= 0) {
            this.addUndirectedEdge(prevRoadNodeId, nodeId, true);
          }
          prevRoadNodeId = nodeId;
        }
      }
    }

    // 4. 连接不同公路之间的交叉口/邻近点，以及将公路节点接入周边越野网格节点（上下匝道）
    const intersectionRadius = Math.max(55, roadStep * 1.15);
    for (let i = 0; i < roadNodeIds.length; i++) {
      const aId = roadNodeIds[i];
      const aPos = this.nodes[aId].pos;
      for (let j = i + 1; j < roadNodeIds.length; j++) {
        const bId = roadNodeIds[j];
        const bPos = this.nodes[bId].pos;
        if (distance(aPos, bPos) <= intersectionRadius) {
          this.addUndirectedEdge(aId, bId, true);
        }
      }

      // 接入周围 2 格内的网格节点
      const centerCol = Math.round(aPos.x / this.cellSize);
      const centerRow = Math.round(aPos.y / this.cellSize);
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const nc = centerCol + dc;
          const nr = centerRow + dr;
          if (nc < 0 || nc >= this.gridCols || nr < 0 || nr >= this.gridRows) {
            continue;
          }
          const gId = this.gridNodeIndex[nr * this.gridCols + nc];
          if (gId >= 0) {
            this.addUndirectedEdge(aId, gId, false);
          }
        }
      }
    }
  }

  /** 若目标点位于不可通行河流中，自动寻找最近的可通行岸边/桥面点 */
  public resolveNearestPassablePoint(target: Vec2): Vec2 {
    const clamped = {
      x: clamp(target.x, 6, this.map.widthMeters - 6),
      y: clamp(target.y, 6, this.map.heightMeters - 6),
    };
    if (!isPointBlockedByRiver(clamped, this.map)) {
      return clamped;
    }
    let bestPos = clamped;
    let bestDist = Infinity;
    for (const node of this.nodes) {
      const d = distance(clamped, node.pos);
      if (d < bestDist) {
        bestDist = d;
        bestPos = node.pos;
      }
    }
    return { ...bestPos };
  }

  private findCandidateAnchors(p: Vec2, radiusMeters: number): Array<{ id: number; cost: number }> {
    const anchors: Array<{ id: number; cost: number }> = [];
    for (const node of this.nodes) {
      const d = distance(p, node.pos);
      if (d <= radiusMeters) {
        const c = computeSegmentNormalizedTime(p, node.pos, this.map, 16);
        if (Number.isFinite(c)) {
          anchors.push({ id: node.id, cost: c });
        }
      }
    }
    if (anchors.length === 0) {
      // 兜底：取最近的可达节点
      let bestId = -1;
      let bestDist = Infinity;
      for (const node of this.nodes) {
        const d = distance(p, node.pos);
        if (d < bestDist) {
          const c = computeSegmentNormalizedTime(p, node.pos, this.map, 16);
          if (Number.isFinite(c)) {
            bestDist = d;
            bestId = node.id;
          }
        }
      }
      if (bestId >= 0) {
        const fallbackSpeed = Math.max(
          0.1,
          getMapTerrainAt(this.nodes[bestId].pos, this.map).speedFactor
        );
        anchors.push({ id: bestId, cost: bestDist / fallbackSpeed });
      }
    }
    return anchors;
  }

  /**
   * 计算从 start 到 rawGoal 的最小通行时间路径点序列（不含起点，含终点）
   */
  public findShortestTimePath(start: Vec2, rawGoal: Vec2): Vec2[] {
    const goal = this.resolveNearestPassablePoint(rawGoal);
    if (distance(start, goal) < 8) {
      return [goal];
    }

    const directTime = computeSegmentNormalizedTime(start, goal, this.map, 16);
    const searchRadius = this.cellSize * 2.15;
    const startAnchors = this.findCandidateAnchors(start, searchRadius);
    const goalAnchors = this.findCandidateAnchors(goal, searchRadius);

    if (startAnchors.length === 0 || goalAnchors.length === 0) {
      return Number.isFinite(directTime) ? [goal] : [];
    }

    // 虚拟终点编号 = this.nodes.length
    const virtualGoalId = this.nodes.length;
    const goalCostByNode = new Map<number, number>();
    for (const ga of goalAnchors) {
      goalCostByNode.set(ga.id, ga.cost);
    }

    const totalCount = this.nodes.length + 1;
    const gScore = new Float64Array(totalCount);
    gScore.fill(Infinity);
    const cameFrom = new Int32Array(totalCount);
    cameFrom.fill(-1);
    const closed = new Uint8Array(totalCount);

    // 简易二叉小根堆
    const heapNodes: number[] = [];
    const heapPriorities: number[] = [];
    const pushHeap = (nodeId: number, f: number) => {
      heapNodes.push(nodeId);
      heapPriorities.push(f);
      let idx = heapNodes.length - 1;
      while (idx > 0) {
        const parent = (idx - 1) >> 1;
        if (heapPriorities[parent] <= heapPriorities[idx]) break;
        [heapNodes[parent], heapNodes[idx]] = [heapNodes[idx], heapNodes[parent]];
        [heapPriorities[parent], heapPriorities[idx]] = [
          heapPriorities[idx],
          heapPriorities[parent],
        ];
        idx = parent;
      }
    };

    const popHeap = (): number => {
      const top = heapNodes[0];
      const lastNode = heapNodes.pop()!;
      const lastPrio = heapPriorities.pop()!;
      if (heapNodes.length > 0) {
        heapNodes[0] = lastNode;
        heapPriorities[0] = lastPrio;
        let idx = 0;
        const len = heapNodes.length;
        while (true) {
          let smallest = idx;
          const left = idx * 2 + 1;
          const right = idx * 2 + 2;
          if (left < len && heapPriorities[left] < heapPriorities[smallest]) {
            smallest = left;
          }
          if (right < len && heapPriorities[right] < heapPriorities[smallest]) {
            smallest = right;
          }
          if (smallest === idx) break;
          [heapNodes[idx], heapNodes[smallest]] = [
            heapNodes[smallest],
            heapNodes[idx],
          ];
          [heapPriorities[idx], heapPriorities[smallest]] = [
            heapPriorities[smallest],
            heapPriorities[idx],
          ];
          idx = smallest;
        }
      }
      return top;
    };

    const heuristic = (nodeId: number): number => {
      if (nodeId === virtualGoalId) return 0;
      return distance(this.nodes[nodeId].pos, goal) / this.maxSpeedFactor;
    };

    // 若直线无河阻隔，也把直达时间放入虚拟终点作为比较基准（若绕公路更快则会被路网路径击败！）
    if (Number.isFinite(directTime)) {
      gScore[virtualGoalId] = directTime;
      cameFrom[virtualGoalId] = -2; // -2 代表从起点直达终点更快
      pushHeap(virtualGoalId, directTime);
    }

    for (const sa of startAnchors) {
      if (sa.cost < gScore[sa.id]) {
        gScore[sa.id] = sa.cost;
        cameFrom[sa.id] = -1;
        pushHeap(sa.id, sa.cost + heuristic(sa.id));
      }
    }

    while (heapNodes.length > 0) {
      const current = popHeap();
      if (closed[current]) continue;
      closed[current] = 1;

      if (current === virtualGoalId) {
        break;
      }

      const currentG = gScore[current];
      const node = this.nodes[current];

      // 检查是否连向终点锚点
      const toGoalCost = goalCostByNode.get(current);
      if (toGoalCost !== undefined) {
        const cand = currentG + toGoalCost;
        if (cand < gScore[virtualGoalId]) {
          gScore[virtualGoalId] = cand;
          cameFrom[virtualGoalId] = current;
          pushHeap(virtualGoalId, cand);
        }
      }

      for (const edge of node.edges) {
        if (closed[edge.to]) continue;
        const tentative = currentG + edge.normTimeCost;
        if (tentative < gScore[edge.to]) {
          gScore[edge.to] = tentative;
          cameFrom[edge.to] = current;
          pushHeap(edge.to, tentative + heuristic(edge.to));
        }
      }
    }

    if (!Number.isFinite(gScore[virtualGoalId])) {
      return [];
    }

    if (cameFrom[virtualGoalId] === -2) {
      return [goal];
    }

    const rawPath: Vec2[] = [goal];
    let cur = cameFrom[virtualGoalId];
    while (cur >= 0) {
      rawPath.push({ ...this.nodes[cur].pos });
      cur = cameFrom[cur];
    }
    rawPath.reverse();

    // 时间导向路径平滑：仅当走捷径确实比沿折线（例如沿公路）耗时更短或相等时才拉直！
    // 这样在公路上的折线点不会被错误拉直到旁边的慢速平地/沼泽上！
    const fullPts: Vec2[] = [start, ...rawPath];
    const smoothed: Vec2[] = [];
    let anchorIdx = 0;
    while (anchorIdx < fullPts.length - 1) {
      let bestNext = anchorIdx + 1;
      let accumTime = computeSegmentNormalizedTime(
        fullPts[anchorIdx],
        fullPts[anchorIdx + 1],
        this.map,
        14
      );
      for (let probe = anchorIdx + 2; probe < fullPts.length; probe++) {
        accumTime += computeSegmentNormalizedTime(
          fullPts[probe - 1],
          fullPts[probe],
          this.map,
          14
        );
        // 限制单步前瞻跨度以加速计算
        if (probe - anchorIdx > 6) break;
        const shortcutTime = computeSegmentNormalizedTime(
          fullPts[anchorIdx],
          fullPts[probe],
          this.map,
          14
        );
        if (shortcutTime <= accumTime * 1.005) {
          bestNext = probe;
        }
      }
      smoothed.push({ ...fullPts[bestNext] });
      anchorIdx = bestNext;
    }

    return smoothed;
  }
}
