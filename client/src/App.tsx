import React, { useEffect, useState } from 'react';
import { AttributeEditorPage } from './pages/AttributeEditorPage';
import { LobbyAndGamePage } from './pages/LobbyAndGamePage';
import { MapEditorPage } from './pages/MapEditorPage';
import { ReplayPage } from './pages/ReplayPage';

type RouteKey = 'play' | 'attributes' | 'maps' | 'replays';

function resolveRouteFromPathname(pathname: string): RouteKey {
  const clean = pathname.toLowerCase();
  if (clean.startsWith('/editor/attributes') || clean.startsWith('/attributes')) {
    return 'attributes';
  }
  if (clean.startsWith('/editor/maps') || clean.startsWith('/maps')) {
    return 'maps';
  }
  if (clean.startsWith('/replays')) {
    return 'replays';
  }
  return 'play';
}

function routeToPathname(route: RouteKey): string {
  switch (route) {
    case 'attributes':
      return '/editor/attributes';
    case 'maps':
      return '/editor/maps';
    case 'replays':
      return '/replays';
    default:
      return '/';
  }
}

export const App: React.FC = () => {
  const [route, setRoute] = useState<RouteKey>(() =>
    resolveRouteFromPathname(window.location.pathname)
  );
  const [pendingReplayId, setPendingReplayId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('id');
  });
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setRoute(resolveRouteFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (nextRoute: RouteKey, replayId?: string) => {
    const path = routeToPathname(nextRoute);
    const fullUrl = replayId
      ? `${path}?id=${encodeURIComponent(replayId)}`
      : path;
    window.history.pushState({}, '', fullUrl);
    setPendingReplayId(replayId ?? null);
    setRoute(nextRoute);
  };

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout((showToast as any)._timer);
    (showToast as any)._timer = window.setTimeout(() => {
      setToast(null);
    }, 4200);
  };

  return (
    <div className="app-shell">
      <header className="top-navbar">
        <div className="brand-title">
          <span className="brand-name">林彪模拟器</span>
          <span className="brand-subtitle">战术参谋推演与编辑系统</span>
          <span className="brand-badge">v0.1</span>
        </div>

        <nav className="nav-links">
          <button
            className={`nav-tab ${route === 'play' ? 'active' : ''}`}
            onClick={() => navigate('play')}
          >
            作战大厅与对局 (/)
          </button>
          <button
            className={`nav-tab ${route === 'attributes' ? 'active' : ''}`}
            onClick={() => navigate('attributes')}
          >
            属性编辑器 (/editor/attributes)
          </button>
          <button
            className={`nav-tab ${route === 'maps' ? 'active' : ''}`}
            onClick={() => navigate('maps')}
          >
            地图编辑器 (/editor/maps)
          </button>
          <button
            className={`nav-tab ${route === 'replays' ? 'active' : ''}`}
            onClick={() => navigate('replays')}
          >
            录制与回放 (/replays)
          </button>
        </nav>
      </header>

      <main className="main-content">
        {route === 'play' && (
          <LobbyAndGamePage
            onToast={showToast}
            onOpenReplay={(rid) => navigate('replays', rid)}
          />
        )}
        {route === 'attributes' && <AttributeEditorPage onToast={showToast} />}
        {route === 'maps' && <MapEditorPage onToast={showToast} />}
        {route === 'replays' && (
          <ReplayPage initialReplayId={pendingReplayId} onToast={showToast} />
        )}
      </main>

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
};
