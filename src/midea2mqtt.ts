import type { AppConfig } from './util/config';
import { loadConfig } from './util/config';
import { createLogger, type AppLogger } from './util/logger';
import {
  MideaManager,
  type DeviceSettings,
  type RobotSettingsPatch,
} from './managers/midea-manager';
import { MqttManager } from './managers/mqtt-manager';
import type { CleanZone, RobotBorders } from './lib/midea-map';
import type { RoomCleanSpec } from './lib/midea-lan';
import { WebServer } from './web/web-server';

export class Midea2Mqtt {
  private static _instance: Midea2Mqtt | null = null;

  static get instance(): Midea2Mqtt {
    if (!Midea2Mqtt._instance) {
      Midea2Mqtt._instance = new Midea2Mqtt();
    }
    return Midea2Mqtt._instance;
  }

  private config: AppConfig | null = null;
  private log: AppLogger | null = null;
  private midea: MideaManager | null = null;
  private mqtt: MqttManager | null = null;
  private web: WebServer | null = null;
  private localPollTimer: NodeJS.Timeout | null = null;
  private cloudPollTimer: NodeJS.Timeout | null = null;
  private started = false;

  private constructor() {}

  async start(configPath?: string): Promise<void> {
    if (this.started) {
      throw new Error('Midea2Mqtt already started');
    }

    this.config = loadConfig(configPath);
    this.log = createLogger({
      logDir: this.config._paths.logs,
      storLogDays: this.config.storLogDays,
    });

    this.midea = new MideaManager(this.config, this.log);
    this.mqtt = new MqttManager(this.config, this.log);
    this.web = new WebServer(this.config.web, this.midea, this.log, {
      onDevicesRefreshed: async () => {
        if (this.mqtt && this.midea) {
          await this.mqtt.publish(this.mqtt.topic('bridge', 'devices'), this.midea.getDevices());
        }
      },
      onStatusUpdated: async (applianceId) => {
        await this.publishStatus(applianceId);
      },
    });

    await this.midea.login();
    await this.mqtt.connect((topic, payload) => this.onMqttMessage(topic, payload));

    this.started = true;
    await this.requestDevicesAndPublish();
    await this.web.start();
    this.startPolling();

    this.log.info('midea2mqtt started');
  }

  async stop(): Promise<void> {
    this.stopPolling();
    if (this.web) await this.web.close();
    if (this.mqtt) await this.mqtt.close();
    if (this.midea) await this.midea.close();
    this.started = false;
    this.log?.info('midea2mqtt stopped');
  }

  private requireReady(): {
    config: AppConfig;
    log: AppLogger;
    midea: MideaManager;
    mqtt: MqttManager;
  } {
    if (!this.config || !this.log || !this.midea || !this.mqtt) {
      throw new Error('Midea2Mqtt is not started');
    }
    return {
      config: this.config,
      log: this.log,
      midea: this.midea,
      mqtt: this.mqtt,
    };
  }

  private startPolling(): void {
    const { config, log } = this.requireReady();

    if (config.localQueryInterval > 0) {
      this.localPollTimer = setInterval(() => {
        void this.pollDevices('local').catch((err: unknown) => {
          log.error(`Local poll error: ${err instanceof Error ? err.message : String(err)}`);
        });
      }, config.localQueryInterval);
    }

    if (config.cloudQueryInterval > 0 && config.account.connectCloud) {
      this.cloudPollTimer = setInterval(() => {
        void this.pollDevices('cloud').catch((err: unknown) => {
          log.error(`Cloud poll error: ${err instanceof Error ? err.message : String(err)}`);
        });
      }, config.cloudQueryInterval);
    }
  }

  private stopPolling(): void {
    if (this.localPollTimer) {
      clearInterval(this.localPollTimer);
      this.localPollTimer = null;
    }
    if (this.cloudPollTimer) {
      clearInterval(this.cloudPollTimer);
      this.cloudPollTimer = null;
    }
  }

  private async pollDevices(kind: 'local' | 'cloud'): Promise<void> {
    const { midea } = this.requireReady();
    for (const device of midea.getDevices()) {
      const type = midea.getCommunicationType(device.id);
      if (type !== kind) continue;
      await this.publishStatus(device.id);
    }
  }

  private async requestDevicesAndPublish(): Promise<void> {
    const { midea, mqtt, log } = this.requireReady();
    const devices = await midea.requestDevices();
    await mqtt.publish(mqtt.topic('bridge', 'devices'), devices);
    log.info(`Published ${devices.length} device(s) to bridge/devices`);

    for (const device of devices) {
      try {
        await this.publishStatus(device.id);
      } catch (err) {
        log.warn(
          `Initial status for ${device.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private async publishStatus(applianceId: string): Promise<void> {
    const { midea, mqtt, log } = this.requireReady();
    const status = await midea.queryStatus(applianceId);
    // Never wipe a retained MQTT status with an empty local failure payload.
    if (!status.work_status) {
      log.warn(`Skipping empty status publish for ${applianceId}`);
      return;
    }
    await mqtt.publish(mqtt.topic('device', applianceId, 'status'), status);
  }

  private async onMqttMessage(topic: string, payload: string): Promise<void> {
    const { mqtt, midea, log } = this.requireReady();
    const prefix = mqtt.prefix + '/';
    if (!topic.startsWith(prefix)) return;

    const rest = topic.slice(prefix.length);
    const parts = rest.split('/');

    try {
      if (rest === 'bridge/command/request-devices') {
        await this.requestDevicesAndPublish();
        return;
      }

      if (parts[0] !== 'device' || parts.length < 3) {
        log.debug(`Ignoring topic: ${topic}`);
        return;
      }

      const applianceId = parts[1];
      const kind = parts[2];

      if (kind === 'status' && parts[3] === 'query') {
        await this.publishStatus(applianceId);
        return;
      }

      if (kind === 'settings' && parts[3] === 'query') {
        const settings = await midea.getSettings(applianceId);
        await mqtt.publish(mqtt.topic('device', applianceId, 'settings'), settings);
        return;
      }

      if (kind === 'settings' && parts[3] === 'set') {
        const patch = mqtt.parseJson5Object(payload) as RobotSettingsPatch;
        const result = await midea.updateSettings(applianceId, patch);
        await mqtt.publish(mqtt.topic('device', applianceId, 'settings'), result.settings);
        await this.publishStatus(applianceId);
        return;
      }

      if (kind === 'borders' && parts[3] === 'query') {
        const borders = await midea.getBorders(applianceId);
        await mqtt.publish(mqtt.topic('device', applianceId, 'borders'), borders);
        return;
      }

      if (kind === 'borders' && parts[3] === 'set') {
        const patch = mqtt.parseJson5Object(payload) as Partial<RobotBorders>;
        const result = await midea.setBorders(applianceId, patch);
        await mqtt.publish(mqtt.topic('device', applianceId, 'borders'), {
          ...result.borders,
          communication_type: result.communication_type,
        });
        return;
      }

      if (kind === 'map' && parts[3] === 'query') {
        const map = await midea.refreshMap(applianceId);
        await mqtt.publish(mqtt.topic('device', applianceId, 'map'), map);
        return;
      }

      if (kind === 'command' && parts[3]) {
        const command = parts[3];
        switch (command) {
          case 'start': {
            const settings: DeviceSettings = mqtt.parseJson5Object(payload);
            await midea.start(applianceId, settings);
            break;
          }
          case 'stop':
            await midea.stop(applianceId);
            break;
          case 'pause':
            await midea.pause(applianceId);
            break;
          case 'resume':
            await midea.resume(applianceId);
            break;
          case 'dock':
            await midea.dock(applianceId);
            break;
          case 'dust':
            await midea.dust(applianceId);
            break;
          case 'find':
            await midea.find(applianceId);
            return;
          case 'reboot':
            await midea.reboot(applianceId);
            return;
          case 'request-map':
            await midea.requestMapPush(applianceId);
            return;
          case 'go-to-point': {
            const body = mqtt.parseJson5Object(payload);
            await midea.goToPoint(applianceId, Number(body.x), Number(body.y));
            break;
          }
          case 'zone-clean': {
            const body = mqtt.parseJson5Object(payload);
            const zones = (body.zones as CleanZone[]) || [];
            const cleanTimes = Number(body.clean_times ?? body.cleanTimes ?? 1);
            await midea.zoneClean(applianceId, zones, cleanTimes);
            break;
          }
          case 'room-clean': {
            const body = mqtt.parseJson5Object(payload);
            const rooms = (body.rooms as RoomCleanSpec[]) || [];
            await midea.roomClean(applianceId, rooms);
            break;
          }
          default:
            log.warn(`Unknown command: ${command}`);
            return;
        }
        await this.publishStatus(applianceId);
        return;
      }

      log.debug(`Unhandled topic: ${topic}`);
    } catch (err) {
      log.error(
        `Failed handling ${topic}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
