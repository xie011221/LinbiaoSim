import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { WebSocketServer } from 'ws';
import { AttributeBundle, MapData } from '../../shared/src';
import { RoomManager } from './roomManager';
import { ServerStorage } from './storage';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

export function createAppServer() {
  const storage = new ServerStorage();
  const roomManager = new RoomManager(storage);

  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // ==================== 属性编辑器 REST API ====================
  app.get('/api/attributes', (_req, res) => {
    // 支持浏览器端带 ETag / 本地缓存校验
    const bundle = storage.getAttributes();
    res.setHeader('Cache-Control', 'no-cache');
    res.json(bundle);
  });

  app.put('/api/attributes', (req, res) => {
    try {
      const body = req.body as AttributeBundle;
      if (!body || !Array.isArray(body.units) || !Array.isArray(body.headquarters)) {
        res.status(400).json({ error: '属性配置数据结构不完整' });
        return;
      }
      const saved = storage.saveAttributes(body);
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/attributes/reset', (_req, res) => {
    const saved = storage.resetAttributesToDefault();
    res.json(saved);
  });

  // ==================== 地图编辑器 REST API ====================
  app.get('/api/maps', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.json(storage.getMaps());
  });

  app.put('/api/maps/:mapId', (req, res) => {
    try {
      const map = req.body as MapData;
      if (!map || !map.id || !map.name) {
        res.status(400).json({ error: '地图数据不完整' });
        return;
      }
      const maps = storage.upsertMap(map);
      res.json(maps);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/maps/:mapId', (req, res) => {
    try {
      const maps = storage.deleteMap(req.params.mapId);
      res.json(maps);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ==================== 房间列表与录制回放 REST API ====================
  app.get('/api/rooms', (_req, res) => {
    res.json(roomManager.getRoomSummaries());
  });

  app.get('/api/replays', (_req, res) => {
    res.json(storage.listReplays());
  });

  app.get('/api/replays/:matchId', (req, res) => {
    const replay = storage.getReplay(req.params.matchId);
    if (!replay) {
      res.status(404).json({ error: '未找到指定回放文件' });
      return;
    }
    res.json(replay);
  });

  app.get('/api/replays/:matchId/download', (req, res) => {
    const replay = storage.getReplay(req.params.matchId);
    if (!replay) {
      res.status(404).json({ error: '未找到指定回放文件' });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${replay.matchId}.replay.json"`
    );
    res.send(JSON.stringify(replay, null, 2));
  });

  // ==================== 浏览器端静态资源托管（支持直接输入网址访问与本地素材缓存） ====================
  const clientDistDir = path.resolve(process.cwd(), 'client/dist');
  if (fs.existsSync(clientDistDir)) {
    app.use(
      '/assets',
      express.static(path.join(clientDistDir, 'assets'), {
        maxAge: '7d',
        immutable: true,
      })
    );
    app.use(
      express.static(clientDistDir, {
        maxAge: '1h',
      })
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .status(200)
        .send(
          '林彪模拟器服务端已运行。开发模式下请通过 Vite 前端地址访问，或先执行 npm run build:client 后直接访问本地址。'
        );
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws) => {
    roomManager.handleConnection(ws);
  });

  return { app, server, wss, storage, roomManager };
}

// 当作为主入口直接启动时监听端口
const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase().endsWith(path.normalize('server/src/index.ts').toLowerCase());

if (isMainModule) {
  const { server } = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`[林彪模拟器] 服务端已启动: http://localhost:${PORT}`);
    console.log(`  - 游戏大厅与对局: http://localhost:${PORT}/`);
    console.log(`  - 属性编辑器:     http://localhost:${PORT}/editor/attributes`);
    console.log(`  - 地图编辑器:     http://localhost:${PORT}/editor/maps`);
    console.log(`  - 录制与回放:     http://localhost:${PORT}/replays`);
  });
}
