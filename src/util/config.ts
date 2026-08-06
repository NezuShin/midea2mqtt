import fs from 'node:fs';
import path from 'node:path';
import JSON5 from 'json5';

export const ROOT = path.join(__dirname, '..', '..');
export const DEFAULT_CONFIG_PATH = path.join(ROOT, 'data', 'config.json');
export const DEFAULT_LAN_STATE_PATH = path.join(ROOT, 'data', '.midea-lan.json');
export const LEGACY_LAN_STATE_PATH = path.join(ROOT, '.midea-lan.json');

export interface AccountConfig {
  email: string;
  password: string;
  country?: string;
  /** When false, never call Midea cloud; use LAN cache only. Default true. */
  connectCloud: boolean;
}

export interface MqttConfig {
  host: string;
  port: number;
  username?: string;
  password?: string;
  topicPrefix: string;
  retain: boolean;
}

export interface AppPaths {
  root: string;
  config: string;
  lanState: string;
  logs: string;
}

export interface AppConfig {
  account: AccountConfig;
  mqtt: MqttConfig;
  cloudQueryInterval: number;
  localQueryInterval: number;
  storLogDays: number;
  _paths: AppPaths;
}

/** Ensure data/.midea-lan.json exists; migrate from project-root cache if needed. */
export function ensureLanStatePath(): string {
  const dataDir = path.join(ROOT, 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  if (!fs.existsSync(DEFAULT_LAN_STATE_PATH) && fs.existsSync(LEGACY_LAN_STATE_PATH)) {
    fs.copyFileSync(LEGACY_LAN_STATE_PATH, DEFAULT_LAN_STATE_PATH);
  }

  return DEFAULT_LAN_STATE_PATH;
}

export function loadConfig(configPath: string = DEFAULT_CONFIG_PATH): AppConfig {
  if (!fs.existsSync(configPath)) {
    throw new Error(`Config not found: ${configPath}`);
  }

  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON5.parse(raw) as Partial<AppConfig> & {
    account?: Partial<AccountConfig>;
    mqtt?: Partial<MqttConfig>;
  };

  if (!parsed.mqtt?.host) {
    throw new Error('Config mqtt.host is required');
  }

  const connectCloud = parsed.account?.connectCloud !== false;

  if (connectCloud) {
    if (!parsed.account?.email || !parsed.account?.password) {
      throw new Error('Config account.email and account.password are required when connectCloud is true');
    }
  }

  return {
    account: {
      email: parsed.account?.email ? String(parsed.account.email).trim() : '',
      password: parsed.account?.password ? String(parsed.account.password) : '',
      country: parsed.account?.country
        ? String(parsed.account.country).trim().toUpperCase()
        : undefined,
      connectCloud,
    },
    mqtt: {
      host: String(parsed.mqtt.host).trim(),
      port: Number(parsed.mqtt.port ?? 1883),
      username: parsed.mqtt.username ? String(parsed.mqtt.username) : undefined,
      password: parsed.mqtt.password ? String(parsed.mqtt.password) : undefined,
      topicPrefix: String(parsed.mqtt.topicPrefix ?? 'midea2mqtt'),
      retain: parsed.mqtt.retain !== false,
    },
    cloudQueryInterval:
      parsed.cloudQueryInterval === undefined ? 60000 : Number(parsed.cloudQueryInterval),
    localQueryInterval:
      parsed.localQueryInterval === undefined ? 60000 : Number(parsed.localQueryInterval),
    storLogDays: parsed.storLogDays === undefined ? 30 : Number(parsed.storLogDays),
    _paths: {
      root: ROOT,
      config: configPath,
      lanState: ensureLanStatePath(),
      logs: path.join(ROOT, 'logs'),
    },
  };
}
