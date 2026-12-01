import MideaCloud from '../lib/midea-cloud';
import MideaLan from '../lib/midea-lan';
import type {
  DndSettings,
  LanSession,
  LiveSettingsOptions,
  MultiMapState,
  RoomCleanSpec,
  WifiInfo,
} from '../lib/midea-lan';
import {
  createEmptyMapSnapshot,
  loadCachedMap,
  parseMideaMapPayload,
  saveCachedMap,
  type CleanZone,
  type ForbiddenZone,
  type MapPoint,
  type RobotBorders,
  type RobotMapSnapshot,
  type RobotPosition,
  type VirtualWall,
} from '../lib/midea-map';
import type { AppConfig } from '../util/config';
import type { AppLogger } from '../util/logger';

export const VACUUM_TYPE = 0xb8;

export type CommunicationType = 'local' | 'cloud';
export type DeviceSettings = Record<string, unknown>;

export interface DeviceInfo {
  id: string;
  name: string;
  model: string;
  sn8?: string;
  online: boolean;
  midea2mqtt: {
    communication_type: CommunicationType;
  };
}

export interface DeviceStatusPayload extends Record<string, unknown> {
  applianceId: string;
  midea2mqtt: {
    communication_type: CommunicationType;
  };
}

export interface RobotPositionResult {
  applianceId: string;
  robot: RobotPosition | null;
  dock: MapPoint | null;
  track: MapPoint[];
  source: 'local-dock' | 'cloud-track' | 'cached';
  updatedAt: string;
  error?: string;
}

export interface RobotFullSettings {
  applianceId: string;
  communication_type: CommunicationType;
  fan_level?: string;
  water_level?: string;
  work_mode?: string;
  walk_speed?: number;
  voice_level?: number;
  voice_pack_id?: number | null;
  dnd?: DndSettings | null;
  save_map?: boolean | null;
  complete_clean?: boolean | null;
  vib_mop?: boolean | null;
  electro_water?: boolean | null;
  child_lock?: boolean | null;
  child_lock_follow_dnd?: boolean | null;
  lift_drag?: boolean | null;
  lds_precision?: boolean | null;
  multi_house_enabled?: boolean | null;
  multi_map?: MultiMapState | null;
  dust_station_enabled?: boolean | null;
  dust_clean_times_setting?: number | null;
  dust_clean_times_count?: number | null;
  dust_collect_duration?: number | null;
  silent_ota?: boolean | null;
  wifi?: WifiInfo | null;
  mop_status?: string | null;
  updatedAt: string;
}

export interface RobotSettingsPatch {
  fan_level?: string | number;
  water_level?: string | number;
  walk_speed?: number;
  voice_level?: number;
  dnd?: {
    enabled: boolean;
    start_hour: number;
    start_minute: number;
    end_hour: number;
    end_minute: number;
  };
  save_map?: boolean;
  complete_clean?: boolean;
  vib_mop?: boolean;
  electro_water?: boolean;
  child_lock?: boolean;
  child_lock_follow_dnd?: boolean;
  lift_drag?: boolean;
  lds_precision?: boolean;
  multi_house_enabled?: boolean;
  dust_clean_times_setting?: number;
  dust_collect_duration?: number;
  silent_ota?: boolean;
}

const DOCKED_STATUSES = new Set([
  'charging_on_dock',
  'charge_finish',
  'sleep_in_station',
  'dusting',
  're_dusting',
]);

function stripStatusNoise(status: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!status) return {};
  const { raw, echo, ...rest } = status;
  void raw;
  void echo;
  return rest;
}

export class MideaManager {
  private readonly config: AppConfig;
  private readonly log: AppLogger;
  private cloud: MideaCloud | null;
  /** In-flight LAN socket only — never kept idle between ops. */
  private readonly activeLan = new Map<string, LanSession>();
  private readonly communicationType = new Map<string, CommunicationType>();
  /** Last successful status — used when a poll fails so MQTT is not wiped to {}. */
  private readonly lastStatus = new Map<string, DeviceStatusPayload>();
  /** Cached map snapshots per device (persisted under data/maps/<id>.json). */
  private readonly mapCache = new Map<string, RobotMapSnapshot>();
  /** Cached full settings per device (preserves write-only toggles between reads). */
  private readonly settingsCache = new Map<string, RobotFullSettings>();
  /** Auto-detected 8-char model code (sn8) from cloud listAppliances(). */
  private readonly deviceSn8 = new Map<string, string>();
  /** Serialize all TCP ops per device — concurrent LAN I/O corrupts the V3 session. */
  private readonly lanQueues = new Map<string, Promise<void>>();
  private devices: DeviceInfo[] = [];

  constructor(config: AppConfig, log: AppLogger) {
    this.config = config;
    this.log = log;
    this.cloud = config.account.connectCloud
      ? new MideaCloud(config.account.email, config.account.password, {
          countryCode: config.account.country,
          log: (...args: unknown[]) => this.log.debug(`[cloud] ${args.map(String).join(' ')}`),
        })
      : null;
  }

  get connectCloud(): boolean {
    return this.config.account.connectCloud;
  }

  getDevices(): DeviceInfo[] {
    return this.devices.map((d) => ({
      ...d,
      midea2mqtt: {
        communication_type: this.communicationType.get(d.id) || d.midea2mqtt.communication_type,
      },
    }));
  }

  getCommunicationType(applianceId: string): CommunicationType {
    return (
      this.communicationType.get(String(applianceId)) ||
      (this.connectCloud ? 'cloud' : 'local')
    );
  }

  getCachedStatus(applianceId: string): DeviceStatusPayload | null {
    return this.lastStatus.get(String(applianceId)) || null;
  }

  private requireCloud(): MideaCloud {
    if (!this.cloud) {
      throw new Error('Cloud is disabled (account.connectCloud=false)');
    }
    return this.cloud;
  }

  private async withLanTimeout<T>(fn: () => Promise<T>, ms = 15000): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        fn(),
        new Promise<T>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`LAN operation timeout (${ms}ms)`)), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async withLanQueue<T>(applianceId: string, fn: () => Promise<T>): Promise<T> {
    const id = String(applianceId);
    const prev = this.lanQueues.get(id) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.lanQueues.set(
      id,
      prev.then(() => gate).catch(() => gate),
    );
    await prev.catch(() => undefined);
    try {
      return await this.withLanTimeout(fn);
    } catch (err) {
      // Destroy socket so a timed-out recv cannot interleave with the next op.
      this.destroyActiveLan(id);
      throw err;
    } finally {
      release();
    }
  }

  async login(): Promise<void> {
    if (!this.connectCloud) {
      this.log.info('Cloud disabled (account.connectCloud=false); using LAN cache only');
      return;
    }
    this.log.info('Logging into Midea cloud...');
    await this.requireCloud().login();
    if (!this.requireCloud().hasDataKeys()) {
      this.log.warn('Cloud login missing transparent-send keys; dust over cloud may fail');
    }
    this.log.info('Cloud login OK');
  }

  private async withCloudRetry<T>(fn: () => Promise<T>): Promise<T> {
    const cloud = this.requireCloud();
    try {
      return await fn();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('40002')) throw err;
      this.log.warn('Cloud session expired (40002), re-logging in...');
      await cloud.login();
      return fn();
    }
  }

  private lanLog = (...args: unknown[]): void => {
    this.log.debug(`[lan] ${args.map(String).join(' ')}`);
  };

  private setComm(applianceId: string, type: CommunicationType): void {
    this.communicationType.set(String(applianceId), type);
  }

  private withMeta(
    applianceId: string,
    status: Record<string, unknown>,
    communication_type: CommunicationType,
  ): DeviceStatusPayload {
    return {
      applianceId: String(applianceId),
      ...status,
      midea2mqtt: {
        communication_type,
      },
    };
  }

  private hasLanCache(applianceId: string): boolean {
    const saved = MideaLan.getLanDevice(this.config._paths.lanState, String(applianceId));
    return Boolean(saved?.token && saved.key && saved.ip);
  }

  private destroyActiveLan(applianceId: string): void {
    const id = String(applianceId);
    const session = this.activeLan.get(id);
    if (session) {
      MideaLan.closeSession(session);
      this.activeLan.delete(id);
    }
  }

  /** Open a fresh TCP/V3 session. Caller must close it (see withFreshLan). */
  private async openLan(applianceId: string): Promise<LanSession | null> {
    const id = String(applianceId);
    const lanStatePath = this.config._paths.lanState;
    const saved = MideaLan.getLanDevice(lanStatePath, id);

    try {
      let session: LanSession;
      if (saved?.token && saved.key && saved.ip) {
        this.log.info(`Opening LAN session from cache for ${id} @ ${saved.ip}`);
        try {
          session = await MideaLan.openSessionFromState(saved, this.lanLog);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!this.connectCloud) {
            this.log.warn(`Cached LAN auth failed for ${id}: ${message}`);
            throw err;
          }
          this.log.warn(`Cached LAN auth failed for ${id}: ${message}; rediscovering`);
          session = await this.withCloudRetry(() =>
            MideaLan.openSession(this.requireCloud(), {
              applianceId: id,
              timeoutMs: 6000,
              lanStatePath,
              log: this.lanLog,
            }),
          );
        }
      } else if (!this.connectCloud) {
        this.log.warn(`No LAN cache for ${id} and cloud is disabled`);
        return null;
      } else {
        this.log.info(`Discovering LAN session for ${id}`);
        session = await this.withCloudRetry(() =>
          MideaLan.openSession(this.requireCloud(), {
            applianceId: id,
            timeoutMs: 6000,
            lanStatePath,
            log: this.lanLog,
          }),
        );
      }

      this.log.info(`LAN connected: ${id} @ ${session.ip}`);
      return session;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn(`LAN unavailable for ${id}: ${message}`);
      if (this.connectCloud) {
        this.setComm(id, 'cloud');
      }
      return null;
    }
  }

  /**
   * Open → run → always close. Sessions are never left idle between ops
   * (stale sockets cause command delays / timeouts).
   */
  private async withFreshLan<T>(
    applianceId: string,
    fn: (session: LanSession) => Promise<T>,
  ): Promise<T | null> {
    const id = String(applianceId);
    const session = await this.openLan(id);
    if (!session) return null;

    this.activeLan.set(id, session);
    try {
      return await fn(session);
    } finally {
      MideaLan.closeSession(session);
      if (this.activeLan.get(id) === session) {
        this.activeLan.delete(id);
      }
    }
  }

  async requestDevices(): Promise<DeviceInfo[]> {
    const devices: DeviceInfo[] = [];

    if (!this.connectCloud) {
      const cached = MideaLan.listLanDevices(this.config._paths.lanState);
      if (cached.length === 0) {
        this.log.warn(
          'No devices in data/.midea-lan.json. Enable connectCloud once to discover/cache tokens.',
        );
      }
      for (const d of cached) {
        const id = String(d.applianceId);
        const ready = Boolean(d.token && d.key && d.ip);
        this.setComm(id, 'local');
        devices.push({
          id,
          name: id,
          model: '',
          online: ready,
          midea2mqtt: { communication_type: 'local' },
        });
      }
    } else {
      const vacuums = await this.withCloudRetry(() =>
        this.requireCloud().listAppliances(VACUUM_TYPE),
      );
      for (const v of vacuums) {
        const id = String(v.id);
        const communication_type: CommunicationType = this.hasLanCache(id) ? 'local' : 'cloud';
        this.setComm(id, communication_type);
        if (v.sn8) {
          this.deviceSn8.set(id, v.sn8);
        }
        devices.push({
          id,
          name: v.name,
          model: v.model || '',
          ...(v.sn8 ? { sn8: v.sn8 } : {}),
          online: Boolean(v.online),
          midea2mqtt: { communication_type },
        });
      }
    }

    this.devices = devices;
    this.log.info(`Devices refreshed: ${devices.length}`);
    return this.getDevices();
  }

  private async queryStatusLocal(session: LanSession): Promise<Record<string, unknown> | null> {
    const status = await MideaLan.queryWorkStatus(session, {
      log: this.lanLog,
      style: 'encrypted',
    });
    if (!status || !status.work_status || status.echo) {
      return null;
    }
    return stripStatusNoise(status as Record<string, unknown>);
  }

  async queryStatus(applianceId: string): Promise<DeviceStatusPayload> {
    const id = String(applianceId);

    // Fresh TCP each try: after handshake the robot sometimes closes on the
    // first non-status frame; a second session usually returns real status.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const localResult = await this.withLanQueue(id, async () => {
          try {
            return await this.withFreshLan(id, async (session) => {
              const local = await this.queryStatusLocal(session);
              if (local) {
                this.setComm(id, 'local');
                return this.withMeta(id, local, 'local');
              }
              this.log.warn(`LAN status for ${id} returned no work_status`);
              return null;
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.log.warn(
              `LAN status failed for ${id}: ${message}${
                attempt === 0 ? '; retrying' : this.connectCloud ? '; falling back to cloud' : ''
              }`,
            );
            return null;
          }
        });

        if (localResult) {
          this.lastStatus.set(id, localResult);
          return this.attachRobotPosition(id, localResult);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.log.warn(
          `LAN status aborted for ${id}: ${message}${
            attempt === 0 ? '; retrying' : this.connectCloud ? '; falling back to cloud' : ''
          }`,
        );
      }
    }

    if (!this.connectCloud) {
      const last = this.lastStatus.get(id);
      if (last) {
        this.log.warn(`LAN status unavailable for ${id}; keeping last known status`);
        return last;
      }
      this.setComm(id, 'local');
      return this.withMeta(id, {}, 'local');
    }

    const cloudStatus = await this.withCloudRetry(() => this.requireCloud().queryStatus(id));
    this.setComm(id, 'cloud');
    const payload = this.withMeta(id, stripStatusNoise(cloudStatus || {}), 'cloud');
    if (payload.work_status) {
      this.lastStatus.set(id, payload);
      return this.attachRobotPosition(id, payload);
    }
    return payload;
  }

  private async attachRobotPosition(
    applianceId: string,
    payload: DeviceStatusPayload,
  ): Promise<DeviceStatusPayload> {
    const id = String(applianceId);
    const workStatus = typeof payload.work_status === 'string' ? payload.work_status : undefined;
    if (!workStatus) return payload;

    const isDocked = DOCKED_STATUSES.has(workStatus);
    if (isDocked) {
      // Docked: always take position locally via 0x03 0x35 0x08 (zero cloud calls)
      const snap = this.ensureMapSnapshot(id);
      if (!snap.dock) {
        try {
          const dockRes = await this.queryDockPosition(id);
          if (dockRes.dock && (dockRes.dock.x !== 0 || dockRes.dock.y !== 0)) {
            snap.dock = dockRes.dock;
            snap.robot = { x: dockRes.dock.x, y: dockRes.dock.y, estimated: false };
            this.persistMapSnapshot(snap);
          }
        } catch {
          // ignore — dock query is best-effort
        }
      }
      if (snap.dock) {
        const enriched: DeviceStatusPayload = {
          ...payload,
          robot_position: { x: snap.dock.x, y: snap.dock.y, source: 'local-dock' },
        };
        this.lastStatus.set(id, enriched);
        return enriched;
      }
      return payload;
    }

    // Moving / non-docked: pull lightweight track position ONLY if cloud is enabled
    if (this.connectCloud) {
      try {
        const pos = await this.refreshRobotPosition(id);
        if (pos.robot) {
          const enriched: DeviceStatusPayload = {
            ...payload,
            robot_position: { x: pos.robot.x, y: pos.robot.y, source: pos.source },
          };
          this.lastStatus.set(id, enriched);
          return enriched;
        }
      } catch (err) {
        this.log.debug(
          `Cloud position refresh skipped for ${id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return payload;
  }

  private async runLocalOrCloud(
    applianceId: string,
    localFn: (session: LanSession) => Promise<void>,
    cloudFn: () => Promise<void>,
    options: { retries?: number } = {},
  ): Promise<CommunicationType> {
    const id = String(applianceId);
    const maxAttempts = Math.max(1, options.retries ?? 2);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const usedLocal = await this.withLanQueue(id, async () => {
          try {
            const ok = await this.withFreshLan(id, async (session) => {
              await localFn(session);
              return true;
            });
            if (ok) {
              this.setComm(id, 'local');
              return true;
            }
            return false;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const suffix =
              attempt + 1 < maxAttempts
                ? '; retrying'
                : this.connectCloud
                  ? '; falling back to cloud'
                  : '';
            this.log.warn(`LAN command failed for ${id}: ${message}${suffix}`);
            return false;
          }
        });

        if (usedLocal) return 'local';
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const suffix =
          attempt + 1 < maxAttempts
            ? '; retrying'
            : this.connectCloud
              ? '; falling back to cloud'
              : '';
        this.log.warn(`LAN command aborted for ${id}: ${message}${suffix}`);
      }
    }

    if (!this.connectCloud) {
      throw new Error(`LAN command failed for ${id} and cloud is disabled`);
    }

    await this.withCloudRetry(cloudFn);
    this.setComm(id, 'cloud');
    return 'cloud';
  }

  private async cloudControl(applianceId: string, control: Record<string, unknown>): Promise<void> {
    const cloud = this.requireCloud();
    await this.withCloudRetry(async () => {
      const status = await cloud.queryStatus(applianceId);
      await cloud.sendControl(applianceId, control, status);
    });
  }

  async start(applianceId: string, settings: DeviceSettings = {}): Promise<CommunicationType> {
    const current = await this.queryStatus(applianceId);
    const fan =
      typeof settings.fan_level === 'string'
        ? settings.fan_level
        : typeof current.fan_level === 'string'
          ? current.fan_level
          : 'normal';
    const water =
      typeof settings.water_level === 'string'
        ? settings.water_level
        : typeof current.water_level === 'string'
          ? current.water_level
          : 'off';
    // Default to 'auto' (0x08) whenever work_mode is omitted — copying current.work_mode
    // fails when the robot's last mode was 'spot' (ignored on dock), 'zone_index' (needs
    // room IDs), 'zone_rect', or 'none'.
    const workMode =
      typeof settings.work_mode === 'string' && settings.work_mode.trim()
        ? settings.work_mode.trim()
        : 'auto';
    // Cloud Lua: function_mode selects dustBox vs waterTanker. Without waterTanker,
    // water_level alone often will not engage mopping.
    const functionMode =
      typeof settings.function_mode === 'string'
        ? settings.function_mode
        : water !== 'off'
          ? 'waterTanker'
          : 'dustBox';
    return this.runLocalOrCloud(
      applianceId,
      async (session) => {
        await MideaLan.startCleaning(session, {
          fan,
          water,
          workMode,
          log: this.lanLog,
        });
      },
      async () => {
        await this.cloudControl(applianceId, {
          work_status: 'work',
          fan_level: fan,
          water_level: water,
          work_mode: workMode,
          function_mode: functionMode,
        });
      },
    );
  }

  async stop(applianceId: string): Promise<CommunicationType> {
    return this.runLocalOrCloud(
      applianceId,
      async (session) => {
        await MideaLan.stopCleaning(session, { log: this.lanLog });
      },
      async () => {
        await this.cloudControl(applianceId, { work_status: 'stop' });
      },
    );
  }

  async dock(applianceId: string): Promise<CommunicationType> {
    return this.runLocalOrCloud(
      applianceId,
      async (session) => {
        await MideaLan.returnToDock(session, { log: this.lanLog });
      },
      async () => {
        await this.cloudControl(applianceId, { work_status: 'charge' });
      },
    );
  }

  async dust(applianceId: string): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildManualDustAa());
  }

  private async ensureCloudDataKeys(): Promise<MideaCloud> {
    const cloud = this.requireCloud();
    if (!cloud.hasDataKeys()) {
      await cloud.login();
    }
    if (!cloud.hasDataKeys()) {
      throw new Error(
        'Cloud binary command requires transparent-send data keys from a full cloud login',
      );
    }
    return cloud;
  }

  /**
   * Send any MSmart AA binary command using LAN-first with automatic Cloud transparent fallback.
   */
  private async runAaCommand(
    applianceId: string,
    aaFrame: Buffer,
    options: { waitResp?: boolean } = {},
  ): Promise<CommunicationType> {
    const id = String(applianceId);
    return this.runLocalOrCloud(
      id,
      async (session) => {
        await MideaLan.sendControl(session, aaFrame, {
          log: this.lanLog,
          waitResp: options.waitResp,
        });
      },
      async () => {
        const cloud = await this.ensureCloudDataKeys();
        await this.withCloudRetry(() =>
          cloud.sendAaCommand(id, aaFrame, { waitResp: options.waitResp }),
        );
      },
      { retries: options.waitResp === false ? 1 : 2 },
    );
  }

  /**
   * Query any MSmart AA binary query using LAN-first with automatic Cloud transparent fallback.
   */
  private async queryAaCommand<T>(
    applianceId: string,
    aaFrame: Buffer,
    decoder: (aa: Buffer) => T | null,
  ): Promise<{ value: T | null; communication_type: CommunicationType }> {
    const id = String(applianceId);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const localRes = await this.withLanQueue(id, async () => {
          try {
            return await this.withFreshLan(id, async (session) => {
              const r = await MideaLan.queryAa(session, aaFrame, decoder, {
                log: this.lanLog,
                style: 'encrypted',
              });
              this.setComm(id, 'local');
              return { value: r.value, communication_type: 'local' as const };
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const suffix =
              attempt === 0 ? '; retrying' : this.connectCloud ? '; falling back to cloud' : '';
            this.log.warn(`LAN query failed for ${id}: ${msg}${suffix}`);
            return null;
          }
        });
        if (localRes) return localRes;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const suffix =
          attempt === 0 ? '; retrying' : this.connectCloud ? '; falling back to cloud' : '';
        this.log.warn(`LAN query aborted for ${id}: ${msg}${suffix}`);
      }
    }

    if (!this.connectCloud) {
      return { value: null, communication_type: 'local' };
    }

    const cloud = await this.ensureCloudDataKeys();
    const { aa } = await this.withCloudRetry(() => cloud.sendAaCommand(id, aaFrame));
    this.setComm(id, 'cloud');
    return {
      value: aa ? decoder(aa) : null,
      communication_type: 'cloud',
    };
  }

  private async safeQueryAa<T>(
    applianceId: string,
    aaFrame: Buffer,
    decoder: (aa: Buffer) => T | null,
  ): Promise<{ value: T | null; communication_type: CommunicationType }> {
    try {
      return await this.queryAaCommand(applianceId, aaFrame, decoder);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.debug(`safeQueryAa failed for ${applianceId}: ${msg}`);
      return { value: null, communication_type: this.getCommunicationType(applianceId) };
    }
  }

  // ---- High-value LAN + Cloud commands ----

  async pause(applianceId: string): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildPauseAa());
  }

  async resume(applianceId: string): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildResumeAa());
  }

  async find(applianceId: string): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildFindRobotAa(), { waitResp: false });
  }

  async reboot(applianceId: string): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildRebootAa(), { waitResp: false });
  }

  async requestMapPush(applianceId: string): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildRequestMapAa(), { waitResp: false });
  }

  async requestRoomsPush(applianceId: string): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildRequestRoomsAa(), { waitResp: false });
  }

  async goToPoint(applianceId: string, x: number, y: number): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildGoToPointAa(x, y));
  }

  async zoneClean(
    applianceId: string,
    zones: CleanZone[],
    cleanTimes = 1,
  ): Promise<CommunicationType> {
    if (!Array.isArray(zones) || zones.length === 0) {
      throw new Error('zoneClean requires at least one zone');
    }
    return this.runAaCommand(applianceId, MideaLan.buildZoneCleanAa(zones, cleanTimes));
  }

  async roomClean(applianceId: string, rooms: RoomCleanSpec[]): Promise<CommunicationType> {
    if (!Array.isArray(rooms) || rooms.length === 0) {
      throw new Error('roomClean requires at least one room');
    }
    // 1. Configure per-room fan/water/count preferences (0x02 0x22 0x40)
    await this.runAaCommand(applianceId, MideaLan.buildRoomCleanAa(rooms));
    // 2. Start room cleaning via 0x02 0x22 0x02 mode=0x0A (zone_index)
    return this.runAaCommand(applianceId, MideaLan.buildRoomCleanStartAa(rooms));
  }

  async setLiveSettings(
    applianceId: string,
    options: LiveSettingsOptions,
  ): Promise<CommunicationType> {
    return this.runAaCommand(applianceId, MideaLan.buildLiveSettingsAa(options));
  }

  // ---- All Robot Settings (LAN + Cloud) ----

  async getSettings(applianceId: string): Promise<RobotFullSettings> {
    const id = String(applianceId);
    const prev = this.settingsCache.get(id);

    // Query binary 0x03 0x32 0x01 first so both LAN and Cloud get full extended fields
    const binStatusRes = await this.safeQueryAa(
      id,
      MideaLan.buildStatusQueryAa(),
      (aa) => {
        const st = MideaLan.decodeWorkStatusAa(aa);
        return st && st.work_status && !st.echo ? st : null;
      },
    );
    let comm: CommunicationType = binStatusRes.communication_type;
    const statusObj: Record<string, unknown> = binStatusRes.value
      ? stripStatusNoise(binStatusRes.value as Record<string, unknown>)
      : stripStatusNoise(this.lastStatus.get(id));

    if (binStatusRes.value?.work_status) {
      this.lastStatus.set(id, this.withMeta(id, statusObj, comm));
    }

    const dndRes = await this.safeQueryAa(id, MideaLan.buildQueryDndAa(), MideaLan.decodeDndAa);
    comm = dndRes.communication_type;

    const saveMapRes = await this.safeQueryAa(
      id,
      MideaLan.buildQuerySaveMapAa(),
      MideaLan.decodeSaveMapAa,
    );
    const multiMapRes = await this.safeQueryAa(
      id,
      MideaLan.buildQueryMultiMapAa(),
      MideaLan.decodeMultiMapAa,
    );
    const silentOtaRes = await this.safeQueryAa(
      id,
      MideaLan.buildQuerySilentOtaAa(),
      MideaLan.decodeSilentOtaAa,
    );
    const wifiRes = await this.safeQueryAa(
      id,
      MideaLan.buildQueryWifiInfoAa(),
      MideaLan.decodeWifiInfoAa,
    );
    const voicePackRes = await this.safeQueryAa(
      id,
      MideaLan.buildQueryVoicePackAa(),
      MideaLan.decodeVoicePackAa,
    );

    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
    const bool = (v: unknown): boolean | null | undefined =>
      typeof v === 'boolean' ? v : undefined;

    const settings: RobotFullSettings = {
      applianceId: id,
      communication_type: comm,
      fan_level: str(statusObj.fan_level) ?? prev?.fan_level ?? 'normal',
      water_level: str(statusObj.water_level) ?? prev?.water_level ?? 'off',
      work_mode: str(statusObj.work_mode) ?? prev?.work_mode ?? 'auto',
      walk_speed: num(statusObj.walk_speed) ?? prev?.walk_speed ?? 0,
      voice_level: num(statusObj.voice_level) ?? prev?.voice_level ?? 75,
      voice_pack_id: voicePackRes.value ?? prev?.voice_pack_id ?? null,
      dnd: dndRes.value ?? prev?.dnd ?? null,
      save_map: saveMapRes.value ?? prev?.save_map ?? null,
      complete_clean: prev?.complete_clean ?? null,
      vib_mop: bool(statusObj.vib_mop) ?? prev?.vib_mop ?? null,
      electro_water: bool(statusObj.electro_water) ?? prev?.electro_water ?? null,
      child_lock: bool(statusObj.child_lock) ?? prev?.child_lock ?? null,
      child_lock_follow_dnd:
        bool(statusObj.child_lock_follow_dnd) ?? prev?.child_lock_follow_dnd ?? null,
      lift_drag: prev?.lift_drag ?? null,
      lds_precision: prev?.lds_precision ?? null,
      multi_house_enabled:
        multiMapRes.value?.multi_house_enabled ?? prev?.multi_house_enabled ?? null,
      multi_map: multiMapRes.value ?? prev?.multi_map ?? null,
      dust_station_enabled:
        bool(statusObj.dust_station_enabled) ?? prev?.dust_station_enabled ?? null,
      dust_clean_times_setting:
        num(statusObj.dust_clean_times_setting) ?? prev?.dust_clean_times_setting ?? null,
      dust_clean_times_count:
        num(statusObj.dust_clean_times_count) ?? prev?.dust_clean_times_count ?? null,
      dust_collect_duration:
        num(statusObj.dust_collect_duration) ?? prev?.dust_collect_duration ?? null,
      silent_ota: silentOtaRes.value ?? prev?.silent_ota ?? null,
      wifi: wifiRes.value ?? prev?.wifi ?? null,
      mop_status: str(statusObj.mop_status) ?? prev?.mop_status ?? null,
      updatedAt: new Date().toISOString(),
    };

    this.settingsCache.set(id, settings);
    return { ...settings };
  }

  async updateSettings(
    applianceId: string,
    patch: RobotSettingsPatch,
  ): Promise<{
    applied: string[];
    communication_type: CommunicationType;
    settings: RobotFullSettings;
  }> {
    const id = String(applianceId);
    const cached = this.settingsCache.get(id);
    const current: RobotFullSettings = cached
      ? { ...cached }
      : {
          applianceId: id,
          communication_type: this.getCommunicationType(id),
          updatedAt: new Date().toISOString(),
        };
    const lastStatus = this.lastStatus.get(id);
    const applied: string[] = [];
    let comm: CommunicationType = this.getCommunicationType(id);

    if (
      patch.fan_level !== undefined ||
      patch.water_level !== undefined ||
      patch.walk_speed !== undefined
    ) {
      const fan =
        patch.fan_level ??
        current.fan_level ??
        (typeof lastStatus?.fan_level === 'string' ? lastStatus.fan_level : 'normal');
      const water =
        patch.water_level ??
        current.water_level ??
        (typeof lastStatus?.water_level === 'string' ? lastStatus.water_level : 'off');
      const walkSpeed =
        patch.walk_speed ??
        current.walk_speed ??
        (typeof lastStatus?.walk_speed === 'number' ? lastStatus.walk_speed : 0);
      comm = await this.setLiveSettings(id, { fan, water, walkSpeed });
      if (patch.fan_level !== undefined) {
        current.fan_level = String(patch.fan_level);
        applied.push('fan_level');
      }
      if (patch.water_level !== undefined) {
        current.water_level = String(patch.water_level);
        applied.push('water_level');
      }
      if (patch.walk_speed !== undefined) {
        current.walk_speed = Number(patch.walk_speed);
        applied.push('walk_speed');
      }
    }

    if (patch.voice_level !== undefined) {
      const vol = Number(patch.voice_level);
      comm = await this.runAaCommand(id, MideaLan.buildSetVolumeAa(vol));
      current.voice_level = vol;
      applied.push('voice_level');
    }

    if (patch.dnd !== undefined) {
      comm = await this.runAaCommand(id, MideaLan.buildSetDndAa(patch.dnd));
      current.dnd = { ...patch.dnd };
      applied.push('dnd');
    }

    if (patch.save_map !== undefined) {
      comm = await this.runAaCommand(id, MideaLan.buildSetSaveMapAa(Boolean(patch.save_map)));
      current.save_map = Boolean(patch.save_map);
      applied.push('save_map');
    }

    if (patch.complete_clean !== undefined) {
      comm = await this.runAaCommand(
        id,
        MideaLan.buildSetCompleteCleanAa(Boolean(patch.complete_clean)),
      );
      current.complete_clean = Boolean(patch.complete_clean);
      applied.push('complete_clean');
    }

    if (patch.vib_mop !== undefined) {
      comm = await this.runAaCommand(id, MideaLan.buildSetVibMopAa(Boolean(patch.vib_mop)));
      current.vib_mop = Boolean(patch.vib_mop);
      applied.push('vib_mop');
    }

    if (patch.electro_water !== undefined) {
      comm = await this.runAaCommand(
        id,
        MideaLan.buildSetElectroWaterAa(Boolean(patch.electro_water)),
      );
      current.electro_water = Boolean(patch.electro_water);
      applied.push('electro_water');
    }

    if (patch.child_lock !== undefined) {
      comm = await this.runAaCommand(id, MideaLan.buildSetChildLockAa(Boolean(patch.child_lock)));
      current.child_lock = Boolean(patch.child_lock);
      applied.push('child_lock');
    }

    if (patch.child_lock_follow_dnd !== undefined) {
      // Verified from clean_robotic handleIotMsg0x02_0x22_0x33: fire-and-forget (no IoT reply)
      comm = await this.runAaCommand(
        id,
        MideaLan.buildSetChildLockFollowDndAa(Boolean(patch.child_lock_follow_dnd)),
        { waitResp: false },
      );
      current.child_lock_follow_dnd = Boolean(patch.child_lock_follow_dnd);
      applied.push('child_lock_follow_dnd');
    }

    if (patch.lift_drag !== undefined) {
      comm = await this.runAaCommand(id, MideaLan.buildSetLiftDragAa(Boolean(patch.lift_drag)));
      current.lift_drag = Boolean(patch.lift_drag);
      applied.push('lift_drag');
    }

    if (patch.lds_precision !== undefined) {
      comm = await this.runAaCommand(
        id,
        MideaLan.buildSetLdsPrecisionAa(Boolean(patch.lds_precision)),
      );
      current.lds_precision = Boolean(patch.lds_precision);
      applied.push('lds_precision');
    }

    if (patch.multi_house_enabled !== undefined) {
      const enabled = Boolean(patch.multi_house_enabled);
      const reply = await this.queryAaCommand(
        id,
        MideaLan.buildSetMultiHouseAa(enabled),
        MideaLan.decodeSetMultiHouseReplyAa,
      );
      comm = reply.communication_type;
      if (reply.value === 1) {
        throw new Error(
          'Cannot change Multi-Floor Maps while robot is active (cleaning, paused, or returning to dock) — stop or dock it first',
        );
      }
      if (reply.value === 2) {
        throw new Error(
          'Cannot disable Multi-Floor Maps while more than one floor map is saved on the robot',
        );
      }
      if (reply.value !== null && reply.value !== 0) {
        throw new Error(`Robot rejected Multi-Floor Maps change (code ${reply.value})`);
      }
      current.multi_house_enabled = enabled;
      if (current.multi_map) {
        current.multi_map = { ...current.multi_map, multi_house_enabled: enabled };
      }
      applied.push('multi_house_enabled');
    }

    if (patch.dust_clean_times_setting !== undefined) {
      const times = Number(patch.dust_clean_times_setting);
      comm = await this.runAaCommand(id, MideaLan.buildSetDustTimesAa(times));
      current.dust_clean_times_setting = times;
      applied.push('dust_clean_times_setting');
    }

    if (patch.dust_collect_duration !== undefined) {
      const dur = Number(patch.dust_collect_duration);
      comm = await this.runAaCommand(id, MideaLan.buildSetDustDurationAa(dur));
      current.dust_collect_duration = dur;
      applied.push('dust_collect_duration');
    }

    if (patch.silent_ota !== undefined) {
      comm = await this.runAaCommand(id, MideaLan.buildSetSilentOtaAa(Boolean(patch.silent_ota)));
      current.silent_ota = Boolean(patch.silent_ota);
      applied.push('silent_ota');
    }

    current.communication_type = comm;
    current.updatedAt = new Date().toISOString();
    this.settingsCache.set(id, current);
    return { applied, communication_type: comm, settings: current };
  }

  // ---- Map, Dock, Robot Position & Borders (LAN + Cloud + Local File Import) ----

  private ensureMapSnapshot(applianceId: string): RobotMapSnapshot {
    const id = String(applianceId);
    let snap = this.mapCache.get(id);
    if (!snap) {
      snap = loadCachedMap(this.config._paths.maps, id) || createEmptyMapSnapshot(id);
      this.mapCache.set(id, snap);
    }
    return snap;
  }

  private persistMapSnapshot(snap: RobotMapSnapshot): RobotMapSnapshot {
    this.mapCache.set(snap.applianceId, snap);
    try {
      saveCachedMap(this.config._paths.maps, snap);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.warn(`Failed saving cached map for ${snap.applianceId}: ${msg}`);
    }
    return snap;
  }

  private enrichRobotPosition(snap: RobotMapSnapshot): RobotMapSnapshot {
    const status = this.lastStatus.get(snap.applianceId);
    const workStatus = typeof status?.work_status === 'string' ? status.work_status : undefined;
    const isDocked = Boolean(workStatus && DOCKED_STATUSES.has(workStatus));

    if (isDocked && snap.dock) {
      return {
        ...snap,
        robot: { x: snap.dock.x, y: snap.dock.y, estimated: true },
      };
    }
    if (!snap.robot && snap.track.length > 0) {
      const last = snap.track[snap.track.length - 1]!;
      return {
        ...snap,
        robot: { x: last.x, y: last.y, estimated: false },
      };
    }
    if (!snap.robot && snap.dock) {
      return {
        ...snap,
        robot: { x: snap.dock.x, y: snap.dock.y, estimated: true },
      };
    }
    return snap;
  }

  getMap(applianceId: string): RobotMapSnapshot {
    const snap = this.ensureMapSnapshot(applianceId);
    return this.enrichRobotPosition(snap);
  }

  async getBorders(
    applianceId: string,
  ): Promise<RobotBorders & { communication_type: CommunicationType }> {
    const id = String(applianceId);
    const snap = this.ensureMapSnapshot(id);

    const vwRes = await this.safeQueryAa(
      id,
      MideaLan.buildQueryVirtualWallsAa(),
      MideaLan.decodeVirtualWallsAa,
    );
    const fzRes = await this.safeQueryAa(
      id,
      MideaLan.buildQueryForbiddenZonesAa(),
      MideaLan.decodeForbiddenZonesAa,
    );

    const hasRealCoords = (zs: ForbiddenZone[]): boolean =>
      zs.some((z) => z.x1 !== 0 || z.y1 !== 0 || z.x2 !== 0 || z.y2 !== 0);

    let forbiddenZones = snap.borders.forbidden_zones || [];
    if (fzRes.value !== null) {
      if (fzRes.value.length === 0) {
        forbiddenZones = [];
      } else if (hasRealCoords(fzRes.value)) {
        forbiddenZones = fzRes.value;
      } else if (forbiddenZones.length !== fzRes.value.length) {
        // S8+ stores 0x02 0x22 0x11 rectangles in l-t-r-b form while 0x03 0x35 0x14
        // only reflects the count with zeroed legacy 4-vertex entries. Keep cached
        // coordinates when counts match; otherwise expose the count stubs.
        forbiddenZones = fzRes.value;
      }
    }

    const virtualWalls =
      vwRes.value !== null ? vwRes.value : snap.borders.virtual_walls || [];

    const updated: RobotBorders = {
      virtual_walls: virtualWalls,
      forbidden_zones: forbiddenZones,
      mop_forbidden_zones: snap.borders.mop_forbidden_zones || [],
      updatedAt: new Date().toISOString(),
    };

    snap.borders = updated;
    this.persistMapSnapshot(snap);

    return {
      ...updated,
      communication_type: fzRes.communication_type || vwRes.communication_type,
    };
  }

  async setVirtualWalls(
    applianceId: string,
    walls: VirtualWall[],
  ): Promise<CommunicationType> {
    const id = String(applianceId);
    const normalized = walls.slice(0, 15).map((w, idx) => ({
      id: w.id || idx + 1,
      x1: Math.round(Number(w.x1)),
      y1: Math.round(Number(w.y1)),
      x2: Math.round(Number(w.x2)),
      y2: Math.round(Number(w.y2)),
      type: w.type,
    }));
    const comm = await this.runAaCommand(id, MideaLan.buildVirtualWallsAa(normalized));
    const snap = this.ensureMapSnapshot(id);
    snap.borders = {
      ...snap.borders,
      virtual_walls: normalized,
      updatedAt: new Date().toISOString(),
    };
    this.persistMapSnapshot(snap);
    return comm;
  }

  async setForbiddenZones(
    applianceId: string,
    zones: ForbiddenZone[],
  ): Promise<CommunicationType> {
    const id = String(applianceId);
    const normalized = zones.slice(0, 15).map((z, idx) => ({
      id: z.id || idx + 1,
      x1: Math.round(Number(z.x1)),
      y1: Math.round(Number(z.y1)),
      x2: Math.round(Number(z.x2)),
      y2: Math.round(Number(z.y2)),
    }));
    const comm = await this.runAaCommand(id, MideaLan.buildForbiddenZonesAa(normalized));
    const snap = this.ensureMapSnapshot(id);
    snap.borders = {
      ...snap.borders,
      forbidden_zones: normalized,
      updatedAt: new Date().toISOString(),
    };
    this.persistMapSnapshot(snap);
    return comm;
  }

  async setMopForbiddenZones(
    applianceId: string,
    zones: ForbiddenZone[],
  ): Promise<CommunicationType> {
    const id = String(applianceId);
    const normalized = zones.slice(0, 15).map((z, idx) => ({
      id: z.id || idx + 1,
      x1: Math.round(Number(z.x1)),
      y1: Math.round(Number(z.y1)),
      x2: Math.round(Number(z.x2)),
      y2: Math.round(Number(z.y2)),
    }));
    const comm = await this.runAaCommand(id, MideaLan.buildMopForbiddenZonesAa(normalized));
    const snap = this.ensureMapSnapshot(id);
    snap.borders = {
      ...snap.borders,
      mop_forbidden_zones: normalized,
      updatedAt: new Date().toISOString(),
    };
    this.persistMapSnapshot(snap);
    return comm;
  }

  async setBorders(
    applianceId: string,
    borders: Partial<RobotBorders>,
  ): Promise<{ borders: RobotBorders; communication_type: CommunicationType }> {
    const id = String(applianceId);
    let comm: CommunicationType = this.getCommunicationType(id);
    if (Array.isArray(borders.virtual_walls)) {
      comm = await this.setVirtualWalls(id, borders.virtual_walls);
    }
    if (Array.isArray(borders.forbidden_zones)) {
      comm = await this.setForbiddenZones(id, borders.forbidden_zones);
    }
    if (Array.isArray(borders.mop_forbidden_zones)) {
      comm = await this.setMopForbiddenZones(id, borders.mop_forbidden_zones);
    }
    const snap = this.ensureMapSnapshot(id);
    return { borders: snap.borders, communication_type: comm };
  }

  async queryDockPosition(
    applianceId: string,
  ): Promise<{ dock: MapPoint | null; communication_type: CommunicationType }> {
    const res = await this.safeQueryAa(
      applianceId,
      MideaLan.buildQueryDockPositionAa(),
      MideaLan.decodeDockPositionAa,
    );
    return { dock: res.value, communication_type: res.communication_type };
  }

  private getCloudMapOptions(applianceId: string) {
    const id = String(applianceId);
    const autoSn8 = this.deviceSn8.get(id);
    return {
      ...(this.config.cloudMap || {}),
      sn8: this.config.cloudMap?.sn8 || autoSn8,
      countryCode: this.config.account.country,
    };
  }

  /**
   * Refresh ONLY the robot's current position (never pulls the full map):
   * - When docked: uses local dock position (0x03 0x35 0x08), zero cloud traffic.
   * - When active/moving and `connectCloud: true`: pulls lightweight `/m7/track/whole/get`.
   * - When `connectCloud: false`: never contacts cloud; returns local dock / cached pose.
   */
  async refreshRobotPosition(applianceId: string): Promise<RobotPositionResult> {
    const id = String(applianceId);
    const snap: RobotMapSnapshot = { ...this.ensureMapSnapshot(id) };
    const status = this.lastStatus.get(id);
    const workStatus = typeof status?.work_status === 'string' ? status.work_status : undefined;
    const isDocked = Boolean(workStatus && DOCKED_STATUSES.has(workStatus));
    const now = new Date().toISOString();

    if (isDocked) {
      if (!snap.dock) {
        const dockRes = await this.queryDockPosition(id);
        if (dockRes.dock && (dockRes.dock.x !== 0 || dockRes.dock.y !== 0)) {
          snap.dock = dockRes.dock;
        }
      }
      if (snap.dock) {
        snap.robot = { x: snap.dock.x, y: snap.dock.y, estimated: false };
        this.persistMapSnapshot(snap);
      }
      return {
        applianceId: id,
        robot: snap.robot ?? null,
        dock: snap.dock ?? null,
        track: snap.track || [],
        source: 'local-dock',
        updatedAt: now,
      };
    }

    if (!this.connectCloud) {
      const enriched = this.enrichRobotPosition(snap);
      return {
        applianceId: id,
        robot: enriched.robot ?? null,
        dock: enriched.dock ?? null,
        track: enriched.track || [],
        source: 'cached',
        updatedAt: now,
      };
    }

    const trackRes = await this.requireCloud().fetchCloudTrack(id, this.getCloudMapOptions(id));
    if (trackRes.track.length > 0) {
      snap.track = trackRes.track;
    }
    if (trackRes.robot) {
      snap.robot = trackRes.robot;
      this.persistMapSnapshot(snap);
    }

    return {
      applianceId: id,
      robot: snap.robot ?? null,
      dock: snap.dock ?? null,
      track: snap.track || [],
      source: trackRes.robot ? 'cloud-track' : 'cached',
      updatedAt: now,
      ...(trackRes.error ? { error: trackRes.error } : {}),
    };
  }

  /**
   * Pull full map snapshot on explicit user query (MQTT `map/query` or Web UI button).
   * - Local-capable data (dock `03 35 08`, virtual walls `03 35 13`, forbidden zones `03 35 14`)
   *   is always queried locally first.
   * - Cloud occupancy map, room partitions, track, and mop-forbidden zones are fetched
   *   ONLY when `account.connectCloud === true`.
   */
  async refreshMap(
    applianceId: string,
    options: { requestPush?: boolean } = {},
  ): Promise<RobotMapSnapshot> {
    const id = String(applianceId);
    const snap: RobotMapSnapshot = { ...this.ensureMapSnapshot(id) };

    // 1. Always take local-capable data locally first (dock + borders via LAN)
    const dockRes = await this.queryDockPosition(id);
    const hasLocalDock = Boolean(dockRes.dock && (dockRes.dock.x !== 0 || dockRes.dock.y !== 0));
    if (hasLocalDock && dockRes.dock) {
      snap.dock = dockRes.dock;
    }

    const bordersRes = await this.getBorders(id);
    const hasLocalForbiddenCoords = bordersRes.forbidden_zones.some(
      (z) => z.x1 !== 0 || z.y1 !== 0 || z.x2 !== 0 || z.y2 !== 0,
    );
    snap.borders = {
      virtual_walls: bordersRes.virtual_walls,
      forbidden_zones: bordersRes.forbidden_zones,
      mop_forbidden_zones: bordersRes.mop_forbidden_zones,
      updatedAt: bordersRes.updatedAt,
    };

    // 2. Pull cloud map, rooms, track & cloud-only borders ONLY when cloud is enabled
    if (this.connectCloud) {
      try {
        if (options.requestPush === true) {
          try {
            await this.requestMapPush(id);
          } catch (err) {
            this.log.debug(
              `requestMapPush skipped for ${id}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        const cloudResult = await this.withCloudRetry(() =>
          this.requireCloud().fetchCloudMap(id, this.getCloudMapOptions(id)),
        );

        if (
          cloudResult.map &&
          cloudResult.map.gridBase64 &&
          cloudResult.map.width &&
          cloudResult.map.height
        ) {
          snap.width = cloudResult.map.width;
          snap.height = cloudResult.map.height;
          snap.resolutionMm = cloudResult.map.resolutionMm ?? snap.resolutionMm;
          snap.originX = cloudResult.map.originX ?? snap.originX;
          snap.originY = cloudResult.map.originY ?? snap.originY;
          snap.yFlipped = cloudResult.map.yFlipped ?? true;
          snap.gridBase64 = cloudResult.map.gridBase64;
          snap.mapId = cloudResult.map.mapId ?? snap.mapId;
          snap.source = 'cloud';
          snap.cloudError = undefined;
          snap.rawMeta = {
            ...(cloudResult.map.rawMeta || {}),
            serverUrl: cloudResult.serverUrl,
            mapEndpointUsed: cloudResult.mapEndpointUsed,
            trackEndpointUsed: cloudResult.trackEndpointUsed,
          };
          // Keep local dock when available; only fill from cloud if local dock was missing
          if (!hasLocalDock && cloudResult.map.dock) snap.dock = cloudResult.map.dock;
          if (cloudResult.map.robot) snap.robot = cloudResult.map.robot;
        } else if (cloudResult.errors.length > 0) {
          snap.cloudError = cloudResult.errors.join(' | ');
        }

        if (cloudResult.rooms && cloudResult.rooms.length > 0) {
          snap.rooms = cloudResult.rooms;
        } else if (cloudResult.map && cloudResult.map.gridBase64) {
          // Fresh unsegmented live map has no room partitions — don't overlay stale rooms from an older map
          snap.rooms = [];
        }

        if (cloudResult.track.length > 0) {
          snap.track = cloudResult.track;
          const last = cloudResult.track[cloudResult.track.length - 1]!;
          snap.robot = { x: last.x, y: last.y, estimated: false };
        }

        // Prefer local borders when present; fill from cloud only where local readback is unavailable
        if (cloudResult.borders) {
          if (
            snap.borders.virtual_walls.length === 0 &&
            cloudResult.borders.virtual_walls &&
            cloudResult.borders.virtual_walls.length > 0
          ) {
            snap.borders.virtual_walls = cloudResult.borders.virtual_walls;
          }
          if (
            !hasLocalForbiddenCoords &&
            cloudResult.borders.forbidden_zones &&
            cloudResult.borders.forbidden_zones.length > 0
          ) {
            snap.borders.forbidden_zones = cloudResult.borders.forbidden_zones;
          }
          if (
            cloudResult.borders.mop_forbidden_zones &&
            cloudResult.borders.mop_forbidden_zones.length > 0
          ) {
            snap.borders.mop_forbidden_zones = cloudResult.borders.mop_forbidden_zones;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log.warn(`Cloud map fetch failed for ${id}: ${msg}`);
        snap.cloudError = msg;
      }
    } else {
      snap.cloudError =
        snap.source === 'synthesized'
          ? 'Cloud is disabled (account.connectCloud=false). Enable connectCloud to fetch cloud map, or upload a local map file.'
          : 'Cloud is disabled (account.connectCloud=false). Synced local dock & borders only.';
    }

    snap.updatedAt = new Date().toISOString();
    const enriched = this.enrichRobotPosition(snap);
    return this.persistMapSnapshot(enriched);
  }

  importMapFile(applianceId: string, filename: string, buffer: Buffer): RobotMapSnapshot {
    const id = String(applianceId);
    const parsed = parseMideaMapPayload(buffer, id, 'local-file');
    if (!parsed || !parsed.gridBase64 || !parsed.width || !parsed.height) {
      throw new Error(
        `Could not parse map file "${filename}". Supported formats: Midea .map/.map.gz (zlib), P5/P6 .ppm (InitMap.ppm / AreaSide.ppm), or map snapshot .json`,
      );
    }

    const existing = this.ensureMapSnapshot(id);
    const merged: RobotMapSnapshot = {
      ...existing,
      ...parsed,
      applianceId: id,
      width: parsed.width,
      height: parsed.height,
      gridBase64: parsed.gridBase64,
      dock: parsed.dock ?? existing.dock ?? null,
      robot: parsed.robot ?? existing.robot ?? null,
      track: parsed.track && parsed.track.length ? parsed.track : existing.track,
      rooms: parsed.rooms && parsed.rooms.length ? parsed.rooms : existing.rooms,
      borders: existing.borders,
      source: 'local-file',
      cloudError: undefined,
      updatedAt: new Date().toISOString(),
      rawMeta: { ...(parsed.rawMeta || {}), importedFile: filename },
    };

    const enriched = this.enrichRobotPosition(merged);
    return this.persistMapSnapshot(enriched);
  }

  async close(): Promise<void> {
    for (const id of [...this.activeLan.keys()]) {
      this.destroyActiveLan(id);
    }
  }
}
