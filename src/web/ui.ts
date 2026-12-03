import { renderMapRendererScript } from './map-renderer';

export function renderWebUiHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Midea Vacuum Control — Map, Borders &amp; Settings</title>
<script>
(function () {
  try {
    var pref = localStorage.getItem('midea2mqtt-theme') || 'system';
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
    --panel: #111827;
    --panel-2: #1e293b;
    --toolbar-bg: #0f172a;
    --border: #263248;
    --divider: rgba(38, 50, 72, 0.6);
    --heading: #ffffff;
    --text: #e2e8f0;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --green: #22c55e;
    --amber: #f59e0b;
    --red: #ef4444;
    --orange: #f97316;
    --purple: #a855f7;
    --btn-hover: #2b3b55;
    --btn-hover-border: #475569;
    --canvas-bg: #060a14;
    --hud-bg: rgba(11, 17, 32, 0.85);
    --card-shadow: none;
    --pill-local-fg: #4ade80;
    --pill-local-border: #166534;
    --pill-local-bg: #052e16;
    --pill-cloud-fg: #38bdf8;
    --pill-cloud-border: #075985;
    --pill-cloud-bg: #082f49;
    --pill-warn-fg: #fbbf24;
    --pill-warn-border: #854d0e;
    --pill-warn-bg: #422006;
    --banner-bg: #2b1d07;
    --banner-border: #854d0e;
    --banner-fg: #fde68a;
    --tag-wall-bg: #450a0a;
    --tag-wall-fg: #fca5a5;
    --tag-nogo-bg: #431407;
    --tag-nogo-fg: #fdba74;
    --tag-nomop-bg: #082f49;
    --tag-nomop-fg: #7dd3fc;
    --tag-clean-bg: #052e16;
    --tag-clean-fg: #86efac;
    --toast-bg: #1e293b;
    --toast-border: #475569;
    --toast-fg: #ffffff;
    --toast-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
    --toast-err-bg: #450a0a;
    --toast-err-border: #ef4444;
    --toast-err-fg: #ffffff;
    --toast-ok-bg: #052e16;
    --toast-ok-border: #22c55e;
    --toast-ok-fg: #ffffff;
  }

  @media (prefers-color-scheme: light) {
    :root:not([data-theme="dark"]) {
      color-scheme: light;
      --bg: #f8fafc;
      --panel: #ffffff;
      --panel-2: #f1f5f9;
      --toolbar-bg: #f1f5f9;
      --border: #e2e8f0;
      --divider: #e2e8f0;
      --heading: #0f172a;
      --text: #1e293b;
      --muted: #64748b;
      --accent: #0284c7;
      --btn-hover: #e2e8f0;
      --btn-hover-border: #cbd5e1;
      --canvas-bg: #f1f5f9;
      --hud-bg: rgba(255, 255, 255, 0.92);
      --card-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
      --pill-local-fg: #15803d;
      --pill-local-border: #86efac;
      --pill-local-bg: #dcfce7;
      --pill-cloud-fg: #0369a1;
      --pill-cloud-border: #7dd3fc;
      --pill-cloud-bg: #e0f2fe;
      --pill-warn-fg: #b45309;
      --pill-warn-border: #fcd34d;
      --pill-warn-bg: #fef3c7;
      --banner-bg: #fffbeb;
      --banner-border: #f59e0b;
      --banner-fg: #92400e;
      --tag-wall-bg: #fee2e2;
      --tag-wall-fg: #b91c1c;
      --tag-nogo-bg: #ffedd5;
      --tag-nogo-fg: #c2410c;
      --tag-nomop-bg: #e0f2fe;
      --tag-nomop-fg: #0369a1;
      --tag-clean-bg: #dcfce7;
      --tag-clean-fg: #15803d;
      --toast-bg: #ffffff;
      --toast-border: #cbd5e1;
      --toast-fg: #0f172a;
      --toast-shadow: 0 10px 28px rgba(15, 23, 42, 0.14);
      --toast-err-bg: #fef2f2;
      --toast-err-border: #ef4444;
      --toast-err-fg: #991b1b;
      --toast-ok-bg: #f0fdf4;
      --toast-ok-border: #22c55e;
      --toast-ok-fg: #166534;
    }
  }

  :root[data-theme="light"] {
    color-scheme: light;
    --bg: #f8fafc;
    --panel: #ffffff;
    --panel-2: #f1f5f9;
    --toolbar-bg: #f1f5f9;
    --border: #e2e8f0;
    --divider: #e2e8f0;
    --heading: #0f172a;
    --text: #1e293b;
    --muted: #64748b;
    --accent: #0284c7;
    --btn-hover: #e2e8f0;
    --btn-hover-border: #cbd5e1;
    --canvas-bg: #f1f5f9;
    --hud-bg: rgba(255, 255, 255, 0.92);
    --card-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
    --pill-local-fg: #15803d;
    --pill-local-border: #86efac;
    --pill-local-bg: #dcfce7;
    --pill-cloud-fg: #0369a1;
    --pill-cloud-border: #7dd3fc;
    --pill-cloud-bg: #e0f2fe;
    --pill-warn-fg: #b45309;
    --pill-warn-border: #fcd34d;
    --pill-warn-bg: #fef3c7;
    --banner-bg: #fffbeb;
    --banner-border: #f59e0b;
    --banner-fg: #92400e;
    --tag-wall-bg: #fee2e2;
    --tag-wall-fg: #b91c1c;
    --tag-nogo-bg: #ffedd5;
    --tag-nogo-fg: #c2410c;
    --tag-nomop-bg: #e0f2fe;
    --tag-nomop-fg: #0369a1;
    --tag-clean-bg: #dcfce7;
    --tag-clean-fg: #15803d;
    --toast-bg: #ffffff;
    --toast-border: #cbd5e1;
    --toast-fg: #0f172a;
    --toast-shadow: 0 10px 28px rgba(15, 23, 42, 0.14);
    --toast-err-bg: #fef2f2;
    --toast-err-border: #ef4444;
    --toast-err-fg: #991b1b;
    --toast-ok-bg: #f0fdf4;
    --toast-ok-border: #22c55e;
    --toast-ok-fg: #166534;
  }

  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    font-size: 13px;
    line-height: 1.4;
    transition: background-color 0.15s, color 0.15s;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 10px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
    position: sticky;
    top: 0;
    z-index: 20;
  }
  .brand {
    font-weight: 700;
    font-size: 15px;
    letter-spacing: 0.2px;
    color: var(--heading);
    margin-right: 6px;
  }
  select, input[type="number"], input[type="text"], input[type="time"] {
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 5px 8px;
    font-size: 12px;
  }
  button {
    background: var(--panel-2);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.12s, border-color 0.12s, color 0.12s;
  }
  button:hover { background: var(--btn-hover); border-color: var(--btn-hover-border); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button.primary { background: #0284c7; border-color: #0ea5e9; color: #fff; }
  button.primary:hover { background: #0369a1; border-color: #0284c7; }
  button.success { background: #15803d; border-color: #22c55e; color: #fff; }
  button.success:hover { background: #166534; border-color: #15803d; }
  button.danger { background: #b91c1c; border-color: #ef4444; color: #fff; }
  button.danger:hover { background: #991b1b; border-color: #dc2626; }
  button.active { background: #0284c7; border-color: #38bdf8; color: #fff; }
  .theme-switch {
    display: inline-flex;
    align-items: center;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 2px;
    gap: 2px;
  }
  .theme-switch button {
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    padding: 4px 8px;
    font-size: 11px;
    border-radius: 5px;
  }
  .theme-switch button:hover {
    color: var(--text);
    background: var(--panel-2);
    border-color: transparent;
  }
  .theme-switch button.active {
    background: var(--panel);
    color: var(--heading);
    border-color: var(--border);
    box-shadow: var(--card-shadow);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: var(--panel-2);
    border: 1px solid var(--border);
  }
  .pill.local { color: var(--pill-local-fg); border-color: var(--pill-local-border); background: var(--pill-local-bg); }
  .pill.cloud { color: var(--pill-cloud-fg); border-color: var(--pill-cloud-border); background: var(--pill-cloud-bg); }
  .pill.warn { color: var(--pill-warn-fg); border-color: var(--pill-warn-border); background: var(--pill-warn-bg); }
  .spacer { flex: 1; }
  .toolbar-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    padding: 8px 16px;
    background: var(--toolbar-bg);
    border-bottom: 1px solid var(--border);
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(420px, 1.45fr) minmax(360px, 1fr);
    gap: 14px;
    padding: 14px 16px;
    max-width: 1680px;
    margin: 0 auto;
  }
  @media (max-width: 1024px) {
    .layout { grid-template-columns: 1fr; }
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
    margin-bottom: 12px;
    box-shadow: var(--card-shadow);
  }
  .card h2 {
    margin: 0 0 10px;
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: var(--muted);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .map-tools {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
    align-items: center;
  }
  .canvas-wrap {
    position: relative;
    background: var(--canvas-bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
    height: 520px;
    user-select: none;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    cursor: crosshair;
  }
  .map-overlay-hud {
    position: absolute;
    left: 10px;
    bottom: 10px;
    background: var(--hud-bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 8px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: var(--muted);
    pointer-events: none;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 11px;
    color: var(--muted);
    margin-top: 8px;
  }
  .legend span { display: inline-flex; align-items: center; gap: 5px; }
  .dot { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
  .banner {
    margin-top: 8px;
    padding: 8px 10px;
    border-radius: 6px;
    font-size: 12px;
    background: var(--banner-bg);
    border: 1px solid var(--banner-border);
    color: var(--banner-fg);
    display: none;
  }
  .embed-panel {
    margin-top: 8px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--toolbar-bg);
    border: 1px solid var(--border);
    display: none;
  }
  .embed-panel.open { display: block; }
  .embed-code {
    width: 100%;
    margin-top: 6px;
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
  }
  .border-list {
    margin-top: 10px;
    max-height: 220px;
    overflow-y: auto;
    border: 1px solid var(--border);
    border-radius: 6px;
  }
  .border-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    font-size: 12px;
  }
  .border-item:last-child { border-bottom: none; }
  .tag {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
    text-transform: uppercase;
  }
  .tag.wall { background: var(--tag-wall-bg); color: var(--tag-wall-fg); }
  .tag.nogo { background: var(--tag-nogo-bg); color: var(--tag-nogo-fg); }
  .tag.nomop { background: var(--tag-nomop-bg); color: var(--tag-nomop-fg); }
  .tag.clean { background: var(--tag-clean-bg); color: var(--tag-clean-fg); }
  .room-bar {
    margin-top: 8px;
    display: none;
    padding: 8px 10px;
    background: var(--toolbar-bg);
    border: 1px solid var(--border);
    border-radius: 6px;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px 12px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .field label {
    font-size: 11px;
    color: var(--muted);
  }
  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 0;
    border-bottom: 1px solid var(--divider);
  }
  .toggle-row:last-child { border-bottom: none; }
  .toggle-row small { color: var(--muted); display: block; font-size: 11px; }
  input[type="checkbox"] {
    width: 17px;
    height: 17px;
    accent-color: var(--accent);
    cursor: pointer;
  }
  input[type="range"] { width: 100%; accent-color: var(--accent); }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  #toast {
    position: fixed;
    right: 16px;
    bottom: 16px;
    max-width: 400px;
    padding: 10px 14px;
    border-radius: 8px;
    background: var(--toast-bg);
    border: 1px solid var(--toast-border);
    color: var(--toast-fg);
    box-shadow: var(--toast-shadow);
    opacity: 0;
    transform: translateY(10px);
    transition: opacity 0.2s, transform 0.2s;
    pointer-events: none;
    z-index: 50;
  }
  #toast.show { opacity: 1; transform: translateY(0); }
  #toast.err { background: var(--toast-err-bg); border-color: var(--toast-err-border); color: var(--toast-err-fg); }
  #toast.ok { background: var(--toast-ok-bg); border-color: var(--toast-ok-border); color: var(--toast-ok-fg); }
</style>
</head>
<body>
<header>
  <span class="brand">Midea Vacuum Control</span>
  <select id="deviceSelect" title="Select vacuum"></select>
  <button id="btnRefreshDevices">Refresh Devices</button>
  <span id="commPill" class="pill">...</span>
  <span id="statusPill" class="pill">Status: —</span>
  <span id="batteryPill" class="pill">Battery: —</span>
  <span id="areaPill" class="pill">Area: —</span>
  <span id="mopPill" class="pill">Mop: —</span>
  <span class="spacer"></span>
  <div class="theme-switch" role="group" aria-label="Theme">
    <button type="button" data-theme-choice="system" title="Follow device theme">Auto</button>
    <button type="button" data-theme-choice="light" title="White / light theme">Light</button>
    <button type="button" data-theme-choice="dark" title="Dark theme">Dark</button>
  </div>
  <button id="btnRefreshStatus">Refresh Status</button>
</header>

<div class="toolbar-row">
  <button class="success" data-cmd="start">Start</button>
  <button data-cmd="pause">Pause</button>
  <button data-cmd="resume">Resume</button>
  <button data-cmd="stop">Stop</button>
  <button data-cmd="dock">Dock</button>
  <button data-cmd="dust">Empty Dust</button>
  <button data-cmd="find">Find Robot</button>
  <span class="spacer"></span>
  <span id="wifiBadge" class="mono" style="color:var(--muted);font-size:11px;"></span>
</div>

<div class="layout">
  <!-- LEFT: MAP & BORDERS -->
  <div>
    <div class="card">
      <h2>
        <span>Map, Robot Position &amp; Borders</span>
        <span class="row">
          <button id="btnToggleEmbed" title="Get embeddable HTML map widget">Embed Widget</button>
          <button id="btnFetchMap" class="primary">Fetch Cloud Map &amp; Sync</button>
          <button id="btnUploadMap">Upload Map File</button>
          <input id="fileMapInput" type="file" accept=".map,.gz,.ppm,.pgm,.json,*" style="display:none" />
        </span>
      </h2>

      <div id="embedPanel" class="embed-panel">
        <div class="row" style="justify-content:space-between;">
          <strong style="font-size:12px;">Embeddable Map Widget</strong>
          <span class="row">
            <button id="btnCopyEmbed" type="button">Copy iframe</button>
            <button id="btnOpenWidget" type="button" class="primary">Open Widget</button>
          </span>
        </div>
        <input id="embedCodeInput" class="embed-code" type="text" readonly />
        <div style="margin-top:5px;font-size:11px;color:var(--muted);">
          Query options: <span class="mono">?theme=system|light|dark&amp;bg=transparent&amp;labels=1|0&amp;track=1|0&amp;grid=1|0&amp;legend=1|0&amp;controls=1|0&amp;interactive=1|0&amp;poll=5</span>
        </div>
      </div>

      <div class="map-tools" style="margin-top:8px;">
        <button class="tool-btn active" data-tool="pan">Pan / Inspect</button>
        <button class="tool-btn" data-tool="wall">Virtual Wall</button>
        <button class="tool-btn" data-tool="nogo">Forbidden Zone</button>
        <button class="tool-btn" data-tool="nomop">Mop-Forbidden</button>
        <button class="tool-btn" data-tool="clean">Zone Clean</button>
        <button class="tool-btn" data-tool="goto">Go To Point</button>
        <span class="spacer"></span>
        <button id="btnZoomIn" title="Zoom in">+</button>
        <button id="btnZoomOut" title="Zoom out">-</button>
        <button id="btnZoomFit" title="Fit map">Fit</button>
      </div>

      <div class="canvas-wrap">
        <canvas id="mapCanvas"></canvas>
        <div class="map-overlay-hud" id="mapHud">Grid: — | Cursor: — | Robot: — | Dock: —</div>
      </div>

      <div id="cloudBanner" class="banner"></div>

      <div class="legend">
        <span><i class="dot" style="background:#0284c7;border-radius:50%"></i>Robot Position</span>
        <span><i class="dot" style="background:#16a34a;border-radius:50%"></i>Charger Dock</span>
        <span><i class="dot" style="background:#ef4444"></i>Virtual Wall (0x10)</span>
        <span><i class="dot" style="background:#f97316"></i>Forbidden Zone (0x11)</span>
        <span><i class="dot" style="background:#0ea5e9"></i>Mop-Forbidden (0x1D)</span>
        <span><i class="dot" style="background:#22c55e"></i>Zone Clean (0x0F)</span>
      </div>

      <div class="row" style="margin-top:10px;">
        <button id="btnSaveBorders" class="primary">Save Borders to Robot</button>
        <button id="btnSyncBorders">Sync Borders from Robot</button>
        <button id="btnClearBorders" class="danger">Clear All Borders</button>
        <span class="spacer"></span>
        <label style="font-size:11px;color:var(--muted);">Passes:
          <select id="zonePasses">
            <option value="1">1x</option>
            <option value="2">2x</option>
            <option value="3">3x</option>
          </select>
        </label>
        <button id="btnRunZoneClean" class="success">Clean Drawn Zones</button>
      </div>

      <div id="roomCleanBar" class="row room-bar">
        <span style="font-size:11px;color:var(--muted);font-weight:600;">ROOMS:</span>
        <span id="roomChecks" class="row"></span>
        <span class="spacer"></span>
        <button id="btnRunRoomClean" class="success">Clean Selected Rooms</button>
      </div>

      <div class="border-list" id="borderList"></div>

      <details style="margin-top:8px;">
        <summary style="cursor:pointer;color:var(--muted);font-size:12px;">Add border or Go-To by exact coordinates</summary>
        <div class="row" style="margin-top:8px;">
          <select id="manualType">
            <option value="wall">Virtual Wall</option>
            <option value="nogo">Forbidden Zone</option>
            <option value="nomop">Mop-Forbidden</option>
            <option value="clean">Zone Clean</option>
          </select>
          <input id="mX1" type="number" placeholder="x1" style="width:68px" value="100" />
          <input id="mY1" type="number" placeholder="y1" style="width:68px" value="100" />
          <input id="mX2" type="number" placeholder="x2" style="width:68px" value="220" />
          <input id="mY2" type="number" placeholder="y2" style="width:68px" value="180" />
          <button id="btnAddManual">Add</button>
        </div>
      </details>
    </div>
  </div>

  <!-- RIGHT: ALL ROBOT SETTINGS -->
  <div>
    <div class="card">
      <h2>
        <span>Cleaning &amp; Live Power</span>
        <button id="btnLoadSettings">Load from Robot</button>
      </h2>
      <div class="grid-2">
        <div class="field">
          <label for="setFan">Suction / Fan Level</label>
          <select id="setFan">
            <option value="off">Off</option>
            <option value="soft">Soft</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
        </div>
        <div class="field">
          <label for="setWater">Water Level</label>
          <select id="setWater">
            <option value="off">Off (Vacuum only)</option>
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
        </div>
        <div class="field">
          <label for="setMode">Work Mode (on Start)</label>
          <select id="setMode">
            <option value="auto">Auto (Full Map)</option>
            <option value="edge">Edge (Follow Wall)</option>
            <option value="spot">Spot (Off-Dock Only)</option>
          </select>
        </div>
        <div class="field">
          <label for="setWalkSpeed">Walk Speed (0-100)</label>
          <input id="setWalkSpeed" type="number" min="0" max="100" value="0" />
        </div>
      </div>
      <div class="row" style="margin-top:10px;">
        <button id="btnApplyLive" class="primary">Apply Live (No Restart)</button>
        <button id="btnStartWithOpts" class="success">Start With These Settings</button>
      </div>
    </div>

    <div class="card">
      <h2>Audio &amp; Do-Not-Disturb</h2>
      <div class="field" style="margin-bottom:10px;">
        <label>Voice Volume: <strong id="volLabel">75%</strong> <span id="voicePackLabel" style="color:var(--muted)"></span></label>
        <div class="row">
          <input id="setVolume" type="range" min="0" max="100" value="75" style="flex:1" />
          <button id="btnSaveVolume">Set Volume</button>
        </div>
      </div>
      <div class="toggle-row">
        <div><strong>Do Not Disturb (DND)</strong><small>Silence prompts and scheduled runs</small></div>
        <input id="setDndEnabled" type="checkbox" />
      </div>
      <div class="row" style="margin-top:8px;">
        <div class="field"><label>Start</label><input id="setDndStart" type="time" value="22:00" /></div>
        <div class="field"><label>End</label><input id="setDndEnd" type="time" value="08:00" /></div>
        <button id="btnSaveDnd" style="align-self:flex-end">Save DND</button>
      </div>
    </div>

    <div class="card">
      <h2>Auto-Empty Dust Station</h2>
      <div class="grid-2">
        <div class="field">
          <label for="setDustTimes">Auto-Empty Every N Cleans (0=Off)</label>
          <input id="setDustTimes" type="number" min="0" max="10" value="1" />
        </div>
        <div class="field">
          <label for="setDustDuration">Suction Duration (5-30s)</label>
          <input id="setDustDuration" type="number" min="5" max="30" value="10" />
        </div>
      </div>
      <div class="row" style="margin-top:10px;">
        <button id="btnSaveDust" class="primary">Save Dust Station Settings</button>
        <span id="dustCountLabel" style="color:var(--muted);font-size:11px;"></span>
      </div>
    </div>

    <div class="card">
      <h2>Mopping, Mapping &amp; Hardware Switches</h2>
      <div class="toggle-row">
        <div><strong>Vibration Mop</strong><small>High-frequency scrubbing plate (0x22 0x19)</small></div>
        <input type="checkbox" data-setting="vib_mop" />
      </div>
      <div class="toggle-row">
        <div><strong>Electrolyzed Water</strong><small>Sterilized water tank mode (0x22 0x22)</small></div>
        <input type="checkbox" data-setting="electro_water" />
      </div>
      <div class="toggle-row">
        <div><strong>Carpet Mop Lift (Lift-Drag)</strong><small>Lift mop on carpets (0x22 0x45)</small></div>
        <input type="checkbox" data-setting="lift_drag" />
      </div>
      <div class="toggle-row">
        <div><strong>LDS Precision Mode</strong><small>High-precision LiDAR navigation (0x22 0x46)</small></div>
        <input type="checkbox" data-setting="lds_precision" />
      </div>
      <div class="toggle-row">
        <div><strong>Save Map</strong><small>Persist floor map on robot (0x22 0x12)</small></div>
        <input type="checkbox" data-setting="save_map" />
      </div>
      <div class="toggle-row">
        <div><strong>Resume Cleaning After Charge</strong><small>Complete cleaning / breakpoint resume (0x22 0x13)</small></div>
        <input type="checkbox" data-setting="complete_clean" />
      </div>
      <div class="toggle-row">
        <div><strong>Multi-Floor Maps</strong><small id="multiMapInfo">Enable multi-house maps (0x22 0x20)</small></div>
        <input type="checkbox" data-setting="multi_house_enabled" />
      </div>
      <div class="toggle-row">
        <div><strong>Child Lock</strong><small>Disable physical buttons on robot (0x22 0x32)</small></div>
        <input type="checkbox" data-setting="child_lock" />
      </div>
      <div class="toggle-row">
        <div><strong>Child Lock Follows DND</strong><small>Auto-lock during DND window (0x22 0x33)</small></div>
        <input type="checkbox" data-setting="child_lock_follow_dnd" />
      </div>
      <div class="toggle-row">
        <div><strong>Silent OTA Updates</strong><small>Background firmware updates (0x22 0x26)</small></div>
        <input type="checkbox" data-setting="silent_ota" />
      </div>
      <div class="row" style="margin-top:10px;justify-content:space-between;">
        <span style="color:var(--muted);font-size:11px;">All toggles apply immediately over LAN or Cloud.</span>
        <button id="btnReboot" class="danger">Reboot Robot</button>
      </div>
    </div>
  </div>
</div>

<div id="toast"></div>

<script>${renderMapRendererScript()}</script>
<script>
(function () {
  const THEME_KEY = 'midea2mqtt-theme';
  const renderer = window.MideaMapRenderer;
  const darkMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  const state = {
    themePref: 'system',
    theme: 'light',
    devices: [],
    connectCloud: false,
    deviceId: null,
    status: null,
    settings: null,
    map: null,
    gridBytes: null,
    gridCanvas: null,
    tool: 'pan',
    zoom: 1,
    panX: 0,
    panY: 0,
    dragging: false,
    dragStart: null,
    dragCur: null,
    panStart: null,
    cleanZones: [],
    cursorMap: null,
    posTimer: null,
  };

  const $ = (id) => document.getElementById(id);
  const canvas = $('mapCanvas');
  const ctx = canvas.getContext('2d');

  function resolveTheme(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    return darkMedia && darkMedia.matches ? 'dark' : 'light';
  }

  function applyTheme(pref, persist) {
    const normalized = (pref === 'light' || pref === 'dark') ? pref : 'system';
    state.themePref = normalized;
    state.theme = resolveTheme(normalized);
    document.documentElement.setAttribute('data-theme', state.theme);
    document.documentElement.setAttribute('data-theme-pref', normalized);
    if (persist) {
      try { localStorage.setItem(THEME_KEY, normalized); } catch {}
    }
    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-theme-choice') === normalized);
    });
    if (state.map) {
      buildGridOffscreen();
      drawMap();
    }
    updateEmbedSnippet();
  }

  let toastTimer = null;
  function toast(msg, kind = '') {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'show ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = ''; }, 3800);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: opts.body instanceof ArrayBuffer || opts.body instanceof Uint8Array
        ? (opts.headers || {})
        : { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function getWidgetUrl() {
    const url = new URL('/widget', window.location.origin);
    if (state.deviceId) url.searchParams.set('device', state.deviceId);
    if (state.themePref !== 'system') url.searchParams.set('theme', state.themePref);
    return url.toString();
  }

  function updateEmbedSnippet() {
    const input = $('embedCodeInput');
    if (!input) return;
    const src = getWidgetUrl();
    input.value = '<iframe src="' + src + '" width="100%" height="420" style="border:0;border-radius:10px;overflow:hidden;" loading="lazy"></iframe>';
  }

  function buildGridOffscreen() {
    const built = renderer.buildGridCanvas(state.map, { theme: state.theme });
    state.gridCanvas = built.canvas;
    state.gridBytes = built.bytes;
  }

  function resizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(300, Math.floor(rect.width * dpr));
    canvas.height = Math.max(300, Math.floor(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawMap();
  }

  function fitView() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const fit = renderer.computeFitView(state.map, rect.width, rect.height, 28);
    state.zoom = fit.zoom;
    state.panX = fit.panX;
    state.panY = fit.panY;
    drawMap();
  }

  function screenToMap(sx, sy) {
    return renderer.screenToMap(state.map, state, sx, sy);
  }

  const DOCKED_STATUSES = new Set([
    'charging_on_dock',
    'charge_finish',
    'sleep_in_station',
    'dusting',
    're_dusting',
  ]);

  function drawMap() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const ws = state.status && state.status.work_status;
    const robotActive = Boolean(ws && !DOCKED_STATUSES.has(ws));
    renderer.drawMapScene(ctx, rect, state.map, state.gridCanvas, state, {
      theme: state.theme,
      cleanZones: state.cleanZones,
      robotActive,
      dragPreview: state.dragging && state.tool !== 'pan'
        ? { tool: state.tool, start: state.dragStart, cur: state.dragCur }
        : null,
    });
    updateHud();
  }

  function updateHud() {
    const m = state.map;
    const gridTxt = m ? (m.width + 'x' + m.height + ' (' + m.source + ')') : '—';
    const curTxt = state.cursorMap ? (state.cursorMap.x + ',' + state.cursorMap.y) : '—';
    const robTxt = m && m.robot ? (m.robot.x + ',' + m.robot.y + (m.robot.estimated ? '*' : '')) : 'unknown';
    const dockTxt = m && m.dock ? (m.dock.x + ',' + m.dock.y) : 'unknown';
    $('mapHud').textContent = 'Grid: ' + gridTxt + ' | Cursor: ' + curTxt + ' | Robot: ' + robTxt + ' | Dock: ' + dockTxt + ' | Zoom: ' + Math.round(state.zoom * 100) + '%';
  }

  function renderBorderList() {
    const box = $('borderList');
    const b = (state.map && state.map.borders) || { virtual_walls: [], forbidden_zones: [], mop_forbidden_zones: [] };
    const rows = [];
    (b.virtual_walls || []).forEach((w, idx) => {
      rows.push({ kind: 'wall', idx, label: 'Wall #' + (w.id || idx + 1), coords: '(' + w.x1 + ',' + w.y1 + ') → (' + w.x2 + ',' + w.y2 + ')' });
    });
    (b.forbidden_zones || []).forEach((z, idx) => {
      rows.push({ kind: 'nogo', idx, label: 'No-Go #' + (z.id || idx + 1), coords: '(' + z.x1 + ',' + z.y1 + ') → (' + z.x2 + ',' + z.y2 + ')' });
    });
    (b.mop_forbidden_zones || []).forEach((z, idx) => {
      rows.push({ kind: 'nomop', idx, label: 'No-Mop #' + (z.id || idx + 1), coords: '(' + z.x1 + ',' + z.y1 + ') → (' + z.x2 + ',' + z.y2 + ')' });
    });
    state.cleanZones.forEach((z, idx) => {
      rows.push({ kind: 'clean', idx, label: 'Clean #' + (idx + 1), coords: '(' + z.x1 + ',' + z.y1 + ') → (' + z.x2 + ',' + z.y2 + ')' });
    });

    if (!rows.length) {
      box.innerHTML = '<div class="border-item" style="color:var(--muted)">No borders or zones drawn yet. Select a tool above and drag on the map.</div>';
      return;
    }
    box.innerHTML = rows.map((r) =>
      '<div class="border-item">' +
      '<span><span class="tag ' + r.kind + '">' + r.label + '</span> <span class="mono" style="margin-left:6px">' + r.coords + '</span></span>' +
      '<button data-del-kind="' + r.kind + '" data-del-idx="' + r.idx + '">Delete</button>' +
      '</div>'
    ).join('');

    box.querySelectorAll('button[data-del-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.getAttribute('data-del-kind');
        const idx = Number(btn.getAttribute('data-del-idx'));
        if (kind === 'wall') state.map.borders.virtual_walls.splice(idx, 1);
        else if (kind === 'nogo') state.map.borders.forbidden_zones.splice(idx, 1);
        else if (kind === 'nomop') state.map.borders.mop_forbidden_zones.splice(idx, 1);
        else if (kind === 'clean') state.cleanZones.splice(idx, 1);
        renderBorderList();
        drawMap();
      });
    });
  }

  function renderStatus(st) {
    state.status = st;
    const comm = (st && st.midea2mqtt && st.midea2mqtt.communication_type) || '—';
    const commEl = $('commPill');
    commEl.textContent = String(comm).toUpperCase();
    commEl.className = 'pill ' + (comm === 'local' ? 'local' : comm === 'cloud' ? 'cloud' : '');
    $('statusPill').textContent = 'Status: ' + (st?.work_status ?? '—');
    $('batteryPill').textContent = 'Battery: ' + (st?.battery_percent != null ? st.battery_percent + '%' : '—');
    $('areaPill').textContent = 'Area: ' + (st?.area != null ? st.area + ' m²' : '—') + (st?.work_time != null ? ' / ' + st.work_time + 'm' : '');
    $('mopPill').textContent = 'Mop: ' + (st?.mop_status ?? st?.function_type ?? '—');
  }

  function pad2(n) { return String(Math.max(0, Math.min(59, Number(n) || 0))).padStart(2, '0'); }

  function renderSettings(s) {
    state.settings = s;
    if (!s) return;
    if (s.fan_level) $('setFan').value = s.fan_level;
    if (s.water_level) $('setWater').value = s.water_level;
    if (s.work_mode && $('setMode').querySelector('option[value="' + s.work_mode + '"]')) {
      const docked = state.status && state.status.work_status === 'charging_on_dock';
      $('setMode').value = (docked && s.work_mode === 'spot') ? 'auto' : s.work_mode;
    } else {
      $('setMode').value = 'auto';
    }
    if (s.walk_speed != null) $('setWalkSpeed').value = s.walk_speed;
    if (s.voice_level != null) {
      $('setVolume').value = s.voice_level;
      $('volLabel').textContent = s.voice_level + '%';
    }
    $('voicePackLabel').textContent = s.voice_pack_id != null ? '(Voice Pack #' + s.voice_pack_id + ')' : '';
    if (s.dnd) {
      $('setDndEnabled').checked = Boolean(s.dnd.enabled);
      $('setDndStart').value = pad2(s.dnd.start_hour) + ':' + pad2(s.dnd.start_minute);
      $('setDndEnd').value = pad2(s.dnd.end_hour) + ':' + pad2(s.dnd.end_minute);
    }
    if (s.dust_clean_times_setting != null) $('setDustTimes').value = s.dust_clean_times_setting;
    if (s.dust_collect_duration != null) $('setDustDuration').value = s.dust_collect_duration;
    if (s.dust_clean_times_count != null || s.dust_station_enabled != null) {
      $('dustCountLabel').textContent =
        'Station: ' + (s.dust_station_enabled ? 'Active' : 'Idle') +
        (s.dust_clean_times_count != null ? ' | Cleans since empty: ' + s.dust_clean_times_count : '');
    }
    if (s.multi_map) {
      $('multiMapInfo').textContent =
        'Active map #' + s.multi_map.active_map_id + ' (max ' + s.multi_map.max_maps + ')';
    }
    if (s.wifi && s.wifi.ip) {
      $('wifiBadge').textContent = 'Wi-Fi: ' + (s.wifi.ssid || '?') + ' (' + s.wifi.ip + ', ' + s.wifi.rssi + ' dBm)';
    }
    document.querySelectorAll('input[type="checkbox"][data-setting]').forEach((cb) => {
      const k = cb.getAttribute('data-setting');
      if (s[k] != null) cb.checked = Boolean(s[k]);
    });
  }

  function renderRoomCleanBar(snap) {
    const bar = $('roomCleanBar');
    const checks = $('roomChecks');
    const rooms = (snap && Array.isArray(snap.rooms)) ? snap.rooms : [];
    if (!rooms.length) {
      bar.style.display = 'none';
      return;
    }
    bar.style.display = 'flex';
    checks.innerHTML = rooms.map((rm) =>
      '<label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-size:12px;">' +
      '<input type="checkbox" class="room-cb" value="' + rm.id + '" />' +
      'Room ' + rm.id + (rm.name ? ' (' + rm.name + ')' : '') +
      '</label>'
    ).join('');
  }

  function renderMapSnapshot(snap) {
    state.map = snap;
    const banner = $('cloudBanner');
    if (snap && snap.cloudError) {
      banner.style.display = 'block';
      banner.textContent = 'Map note: ' + snap.cloudError + ' — Live dock, borders, and local map file upload still work.';
    } else {
      banner.style.display = 'none';
    }
    buildGridOffscreen();
    renderBorderList();
    renderRoomCleanBar(snap);
    fitView();
  }

  function updatePositionPolling() {
    if (state.posTimer) {
      clearInterval(state.posTimer);
      state.posTimer = null;
    }
    const ws = state.status && state.status.work_status;
    // Only poll lightweight cloud track position when cloud is enabled AND robot is not docked.
    // Never pulls the full map automatically.
    if (!state.connectCloud || !state.deviceId || !ws || DOCKED_STATUSES.has(ws)) return;
    state.posTimer = setInterval(async () => {
      if (!state.deviceId || !state.connectCloud) return;
      try {
        const pos = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/position');
        if (state.map) {
          if (pos.dock) state.map.dock = pos.dock;
          if (pos.robot) state.map.robot = pos.robot;
          if (Array.isArray(pos.track) && pos.track.length) state.map.track = pos.track;
          drawMap();
          updateHud();
        }
      } catch {
        // ignore transient errors during live position polling
      }
    }, 3000);
  }

  async function loadDeviceData(id) {
    if (!id) return;
    state.deviceId = id;
    updateEmbedSnippet();
    try {
      const [status, map] = await Promise.all([
        api('/api/devices/' + encodeURIComponent(id) + '/status'),
        api('/api/devices/' + encodeURIComponent(id) + '/map'),
      ]);
      renderStatus(status);
      renderMapSnapshot(map);
      updatePositionPolling();
    } catch (err) {
      toast('Load failed: ' + err.message, 'err');
    }
    // Load full settings asynchronously so map appears instantly
    api('/api/devices/' + encodeURIComponent(id) + '/settings')
      .then(renderSettings)
      .catch((err) => toast('Settings query: ' + err.message, 'err'));
  }

  async function loadDevices(refresh = false) {
    try {
      const data = await api(refresh ? '/api/devices/refresh' : '/api/devices', {
        method: refresh ? 'POST' : 'GET',
      });
      state.connectCloud = Boolean(data.connectCloud);
      $('btnFetchMap').textContent = state.connectCloud
        ? 'Fetch Cloud Map & Sync'
        : 'Sync Local Dock & Borders';
      state.devices = data.devices || [];
      const sel = $('deviceSelect');
      sel.innerHTML = state.devices.length
        ? state.devices.map((d) =>
            '<option value="' + d.id + '">' + (d.name || d.id) + ' (' + d.id + ')</option>'
          ).join('')
        : '<option value="">No devices found</option>';
      if (state.devices.length) {
        const target = state.devices.find((d) => d.id === state.deviceId)?.id || state.devices[0].id;
        sel.value = target;
        await loadDeviceData(target);
      }
    } catch (err) {
      toast('Failed loading devices: ' + err.message, 'err');
    }
  }

  // ---- Theme switcher ----
  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyTheme(btn.getAttribute('data-theme-choice'), true);
    });
  });

  if (darkMedia) {
    const onSystemThemeChange = () => {
      if (state.themePref === 'system') {
        applyTheme('system', false);
      }
    };
    if (typeof darkMedia.addEventListener === 'function') {
      darkMedia.addEventListener('change', onSystemThemeChange);
    } else if (typeof darkMedia.addListener === 'function') {
      darkMedia.addListener(onSystemThemeChange);
    }
  }

  // ---- Embed panel ----
  $('btnToggleEmbed').onclick = () => {
    updateEmbedSnippet();
    $('embedPanel').classList.toggle('open');
  };
  $('btnOpenWidget').onclick = () => {
    window.open(getWidgetUrl(), '_blank', 'noopener');
  };
  $('btnCopyEmbed').onclick = async () => {
    const code = $('embedCodeInput').value;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        $('embedCodeInput').select();
        document.execCommand('copy');
      }
      toast('Embed iframe HTML copied to clipboard', 'ok');
    } catch (err) {
      toast('Copy failed: ' + err.message, 'err');
    }
  };

  // ---- Canvas mouse interactions ----
  canvas.addEventListener('mousedown', (e) => {
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const mp = screenToMap(sx, sy);
    if (state.tool === 'goto') {
      if (!state.deviceId) return;
      if (confirm('Send robot to map point (' + mp.x + ', ' + mp.y + ')?')) {
        api('/api/devices/' + encodeURIComponent(state.deviceId) + '/command/go-to-point', {
          method: 'POST',
          body: JSON.stringify({ x: mp.x, y: mp.y }),
        })
          .then((res) => toast('Go-To (' + mp.x + ',' + mp.y + ') sent via ' + res.communication_type.toUpperCase(), 'ok'))
          .catch((err) => toast(err.message, 'err'));
      }
      return;
    }
    state.dragging = true;
    state.dragStart = mp;
    state.dragCur = mp;
    state.panStart = { sx, sy, panX: state.panX, panY: state.panY };
  });

  canvas.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    state.cursorMap = screenToMap(sx, sy);
    if (state.dragging) {
      if (state.tool === 'pan') {
        state.panX = state.panStart.panX + (sx - state.panStart.sx);
        state.panY = state.panStart.panY + (sy - state.panStart.sy);
      } else {
        state.dragCur = state.cursorMap;
      }
      drawMap();
    } else {
      updateHud();
    }
  });

  function finishDrag() {
    if (!state.dragging) return;
    state.dragging = false;
    if (state.tool !== 'pan' && state.dragStart && state.dragCur && state.map) {
      const a = state.dragStart, b = state.dragCur;
      if (Math.hypot(b.x - a.x, b.y - a.y) >= 3) {
        const borders = state.map.borders || (state.map.borders = { virtual_walls: [], forbidden_zones: [], mop_forbidden_zones: [] });
        if (state.tool === 'wall') {
          borders.virtual_walls.push({ id: borders.virtual_walls.length + 1, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
        } else if (state.tool === 'nogo') {
          borders.forbidden_zones.push({
            id: borders.forbidden_zones.length + 1,
            x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y),
            x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y),
          });
        } else if (state.tool === 'nomop') {
          borders.mop_forbidden_zones.push({
            id: borders.mop_forbidden_zones.length + 1,
            x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y),
            x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y),
          });
        } else if (state.tool === 'clean') {
          state.cleanZones.push({
            id: state.cleanZones.length + 1,
            x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y),
            x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y),
          });
        }
        renderBorderList();
      }
    }
    state.dragStart = null;
    state.dragCur = null;
    drawMap();
  }
  canvas.addEventListener('mouseup', finishDrag);
  canvas.addEventListener('mouseleave', finishDrag);

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const oldZoom = state.zoom;
    const imgX = (sx - state.panX) / oldZoom;
    const imgY = (sy - state.panY) / oldZoom;
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    state.zoom = Math.max(0.25, Math.min(16, oldZoom * factor));
    state.panX = sx - imgX * state.zoom;
    state.panY = sy - imgY * state.zoom;
    drawMap();
  }, { passive: false });

  // ---- UI button wiring ----
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tool-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.tool = btn.getAttribute('data-tool');
      canvas.style.cursor = state.tool === 'pan' ? 'grab' : 'crosshair';
    });
  });

  $('btnZoomIn').onclick = () => { state.zoom = Math.min(12, state.zoom * 1.25); drawMap(); };
  $('btnZoomOut').onclick = () => { state.zoom = Math.max(0.25, state.zoom * 0.8); drawMap(); };
  $('btnZoomFit').onclick = () => fitView();

  $('deviceSelect').onchange = () => loadDeviceData($('deviceSelect').value);
  $('btnRefreshDevices').onclick = () => loadDevices(true);
  $('btnRefreshStatus').onclick = async () => {
    if (!state.deviceId) return;
    try {
      const st = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/status/refresh', { method: 'POST' });
      renderStatus(st);
      const map = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/map');
      renderMapSnapshot(map);
      updatePositionPolling();
      toast('Status refreshed via ' + (st.midea2mqtt?.communication_type || '').toUpperCase(), 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  document.querySelectorAll('button[data-cmd]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.deviceId) return;
      const cmd = btn.getAttribute('data-cmd');
      try {
        const res = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/command/' + cmd, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        toast('Command "' + cmd + '" sent via ' + res.communication_type.toUpperCase(), 'ok');
        setTimeout(() => $('btnRefreshStatus').click(), 1200);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });

  $('btnFetchMap').onclick = async () => {
    if (!state.deviceId) return;
    toast(state.connectCloud ? 'Fetching cloud map & syncing local dock/borders...' : 'Syncing local dock & borders...');
    try {
      const snap = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/map/refresh', {
        method: 'POST',
        body: JSON.stringify({ requestPush: false }),
      });
      renderMapSnapshot(snap);
      toast(snap.cloudError ? 'Synced local dock & borders (cloud disabled or unavailable)' : 'Cloud map & live borders updated!', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('btnUploadMap').onclick = () => $('fileMapInput').click();
  $('fileMapInput').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file || !state.deviceId) return;
    try {
      const buf = await file.arrayBuffer();
      const snap = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/map/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': file.name },
        body: buf,
      });
      renderMapSnapshot(snap);
      toast('Imported local map: ' + file.name + ' (' + snap.width + 'x' + snap.height + ')', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      e.target.value = '';
    }
  };

  $('btnSaveBorders').onclick = async () => {
    if (!state.deviceId || !state.map) return;
    try {
      const res = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/borders', {
        method: 'POST',
        body: JSON.stringify(state.map.borders),
      });
      state.map.borders = res.borders;
      renderBorderList();
      drawMap();
      toast('Saved borders to robot via ' + res.communication_type.toUpperCase(), 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('btnSyncBorders').onclick = async () => {
    if (!state.deviceId || !state.map) return;
    try {
      const res = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/borders');
      state.map.borders = {
        virtual_walls: res.virtual_walls || [],
        forbidden_zones: res.forbidden_zones || [],
        mop_forbidden_zones: res.mop_forbidden_zones || [],
        updatedAt: res.updatedAt,
      };
      renderBorderList();
      drawMap();
      toast('Synced borders from robot via ' + res.communication_type.toUpperCase(), 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('btnClearBorders').onclick = async () => {
    if (!state.deviceId || !state.map) return;
    if (!confirm('Clear ALL virtual walls, forbidden zones, and mop-forbidden zones on the robot?')) return;
    state.map.borders = { virtual_walls: [], forbidden_zones: [], mop_forbidden_zones: [] };
    renderBorderList();
    drawMap();
    $('btnSaveBorders').click();
  };

  $('btnRunZoneClean').onclick = async () => {
    if (!state.deviceId) return;
    if (!state.cleanZones.length) {
      toast('Draw at least one Zone Clean rectangle first', 'err');
      return;
    }
    try {
      const clean_times = Number($('zonePasses').value || 1);
      const res = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/command/zone-clean', {
        method: 'POST',
        body: JSON.stringify({ zones: state.cleanZones, clean_times }),
      });
      toast('Zone clean (' + state.cleanZones.length + ' zone(s), ' + clean_times + 'x) sent via ' + res.communication_type.toUpperCase(), 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('btnRunRoomClean').onclick = async () => {
    if (!state.deviceId) return;
    const selected = [...document.querySelectorAll('.room-cb:checked')].map((el) => Number(el.value));
    if (!selected.length) {
      toast('Select at least one room to clean', 'err');
      return;
    }
    try {
      const cleanCount = Number($('zonePasses').value || 1);
      const fan = $('setFan').value;
      const water = $('setWater').value;
      const rooms = selected.map((roomId) => ({ roomId, cleanCount, fan, water }));
      const res = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/command/room-clean', {
        method: 'POST',
        body: JSON.stringify({ rooms }),
      });
      toast('Room clean (' + selected.join(', ') + ') sent via ' + res.communication_type.toUpperCase(), 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('btnAddManual').onclick = () => {
    if (!state.map) return;
    const kind = $('manualType').value;
    const x1 = Number($('mX1').value), y1 = Number($('mY1').value);
    const x2 = Number($('mX2').value), y2 = Number($('mY2').value);
    const b = state.map.borders;
    if (kind === 'wall') b.virtual_walls.push({ id: b.virtual_walls.length + 1, x1, y1, x2, y2 });
    else if (kind === 'nogo') b.forbidden_zones.push({ id: b.forbidden_zones.length + 1, x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) });
    else if (kind === 'nomop') b.mop_forbidden_zones.push({ id: b.mop_forbidden_zones.length + 1, x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) });
    else if (kind === 'clean') state.cleanZones.push({ id: state.cleanZones.length + 1, x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) });
    renderBorderList();
    drawMap();
  };

  // ---- Settings actions ----
  async function patchSettings(patch, label) {
    if (!state.deviceId) return false;
    try {
      const res = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/settings', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      renderSettings(res.settings);
      toast((label || 'Settings updated') + ' via ' + res.communication_type.toUpperCase(), 'ok');
      return true;
    } catch (err) {
      toast(err.message, 'err');
      return false;
    }
  }

  $('btnLoadSettings').onclick = async () => {
    if (!state.deviceId) return;
    try {
      const s = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/settings');
      renderSettings(s);
      toast('Loaded settings via ' + s.communication_type.toUpperCase(), 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('btnApplyLive').onclick = () => patchSettings({
    fan_level: $('setFan').value,
    water_level: $('setWater').value,
    walk_speed: Number($('setWalkSpeed').value || 0),
  }, 'Live fan/water/speed applied');

  $('btnStartWithOpts').onclick = async () => {
    if (!state.deviceId) return;
    try {
      const res = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/command/start', {
        method: 'POST',
        body: JSON.stringify({
          fan_level: $('setFan').value,
          water_level: $('setWater').value,
          work_mode: $('setMode').value,
        }),
      });
      toast('Started cleaning via ' + res.communication_type.toUpperCase(), 'ok');
      setTimeout(() => $('btnRefreshStatus').click(), 1200);
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('setVolume').oninput = () => { $('volLabel').textContent = $('setVolume').value + '%'; };
  $('btnSaveVolume').onclick = () => patchSettings({ voice_level: Number($('setVolume').value) }, 'Volume set');

  $('btnSaveDnd').onclick = () => {
    const [sh, sm] = ($('setDndStart').value || '22:00').split(':').map(Number);
    const [eh, em] = ($('setDndEnd').value || '08:00').split(':').map(Number);
    patchSettings({
      dnd: {
        enabled: $('setDndEnabled').checked,
        start_hour: sh || 0,
        start_minute: sm || 0,
        end_hour: eh || 0,
        end_minute: em || 0,
      },
    }, 'DND saved');
  };

  $('btnSaveDust').onclick = () => patchSettings({
    dust_clean_times_setting: Number($('setDustTimes').value || 0),
    dust_collect_duration: Number($('setDustDuration').value || 10),
  }, 'Dust station settings saved');

  document.querySelectorAll('input[type="checkbox"][data-setting]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      const key = cb.getAttribute('data-setting');
      const ok = await patchSettings({ [key]: cb.checked }, key + ' = ' + cb.checked);
      if (!ok) cb.checked = !cb.checked;
    });
  });

  $('btnReboot').onclick = async () => {
    if (!state.deviceId) return;
    if (!confirm('Reboot the vacuum robot now?')) return;
    try {
      const res = await api('/api/devices/' + encodeURIComponent(state.deviceId) + '/command/reboot', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast('Reboot command sent via ' + res.communication_type.toUpperCase(), 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  // Initialize theme (defaults to device/system theme)
  let savedPref = 'system';
  try { savedPref = localStorage.getItem(THEME_KEY) || 'system'; } catch {}
  applyTheme(savedPref, false);

  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();
  loadDevices(false);
})();
</script>
</body>
</html>`;
}
