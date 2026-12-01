'use strict';

import crypto from 'node:crypto';
import https from 'node:https';
import MideaLan from './midea-lan';
import {
  parseMideaCloudForbiddenZones,
  parseMideaCloudVirtualWalls,
  parseMideaInfoMapString,
  parseMideaMapPayload,
  parseMideaPartitionMapString,
  parseMideaTrackPayload,
  type MapPoint,
  type MapRoom,
  type RobotBorders,
  type RobotMapSnapshot,
  type RobotPosition,
} from './midea-map';

const APP_ID = '1010';
const APP_KEY = 'ac21b9f9cbfe4ca5a88562ef25e2b768';
const IOT_KEY = 'meicloud';
const HMAC_KEY = 'PROD_VnoClJI9aikS8dyy';
// Used for 5A5A cloud packet fingerprints (same across SmartHome / NetHome).
const SIGN_KEY = 'xhdiwjnchekd4d512chdjx5d8e4c394D2D7S';
// Public MSmartHome T0xB8 robot map plugin API constants.
const MZ_DOMAIN_ROUTER_URL = 'https://api-ca.midea.com/global/config/smarthome/app/get/domain';
const MZ_PLUGIN_X_TOKEN = 'c040de61-fe4a-442b-ace2-dcf3ba032a12';

const REGIONS: Record<string, string> = {
  global: 'https://mp-prod.appsmb.com/mas/v5/app/proxy?alias=',
  ru: 'https://mp-ru-prod.appsmb.com/mas/v5/app/proxy?alias=',
  eu: 'https://mp-eu-prod.appsmb.com/mas/v5/app/proxy?alias=',
  us: 'https://mp-us-prod.appsmb.com/mas/v5/app/proxy?alias=',
};

type LogFn = (...args: unknown[]) => void;

interface MideaCloudOptions {
  log?: LogFn;
  countryCode?: string;
  region?: string;
}

interface CloudSession {
  email?: string;
  countryCode?: string | null;
  deviceId?: string;
  uid: string;
  accessToken: string;
  sessionAccessToken?: string | null;
  randomData?: string | null;
  apiUrl: string;
  savedAt?: string;
}

interface MideaAppliance {
  id: string;
  name: string;
  type: number;
  model: string;
  sn8?: string;
  online: boolean;
}

interface GeneralData {
  src: string;
  format: string;
  stamp: string;
  platformId: string;
  deviceId: string;
  reqId: string;
  uid: string;
  clientType: string;
  appId: string;
  language: string;
  appVersion: string;
  [key: string]: any;
}

/** Full LAN-style decode when possible; otherwise raw hex only. */
type TransparentWorkStatus = Record<string, unknown>;

interface CloudMapFetchOptions {
  mapId?: number;
  sn8?: string;
  countryCode?: string;
  mapServerUrl?: string;
  mapEndpoint?: string;
  trackEndpoint?: string;
  partitionEndpoint?: string;
  timeout?: number;
}

interface CloudMapFetchResult {
  map: Partial<RobotMapSnapshot> | null;
  track: MapPoint[];
  rooms: MapRoom[];
  borders?: Partial<RobotBorders>;
  serverUrl?: string;
  mapEndpointUsed?: string;
  trackEndpointUsed?: string;
  errors: string[];
  raw?: Record<string, unknown>;
}

interface CloudTrackFetchResult {
  track: MapPoint[];
  robot: RobotPosition | null;
  serverUrl?: string;
  error?: string;
}

class MideaCloud {
  email: string;
  password: string;
  countryCode: string | null;
  log: LogFn;

  _deviceId: string;
  _uid: string | null;
  _accessToken: string | null;
  _sessionAccessToken: string | null;
  _randomData: string | null;
  _dataKey: string | null;
  _dataIv: string | null;
  _loginId: string | null;
  _apiUrl: string;
  _lastRequestTime: number;

  constructor(
    email: string,
    password: string,
    logOrOptions?: LogFn | MideaCloudOptions,
  ) {
    const options: MideaCloudOptions =
      typeof logOrOptions === 'function'
        ? { log: logOrOptions }
        : logOrOptions || {};

    this.email = String(email || '').trim();
    this.password = String(password || '').trim();
    this.countryCode = options.countryCode
      ? String(options.countryCode).trim().toUpperCase()
      : null;
    this.log = options.log || (() => {});

    this._deviceId = crypto
      .createHash('sha256')
      .update(`Hello, ${this.email}!`, 'ascii')
      .digest('hex')
      .slice(0, 16);

    this._uid = null;
    this._accessToken = null; // short header token (mdata.accessToken)
    this._sessionAccessToken = null; // encrypted session token for dataKey
    this._randomData = null;
    this._dataKey = null;
    this._dataIv = null;
    this._loginId = null;
    this._apiUrl =
      options.region && REGIONS[options.region]
        ? REGIONS[options.region]
        : REGIONS.global;
    this._lastRequestTime = 0;
  }

  static get REGIONS(): Record<string, string> {
    return { ...REGIONS };
  }

  /**
   * Login: resolve regional host → get loginId → password login.
   */
  async login(): Promise<void> {
    await this._resolveRegion();

    const hosts = [this._apiUrl];
    for (const url of Object.values(REGIONS)) {
      if (!hosts.includes(url)) hosts.push(url);
    }

    let lastError: unknown = null;
    for (const host of hosts) {
      this._apiUrl = host;
      this._uid = null;
      this._accessToken = null;
      this._loginId = null;
      try {
        await this._loginOnCurrentHost();
        return;
      } catch (err: unknown) {
        lastError = err;
        this.log(
          `[login] ${host} failed:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    throw lastError || new Error('Login failed');
  }

  async _loginOnCurrentHost(): Promise<void> {
    this._loginId = await this._getLoginId();
    if (!this._loginId) {
      throw new Error('Failed to get login ID');
    }

    const stamp = this._formatStamp();
    const iotData: GeneralData = {
      ...this._makeGeneralData(),
      iampwd: this._encryptIamPassword(this._loginId, this.password),
      loginAccount: this.email,
      password: this._encryptPassword(this._loginId, this.password),
      stamp,
    };
    delete (iotData as { uid?: string }).uid;

    const response = await this._apiRequest('/mj/user/login', {
      iotData,
      data: {
        appKey: APP_KEY,
        deviceId: this._deviceId,
        platform: '2',
      },
      stamp,
    });

    if (!response || !response.mdata || !response.mdata.accessToken) {
      throw new Error('Login failed: no access token');
    }

    this._uid = response.uid;
    this._accessToken = response.mdata.accessToken;
    this._sessionAccessToken = response.accessToken || null;
    this._randomData = response.randomData || null;
    this._deriveDataKeys();
    this.log('Cloud login successful, uid:', this._uid, 'api:', this._apiUrl);
  }

  /**
   * Export session fields that can be reused without a full password login.
   * Does not include the password.
   */
  exportSession(): CloudSession {
    if (!this._uid || !this._accessToken || !this._apiUrl) {
      throw new Error('No active session to export');
    }
    return {
      email: this.email,
      countryCode: this.countryCode,
      deviceId: this._deviceId,
      uid: this._uid,
      accessToken: this._accessToken,
      sessionAccessToken: this._sessionAccessToken || undefined,
      randomData: this._randomData || undefined,
      apiUrl: this._apiUrl,
      savedAt: new Date().toISOString(),
    };
  }

  /**
   * Restore a previously exported session.
   * @returns true if session looked complete
   */
  importSession(session: CloudSession | Record<string, any> | null | undefined): boolean {
    if (!session || !session.uid || !session.accessToken || !session.apiUrl) {
      return false;
    }
    if (session.email && session.email !== this.email) {
      this.log('Session email mismatch, ignoring saved session');
      return false;
    }
    this._uid = session.uid;
    this._accessToken = session.accessToken;
    this._sessionAccessToken = session.sessionAccessToken || null;
    this._randomData = session.randomData || null;
    this._apiUrl = session.apiUrl;
    if (session.deviceId) this._deviceId = session.deviceId;
    if (session.countryCode && !this.countryCode) {
      this.countryCode = session.countryCode;
    }
    this._deriveDataKeys();
    this.log('Restored session for uid:', this._uid);
    return true;
  }

  hasSession(): boolean {
    return Boolean(this._uid && this._accessToken && this._apiUrl);
  }

  async listAppliances(typeFilter?: number): Promise<MideaAppliance[]> {
    const response = await this._apiRequest(
      '/v1/appliance/user/list/get',
      this._makeGeneralData(),
    );
    if (!response || !response.list) return [];

    const appliances: MideaAppliance[] = (response.list as Record<string, any>[]).map(
      (a) => ({
        id: String(a.id),
        name: a.name || 'Unknown',
        type: parseInt(a.type, 16),
        model: a.productModel || '',
        sn8: a.sn8 ? String(a.sn8) : undefined,
        online: a.onlineStatus === '1',
      }),
    );

    if (typeFilter !== undefined) {
      return appliances.filter((a) => a.type === typeFilter);
    }
    return appliances;
  }

  async queryStatus(
    applianceId: string | number,
  ): Promise<Record<string, any> | null> {
    const data = this._makeGeneralData();
    data.applianceCode = String(applianceId);
    data.command = { query: {} };

    try {
      return (await this._apiRequest('/v1/device/status/lua/get', data)) || null;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('40002')) throw err;
      this.log('[queryStatus] Error:', message);
      return null;
    }
  }

  /**
   * Control must always include work_status.
   */
  async sendControl(
    applianceId: string | number,
    control: Record<string, any>,
    currentStatus?: Record<string, any> | null,
  ): Promise<Record<string, any> | null> {
    const status: Record<string, any> = {};
    if (currentStatus) {
      for (const [k, v] of Object.entries(currentStatus)) {
        if (k !== 'sn8' && k !== 'version' && k !== 'query_type') {
          status[k] = v;
        }
      }
    }

    const data = this._makeGeneralData();
    data.applianceCode = String(applianceId);
    data.command = { control, status };
    return this._apiRequest('/v1/device/lua/control', data, 15000);
  }

  /**
   * True when session can encrypt transparent/send payloads.
   * Requires a full password login that captured sessionAccessToken + randomData.
   */
  hasDataKeys(): boolean {
    return Boolean(this._dataKey && this._dataIv);
  }

  /**
   * Send a raw MSmart binary frame via /v1/appliance/transparent/send.
   * Used by the official app for commands the cloud Lua script does not expose
   * (e.g. manual dust collection).
   */
  async sendTransparent(
    applianceId: string | number,
    payload: Buffer | string,
    options: { alreadyWrapped?: boolean; timeout?: number } = {},
  ): Promise<Record<string, any> | null> {
    if (!this.hasDataKeys()) {
      throw new Error(
        'Transparent send needs data keys — run with --force-login (password required)',
      );
    }

    const timeout = options.timeout || 15000;
    let bytes = Buffer.isBuffer(payload)
      ? payload
      : Buffer.from(String(payload).replace(/[^0-9a-fA-F]/g, ''), 'hex');

    // Cloud transparent/send expects a 5A5A LAN-style packet, not a bare AA frame.
    if (!options.alreadyWrapped && !(bytes[0] === 0x5a && bytes[1] === 0x5a)) {
      bytes = MideaCloud.buildCloudPacket(applianceId, bytes);
    }

    this.log('[sendTransparent] packet', bytes.toString('hex'));

    const order = this._aesEncryptString(this._encodeAsCsv(bytes));
    const g = this._makeGeneralData();
    const data: Record<string, any> = {
      stamp: g.stamp,
      src: g.src,
      clientType: g.clientType,
      uid: g.uid,
      deviceId: g.deviceId,
      format: g.format,
      language: g.language,
      reqId: g.reqId,
      appId: g.appId,
      applianceCode: String(applianceId),
      order,
      funId: '0000',
      waitResp: true,
    };

    const response = await this._apiRequest(
      '/v1/appliance/transparent/send',
      data,
      timeout,
    );

    if (response && response.reply) {
      try {
        const csv = this._aesDecryptString(response.reply);
        response.replyBytes = this._decodeFromCsv(csv);
        response.replyHex = (response.replyBytes as Buffer).toString('hex');
      } catch (err: unknown) {
        this.log(
          '[sendTransparent] reply decrypt failed:',
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    return response;
  }

  /**
   * Manual dust / auto-empty — same binary as SmartHome plugin cmdManualDust:
   * h([2, 34, {key:11,val:37}, {key:12,val:1}])
   */
  async sendManualDust(
    applianceId: string | number,
  ): Promise<Record<string, any> | null> {
    return this.sendTransparent(applianceId, MideaCloud.buildManualDustFrame());
  }

  /**
   * Send any MSmart AA binary command/query over cloud transparent/send and
   * extract the reply AA frame (if returned). Gives full LAN/Cloud feature parity.
   */
  async sendAaCommand(
    applianceId: string | number,
    aaFrame: Buffer | string,
    options: { timeout?: number; waitResp?: boolean } = {},
  ): Promise<{ aa: Buffer | null; raw: Record<string, any> | null }> {
    try {
      const res = await this.sendTransparent(applianceId, aaFrame, {
        timeout: options.timeout,
      });
      const aa = MideaCloud.extractAaFrame(res && (res.replyBytes as Buffer | undefined));
      return { aa, raw: res };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      // Fire-and-forget commands (Find My Robot, reboot, request-map) emit no UART reply;
      // Midea cloud requires waitResp=true (false yields 9999) and returns 3176 after delivery.
      if (options.waitResp === false && msg.includes('3176')) {
        return { aa: null, raw: { delivered: true, note: 'no async reply expected' } };
      }
      throw err;
    }
  }

  /**
   * Query work status via transparent binary (0x03 / 0x32 / 0x01).
   * Cloud Lua status omits dusting codes (16/17/22), so use this after dust.
   */
  async queryTransparentWorkStatus(
    applianceId: string | number,
  ): Promise<TransparentWorkStatus | null> {
    const { aa } = await this.sendAaCommand(
      applianceId,
      MideaCloud.buildAaFrame(0x03, [0x32, 0x01]),
    );
    if (!aa) return null;
    return MideaCloud.decodeTransparentWorkStatus(aa);
  }

  /**
   * Convert decimal Midea applianceId (e.g. "153931628527778") to the 12-char
   * uppercase hex deviceId used by Midea Robotics M7/S8+ cloud map servers ("8C000009C0A2").
   */
  static applianceIdToMzDeviceId(applianceId: string | number): string {
    const raw = String(applianceId).trim();
    if (/^[0-9a-fA-F]{12}$/.test(raw) && /[a-fA-F]/.test(raw)) {
      return raw.toUpperCase();
    }
    return BigInt(raw).toString(16).padStart(12, '0').toUpperCase();
  }

  static _mzDomainCache: Map<string, string> = new Map();

  static async _mzPostJson(
    fullUrl: string,
    body: Record<string, unknown>,
    deviceId: string,
    sn8: string,
    timeout = 10000,
  ): Promise<Record<string, any>> {
    const url = new URL(fullUrl);
    const jsonBody = JSON.stringify(body);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache',
      'X-Timestamp': String(Date.now()),
      'X-Token': MZ_PLUGIN_X_TOKEN,
      'X-DEVICE-ID': deviceId,
      'X-SN8': sn8.toUpperCase(),
      'x-obm': 'true',
      nonce: crypto.randomBytes(16).toString('hex'),
    };

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: url.hostname,
          port: url.port || 443,
          path: url.pathname + url.search,
          method: 'POST',
          headers,
          timeout,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if ((res.statusCode || 500) < 200 || (res.statusCode || 500) >= 300) {
              reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 160)}`));
              return;
            }
            try {
              resolve(JSON.parse(text) as Record<string, any>);
            } catch (e: unknown) {
              reject(
                new Error(
                  `Invalid JSON from ${url.hostname}: ${e instanceof Error ? e.message : String(e)}`,
                ),
              );
            }
          });
        },
      );
      req.on('timeout', () => {
        req.destroy();
        reject(new Error(`Map request timed out after ${timeout}ms`));
      });
      req.on('error', reject);
      req.write(jsonBody);
      req.end();
    });
  }

  static fallbackMzMapServer(countryCode?: string): string {
    const cc = String(countryCode || '')
      .trim()
      .toUpperCase();
    if (cc === 'RU') return 'https://api-ru.mzrobo.com';
    if (cc === 'US' || cc === 'CA' || cc === 'MX' || cc === 'NA') return 'https://api-ca.midea.com';
    return 'https://api-euca.midea.com';
  }

  static async resolveMzMapServer(
    deviceId: string,
    sn8 = '75000025',
    timeout = 8000,
    countryCode?: string,
  ): Promise<string> {
    const cached = MideaCloud._mzDomainCache.get(deviceId);
    if (cached) return cached;
    try {
      const res = await MideaCloud._mzPostJson(
        MZ_DOMAIN_ROUTER_URL,
        { deviceId },
        deviceId,
        sn8,
        timeout,
      );
      const sd = res?.data?.serviceDomain as Record<string, string> | undefined;
      const server = sd?.kServerURL || sd?.kGNServerURL || sd?.generalUrl || sd?.ActiveServerUrl;
      if (server && /^https?:\/\//.test(server)) {
        const clean = server.replace(/\/+$/, '');
        MideaCloud._mzDomainCache.set(deviceId, clean);
        return clean;
      }
    } catch {
      // fall back below
    }
    return MideaCloud.fallbackMzMapServer(countryCode);
  }

  /**
   * Fetch full occupancy map, room partitions + room names, cleaning track, and
   * cloud borders directly from the official Midea Robotics M7/S8+ cloud map API
   * (auto-resolving regional server via `/global/config/smarthome/app/get/domain`).
   */
  static async fetchMzCloudMap(
    applianceId: string | number,
    options: CloudMapFetchOptions = {},
    log: LogFn = () => {},
  ): Promise<CloudMapFetchResult> {
    const id = String(applianceId);
    const deviceId = MideaCloud.applianceIdToMzDeviceId(id);
    const sn8 = (options.sn8 || '75000025').toUpperCase();
    const timeout = options.timeout ?? 12000;
    const errors: string[] = [];
    const raw: Record<string, unknown> = {};

    const serverUrl = options.mapServerUrl
      ? options.mapServerUrl.replace(/\/+$/, '')
      : await MideaCloud.resolveMzMapServer(
          deviceId,
          sn8,
          Math.min(timeout, 8000),
          options.countryCode,
        );

    const mapPath = options.mapEndpoint || '/v1/app2pro/m7/map/whole/get';
    const trackPath = options.trackEndpoint || '/v1/app2pro/m7/track/whole/get';
    const partPath = options.partitionEndpoint || '/v1/app2pro/m7/partition/get';

    log(`[fetchMzCloudMap] ${deviceId} -> ${serverUrl}`);

    const safePost = async (
      endpoint: string,
      body: Record<string, unknown>,
    ): Promise<Record<string, any> | null> => {
      try {
        const res = await MideaCloud._mzPostJson(
          serverUrl + endpoint,
          body,
          deviceId,
          sn8,
          timeout,
        );
        if (res && String(res.errorCode ?? '0') !== '0') {
          errors.push(`${endpoint}: errorCode=${res.errorCode} ${res.msg || ''}`.trim());
          return null;
        }
        return res;
      } catch (err: unknown) {
        errors.push(`${endpoint}: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    };

    const [mapRes, partRes, roomNamesRes, trackRes, wallRes, forbRes, mopForbRes] =
      await Promise.all([
        safePost(mapPath, { deviceId, index: 0 }),
        safePost(partPath, { deviceId }),
        safePost('/v1/app2pro/m7/partition/room/get', { deviceId }),
        safePost(trackPath, { deviceId }),
        safePost('/v1/app2pro/m7/virtual/get', { deviceId }),
        safePost('/v1/app2pro/m7/forbidden/get', { deviceId }),
        safePost('/v1/app2pro/m7/mop/forbidden/get', { deviceId }),
      ]);

    const roomNames: Record<string, string> =
      roomNamesRes && roomNamesRes.data && typeof roomNamesRes.data === 'object'
        ? (roomNamesRes.data as Record<string, string>)
        : {};

    let parsedMap: Partial<RobotMapSnapshot> | null = null;
    let rooms: MapRoom[] = [];

    // 1. Parse room partition map first (gives colored room grid + room list/centers)
    const partStr =
      typeof partRes?.data === 'string'
        ? partRes.data
        : typeof partRes?.data?.mapInfo === 'string'
          ? partRes.data.mapInfo
          : '';
    if (partStr) {
      const partParsed = parseMideaPartitionMapString(partStr, roomNames, id, 'cloud');
      if (partParsed) {
        parsedMap = partParsed;
        rooms = partParsed.rooms || [];
      }
    }

    // 2. Parse whole occupancy map (`info_map`); prefer it if partition lacked grid
    const mapStr = typeof mapRes?.data === 'string' ? mapRes.data : '';
    if (mapStr) {
      const infoParsed =
        parseMideaInfoMapString(mapStr, id, 'cloud') || parseMideaMapPayload(mapStr, id, 'cloud');
      if (infoParsed) {
        if (!parsedMap || !parsedMap.gridBase64) {
          parsedMap = { ...infoParsed, rooms };
        } else {
          // Keep partition room list + segmented grid, preserve whole-map metadata
          parsedMap = {
            ...infoParsed,
            ...parsedMap,
            rooms: rooms.length ? rooms : parsedMap.rooms || [],
          };
        }
      }
    }

    // 3. Parse cleaning trajectory & latest robot position
    let track: MapPoint[] = [];
    if (typeof trackRes?.data === 'string' && trackRes.data.length > 0) {
      track = parseMideaTrackPayload(trackRes.data);
    }

    if (parsedMap && track.length > 0) {
      parsedMap.track = track;
      const last = track[track.length - 1]!;
      parsedMap.robot = { x: last.x, y: last.y, estimated: false };
    }

    // 4. Parse cloud borders (if present in cloud store)
    const borders: Partial<RobotBorders> = {};
    if (wallRes && wallRes.data !== undefined) {
      borders.virtual_walls = parseMideaCloudVirtualWalls(wallRes.data);
    }
    if (forbRes && forbRes.data !== undefined) {
      borders.forbidden_zones = parseMideaCloudForbiddenZones(forbRes.data);
    }
    if (mopForbRes && mopForbRes.data !== undefined) {
      borders.mop_forbidden_zones = parseMideaCloudForbiddenZones(mopForbRes.data);
    }

    raw.serverUrl = serverUrl;
    raw.deviceIdHex = deviceId;

    return {
      map: parsedMap,
      track,
      rooms,
      borders,
      serverUrl,
      mapEndpointUsed: parsedMap ? `${serverUrl}${mapPath}` : undefined,
      trackEndpointUsed: track.length ? `${serverUrl}${trackPath}` : undefined,
      errors,
      raw,
    };
  }

  /**
   * Lightweight live-position fetch: pulls ONLY `/v1/app2pro/m7/track/whole/get`
   * (no full map, partition, or border requests).
   */
  static async fetchMzCloudTrack(
    applianceId: string | number,
    options: CloudMapFetchOptions = {},
    log: LogFn = () => {},
  ): Promise<CloudTrackFetchResult> {
    const id = String(applianceId);
    const deviceId = MideaCloud.applianceIdToMzDeviceId(id);
    const sn8 = (options.sn8 || '75000025').toUpperCase();
    const timeout = options.timeout ?? 8000;

    const serverUrl = options.mapServerUrl
      ? options.mapServerUrl.replace(/\/+$/, '')
      : await MideaCloud.resolveMzMapServer(
          deviceId,
          sn8,
          Math.min(timeout, 6000),
          options.countryCode,
        );
    const trackPath = options.trackEndpoint || '/v1/app2pro/m7/track/whole/get';

    log(`[fetchMzCloudTrack] ${deviceId} -> ${serverUrl}${trackPath}`);

    try {
      const res = await MideaCloud._mzPostJson(
        serverUrl + trackPath,
        { deviceId },
        deviceId,
        sn8,
        timeout,
      );
      if (res && String(res.errorCode ?? '0') !== '0') {
        return {
          track: [],
          robot: null,
          serverUrl,
          error: `errorCode=${res.errorCode} ${res.msg || ''}`.trim(),
        };
      }
      const track =
        typeof res?.data === 'string' && res.data.length > 0
          ? parseMideaTrackPayload(res.data)
          : [];
      const last = track.length > 0 ? track[track.length - 1]! : null;
      return {
        track,
        robot: last ? { x: last.x, y: last.y, estimated: false } : null,
        serverUrl,
      };
    } catch (err: unknown) {
      return {
        track: [],
        robot: null,
        serverUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Fetch live cleaning track & latest robot position from cloud (no full map fetch).
   */
  async fetchCloudTrack(
    applianceId: string | number,
    options: CloudMapFetchOptions = {},
  ): Promise<CloudTrackFetchResult> {
    return MideaCloud.fetchMzCloudTrack(
      applianceId,
      { countryCode: this.countryCode || undefined, ...options },
      this.log,
    );
  }

  /**
   * Fetch map, rooms, track, and cloud borders via the official Midea Robotics map server.
   */
  async fetchCloudMap(
    applianceId: string | number,
    options: CloudMapFetchOptions = {},
  ): Promise<CloudMapFetchResult> {
    return MideaCloud.fetchMzCloudMap(
      applianceId,
      { countryCode: this.countryCode || undefined, ...options },
      this.log,
    );
  }

  static _findStringBlob(obj: unknown, preferredKeys: string[]): string | null {
    if (!obj) return null;
    if (typeof obj === 'string' && obj.length > 16) return obj;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        const found = MideaCloud._findStringBlob(item, preferredKeys);
        if (found) return found;
      }
      return null;
    }
    if (typeof obj === 'object') {
      const rec = obj as Record<string, unknown>;
      for (const k of preferredKeys) {
        const v = rec[k];
        if (typeof v === 'string' && v.length > 16) return v;
      }
      for (const v of Object.values(rec)) {
        const found = MideaCloud._findStringBlob(v, preferredKeys);
        if (found) return found;
      }
    }
    return null;
  }

  static _extractMapFromResponse(
    res: Record<string, any> | null,
    applianceId: string,
  ): Partial<RobotMapSnapshot> | null {
    if (!res) return null;
    const blob = MideaCloud._findStringBlob(res, [
      'map',
      'mapData',
      'data',
      'content',
      'mapInfo',
      'grid',
    ]);
    if (!blob) return null;
    const parsed = parseMideaMapPayload(blob, applianceId, 'cloud');
    if (!parsed) return null;

    // Extract optional metadata fields if the cloud JSON wrapper provides them
    const meta = (Array.isArray(res.list) && res.list[0]) || res;
    if (meta && typeof meta === 'object') {
      const m = meta as Record<string, unknown>;
      const num = (k: string): number | undefined => {
        const v = Number(m[k]);
        return Number.isFinite(v) ? v : undefined;
      };
      const dx = num('dockX') ?? num('chargerX') ?? num('pileX');
      const dy = num('dockY') ?? num('chargerY') ?? num('pileY');
      if (dx !== undefined && dy !== undefined) parsed.dock = { x: dx, y: dy };
      const rx = num('robotX') ?? num('curX') ?? num('posX');
      const ry = num('robotY') ?? num('curY') ?? num('posY');
      if (rx !== undefined && ry !== undefined) parsed.robot = { x: rx, y: ry };
      const mid = num('mapId');
      if (mid !== undefined) parsed.mapId = mid;
    }
    return parsed;
  }

  /**
   * Wrap an AA appliance frame in the 5A5A cloud/LAN packet used by
   * /v1/appliance/transparent/send (unencrypted command body + MD5 fingerprint).
   */
  static buildCloudPacket(applianceId: string | number, aaFrame: Buffer): Buffer {
    const idBytes = Buffer.alloc(8);
    // Appliance ids fit in 64-bit little-endian
    const id = BigInt(String(applianceId));
    idBytes.writeBigUInt64LE(id);

    const now = new Date();
    const header = Buffer.alloc(40);
    header[0] = 0x5a;
    header[1] = 0x5a;
    header[2] = 0x01;
    header[3] = 0x11;
    // length filled later
    header[6] = 0x20;
    header[7] = 0x00;
    // message id zeros at 8..11
    header[12] = Math.floor(now.getMilliseconds() / 10) % 100;
    header[13] = now.getSeconds();
    header[14] = now.getMinutes();
    header[15] = now.getHours();
    header[16] = now.getDate();
    header[17] = now.getMonth() + 1;
    header[18] = now.getFullYear() % 100;
    header[19] = Math.floor(now.getFullYear() / 100);
    idBytes.copy(header, 20);
    // 12 trailing zeros already

    const packet = Buffer.concat([header, aaFrame]);
    packet.writeUInt16LE(packet.length + 16, 4);
    const fingerprint = crypto
      .createHash('md5')
      .update(Buffer.concat([packet, Buffer.from(SIGN_KEY, 'ascii')]))
      .digest();
    return Buffer.concat([packet, fingerprint]);
  }

  static buildAaFrame(messageType: number, payload: number[] | Buffer): Buffer {
    const body = Buffer.from(payload);
    const msg = Buffer.alloc(10 + body.length + 1);
    msg[0] = 0xaa;
    msg[1] = 10 + body.length;
    msg[2] = 0xb8;
    msg[9] = messageType;
    body.copy(msg, 10);

    let sum = 0;
    for (let i = 0; i < body.length; i++) sum += body[i]!;
    // Same checksum as mdSmart.message.createMessage
    msg[msg.length - 1] =
      (1 +
        ~(
          msg[1]! +
          msg[2]! +
          msg[3]! +
          msg[4]! +
          msg[5]! +
          msg[7]! +
          msg[8]! +
          msg[9]! +
          sum
        )) &
      0xff;
    return msg;
  }

  static buildManualDustFrame(): Buffer {
    // subtype 34 (0x22), AUTO_EMPTY_DOCK_PARAMETERS 0x25, start 0x01
    return MideaCloud.buildAaFrame(0x02, [0x22, 0x25, 0x01]);
  }

  static extractAaFrame(packet: Buffer | null | undefined): Buffer | null {
    if (!Buffer.isBuffer(packet) || packet.length < 11) return null;
    const idx = packet.indexOf(0xaa);
    if (idx < 0 || idx + 1 >= packet.length) return null;
    const len = packet[idx + 1]!;
    if (idx + len + 1 > packet.length) return null;
    return packet.slice(idx, idx + len + 1);
  }

  static decodeTransparentWorkStatus(aa: Buffer): TransparentWorkStatus {
    // Same AA layout as LAN work-status decode.
    const decoded = MideaLan.decodeWorkStatusAa(aa);
    if (decoded && !decoded.echo) return decoded as TransparentWorkStatus;
    return { raw: aa.toString('hex') };
  }

  _deriveDataKeys(): void {
    this._dataKey = null;
    this._dataIv = null;
    if (!this._sessionAccessToken || !this._randomData) return;

    const hash = crypto.createHash('sha256').update(APP_KEY, 'ascii').digest('hex');
    const key = hash.slice(0, 16);
    const keyIv = hash.slice(16, 32);
    try {
      this._dataKey = this._aesDecryptString(this._sessionAccessToken, key, keyIv);
      this._dataIv = this._aesDecryptString(this._randomData, key, keyIv);
      this.log('Derived transparent-send data keys');
    } catch (err: unknown) {
      this.log(
        '[deriveDataKeys] failed:',
        err instanceof Error ? err.message : String(err),
      );
      this._dataKey = null;
      this._dataIv = null;
    }
  }

  _encodeAsCsv(data: Buffer): string {
    const parts: string[] = [];
    for (const byt of data) {
      parts.push(String(byt >= 128 ? byt - 256 : byt));
    }
    return parts.join(',');
  }

  _decodeFromCsv(csv: string): Buffer {
    const ints = String(csv)
      .split(',')
      .map((x) => parseInt(x, 10));
    const out = Buffer.alloc(ints.length);
    for (let i = 0; i < ints.length; i++) {
      let v = ints[i]!;
      if (v < 0) v += 256;
      out[i] = v & 0xff;
    }
    return out;
  }

  _aesDecryptString(hexData: string, key?: string | null, iv?: string | null): string {
    const keyStr = key || this._dataKey;
    const ivStr = iv || this._dataIv;
    if (!keyStr || !ivStr) throw new Error('Missing data key/iv');
    const keyBuf = Buffer.from(keyStr, 'utf8');
    const ivBuf = Buffer.from(ivStr, 'utf8');
    const encrypted = Buffer.from(hexData, 'hex');
    const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuf, ivBuf);
    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  _aesEncryptString(plain: string, key?: string | null, iv?: string | null): string {
    const keyStr = key || this._dataKey;
    const ivStr = iv || this._dataIv;
    if (!keyStr || !ivStr) throw new Error('Missing data key/iv');
    const cipher = crypto.createCipheriv(
      'aes-128-cbc',
      Buffer.from(keyStr, 'utf8'),
      Buffer.from(ivStr, 'utf8'),
    );
    return Buffer.concat([
      cipher.update(Buffer.from(plain, 'utf8')),
      cipher.final(),
    ]).toString('hex');
  }

  async _resolveRegion(): Promise<void> {
    // Prefer country router (works for RU/EU/US SmartHome accounts).
    if (this.countryCode) {
      try {
        const data = this._makeGeneralData();
        data.countryCode = this.countryCode;
        // Country router is available on the global entry host.
        const previous = this._apiUrl;
        this._apiUrl = REGIONS.global;
        const response = await this._apiRequest(
          '/v1/unitcenter/router/country',
          data,
        );
        if (response && response.masUrl) {
          this._apiUrl = response.masUrl;
          this.log('Resolved region via country router:', this._apiUrl);
          return;
        }
        this._apiUrl = previous;
      } catch (err: unknown) {
        this.log(
          'Country router failed:',
          err instanceof Error ? err.message : String(err),
        );
        if (REGIONS[this.countryCode.toLowerCase()]) {
          this._apiUrl = REGIONS[this.countryCode.toLowerCase()];
        }
      }
      return;
    }

    // Fallback: legacy email route on current host.
    try {
      const data = this._makeGeneralData();
      data.userType = '0';
      data.userName = this.email;
      const response = await this._apiRequest(
        '/v1/multicloud/platform/user/route',
        data,
      );
      if (response && response.masUrl) {
        this._apiUrl = response.masUrl;
        this.log('Resolved region via legacy route:', this._apiUrl);
      }
    } catch (err: unknown) {
      this.log(
        'Legacy route failed:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  async _getLoginId(): Promise<string | null> {
    const data = this._makeGeneralData();
    data.loginAccount = this.email;
    const response = await this._apiRequest('/v1/user/login/id/get', data);
    return response ? response.loginId : null;
  }

  _encryptPassword(loginId: string, password: string): string {
    const pwdHash = crypto.createHash('sha256').update(password, 'ascii').digest('hex');
    return crypto
      .createHash('sha256')
      .update(loginId + pwdHash + APP_KEY, 'ascii')
      .digest('hex');
  }

  _encryptIamPassword(loginId: string, password: string): string {
    const md5First = crypto.createHash('md5').update(password, 'ascii').digest('hex');
    const md5Second = crypto.createHash('md5').update(md5First, 'ascii').digest('hex');
    return crypto
      .createHash('sha256')
      .update(loginId + md5Second + APP_KEY, 'ascii')
      .digest('hex');
  }

  _makeGeneralData(): GeneralData {
    return {
      src: '10',
      format: '2',
      stamp: this._formatStamp(),
      platformId: '1',
      deviceId: this._deviceId,
      reqId: crypto.randomBytes(16).toString('hex'),
      uid: this._uid || '',
      clientType: '1',
      appId: APP_ID,
      language: this.countryCode === 'RU' ? 'ru_RU' : 'en_US',
      appVersion: '3.0.2',
    };
  }

  _formatStamp(): string {
    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    return (
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    );
  }

  _signRequest(jsonBody: string): { sign: string; random: string } {
    const random = String(Math.floor(Date.now() / 1000));
    const sign = crypto
      .createHmac('sha256', HMAC_KEY)
      .update(IOT_KEY + jsonBody + random, 'ascii')
      .digest('hex');
    return { sign, random };
  }

  async _apiRequest(
    endpoint: string,
    data: Record<string, any>,
    timeout = 8000,
  ): Promise<Record<string, any> | null> {
    const now = Date.now();
    const elapsed = now - this._lastRequestTime;
    if (elapsed < 200) {
      await new Promise<void>((resolve) => setTimeout(resolve, 200 - elapsed));
    }
    this._lastRequestTime = Date.now();

    const jsonBody = JSON.stringify(data);
    const { sign, random } = this._signRequest(jsonBody);
    const authBase = Buffer.from(`${APP_KEY}:${IOT_KEY}`, 'ascii').toString('base64');

    const headers: Record<string, string> = {
      'content-type': 'application/json; charset=utf-8',
      secretVersion: '1',
      sign,
      random,
      'x-recipe-app': APP_ID,
      authorization: `Basic ${authBase}`,
    };
    if (this._uid) headers.uid = this._uid;
    if (this._accessToken) headers.accesstoken = this._accessToken;

    const url = new URL(this._apiUrl + endpoint);
    this.log(`[_apiRequest] POST ${endpoint} -> ${url.hostname}`);

    const started = Date.now();
    const responseBody = await new Promise<Record<string, any>>((resolve, reject) => {
      const req = https.request(
        {
          hostname: url.hostname,
          port: url.port || 443,
          path: url.pathname + url.search,
          method: 'POST',
          headers,
          timeout,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const body = Buffer.concat(chunks).toString();
            if (
              (res.statusCode as number) < 200 ||
              (res.statusCode as number) >= 300
            ) {
              reject(
                new Error(`HTTP ${res.statusCode}: ${body.slice(0, 200)}`),
              );
              return;
            }
            try {
              resolve(JSON.parse(body) as Record<string, any>);
            } catch (e: unknown) {
              reject(
                new Error(
                  `Invalid JSON response: ${
                    e instanceof Error ? e.message : String(e)
                  }`,
                ),
              );
            }
          });
        },
      );

      req.on('timeout', () => {
        req.destroy();
        reject(new Error(`Request timed out after ${timeout}ms`));
      });
      req.on('error', reject);
      req.write(jsonBody);
      req.end();
    });

    this.log(
      `[_apiRequest] ${endpoint} ${Date.now() - started}ms code=${responseBody.code}`,
    );

    if (responseBody.code !== undefined && parseInt(responseBody.code, 10) !== 0) {
      const code = parseInt(responseBody.code, 10);
      if (code === 1306) {
        // Async reply timeout — command likely delivered.
        return null;
      }
      if (code === 3176) {
        throw new Error('3176: Device sleeping / async reply does not exist');
      }
      if (code === 40002) {
        throw new Error('40002: Token expired — re-login needed');
      }
      if (code === 65027) {
        throw new Error('65027: Rate limited - too many login attempts');
      }
      throw new Error(
        `API error ${responseBody.code}: ${responseBody.msg || 'unknown'}`,
      );
    }

    return responseBody.data || null;
  }
}

export = MideaCloud;
