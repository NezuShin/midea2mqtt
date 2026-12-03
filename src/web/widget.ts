import { renderMapRendererScript } from './map-renderer';

export function renderWidgetHtml(initialDeviceId?: string): string {
  const safeInitialDeviceId = JSON.stringify(initialDeviceId || '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<title>Midea Vacuum Map Widget</title>
<script>
(function () {
  try {
    var params = new URLSearchParams(window.location.search);
    var qTheme = (params.get('theme') || '').toLowerCase();
    var pref = (qTheme === 'light' || qTheme === 'dark' || qTheme === 'system' || qTheme === 'auto')
      ? (qTheme === 'auto' ? 'system' : qTheme)
      : 'system';
    var sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = pref === 'light' ? 'light' : pref === 'dark' ? 'dark' : (sysDark ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.setAttribute('data-theme-pref', pref);
  } catch (e) {}
})();
</script>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b1120;
    --canvas-bg: #060a14;
    --surface: rgba(17, 24, 39, 0.84);
    --surface-hover: rgba(30, 41, 59, 0.96);
    --border: rgba(71, 85, 105, 0.45);
    --text: #e2e8f0;
    --muted: #94a3b8;
    --shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
  }

  @media (prefers-color-scheme: light) {
    :root:not([data-theme="dark"]) {
      color-scheme: light;
      --bg: #ffffff;
      --canvas-bg: #f8fafc;
      --surface: rgba(255, 255, 255, 0.88);
      --surface-hover: rgba(241, 245, 249, 0.98);
      --border: rgba(148, 163, 184, 0.45);
      --text: #0f172a;
      --muted: #475569;
      --shadow: 0 4px 14px rgba(15, 23, 42, 0.08);
    }
  }

  :root[data-theme="light"] {
    color-scheme: light;
    --bg: #ffffff;
    --canvas-bg: #f8fafc;
    --surface: rgba(255, 255, 255, 0.88);
    --surface-hover: rgba(241, 245, 249, 0.98);
    --border: rgba(148, 163, 184, 0.45);
    --text: #0f172a;
    --muted: #475569;
    --shadow: 0 4px 14px rgba(15, 23, 42, 0.08);
  }

  * { box-sizing: border-box; }
  html, body {
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    overflow: hidden;
    background: var(--canvas-bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
    user-select: none;
    -webkit-user-select: none;
  }

  .widget-root {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }

  .overlay {
    position: absolute;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    box-shadow: var(--shadow);
    color: var(--text);
  }

  .status-badge {
    top: 10px;
    left: 10px;
    padding: 5px 9px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 11px;
    font-weight: 600;
    pointer-events: none;
    max-width: calc(100% - 140px);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #22c55e;
    flex-shrink: 0;
  }
  .status-dot.moving { background: #0ea5e9; }
  .status-dot.offline { background: #94a3b8; }

  .controls {
    top: 10px;
    right: 10px;
    padding: 3px;
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  .controls button {
    border: 0;
    background: transparent;
    color: var(--text);
    border-radius: 6px;
    padding: 4px 7px;
    font-size: 12px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    min-width: 26px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .controls button:hover {
    background: var(--surface-hover);
  }

  .legend {
    left: 10px;
    bottom: 10px;
    padding: 5px 9px;
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    font-size: 11px;
    color: var(--muted);
    pointer-events: none;
    max-width: calc(100% - 20px);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 2px;
    display: inline-block;
    flex-shrink: 0;
  }
  .dot.circle { border-radius: 50%; }
  .dot.line { width: 12px; height: 3px; border-radius: 1px; }

  .empty-state {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 16px;
    color: var(--muted);
    font-size: 13px;
    pointer-events: none;
  }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="widget-root" id="widgetRoot">
  <canvas id="widgetCanvas"></canvas>

  <div class="overlay status-badge hidden" id="statusBadge">
    <span class="status-dot offline" id="statusDot"></span>
    <span id="statusText">Loading...</span>
  </div>

  <div class="overlay controls hidden" id="controlsBar">
    <button type="button" id="btnZoomIn" title="Zoom in">+</button>
    <button type="button" id="btnZoomOut" title="Zoom out">−</button>
    <button type="button" id="btnZoomFit" title="Fit map">Fit</button>
    <button type="button" id="btnRefresh" title="Refresh map &amp; position">↻</button>
  </div>

  <div class="overlay legend hidden" id="legendBar">
    <span><i class="dot circle" style="background:#0284c7"></i>Robot</span>
    <span><i class="dot circle" style="background:#16a34a"></i>Dock</span>
    <span><i class="dot line" style="background:#ef4444"></i>Virtual Wall</span>
    <span><i class="dot" style="background:#f97316"></i>Forbidden Zone</span>
    <span id="legendNoMop" class="hidden"><i class="dot" style="background:#0ea5e9"></i>Mop-Forbidden</span>
  </div>

  <div class="empty-state" id="emptyState">Loading vacuum map...</div>
</div>

<script>${renderMapRendererScript()}</script>
<script>
(function () {
  const INITIAL_DEVICE_ID = ${safeInitialDeviceId};
  const renderer = window.MideaMapRenderer;
  const params = new URLSearchParams(window.location.search);
  const darkMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function boolParam(name, defaultVal) {
    const raw = params.get(name);
    if (raw == null || raw === '') return defaultVal;
    const low = raw.toLowerCase();
    if (low === '0' || low === 'false' || low === 'no' || low === 'off') return false;
    if (low === '1' || low === 'true' || low === 'yes' || low === 'on') return true;
    return defaultVal;
  }

  const rawTheme = (params.get('theme') || '').toLowerCase();
  const themePref = (rawTheme === 'light' || rawTheme === 'dark') ? rawTheme : 'system';
  const bgParam = (params.get('bg') || '').trim();
  const transparentBg = bgParam.toLowerCase() === 'transparent';
  const pollSecRaw = params.get('poll');
  const pollSeconds = pollSecRaw == null || pollSecRaw === '' ? 5 : Math.max(0, Number(pollSecRaw) || 0);

  const opts = {
    deviceId: params.get('device') || INITIAL_DEVICE_ID || '',
    showLabels: boolParam('labels', true),
    showTrack: boolParam('track', true),
    showGrid: boolParam('grid', true),
    showLegend: boolParam('legend', true),
    showStatus: boolParam('status', true),
    showControls: boolParam('controls', true),
    interactive: boolParam('interactive', true),
    compactLabels: boolParam('compact', true),
  };

  if (transparentBg) {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
  } else if (bgParam) {
    document.documentElement.style.background = bgParam;
    document.body.style.background = bgParam;
  }

  const $ = (id) => document.getElementById(id);
  const canvas = $('widgetCanvas');
  const ctx = canvas.getContext('2d');

  const DOCKED_STATUSES = new Set([
    'charging_on_dock',
    'charge_finish',
    'sleep_in_station',
    'dusting',
    're_dusting',
  ]);

  const state = {
    theme: 'light',
    connectCloud: false,
    deviceId: opts.deviceId || null,
    deviceName: '',
    status: null,
    map: null,
    lastGridKey: '',
    lastMapDims: '',
    gridCanvas: null,
    zoom: 1,
    panX: 0,
    panY: 0,
    userAdjustedView: false,
    dragging: false,
    panStart: null,
    pinchStart: null,
    pollTimer: null,
  };

  function resolveTheme() {
    if (themePref === 'light' || themePref === 'dark') return themePref;
    return darkMedia && darkMedia.matches ? 'dark' : 'light';
  }

  function applyTheme() {
    state.theme = resolveTheme();
    document.documentElement.setAttribute('data-theme', state.theme);
    state.lastGridKey = '';
    if (state.map) {
      ensureGridCanvas();
      draw();
    }
  }

  if (darkMedia && themePref === 'system') {
    const onSysChange = () => applyTheme();
    if (typeof darkMedia.addEventListener === 'function') {
      darkMedia.addEventListener('change', onSysChange);
    } else if (typeof darkMedia.addListener === 'function') {
      darkMedia.addListener(onSysChange);
    }
  }

  async function api(path) {
    const res = await fetch(path, { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function ensureGridCanvas() {
    if (!state.map || !state.map.gridBase64) {
      state.gridCanvas = null;
      state.lastGridKey = '';
      return;
    }
    const key = state.theme + '|' + (transparentBg ? '1' : '0') + '|' + state.map.width + 'x' + state.map.height + '|' + state.map.gridBase64.length + '|' + state.map.gridBase64.slice(0, 32);
    if (key === state.lastGridKey && state.gridCanvas) return;
    const built = renderer.buildGridCanvas(state.map, {
      theme: state.theme,
      transparentUnknown: transparentBg,
    });
    state.gridCanvas = built.canvas;
    state.lastGridKey = key;
  }

  function fitView(resetUserFlag) {
    const rect = canvas.parentElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const fit = renderer.computeFitView(state.map, rect.width, rect.height, 24);
    state.zoom = fit.zoom;
    state.panX = fit.panX;
    state.panY = fit.panY;
    if (resetUserFlag) state.userAdjustedView = false;
    draw();
  }

  function resizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(100, Math.floor(rect.width * dpr));
    canvas.height = Math.max(100, Math.floor(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (state.map && !state.userAdjustedView) {
      fitView(false);
    } else {
      draw();
    }
  }

  function formatStatusLabel(st) {
    if (!st || !st.work_status) return state.deviceName || 'Vacuum';
    return String(st.work_status).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function updateOverlays() {
    const hasMap = Boolean(state.map);
    $('emptyState').classList.toggle('hidden', hasMap);

    if (opts.showLegend && hasMap) {
      $('legendBar').classList.remove('hidden');
      const noMopCount = (state.map.borders && Array.isArray(state.map.borders.mop_forbidden_zones))
        ? state.map.borders.mop_forbidden_zones.length
        : 0;
      $('legendNoMop').classList.toggle('hidden', noMopCount === 0);
    } else {
      $('legendBar').classList.add('hidden');
    }

    if (opts.showControls && hasMap) {
      $('controlsBar').classList.remove('hidden');
      $('btnZoomIn').classList.toggle('hidden', !opts.interactive);
      $('btnZoomOut').classList.toggle('hidden', !opts.interactive);
      $('btnZoomFit').classList.toggle('hidden', !opts.interactive);
    } else {
      $('controlsBar').classList.add('hidden');
    }

    if (opts.showStatus && hasMap) {
      $('statusBadge').classList.remove('hidden');
      const ws = state.status && state.status.work_status;
      const moving = Boolean(ws && !DOCKED_STATUSES.has(ws));
      const dot = $('statusDot');
      dot.className = 'status-dot ' + (ws ? (moving ? 'moving' : '') : 'offline');
      const parts = [];
      if (state.deviceName) parts.push(state.deviceName);
      parts.push(formatStatusLabel(state.status));
      if (state.status && state.status.battery_percent != null) {
        parts.push(state.status.battery_percent + '%');
      }
      $('statusText').textContent = parts.join(' · ');
    } else {
      $('statusBadge').classList.add('hidden');
    }
  }

  function draw() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const ws = state.status && state.status.work_status;
    const robotActive = Boolean(ws && !DOCKED_STATUSES.has(ws));
    renderer.drawMapScene(ctx, rect, state.map, state.gridCanvas, state, {
      theme: state.theme,
      showGrid: opts.showGrid,
      showLabels: opts.showLabels,
      showTrack: opts.showTrack,
      showRooms: true,
      showBorders: true,
      showDock: true,
      showRobot: true,
      compactLabels: opts.compactLabels,
      robotActive,
    });
  }

  function applyMapSnapshot(snap) {
    const dims = snap ? (snap.width + 'x' + snap.height + '|' + snap.originX + ',' + snap.originY) : '';
    const shouldFit = !state.map || (!state.userAdjustedView && dims !== state.lastMapDims);
    state.map = snap;
    state.lastMapDims = dims;
    ensureGridCanvas();
    updateOverlays();
    if (shouldFit) {
      fitView(false);
    } else {
      draw();
    }
  }

  async function refreshData(includeLivePosition) {
    if (!state.deviceId) return;
    try {
      const idEnc = encodeURIComponent(state.deviceId);
      const [status, map] = await Promise.all([
        api('/api/devices/' + idEnc + '/status').catch(() => state.status),
        api('/api/devices/' + idEnc + '/map'),
      ]);
      if (status) state.status = status;

      const ws = state.status && state.status.work_status;
      const isMoving = Boolean(ws && !DOCKED_STATUSES.has(ws));
      if (includeLivePosition && state.connectCloud && isMoving) {
        const pos = await api('/api/devices/' + idEnc + '/position').catch(() => null);
        if (pos && map) {
          if (pos.dock) map.dock = pos.dock;
          if (pos.robot) map.robot = pos.robot;
          if (Array.isArray(pos.track) && pos.track.length) map.track = pos.track;
        }
      }

      applyMapSnapshot(map);
    } catch (err) {
      if (!state.map) {
        $('emptyState').textContent = 'Unable to load map: ' + err.message;
        $('emptyState').classList.remove('hidden');
      }
    }
  }

  async function init() {
    applyTheme();
    try {
      const data = await api('/api/devices');
      state.connectCloud = Boolean(data.connectCloud);
      const devices = Array.isArray(data.devices) ? data.devices : [];
      if (!state.deviceId && devices.length) {
        state.deviceId = devices[0].id;
      }
      const found = devices.find((d) => d.id === state.deviceId);
      state.deviceName = (found && found.name && found.name !== found.id) ? found.name : '';

      if (!state.deviceId) {
        $('emptyState').textContent = 'No vacuum device found.';
        return;
      }

      await refreshData(true);

      if (pollSeconds > 0) {
        state.pollTimer = setInterval(() => {
          if (document.visibilityState === 'hidden') return;
          void refreshData(true);
        }, Math.max(1000, pollSeconds * 1000));
      }
    } catch (err) {
      $('emptyState').textContent = 'Connection error: ' + err.message;
    }
  }

  // ---- Interactive pan & zoom (when enabled) ----
  if (opts.interactive) {
    canvas.style.cursor = 'grab';

    canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      state.dragging = true;
      state.userAdjustedView = true;
      canvas.style.cursor = 'grabbing';
      state.panStart = { x: e.clientX, y: e.clientY, panX: state.panX, panY: state.panY };
    });

    window.addEventListener('mousemove', (e) => {
      if (!state.dragging || !state.panStart) return;
      state.panX = state.panStart.panX + (e.clientX - state.panStart.x);
      state.panY = state.panStart.panY + (e.clientY - state.panStart.y);
      draw();
    });

    window.addEventListener('mouseup', () => {
      if (!state.dragging) return;
      state.dragging = false;
      state.panStart = null;
      canvas.style.cursor = 'grab';
    });

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      state.userAdjustedView = true;
      const r = canvas.getBoundingClientRect();
      const sx = e.clientX - r.left;
      const sy = e.clientY - r.top;
      const oldZoom = state.zoom;
      const imgX = (sx - state.panX) / oldZoom;
      const imgY = (sy - state.panY) / oldZoom;
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      state.zoom = Math.max(0.25, Math.min(16, oldZoom * factor));
      state.panX = sx - imgX * state.zoom;
      state.panY = sy - imgY * state.zoom;
      draw();
    }, { passive: false });

    // Touch pan & pinch zoom
    canvas.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        const t = e.touches[0];
        state.dragging = true;
        state.userAdjustedView = true;
        state.panStart = { x: t.clientX, y: t.clientY, panX: state.panX, panY: state.panY };
        state.pinchStart = null;
      } else if (e.touches.length === 2) {
        state.dragging = false;
        state.userAdjustedView = true;
        const a = e.touches[0], b = e.touches[1];
        const r = canvas.getBoundingClientRect();
        const cx = (a.clientX + b.clientX) / 2 - r.left;
        const cy = (a.clientY + b.clientY) / 2 - r.top;
        state.pinchStart = {
          dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1,
          zoom: state.zoom,
          imgX: (cx - state.panX) / state.zoom,
          imgY: (cy - state.panY) / state.zoom,
        };
      }
    }, { passive: true });

    canvas.addEventListener('touchmove', (e) => {
      if (e.touches.length === 1 && state.dragging && state.panStart) {
        e.preventDefault();
        const t = e.touches[0];
        state.panX = state.panStart.panX + (t.clientX - state.panStart.x);
        state.panY = state.panStart.panY + (t.clientY - state.panStart.y);
        draw();
      } else if (e.touches.length === 2 && state.pinchStart) {
        e.preventDefault();
        const a = e.touches[0], b = e.touches[1];
        const r = canvas.getBoundingClientRect();
        const cx = (a.clientX + b.clientX) / 2 - r.left;
        const cy = (a.clientY + b.clientY) / 2 - r.top;
        const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1;
        state.zoom = Math.max(0.25, Math.min(16, state.pinchStart.zoom * (dist / state.pinchStart.dist)));
        state.panX = cx - state.pinchStart.imgX * state.zoom;
        state.panY = cy - state.pinchStart.imgY * state.zoom;
        draw();
      }
    }, { passive: false });

    canvas.addEventListener('touchend', () => {
      state.dragging = false;
      state.panStart = null;
      state.pinchStart = null;
    });

    $('btnZoomIn').onclick = () => {
      const r = canvas.getBoundingClientRect();
      const cx = r.width / 2, cy = r.height / 2;
      const oldZoom = state.zoom;
      const imgX = (cx - state.panX) / oldZoom;
      const imgY = (cy - state.panY) / oldZoom;
      state.userAdjustedView = true;
      state.zoom = Math.min(16, oldZoom * 1.25);
      state.panX = cx - imgX * state.zoom;
      state.panY = cy - imgY * state.zoom;
      draw();
    };
    $('btnZoomOut').onclick = () => {
      const r = canvas.getBoundingClientRect();
      const cx = r.width / 2, cy = r.height / 2;
      const oldZoom = state.zoom;
      const imgX = (cx - state.panX) / oldZoom;
      const imgY = (cy - state.panY) / oldZoom;
      state.userAdjustedView = true;
      state.zoom = Math.max(0.25, oldZoom * 0.8);
      state.panX = cx - imgX * state.zoom;
      state.panY = cy - imgY * state.zoom;
      draw();
    };
    $('btnZoomFit').onclick = () => fitView(true);
  }

  $('btnRefresh').onclick = () => { void refreshData(true); };

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(resizeCanvas).observe($('widgetRoot'));
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();
  void init();
})();
</script>
</body>
</html>`;
}
