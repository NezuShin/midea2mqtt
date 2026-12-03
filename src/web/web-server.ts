import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { WebConfig } from '../util/config';
import type { AppLogger } from '../util/logger';
import type {
  DeviceSettings,
  MideaManager,
  RobotSettingsPatch,
} from '../managers/midea-manager';
import type { CleanZone, RobotBorders } from '../lib/midea-map';
import type { RoomCleanSpec } from '../lib/midea-lan';
import { renderWebUiHtml } from './ui';
import { renderWidgetHtml } from './widget';

const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB (allows uploading .ppm / .map files)

export interface WebServerHooks {
  onDevicesRefreshed?: () => Promise<void>;
  onStatusUpdated?: (applianceId: string) => Promise<void>;
}

export class WebServer {
  private readonly config: WebConfig;
  private readonly midea: MideaManager;
  private readonly log: AppLogger;
  private readonly hooks: WebServerHooks;
  private server: http.Server | null = null;

  constructor(
    config: WebConfig,
    midea: MideaManager,
    log: AppLogger,
    hooks: WebServerHooks = {},
  ) {
    this.config = config;
    this.midea = midea;
    this.log = log;
    this.hooks = hooks;
  }

  async start(): Promise<void> {
    if (!this.config.enabled || this.server) return;

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.log.error(`[web] unhandled error: ${msg}`);
        if (!res.headersSent) {
          this.sendJson(res, 500, { error: msg });
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      const srv = this.server!;
      srv.once('error', reject);
      srv.listen(this.config.port, this.config.host, () => {
        srv.off('error', reject);
        resolve();
      });
    });

    const addr = this.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : this.config.port;
    this.log.info(`Web UI listening at http://${this.config.host}:${port}`);
  }

  getPort(): number | null {
    const addr = this.server?.address();
    return typeof addr === 'object' && addr ? addr.port : null;
  }

  async close(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
    const body = JSON.stringify(data);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  private async readBodyBuffer(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          req.destroy();
          reject(new Error(`Request body exceeds ${MAX_BODY_BYTES} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  private async readJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
    const buf = await this.readBodyBuffer(req);
    const text = buf.toString('utf8').trim();
    if (!text) return {};
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected JSON object body');
    }
    return parsed as Record<string, unknown>;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const html = renderWebUiHtml();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (
      method === 'GET' &&
      (pathname === '/widget' ||
        pathname === '/widget/' ||
        pathname === '/widget.html' ||
        /^\/widget\/[^/]+$/.test(pathname))
    ) {
      const widgetDeviceMatch = pathname.match(/^\/widget\/([^/]+)$/);
      const widgetDeviceId =
        widgetDeviceMatch && widgetDeviceMatch[1]
          ? decodeURIComponent(widgetDeviceMatch[1])
          : undefined;
      const html = renderWidgetHtml(widgetDeviceId);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (method === 'GET' && pathname === '/api/devices') {
      this.sendJson(res, 200, {
        devices: this.midea.getDevices(),
        connectCloud: this.midea.connectCloud,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/devices/refresh') {
      const devices = await this.midea.requestDevices();
      if (this.hooks.onDevicesRefreshed) {
        await this.hooks.onDevicesRefreshed().catch(() => undefined);
      }
      this.sendJson(res, 200, {
        devices,
        connectCloud: this.midea.connectCloud,
      });
      return;
    }

    const match = pathname.match(/^\/api\/devices\/([^/]+)\/(.+)$/);
    if (!match) {
      this.sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
      return;
    }

    const applianceId = decodeURIComponent(match[1]!);
    const subPath = match[2]!;

    try {
      // Status
      if (method === 'GET' && subPath === 'status') {
        const live = url.searchParams.get('live') === '1';
        const cached = !live ? this.midea.getCachedStatus(applianceId) : null;
        const status = cached || (await this.midea.queryStatus(applianceId));
        this.sendJson(res, 200, status);
        return;
      }

      if (method === 'POST' && subPath === 'status/refresh') {
        const status = await this.midea.queryStatus(applianceId);
        if (this.hooks.onStatusUpdated) {
          await this.hooks.onStatusUpdated(applianceId).catch(() => undefined);
        }
        this.sendJson(res, 200, status);
        return;
      }

      // Settings
      if (method === 'GET' && subPath === 'settings') {
        const settings = await this.midea.getSettings(applianceId);
        this.sendJson(res, 200, settings);
        return;
      }

      if (method === 'POST' && subPath === 'settings') {
        const body = (await this.readJsonObject(req)) as RobotSettingsPatch;
        const result = await this.midea.updateSettings(applianceId, body);
        this.sendJson(res, 200, result);
        return;
      }

      // Borders (Virtual Walls / Forbidden Zones / Mop-Forbidden Zones)
      if (method === 'GET' && subPath === 'borders') {
        const borders = await this.midea.getBorders(applianceId);
        this.sendJson(res, 200, borders);
        return;
      }

      if (method === 'POST' && subPath === 'borders') {
        const body = (await this.readJsonObject(req)) as Partial<RobotBorders>;
        const result = await this.midea.setBorders(applianceId, body);
        this.sendJson(res, 200, result);
        return;
      }

      // Map & live robot position
      if (method === 'GET' && subPath === 'position') {
        const pos = await this.midea.refreshRobotPosition(applianceId);
        this.sendJson(res, 200, pos);
        return;
      }

      if (method === 'GET' && subPath === 'map') {
        const map = this.midea.getMap(applianceId);
        this.sendJson(res, 200, map);
        return;
      }

      if (method === 'POST' && subPath === 'map/refresh') {
        const body = await this.readJsonObject(req);
        const map = await this.midea.refreshMap(applianceId, {
          requestPush: body.requestPush === true,
        });
        this.sendJson(res, 200, map);
        return;
      }

      if (method === 'POST' && subPath === 'map/upload') {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        let filename = String(req.headers['x-filename'] || 'uploaded.map');
        let fileBuf: Buffer;
        if (ct.includes('application/json')) {
          const body = await this.readJsonObject(req);
          if (typeof body.filename === 'string' && body.filename) filename = body.filename;
          if (typeof body.dataBase64 !== 'string' || !body.dataBase64) {
            this.sendJson(res, 400, { error: 'Missing dataBase64 in JSON upload' });
            return;
          }
          fileBuf = Buffer.from(body.dataBase64, 'base64');
        } else {
          fileBuf = await this.readBodyBuffer(req);
        }
        const snap = this.midea.importMapFile(applianceId, filename, fileBuf);
        this.sendJson(res, 200, snap);
        return;
      }

      // Commands
      const cmdMatch = subPath.match(/^command\/([^/]+)$/);
      if (method === 'POST' && cmdMatch) {
        const command = cmdMatch[1]!;
        const body = await this.readJsonObject(req);
        let communication_type: 'local' | 'cloud';

        switch (command) {
          case 'start':
            communication_type = await this.midea.start(applianceId, body as DeviceSettings);
            break;
          case 'stop':
            communication_type = await this.midea.stop(applianceId);
            break;
          case 'pause':
            communication_type = await this.midea.pause(applianceId);
            break;
          case 'resume':
            communication_type = await this.midea.resume(applianceId);
            break;
          case 'dock':
            communication_type = await this.midea.dock(applianceId);
            break;
          case 'dust':
            communication_type = await this.midea.dust(applianceId);
            break;
          case 'find':
            communication_type = await this.midea.find(applianceId);
            break;
          case 'reboot':
            communication_type = await this.midea.reboot(applianceId);
            break;
          case 'request-map':
            communication_type = await this.midea.requestMapPush(applianceId);
            break;
          case 'go-to-point': {
            const x = Number(body.x);
            const y = Number(body.y);
            if (!Number.isFinite(x) || !Number.isFinite(y)) {
              this.sendJson(res, 400, { error: 'go-to-point requires numeric x and y' });
              return;
            }
            communication_type = await this.midea.goToPoint(applianceId, x, y);
            break;
          }
          case 'zone-clean': {
            const zones = body.zones as CleanZone[] | undefined;
            const cleanTimes = Number(body.clean_times ?? body.cleanTimes ?? 1);
            if (!Array.isArray(zones) || !zones.length) {
              this.sendJson(res, 400, { error: 'zone-clean requires non-empty zones array' });
              return;
            }
            communication_type = await this.midea.zoneClean(applianceId, zones, cleanTimes);
            break;
          }
          case 'room-clean': {
            const rooms = body.rooms as RoomCleanSpec[] | undefined;
            if (!Array.isArray(rooms) || !rooms.length) {
              this.sendJson(res, 400, { error: 'room-clean requires non-empty rooms array' });
              return;
            }
            communication_type = await this.midea.roomClean(applianceId, rooms);
            break;
          }
          default:
            this.sendJson(res, 400, { error: `Unknown command: ${command}` });
            return;
        }

        if (this.hooks.onStatusUpdated) {
          void this.hooks.onStatusUpdated(applianceId).catch(() => undefined);
        }
        this.sendJson(res, 200, { ok: true, command, communication_type });
        return;
      }

      this.sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.warn(`[web] ${method} ${pathname} failed: ${msg}`);
      this.sendJson(res, 500, { error: msg });
    }
  }
}
