/**
 * Shared client-side map rendering helpers used by both the main Web UI (`/`)
 * and the embeddable map widget (`/widget`).
 */
export function renderMapRendererScript(): string {
  return `(function () {
  const ROOM_PALETTE = [
    [59, 130, 246],  // blue
    [16, 185, 129],  // emerald
    [245, 158, 11],  // amber
    [168, 85, 247],  // purple
    [6, 182, 212],   // cyan
    [236, 72, 153],  // pink
    [132, 204, 22],  // lime
    [249, 115, 22],  // orange
  ];

  function decodeBase64Bytes(b64) {
    const bin = atob(b64 || '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function buildGridCanvas(map, options) {
    if (!map || !map.gridBase64) return { canvas: null, bytes: null };
    const opts = options || {};
    const isLight = opts.theme === 'light';
    const transparentUnknown = Boolean(opts.transparentUnknown);
    const width = map.width;
    const height = map.height;
    const bytes = decodeBase64Bytes(map.gridBase64);
    const off = document.createElement('canvas');
    off.width = width;
    off.height = height;
    const octx = off.getContext('2d');
    const img = octx.createImageData(width, height);
    const d = img.data;

    for (let i = 0; i < width * height; i++) {
      const v = bytes[i] || 0;
      const p = i * 4;
      if (v === 2) {
        if (isLight) {
          d[p] = 51; d[p + 1] = 65; d[p + 2] = 85; d[p + 3] = 255; // crisp dark slate wall
        } else {
          d[p] = 226; d[p + 1] = 232; d[p + 2] = 240; d[p + 3] = 255; // light wall
        }
      } else if (v === 1) {
        if (isLight) {
          d[p] = 219; d[p + 1] = 234; d[p + 2] = 254; d[p + 3] = 255; // airy light-blue floor
        } else {
          d[p] = 30; d[p + 1] = 58; d[p + 2] = 95; d[p + 3] = 255; // dark blue floor
        }
      } else if (v >= 11) {
        const rgb = ROOM_PALETTE[(v - 11) % ROOM_PALETTE.length];
        if (isLight) {
          // Soft pastel tint so walls, borders, track, dock & robot stay sharp
          d[p] = Math.round(rgb[0] * 0.36 + 255 * 0.64);
          d[p + 1] = Math.round(rgb[1] * 0.36 + 255 * 0.64);
          d[p + 2] = Math.round(rgb[2] * 0.36 + 255 * 0.64);
          d[p + 3] = 255;
        } else {
          d[p] = Math.round(rgb[0] * 0.55 + 15);
          d[p + 1] = Math.round(rgb[1] * 0.55 + 18);
          d[p + 2] = Math.round(rgb[2] * 0.55 + 26);
          d[p + 3] = 255;
        }
      } else {
        if (transparentUnknown) {
          d[p] = 0; d[p + 1] = 0; d[p + 2] = 0; d[p + 3] = 0;
        } else if (isLight) {
          d[p] = 241; d[p + 1] = 245; d[p + 2] = 249; d[p + 3] = 255; // soft off-white unknown
        } else {
          d[p] = 10; d[p + 1] = 16; d[p + 2] = 30; d[p + 3] = 255; // dark unknown
        }
      }
    }
    octx.putImageData(img, 0, 0);
    return { canvas: off, bytes };
  }

  function screenToMap(map, view, sx, sy) {
    const ox = map ? (map.originX || 0) : 0;
    const oy = map ? (map.originY || 0) : 0;
    const h = map ? (map.height || 0) : 0;
    const flipped = Boolean(map && map.yFlipped);
    const ix = (sx - view.panX) / view.zoom;
    const iy = (sy - view.panY) / view.zoom;
    return {
      x: Math.round(ox + ix),
      y: Math.round(flipped ? (oy + h - 1 - iy) : (oy + iy)),
    };
  }

  function mapToScreen(map, view, wx, wy) {
    const ox = map ? (map.originX || 0) : 0;
    const oy = map ? (map.originY || 0) : 0;
    const h = map ? (map.height || 0) : 0;
    const flipped = Boolean(map && map.yFlipped);
    const ix = wx - ox;
    const iy = flipped ? (oy + h - 1 - wy) : (wy - oy);
    return {
      x: view.panX + ix * view.zoom,
      y: view.panY + iy * view.zoom,
    };
  }

  function computeFitView(map, width, height, pad) {
    const w = map ? map.width : 400;
    const h = map ? map.height : 400;
    const margin = pad != null ? pad : 28;
    const availW = Math.max(40, width - margin * 2);
    const availH = Math.max(40, height - margin * 2);
    const scale = Math.min(availW / w, availH / h);
    const zoom = Math.max(0.25, Math.min(16, scale));
    return {
      zoom,
      panX: (width - w * zoom) / 2,
      panY: (height - h * zoom) / 2,
    };
  }

  function drawLabelPill(ctx, text, x, y, opts) {
    const isLight = Boolean(opts && opts.isLight);
    const fg = (opts && opts.fg) || (isLight ? '#0f172a' : '#f8fafc');
    const bg = (opts && opts.bg) || (isLight ? 'rgba(255, 255, 255, 0.88)' : 'rgba(11, 17, 32, 0.78)');
    const border = (opts && opts.border) || (isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.22)');
    const align = (opts && opts.align) || 'left';
    ctx.save();
    ctx.font = (opts && opts.font) || 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    const metrics = ctx.measureText(text);
    const padX = 5;
    const h = 16;
    const w = metrics.width + padX * 2;
    const bx = align === 'center' ? x - w / 2 : x;
    const by = y - h + 4;
    ctx.fillStyle = bg;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(bx, by, w, h, 4);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(bx, by, w, h);
      ctx.strokeRect(bx, by, w, h);
    }
    ctx.fillStyle = fg;
    ctx.textAlign = 'left';
    ctx.fillText(text, bx + padX, y);
    ctx.restore();
  }

  function drawZoneRect(ctx, map, view, z, stroke, fill, label, showLabel, isLight) {
    const x1 = Math.min(z.x1, z.x2), y1 = Math.min(z.y1, z.y2);
    const x2 = Math.max(z.x1, z.x2), y2 = Math.max(z.y1, z.y2);
    const p1 = mapToScreen(map, view, x1, y1);
    const p2 = mapToScreen(map, view, x2, y2);
    const leftX = Math.min(p1.x, p2.x);
    const topY = Math.min(p1.y, p2.y);
    const rw = Math.max(2, Math.abs(p2.x - p1.x));
    const rh = Math.max(2, Math.abs(p2.y - p1.y));
    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(leftX, topY, rw, rh);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.strokeRect(leftX, topY, rw, rh);
    if (showLabel && label) {
      if (isLight) {
        drawLabelPill(ctx, label, leftX + 3, topY + 14, { isLight: true, fg: stroke });
      } else {
        ctx.fillStyle = stroke;
        ctx.font = 'bold 11px sans-serif';
        ctx.fillText(label, leftX + 4, topY + 13);
      }
    }
    ctx.restore();
  }

  function drawMapScene(ctx, rect, map, gridCanvas, view, options) {
    const opts = options || {};
    const isLight = opts.theme === 'light';
    const showGrid = opts.showGrid !== false;
    const showLabels = opts.showLabels !== false;
    const showTrack = opts.showTrack !== false;
    const showRooms = opts.showRooms !== false;
    const showBorders = opts.showBorders !== false;
    const showDock = opts.showDock !== false;
    const showRobot = opts.showRobot !== false;

    ctx.clearRect(0, 0, rect.width, rect.height);
    const w = map ? map.width : 400;
    const h = map ? map.height : 400;

    // Occupancy / room grid image
    if (gridCanvas) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(gridCanvas, view.panX, view.panY, w * view.zoom, h * view.zoom);
      ctx.restore();
    }

    // 1-meter (20px @ 50mm) subtle coordinate grid
    if (showGrid) {
      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.16)' : 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 1;
      const step = 20;
      for (let gx = 0; gx <= w; gx += step) {
        const sx = view.panX + gx * view.zoom;
        ctx.beginPath(); ctx.moveTo(sx, view.panY); ctx.lineTo(sx, view.panY + h * view.zoom); ctx.stroke();
      }
      for (let gy = 0; gy <= h; gy += step) {
        const sy = view.panY + gy * view.zoom;
        ctx.beginPath(); ctx.moveTo(view.panX, sy); ctx.lineTo(view.panX + w * view.zoom, sy); ctx.stroke();
      }
      ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.38)' : 'rgba(148, 163, 184, 0.35)';
      ctx.strokeRect(view.panX, view.panY, w * view.zoom, h * view.zoom);
      ctx.restore();
    }

    if (!map) return;

    // Room labels
    if (showRooms && showLabels && Array.isArray(map.rooms) && map.rooms.length) {
      map.rooms.forEach((rm) => {
        if (!rm.center) return;
        const c = mapToScreen(map, view, rm.center.x, rm.center.y);
        const txt = rm.name ? ('Room ' + rm.id + ' (' + rm.name + ')') : ('Room ' + rm.id);
        drawLabelPill(ctx, txt, c.x, c.y + 3, {
          isLight,
          align: 'center',
          font: 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        });
      });
    }

    // Cleaning track (type 20 = cleaning path, type 10 = transit)
    if (showTrack && Array.isArray(map.track) && map.track.length > 1) {
      ctx.save();
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      for (let i = 1; i < map.track.length; i++) {
        const a = map.track[i - 1];
        const b = map.track[i];
        if (Math.abs(b.x - a.x) > 25 || Math.abs(b.y - a.y) > 25) continue;
        const sa = mapToScreen(map, view, a.x, a.y);
        const sb = mapToScreen(map, view, b.x, b.y);
        if (isLight) {
          ctx.strokeStyle = b.type === 10 ? 'rgba(71, 85, 105, 0.28)' : 'rgba(15, 23, 42, 0.58)';
        } else {
          ctx.strokeStyle = b.type === 10 ? 'rgba(203, 213, 225, 0.35)' : 'rgba(248, 250, 252, 0.72)';
        }
        ctx.beginPath();
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Borders: forbidden zones, mop-forbidden zones, virtual walls
    if (showBorders) {
      const borders = map.borders || { virtual_walls: [], forbidden_zones: [], mop_forbidden_zones: [] };
      const nogoStroke = isLight ? '#ea580c' : '#f97316';
      const nogoFill = isLight ? 'rgba(249, 115, 22, 0.20)' : 'rgba(249, 115, 22, 0.22)';
      const nomopStroke = isLight ? '#0284c7' : '#38bdf8';
      const nomopFill = isLight ? 'rgba(14, 165, 233, 0.18)' : 'rgba(56, 189, 248, 0.20)';
      const wallStroke = isLight ? '#dc2626' : '#ef4444';

      (borders.forbidden_zones || []).forEach((z, idx) => {
        drawZoneRect(ctx, map, view, z, nogoStroke, nogoFill, 'No-Go #' + (z.id || idx + 1), showLabels, isLight);
      });
      (borders.mop_forbidden_zones || []).forEach((z, idx) => {
        drawZoneRect(ctx, map, view, z, nomopStroke, nomopFill, 'No-Mop #' + (z.id || idx + 1), showLabels, isLight);
      });
      (borders.virtual_walls || []).forEach((wall, idx) => {
        const p1 = mapToScreen(map, view, wall.x1, wall.y1);
        const p2 = mapToScreen(map, view, wall.x2, wall.y2);
        ctx.save();
        ctx.strokeStyle = wallStroke;
        ctx.lineWidth = 3;
        ctx.setLineDash([7, 4]);
        ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = wallStroke;
        ctx.beginPath(); ctx.arc(p1.x, p1.y, 4, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(p2.x, p2.y, 4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        if (showLabels) {
          const mx = (p1.x + p2.x) / 2 + 5;
          const my = (p1.y + p2.y) / 2 - 5;
          if (isLight) {
            drawLabelPill(ctx, 'Wall #' + (wall.id || idx + 1), mx, my, { isLight: true, fg: wallStroke });
          } else {
            ctx.save();
            ctx.fillStyle = wallStroke;
            ctx.font = 'bold 11px sans-serif';
            ctx.fillText('Wall #' + (wall.id || idx + 1), mx, my);
            ctx.restore();
          }
        }
      });
    }

    // Optional clean zones (main UI)
    if (Array.isArray(opts.cleanZones) && opts.cleanZones.length) {
      const cleanStroke = isLight ? '#16a34a' : '#4ade80';
      const cleanFill = isLight ? 'rgba(34, 197, 94, 0.20)' : 'rgba(34, 197, 94, 0.22)';
      opts.cleanZones.forEach((z, idx) => {
        drawZoneRect(ctx, map, view, z, cleanStroke, cleanFill, 'Clean #' + (idx + 1), showLabels, isLight);
      });
    }

    // Charger Dock
    if (showDock && map.dock) {
      const ds = mapToScreen(map, view, map.dock.x, map.dock.y);
      ctx.save();
      ctx.fillStyle = isLight ? '#16a34a' : '#15803d';
      ctx.strokeStyle = isLight ? '#ffffff' : '#4ade80';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(ds.x, ds.y, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('D', ds.x, ds.y + 3.5);
      ctx.restore();
      if (showLabels) {
        const dockText = opts.compactLabels
          ? 'Dock'
          : ('Dock (' + map.dock.x + ',' + map.dock.y + ')');
        if (isLight) {
          drawLabelPill(ctx, dockText, ds.x + 11, ds.y + 6, { isLight: true, fg: '#15803d' });
        } else {
          ctx.save();
          ctx.fillStyle = '#86efac';
          ctx.font = 'bold 11px sans-serif';
          ctx.fillText(dockText, ds.x + 11, ds.y + 4);
          ctx.restore();
        }
      }
    }

    // Robot current position
    if (showRobot && map.robot) {
      const rs = mapToScreen(map, view, map.robot.x, map.robot.y);
      ctx.save();
      ctx.fillStyle = isLight ? 'rgba(2, 132, 199, 0.20)' : 'rgba(56, 189, 248, 0.22)';
      ctx.beginPath(); ctx.arc(rs.x, rs.y, opts.robotActive ? 19 : 16, 0, Math.PI * 2); ctx.fill();
      if (opts.robotActive) {
        ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.45)' : 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(rs.x, rs.y, 19, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.fillStyle = '#0284c7';
      ctx.strokeStyle = isLight ? '#ffffff' : '#e0f2fe';
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(rs.x, rs.y, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      // Subtle robot center dot / lidar turret
      ctx.fillStyle = isLight ? '#e0f2fe' : '#bae6fd';
      ctx.beginPath(); ctx.arc(rs.x, rs.y, 2.6, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      if (showLabels) {
        const suffix = map.robot.estimated ? ' (docked)' : '';
        const robotText = opts.compactLabels
          ? ('Robot' + suffix)
          : ('Robot (' + map.robot.x + ',' + map.robot.y + ')' + suffix);
        if (isLight) {
          drawLabelPill(ctx, robotText, rs.x + 13, rs.y - 8, { isLight: true, fg: '#0369a1' });
        } else {
          ctx.save();
          ctx.fillStyle = '#e0f2fe';
          ctx.font = 'bold 11px sans-serif';
          ctx.fillText(robotText, rs.x + 13, rs.y - 8);
          ctx.restore();
        }
      }
    }

    // Optional active drag preview (main UI)
    if (opts.dragPreview && opts.dragPreview.start && opts.dragPreview.cur) {
      const tool = opts.dragPreview.tool;
      const a = opts.dragPreview.start;
      const b = opts.dragPreview.cur;
      if (tool === 'wall') {
        const p1 = mapToScreen(map, view, a.x, a.y);
        const p2 = mapToScreen(map, view, b.x, b.y);
        ctx.save();
        ctx.strokeStyle = isLight ? '#dc2626' : '#fca5a5';
        ctx.lineWidth = 3;
        ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
        ctx.restore();
      } else if (tool === 'nogo' || tool === 'nomop' || tool === 'clean') {
        const color = tool === 'nogo'
          ? (isLight ? '#ea580c' : '#f97316')
          : tool === 'nomop'
            ? (isLight ? '#0284c7' : '#38bdf8')
            : (isLight ? '#16a34a' : '#4ade80');
        const fill = tool === 'nogo'
          ? 'rgba(249, 115, 22, 0.28)'
          : tool === 'nomop'
            ? 'rgba(14, 165, 233, 0.26)'
            : 'rgba(34, 197, 94, 0.26)';
        drawZoneRect(ctx, map, view, { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, color, fill, 'Drawing...', true, isLight);
      }
    }
  }

  window.MideaMapRenderer = {
    ROOM_PALETTE,
    decodeBase64Bytes,
    buildGridCanvas,
    screenToMap,
    mapToScreen,
    computeFitView,
    drawZoneRect,
    drawMapScene,
  };
})();`;
}
