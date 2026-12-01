import mqtt, { type AsyncMqttClient, type IClientOptions } from 'async-mqtt';
import JSON5 from 'json5';
import type { AppConfig } from '../util/config';
import type { AppLogger } from '../util/logger';

export type MessageHandler = (topic: string, payload: string) => void | Promise<void>;

export class MqttManager {
  private readonly config: AppConfig;
  private readonly log: AppLogger;
  private client: AsyncMqttClient | null = null;
  private handler: MessageHandler | null = null;

  constructor(config: AppConfig, log: AppLogger) {
    this.config = config;
    this.log = log;
  }

  get prefix(): string {
    return this.config.mqtt.topicPrefix.replace(/\/+$/, '');
  }

  topic(...parts: string[]): string {
    return [this.prefix, ...parts].join('/');
  }

  async connect(handler: MessageHandler): Promise<void> {
    this.handler = handler;
    const { host, port, username, password } = this.config.mqtt;

    const options: IClientOptions = {
      host,
      port,
      username,
      password,
      clientId: `midea2mqtt_${Math.random().toString(16).slice(2, 10)}`,
      reconnectPeriod: 5000,
    };

    this.log.info(`Connecting MQTT ${host}:${port}...`);
    this.client = await mqtt.connectAsync(options);
    this.log.info('MQTT connected');

    this.client.on('message', (topic, buf) => {
      console.log(topic)
      const payload = buf.toString('utf8');
      void Promise.resolve()
        .then(() => this.handler?.(topic, payload))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          this.log.error(`MQTT handler error on ${topic}: ${message}`);
        });
    });

    const p = this.prefix;
    const subscriptions = [
      `${p}/bridge/command/request-devices`,
      `${p}/device/+/status/query`,
      `${p}/device/+/settings/query`,
      `${p}/device/+/settings/set`,
      `${p}/device/+/borders/query`,
      `${p}/device/+/borders/set`,
      `${p}/device/+/map/query`,
      `${p}/device/+/command/+`,
    ];

    await this.client.subscribe(subscriptions, { qos: 0 });
    this.log.info(`Subscribed: ${subscriptions.join(', ')}`);
  }

  async publish(topic: string, payload: unknown): Promise<void> {
    if (!this.client) {
      throw new Error('MQTT client is not connected');
    }
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    await this.client.publish(topic, body, {
      qos: 0,
      retain: this.config.mqtt.retain,
    });
    this.log.debug(`Published ${topic} (${body.length} bytes)`);
  }

  parseJson5Object(payload: string): Record<string, unknown> {
    const trimmed = payload.trim();
    if (!trimmed) return {};
    const value = JSON5.parse(trimmed);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Expected a JSON object payload');
    }
    return value as Record<string, unknown>;
  }

  async close(): Promise<void> {
    if (this.client) {
      try {
        await this.client.end();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.log.warn(`MQTT close: ${message}`);
      }
      this.client = null;
    }
  }
}
