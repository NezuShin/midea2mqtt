import type { AppConfig } from './util/config';
import { loadConfig } from './util/config';
import { createLogger, type AppLogger } from './util/logger';
import { MideaManager, type DeviceSettings } from './managers/midea-manager';
import { MqttManager } from './managers/mqtt-manager';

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

    await this.midea.login();
    await this.mqtt.connect((topic, payload) => this.onMqttMessage(topic, payload));

    this.started = true;
    await this.requestDevicesAndPublish();
    this.startPolling();

    this.log.info('midea2mqtt started');
  }

  async stop(): Promise<void> {
    this.stopPolling();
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
          case 'dock':
            await midea.dock(applianceId);
            break;
          case 'dust':
            await midea.dust(applianceId);
            break;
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
