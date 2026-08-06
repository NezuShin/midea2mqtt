import MideaCloud from '../lib/midea-cloud';
import MideaLan from '../lib/midea-lan';
import type { LanSession } from '../lib/midea-lan';
import type { AppConfig } from '../util/config';
import type { AppLogger } from '../util/logger';

export const VACUUM_TYPE = 0xb8;

export type CommunicationType = 'local' | 'cloud';
export type DeviceSettings = Record<string, unknown>;

export interface DeviceInfo {
  id: string;
  name: string;
  model: string;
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
        devices.push({
          id,
          name: v.name,
          model: v.model || '',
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
          return localResult;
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
    }
    return payload;
  }

  private async runLocalOrCloud(
    applianceId: string,
    localFn: (session: LanSession) => Promise<void>,
    cloudFn: () => Promise<void>,
  ): Promise<CommunicationType> {
    const id = String(applianceId);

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
          this.log.warn(
            `LAN command failed for ${id}: ${message}${this.connectCloud ? '; falling back to cloud' : ''}`,
          );
          return false;
        }
      });

      if (usedLocal) return 'local';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn(
        `LAN command aborted for ${id}: ${message}${this.connectCloud ? '; falling back to cloud' : ''}`,
      );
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
    const workMode =
      typeof settings.work_mode === 'string'
        ? settings.work_mode
        : typeof current.work_mode === 'string' && current.work_mode !== 'none'
          ? current.work_mode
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
    return this.runLocalOrCloud(
      applianceId,
      async (session) => {
        await MideaLan.manualDust(session, { log: this.lanLog });
      },
      async () => {
        const cloud = this.requireCloud();
        if (!cloud.hasDataKeys()) {
          await cloud.login();
        }
        if (!cloud.hasDataKeys()) {
          throw new Error('Dust requires transparent-send keys from a full cloud login');
        }
        await this.withCloudRetry(() => cloud.sendManualDust(applianceId));
      },
    );
  }

  async close(): Promise<void> {
    for (const id of [...this.activeLan.keys()]) {
      this.destroyActiveLan(id);
    }
  }
}
