'use strict';

/**
 * Classic Midea LAN (midea-local style): UDP discovery + TCP/6444 V3 8370 auth.
 * Separate from cloud Lua / transparent-send paths.
 *
 * Protocol constants match midea-lan/midea-local LocalSecurity + discover.
 */

import crypto from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';
import fs from 'node:fs';
import type { Socket } from 'node:net';
import type MideaCloud from './midea-cloud';
import type {
  CleanZone,
  ForbiddenZone,
  MapPoint,
  VirtualWall,
} from './midea-map';

/** Cloud client surface used by LAN key fetch (MideaCloud implements these). */
interface MideaCloudLanClient {
  _makeGeneralData(): Record<string, unknown>;
  _apiRequest(endpoint: string, data: Record<string, unknown>, timeout?: number): Promise<any>;
}

/** Prefer cloud interface with LAN helpers; MideaCloud is imported for typing alignment. */
type CloudLanClient = MideaCloudLanClient | (MideaCloud & MideaCloudLanClient);

interface DiscoverDevice {
  device_id: number | null;
  type: number | null;
  ip_address: string;
  port: number;
  model: string;
  sn: string;
  protocol: number;
  mac: string | null;
  ssid?: string;
  note?: string;
}

interface LanDeviceState {
  applianceId: string;
  deviceId: number;
  ip: string;
  port?: number;
  keyMethod?: string;
  token: string;
  key: string;
  savedAt?: string;
}

interface LanSession {
  socket: Socket;
  security: LocalSecuritySession;
  ip: string;
  port: number;
  deviceId: number;
  applianceId: string;
  keyMethod?: string;
  token: string;
  key: string;
}

interface LanControlResult {
  aa: string;
  style: string;
  replies: Array<string | null | undefined>;
}

interface WorkStatus {
  work_status?: string;
  work_status_code?: number;
  function_type?: string;
  control_type?: string | number;
  work_mode?: string | number;
  fan_level?: string | number;
  water_level?: string | number;
  voice_level?: number;
  walk_speed?: number;
  mop_status?: string;
  mop_status_code?: number;
  vib_mop?: boolean;
  electro_water?: boolean;
  dust_clean_times_setting?: number;
  dust_clean_times_count?: number;
  dust_station_enabled?: boolean;
  dust_collect_duration?: number;
  child_lock?: boolean;
  child_lock_follow_dnd?: boolean;
  extended_flags?: number;
  area?: number;
  battery_percent?: number;
  work_time?: number;
  echo?: boolean;
  raw?: string;
  [key: string]: unknown;
}

interface DndSettings {
  enabled: boolean;
  start_hour: number;
  start_minute: number;
  end_hour: number;
  end_minute: number;
  raw?: string;
}

interface MultiMapState {
  multi_house_enabled: boolean;
  active_map_id: number;
  map_id_bitmask: number;
  max_maps: number;
  raw?: string;
}

interface WifiInfo {
  ip: string;
  rssi: number;
  ssid: string;
  raw?: string;
}

interface LiveSettingsOptions {
  fan?: string | number;
  water?: string | number;
  walkSpeed?: number;
}

interface RoomCleanSpec {
  roomId: number;
  cleanCount?: number;
  fan?: string | number;
  water?: string | number;
}

interface LanStateFile {
  version: number;
  devices: Record<string, LanDeviceState>;
}

interface LanKeyPair {
  method?: number | string;
  udpId?: string | null;
  token: string;
  key: string;
  [key: string]: unknown;
}

type LogFn = (...args: unknown[]) => void;

interface DiscoverOpts {
  timeoutMs?: number;
  ip?: string;
  log?: LogFn;
}

interface OpenSessionOpts {
  applianceId: string | number;
  ip?: string;
  port?: number;
  timeoutMs?: number;
  lanStatePath?: string;
  log?: LogFn;
}

interface SendOpts {
  log?: LogFn;
  style?: string;
  waitResp?: boolean;
}

interface WorkStartOptions {
  fan?: string;
  water?: string;
  workMode?: string;
}

interface ControlOptions extends WorkStartOptions, SendOpts {}

interface ProbeOpts {
  applianceId: string | number;
  ip?: string;
  timeoutMs?: number;
  lanStatePath?: string;
  log?: LogFn;
}

const DISCOVER_PORT_A = 6445;
const DISCOVER_PORT_B = 20086;
const DEFAULT_TCP_PORT = 6444;
const SOCKET_TIMEOUT_MS = 8000;

const MSGTYPE_HANDSHAKE_REQUEST = 0x0;
const MSGTYPE_ENCRYPTED_REQUEST = 0x6;
const MSGTYPE_ENCRYPTED_RESPONSE = 0x3;

// Public protocol constants from midea-local LocalSecurity
const LOCAL_AES_KEY = Buffer.from('6a92ef406bad2f0359baad994171ea6d', 'hex');
const LOCAL_SALT = Buffer.from(
  '78686469776a6e6368656b6434643531326368646a783564386534633339344432443753',
  'hex',
); // ascii of SIGN_KEY

const BROADCAST_MSG = Buffer.from([
  0x5a, 0x5a, 0x01, 0x11, 0x48, 0x00, 0x92, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x7f, 0x75, 0xbd, 0x6b, 0x3e, 0x4f, 0x8b, 0x76, 0x2e, 0x84, 0x9c, 0x6e,
  0x57, 0x8d, 0x65, 0x90, 0x03, 0x6e, 0x9d, 0x43, 0x42, 0xa5, 0x0f, 0x1f, 0x56,
  0x9e, 0xb8, 0xec, 0x91, 0x8e, 0x92, 0xe5,
]);

/** Well-known fallback token/key pair used by midea-local when cloud keys fail. */
const DEFAULT_KEYS: Record<number, { token: string; key: string }> = {
  99: {
    token:
      'ee755a84a115703768bcc7c6c13d3d629aa416f1e2fd798beb9f78cbb1381d091cc245d7b063aad2a900e5b498fbd936c811f5d504b2e656d4f33b3bbc6d1da3',
    key: 'ed37bd31558a4b039aaf4e7a7a59aa7a75fd9101682045f69baf45d28380ae5c',
  },
};

const UdpIdMethod = {
  REVERSED_BIG: 0,
  BIG: 1,
  LITTLE: 2,
} as const;

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function pkcs7Pad(buf: Buffer, blockSize = 16): Buffer {
  const pad = blockSize - (buf.length % blockSize);
  return Buffer.concat([buf, Buffer.alloc(pad, pad)]);
}

function pkcs7Unpad(buf: Buffer): Buffer {
  if (!buf.length) return buf;
  const pad = buf[buf.length - 1]!;
  if (pad < 1 || pad > 16 || pad > buf.length) return buf;
  return buf.slice(0, buf.length - pad);
}

function aesEcbEncrypt(raw: Buffer | Uint8Array | string): Buffer {
  const cipher = crypto.createCipheriv('aes-128-ecb', LOCAL_AES_KEY, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(pkcs7Pad(Buffer.from(raw))), cipher.final()]);
}

function aesEcbDecrypt(raw: Buffer): Buffer {
  try {
    const decipher = crypto.createDecipheriv('aes-128-ecb', LOCAL_AES_KEY, null);
    decipher.setAutoPadding(false);
    return pkcs7Unpad(Buffer.concat([decipher.update(raw), decipher.final()]));
  } catch {
    return Buffer.alloc(0);
  }
}

function aesCbcEncrypt(raw: Buffer, key: Buffer): Buffer {
  const algo = key.length === 32 ? 'aes-256-cbc' : 'aes-128-cbc';
  const cipher = crypto.createCipheriv(algo, key, Buffer.alloc(16, 0));
  cipher.setAutoPadding(false);
  return Buffer.from(Buffer.concat([cipher.update(raw), cipher.final()]));
}

function aesCbcDecrypt(raw: Buffer, key: Buffer): Buffer {
  const algo = key.length === 32 ? 'aes-256-cbc' : 'aes-128-cbc';
  const decipher = crypto.createDecipheriv(algo, key, Buffer.alloc(16, 0));
  decipher.setAutoPadding(false);
  return Buffer.from(Buffer.concat([decipher.update(raw), decipher.final()]));
}

function encode32(data: Buffer): Buffer {
  return crypto.createHash('md5').update(Buffer.concat([data, LOCAL_SALT])).digest();
}

function xorBuffers(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i]! ^ b[i]!;
  return out;
}

function bytes2port(buf: Buffer): number {
  let i = 0;
  for (let b = 0; b < 4; b++) {
    i |= ((buf[b] || 0) & 0xff) << (b * 8);
  }
  return i;
}

function getUdpId(applianceId: string | number | bigint, method: number): string | null {
  const id = BigInt(String(applianceId));
  let bytesId: Buffer;
  if (method === UdpIdMethod.REVERSED_BIG) {
    bytesId = Buffer.alloc(8);
    bytesId.writeBigUInt64BE(id);
    bytesId = Buffer.from(bytesId).reverse();
  } else if (method === UdpIdMethod.BIG) {
    const full = Buffer.alloc(8);
    full.writeBigUInt64BE(id);
    bytesId = full.slice(2); // 6 bytes big-endian low part
  } else if (method === UdpIdMethod.LITTLE) {
    const full = Buffer.alloc(8);
    full.writeBigUInt64LE(id);
    bytesId = full.slice(0, 6);
  } else {
    return null;
  }
  const digest = crypto.createHash('sha256').update(bytesId).digest();
  const data = Buffer.from(digest);
  for (let i = 0; i < 16; i++) data[i]! ^= data[i + 16]!;
  return data.slice(0, 16).toString('hex');
}

function parseDiscoverPacket(data: Buffer, ip: string): DiscoverDevice | null {
  if (!data || data.length < 40) return null;

  let protocol: number;
  let body: Buffer = data;

  if (data[0] === 0x5a && data[1] === 0x5a) {
    protocol = 2;
  } else if (data[0] === 0x83 && data[1] === 0x70) {
    protocol = 3;
    if (data.length >= 10 && data[8] === 0x5a && data[9] === 0x5a) {
      body = data.slice(8, data.length - 16);
    } else {
      return null;
    }
  } else if (data.slice(0, 6).toString('hex') === '3c3f786d6c20') {
    // V1 XML — rare for vacuums; skip for now
    return {
      device_id: null,
      type: null,
      ip_address: ip,
      port: DEFAULT_TCP_PORT,
      model: '',
      sn: '',
      protocol: 1,
      mac: null,
      note: 'v1-xml (not parsed)',
    };
  } else {
    return null;
  }

  if (body.length < 56) return null;

  // int.from_bytes(data[20:26], "little")
  const device_id = Number(
    body.slice(20, 26).reduceRight((acc, b) => (acc << 8n) + BigInt(b), 0n),
  );

  const encryptData = body.slice(40, body.length - 16);
  const reply = aesEcbDecrypt(encryptData);
  if (reply.length <= 41) return null;

  const ssidLen = reply[40]!;
  if (41 + ssidLen > reply.length) return null;

  const ssid = reply.slice(41, 41 + ssidLen).toString('ascii');
  const parts = ssid.split('_');
  const typeHex = parts[1] || '';
  const port = bytes2port(reply.slice(4, 8)) || DEFAULT_TCP_PORT;
  const model = reply.slice(17, 25).toString('ascii').replace(/\0/g, '');
  const sn = reply.slice(8, 40).toString('ascii').replace(/\0/g, '');

  return {
    // Bugfix: JS used undefined `deviceId6`; keep device_id (null if not finite).
    device_id: Number.isFinite(device_id) ? device_id : null,
    type: typeHex ? parseInt(typeHex, 16) : null,
    ip_address: ip,
    port,
    model,
    sn,
    protocol,
    ssid,
    mac: null,
  };
}

/**
 * UDP broadcast (and optional unicast) discovery.
 */
function discover(opts: DiscoverOpts = {}): Promise<DiscoverDevice[]> {
  const timeoutMs = opts.timeoutMs || 5000;
  const log: LogFn = opts.log || (() => {});
  const found = new Map<number, DiscoverDevice>();

  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const finish = () => {
      try {
        sock.close();
      } catch {
        /* ignore */
      }
      resolve([...found.values()]);
    };

    sock.on('error', (err: Error) => {
      log('discover socket error:', errMessage(err));
      finish();
    });

    sock.on('message', (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      log(`discover reply from ${rinfo.address}: ${msg.toString('hex').slice(0, 40)}...`);
      try {
        const device = parseDiscoverPacket(msg, rinfo.address);
        if (!device || device.device_id == null) return;
        if (!found.has(device.device_id)) {
          found.set(device.device_id, device);
          log('found', device);
        }
      } catch (err) {
        log('parse discover failed:', errMessage(err));
      }
    });

    sock.bind(() => {
      try {
        sock.setBroadcast(true);
      } catch (err) {
        log('setBroadcast failed:', errMessage(err));
      }

      const targets = opts.ip ? [opts.ip] : ['255.255.255.255'];

      for (const addr of targets) {
        for (const port of [DISCOVER_PORT_A, DISCOVER_PORT_B]) {
          try {
            sock.send(BROADCAST_MSG, port, addr);
            log(`sent discover to ${addr}:${port}`);
          } catch (err) {
            log(`send ${addr}:${port} failed:`, errMessage(err));
          }
        }
      }

      setTimeout(finish, timeoutMs);
    });
  });
}

/**
 * Fetch LAN token/key pairs from SmartHome cloud via an existing MideaCloud session.
 * Does not modify MideaCloud — uses its request helpers.
 */
async function fetchCloudLanKeys(
  cloud: CloudLanClient,
  applianceId: string | number,
): Promise<Record<string, LanKeyPair | unknown>> {
  const result: Record<string, LanKeyPair | unknown> = {};
  for (const method of [UdpIdMethod.BIG, UdpIdMethod.LITTLE, UdpIdMethod.REVERSED_BIG]) {
    const udpId = getUdpId(applianceId, method);
    const data = cloud._makeGeneralData() as Record<string, unknown>;
    data.udpid = udpId;
    data.applianceCodes = String(applianceId);
    let response: any;
    try {
      response = await cloud._apiRequest('/v1/iot/secure/getToken', data);
    } catch (err) {
      result[`method_${method}_error`] = errMessage(err);
      continue;
    }
    if (response && Array.isArray(response.tokenlist)) {
      for (const token of response.tokenlist) {
        if (String(token.udpId).toLowerCase() === String(udpId).toLowerCase()) {
          result[method] = {
            method,
            udpId,
            token: String(token.token).toLowerCase(),
            key: String(token.key).toLowerCase(),
          };
        }
      }
    } else {
      result[`method_${method}_raw`] = response;
    }
  }
  result.default = { method: 99, ...DEFAULT_KEYS[99]! };
  return result;
}

class LocalSecuritySession {
  _tcpKey: Buffer | null;
  _requestCount: number;
  _responseCount: number;

  constructor() {
    this._tcpKey = null;
    this._requestCount = 0;
    this._responseCount = 0;
  }

  encode8370(data: Buffer | Uint8Array, msgtype: number): Buffer {
    // Match midea-local LocalSecurity.encode_8370 exactly.
    const header = Buffer.alloc(6);
    header[0] = 0x83;
    header[1] = 0x70;
    let payload = Buffer.from(data);
    let size = payload.length;
    let padding = 0;
    const encrypted =
      msgtype === MSGTYPE_ENCRYPTED_REQUEST || msgtype === MSGTYPE_ENCRYPTED_RESPONSE;

    if (encrypted && (size + 2) % 16 !== 0) {
      padding = 16 - ((size + 2) & 0xf);
      size += padding + 32;
      payload = Buffer.concat([payload, crypto.randomBytes(padding)]);
    }

    header.writeUInt16BE(size, 2);
    header[4] = 0x20;
    header[5] = (padding << 4) | msgtype;

    let body = Buffer.concat([
      Buffer.from([(this._requestCount >> 8) & 0xff, this._requestCount & 0xff]),
      payload,
    ]);
    this._requestCount = (this._requestCount + 1) & 0xffff;

    if (encrypted) {
      const tcpKey = this._tcpKey as Buffer;
      const sign = crypto.createHash('sha256').update(Buffer.concat([header, body])).digest();
      body = Buffer.concat([aesCbcEncrypt(body, tcpKey), sign]);
    }

    return Buffer.concat([header, body]);
  }

  tcpKeyFromAuthResponse(response64: Buffer, key: Buffer): Buffer {
    if (response64.toString() === 'ERROR') throw new Error('auth ERROR');
    if (response64.length !== 64) throw new Error(`auth response length ${response64.length}`);
    const payload = response64.slice(0, 32);
    const sign = response64.slice(32);
    const plain = aesCbcDecrypt(payload, key);
    if (!crypto.createHash('sha256').update(plain).digest().equals(sign)) {
      throw new Error('auth sign mismatch');
    }
    this._tcpKey = xorBuffers(plain, key);
    this._requestCount = 0;
    this._responseCount = 0;
    return this._tcpKey;
  }

  decode8370(data: Buffer | null | undefined): { packets: Buffer[]; rest: Buffer } {
    if (!data || data.length < 6) return { packets: [], rest: data || Buffer.alloc(0) };
    if (data[0] !== 0x83 || data[1] !== 0x70) {
      throw new Error('not an 8370 message');
    }
    const size = data.readUInt16BE(2) + 8;
    if (data.length < size) return { packets: [], rest: data };
    const leftover: Buffer | null = data.length > size ? Buffer.from(data.slice(size)) : null;
    const packet = Buffer.from(data.slice(0, size));
    const header = Buffer.from(packet.slice(0, 6));
    const padding = header[5]! >> 4;
    const msgtype = header[5]! & 0xf;
    let body: Buffer = Buffer.from(packet.slice(6));

    if (msgtype === MSGTYPE_ENCRYPTED_REQUEST || msgtype === MSGTYPE_ENCRYPTED_RESPONSE) {
      const tcpKey = this._tcpKey as Buffer;
      const sign = Buffer.from(body.slice(-32));
      body = Buffer.from(body.slice(0, -32));
      body = aesCbcDecrypt(body, tcpKey);
      if (!crypto.createHash('sha256').update(Buffer.concat([header, body])).digest().equals(sign)) {
        throw new Error('8370 sign mismatch');
      }
      if (padding) body = Buffer.from(body.slice(0, body.length - padding));
    }

    this._responseCount = body.readUInt16BE(0);
    body = Buffer.from(body.slice(2));

    const packets: Buffer[] = [body];
    if (leftover && leftover.length) {
      const more = this.decode8370(leftover);
      return { packets: [...packets, ...more.packets], rest: more.rest };
    }
    return { packets, rest: Buffer.alloc(0) };
  }
}

/**
 * Build LAN 5A5A packet (AES-ECB encrypted AA command + MD5), midea-local style.
 */
function buildLanPacket(deviceId: string | number | bigint, aaFrame: Buffer): Buffer {
  return build5a5aPacket(deviceId, aaFrame, true);
}

/** 5A5A with raw AA — same layout as cloud transparent/send. */
function buildLanPacketRaw(deviceId: string | number | bigint, aaFrame: Buffer): Buffer {
  return build5a5aPacket(deviceId, aaFrame, false);
}

function build5a5aPacket(
  deviceId: string | number | bigint,
  aaFrame: Buffer,
  encryptBody: boolean,
): Buffer {
  const header = Buffer.alloc(40);
  header[0] = 0x5a;
  header[1] = 0x5a;
  header[2] = 0x01;
  header[3] = 0x11;
  header[6] = 0x20;
  header[7] = 0x00;

  const t = new Date();
  const utc =
    String(t.getUTCFullYear()) +
    String(t.getUTCMonth() + 1).padStart(2, '0') +
    String(t.getUTCDate()).padStart(2, '0') +
    String(t.getUTCHours()).padStart(2, '0') +
    String(t.getUTCMinutes()).padStart(2, '0') +
    String(t.getUTCSeconds()).padStart(2, '0') +
    String(t.getUTCMilliseconds()).padStart(3, '0') +
    '0';
  const timeBytes: number[] = [];
  for (let i = 0; i < 16; i += 2) {
    timeBytes.unshift(parseInt(utc.slice(i, i + 2), 10));
  }
  Buffer.from(timeBytes).copy(header, 12);

  const id = BigInt(String(deviceId));
  header.writeBigUInt64LE(id, 20);

  const body = encryptBody ? aesEcbEncrypt(aaFrame) : Buffer.from(aaFrame);
  let packet = Buffer.concat([header, body]);
  packet.writeUInt16LE(packet.length + 16, 4);
  packet = Buffer.concat([packet, encode32(packet)]);
  return packet;
}

function tcpConnect(host: string, port: number, timeoutMs = SOCKET_TIMEOUT_MS): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port }, () => {
      socket.setTimeout(timeoutMs);
      resolve(socket);
    });
    socket.setTimeout(timeoutMs);
    socket.once('error', reject);
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('TCP connect timeout'));
    });
  });
}

function socketRecv(socket: Socket, timeoutMs = SOCKET_TIMEOUT_MS): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const onData = (buf: Buffer) => {
      cleanup();
      resolve(buf);
    };
    const onErr = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onTimeout = () => {
      cleanup();
      reject(new Error('TCP recv timeout'));
    };
    const onEnd = () => {
      cleanup();
      reject(new Error('TCP connection closed'));
    };
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onErr);
      socket.off('timeout', onTimeout);
      socket.off('end', onEnd);
      socket.off('close', onEnd);
      socket.setTimeout(0);
    };
    socket.once('data', onData);
    socket.once('error', onErr);
    socket.once('timeout', onTimeout);
    socket.once('end', onEnd);
    socket.once('close', onEnd);
    socket.setTimeout(timeoutMs);
  });
}

/**
 * Authenticate V3 LAN session. Returns { socket, security } on success.
 */
async function authenticateV3(
  ip: string,
  port: number,
  tokenHex: string,
  keyHex: string,
  log: LogFn = () => {},
): Promise<{ socket: Socket; security: LocalSecuritySession }> {
  const token = Buffer.from(tokenHex, 'hex');
  const key = Buffer.from(keyHex, 'hex');
  const security = new LocalSecuritySession();
  const socket = await tcpConnect(ip, port);
  try {
    const request = security.encode8370(token, MSGTYPE_HANDSHAKE_REQUEST);
    log('auth send', request.toString('hex'));
    socket.write(request);
    const response = await socketRecv(socket);
    log('auth recv', response.toString('hex'));
    // 8370… "ERROR"
    if (response.includes(Buffer.from('ERROR'))) {
      throw new Error('device rejected token (ERROR)');
    }
    if (response.length < 72) throw new Error(`auth response too short (${response.length})`);
    security.tcpKeyFromAuthResponse(response.slice(8, 72), key);
    log('V3 auth OK, tcpKey bytes=', security._tcpKey!.length);
    return { socket, security };
  } catch (err) {
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * After V3 auth: send a LAN packet (already 5A5A) and read/decode reply.
 */
async function sendV3(
  socket: Socket,
  security: LocalSecuritySession,
  lanPacket: Buffer,
  log: LogFn = () => {},
  waitResp = true,
): Promise<Buffer[]> {
  const framed = security.encode8370(lanPacket, MSGTYPE_ENCRYPTED_REQUEST);
  log('v3 send', framed.toString('hex').slice(0, 80) + '...');
  socket.write(framed);
  if (!waitResp) {
    // Fire-and-forget commands (e.g. 0x22 0x33 child_lock_follow_dnd, 0x22 0x29 reboot,
    // 0x22 0x07 find, 0x35 0x04 map push) may not send any TCP reply or may close immediately.
    try {
      const raw = await socketRecv(socket, 800);
      log('v3 recv (no-wait)', raw.toString('hex').slice(0, 80) + '...');
      if (raw.includes(Buffer.from('ERROR'))) {
        throw new Error('LAN device returned ERROR for command');
      }
      const { packets } = security.decode8370(raw);
      return packets;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('TCP recv timeout') || message.includes('TCP connection closed')) {
        return [];
      }
      throw err;
    }
  }
  const raw = await socketRecv(socket);
  log('v3 recv', raw.toString('hex').slice(0, 80) + '...');
  if (raw.includes(Buffer.from('ERROR'))) {
    throw new Error('LAN device returned ERROR for command');
  }
  const { packets } = security.decode8370(raw);
  return packets;
}

const FAN_LEVEL_MAP: Record<string, number> = {
  off: 0,
  soft: 1,
  low: 1,
  normal: 2,
  high: 3,
};

const WATER_LEVEL_MAP: Record<string, number> = {
  off: 0,
  low: 1,
  normal: 2,
  high: 3,
};

function clampByte(n: number, min = 0, max = 255): number {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function clampInt16(n: number): number {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return 0;
  return Math.max(-32768, Math.min(32767, v));
}

function resolveFanLevel(v: string | number | undefined, fallback = 2): number {
  if (typeof v === 'number' && Number.isFinite(v)) return clampByte(v, 0, 3);
  if (typeof v === 'string') {
    const key = v.trim().toLowerCase();
    if (FAN_LEVEL_MAP[key] !== undefined) return FAN_LEVEL_MAP[key]!;
    const parsed = Number(key);
    if (Number.isFinite(parsed)) return clampByte(parsed, 0, 3);
  }
  return fallback;
}

function resolveWaterLevel(v: string | number | undefined, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return clampByte(v, 0, 3);
  if (typeof v === 'string') {
    const key = v.trim().toLowerCase();
    if (WATER_LEVEL_MAP[key] !== undefined) return WATER_LEVEL_MAP[key]!;
    const parsed = Number(key);
    if (Number.isFinite(parsed)) return clampByte(parsed, 0, 3);
  }
  return fallback;
}

/**
 * Encode border / zone rectangle entries for 0x02 0x22 0x0F / 0x10 / 0x11 / 0x1D:
 * [count, ...(count × 9B: id_u8, x1_i16le, y1_i16le, x2_i16le, y2_i16le)]
 */
function encodeRectEntries(
  items: Array<{ id?: number; x1: number; y1: number; x2: number; y2: number }>,
  maxItems = 15,
): Buffer {
  const list = items.slice(0, maxItems);
  const out = Buffer.alloc(1 + list.length * 9);
  out[0] = list.length;
  for (let i = 0; i < list.length; i++) {
    const item = list[i]!;
    const off = 1 + i * 9;
    out[off] = clampByte(item.id != null ? item.id : i + 1, 1, 255);
    out.writeInt16LE(clampInt16(item.x1), off + 1);
    out.writeInt16LE(clampInt16(item.y1), off + 3);
    out.writeInt16LE(clampInt16(item.x2), off + 5);
    out.writeInt16LE(clampInt16(item.y2), off + 7);
  }
  return out;
}

/**
 * Start cleaning — SmartHome plugin cmdStartWork frame
 * h([2,34,{key:11,val:2},{key:12,function},{key:13,val:2},{key:15,mode},{key:16,fan},{key:18,water}])
 * Uses mdSmart createMessage checksum (same family as cmdManualDust).
 *
 * key 12 = function_type: 0 dustBox (vacuum), 1 waterTanker (mop). Water level alone
 * does not engage mopping if function_type stays dustBox.
 */
function buildWorkStartAa(options: WorkStartOptions = {}): Buffer {
  // plugin work_mode names; cloud Lua default is arc when work_mode omitted
  const CLEAN: Record<string, number> = {
    arc: 2,
    auto: 8,
    random: 1,
    edge: 3,
    spot: 4,
    area: 10,
    // Some firmwares expose mop modes as work_mode strings (cloud); LAN uses
    // function_type below. Keep aliases so callers can pass either.
    mop: 8,
    sweep: 8,
    sweep_and_mop: 8,
    sweep_then_mop: 8,
  };
  const fan = resolveFanLevel(options.fan, FAN_LEVEL_MAP.normal!);
  const water = resolveWaterLevel(options.water, WATER_LEVEL_MAP.off!);
  const modeKey = options.workMode;
  const mode = modeKey != null && CLEAN[modeKey] != null ? CLEAN[modeKey]! : CLEAN.auto!;
  // 0 = dustBox (vacuum only), 1 = waterTanker (mop / mop+vac with water tank)
  const functionType = water > 0 ? 1 : 0;

  const body = [
    0x22, // subtype
    0x02, // work
    functionType,
    0x02, // control_type auto
    0x00, // move
    mode,
    fan,
    0x00,
    water,
    0x00,
    0x00,
  ];
  return buildMdSmartAa(0x02, body);
}

/** Plugin cmdStopWork('stop') — h([2,34,{key:11,val:3}]) */
function buildStopAa(): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x03, 0x00]);
}

/** Plugin cmdStopWork('charge') / dock — h([2,34,{key:11,val:1}]) */
function buildDockAa(): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x01, 0x00]);
}

/** Live change fan / water / walk speed without restarting cleaning (0x02 0x22 0x04). */
function buildLiveSettingsAa(options: LiveSettingsOptions = {}): Buffer {
  const fan = resolveFanLevel(options.fan, FAN_LEVEL_MAP.normal!);
  const water = resolveWaterLevel(options.water, WATER_LEVEL_MAP.off!);
  const walkSpeed = clampByte(options.walkSpeed ?? 0, 0, 100);
  return buildMdSmartAa(0x02, [0x22, 0x04, fan, 0x00, water, walkSpeed]);
}

/** Set Do-Not-Disturb schedule (0x02 0x22 0x06). */
function buildSetDndAa(dnd: {
  enabled: boolean;
  start_hour: number;
  start_minute: number;
  end_hour: number;
  end_minute: number;
}): Buffer {
  return buildMdSmartAa(0x02, [
    0x22,
    0x06,
    dnd.enabled ? 1 : 0,
    clampByte(dnd.start_hour, 0, 23),
    clampByte(dnd.start_minute, 0, 59),
    clampByte(dnd.end_hour, 0, 23),
    clampByte(dnd.end_minute, 0, 59),
  ]);
}

/** Set voice prompt volume 0..100 (0x02 0x22 0x0A). */
function buildSetVolumeAa(volume: number): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x0a, clampByte(volume, 0, 100)]);
}

/** Send robot to map coordinate (x, y) (0x02 0x22 0x0E). */
function buildGoToPointAa(x: number, y: number): Buffer {
  const buf = Buffer.alloc(6);
  buf[0] = 0x22;
  buf[1] = 0x0e;
  buf.writeInt16LE(clampInt16(x), 2);
  buf.writeInt16LE(clampInt16(y), 4);
  return buildMdSmartAa(0x02, buf);
}

/** Start rectangular zone / area cleaning (0x02 0x22 0x0F). */
function buildZoneCleanAa(zones: CleanZone[], cleanTimes = 1): Buffer {
  const entries = encodeRectEntries(zones, 15);
  const tail = Buffer.from([clampByte(cleanTimes, 1, 3)]);
  return buildMdSmartAa(0x02, Buffer.concat([Buffer.from([0x22, 0x0f]), entries, tail]));
}

/** Set virtual walls (0x02 0x22 0x10). Pass [] to clear all walls. */
function buildVirtualWallsAa(walls: VirtualWall[]): Buffer {
  const entries = encodeRectEntries(walls, 15);
  return buildMdSmartAa(0x02, Buffer.concat([Buffer.from([0x22, 0x10]), entries]));
}

/** Set forbidden / no-go zones (0x02 0x22 0x11). Pass [] to clear all zones. */
function buildForbiddenZonesAa(zones: ForbiddenZone[]): Buffer {
  const entries = encodeRectEntries(zones, 15);
  return buildMdSmartAa(0x02, Buffer.concat([Buffer.from([0x22, 0x11]), entries]));
}

/** Set mop-forbidden / no-mop zones (0x02 0x22 0x1D). Pass [] to clear all zones. */
function buildMopForbiddenZonesAa(zones: ForbiddenZone[]): Buffer {
  const entries = encodeRectEntries(zones, 15);
  return buildMdSmartAa(0x02, Buffer.concat([Buffer.from([0x22, 0x1d]), entries]));
}

/** Toggle persistent map saving (0x02 0x22 0x12). */
function buildSetSaveMapAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x12, enabled ? 1 : 0]);
}

/** Toggle resume cleaning after auto-charge (0x02 0x22 0x13). */
function buildSetCompleteCleanAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x13, enabled ? 1 : 0]);
}

/** Toggle vibration mop (0x02 0x22 0x19). */
function buildSetVibMopAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x19, enabled ? 1 : 0]);
}

/** Pause active cleaning run (0x02 0x22 0x1B). */
function buildPauseAa(): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x1b, 0x00]);
}

/** Resume paused cleaning run (0x02 0x22 0x1C). */
function buildResumeAa(): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x1c, 0x00]);
}

/** Toggle multi-house / multi-floor map support (0x02 0x22 0x20). */
function buildSetMultiHouseAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x20, enabled ? 1 : 0]);
}

/** Toggle electrolyzed water sterilization (0x02 0x22 0x22). */
function buildSetElectroWaterAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x22, enabled ? 1 : 0]);
}

/** Plugin cmdManualDust — h([2,34,{key:11,val:37},{key:12,val:1}]) */
function buildManualDustAa(): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x25, 0x01]);
}

/** Set auto-empty dust station frequency (every N cleans; 0=off) (0x02 0x22 0x25 0x02). */
function buildSetDustTimesAa(times: number): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x25, 0x02, clampByte(times, 0, 10)]);
}

/** Set auto-empty dust suction duration in seconds (0x02 0x22 0x25 0x03). */
function buildSetDustDurationAa(seconds: number): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x25, 0x03, clampByte(seconds, 5, 30)]);
}

/** Toggle silent OTA updates (0x02 0x22 0x26). */
function buildSetSilentOtaAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x26, enabled ? 1 : 0]);
}

/** Trigger remote reboot (0x02 0x22 0x29 0x01). */
function buildRebootAa(): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x29, 0x01]);
}

/** Toggle physical button child lock (0x02 0x22 0x32). */
function buildSetChildLockAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x32, enabled ? 1 : 0]);
}

/** Toggle child lock follows DND window (0x02 0x22 0x33). */
function buildSetChildLockFollowDndAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x33, enabled ? 1 : 0]);
}

/** Configure per-room cleaning preferences (0x02 0x22 0x40). */
function buildRoomCleanAa(rooms: RoomCleanSpec[]): Buffer {
  const list = rooms.slice(0, 15);
  const body = Buffer.alloc(4 + list.length * 4);
  body[0] = 0x22;
  body[1] = 0x40;
  body[2] = 0x00;
  body[3] = list.length;
  for (let i = 0; i < list.length; i++) {
    const r = list[i]!;
    const off = 4 + i * 4;
    body[off] = clampByte(r.roomId, 0, 255);
    body[off + 1] = clampByte(r.cleanCount ?? 1, 1, 3);
    body[off + 2] = resolveFanLevel(r.fan, FAN_LEVEL_MAP.normal!);
    body[off + 3] = resolveWaterLevel(r.water, WATER_LEVEL_MAP.off!);
  }
  return buildMdSmartAa(0x02, body);
}

/**
 * Start room-by-room cleaning (0x02 0x22 0x02 with mode=0x0A `zone_index`
 * and up to 10 `[roomId, cleanCount]` pairs at frame offsets 20..39).
 */
function buildRoomCleanStartAa(rooms: RoomCleanSpec[]): Buffer {
  const list = rooms.slice(0, 10);
  const first = list[0];
  const fan = resolveFanLevel(first?.fan, FAN_LEVEL_MAP.normal!);
  const water = resolveWaterLevel(first?.water, WATER_LEVEL_MAP.off!);
  const functionType = water > 0 ? 1 : 0;
  // Payload starts at aa[10], so aa[20] is payload[10]
  const body = Buffer.alloc(10 + 20, 0);
  body[0] = 0x22;
  body[1] = 0x02;
  body[2] = functionType;
  body[3] = 0x02; // auto
  body[4] = 0x00; // move
  body[5] = 0x0a; // mode = zone_index (room clean)
  body[6] = fan;
  body[7] = 0x00;
  body[8] = water;
  body[9] = 0x00;
  for (let i = 0; i < list.length; i++) {
    const r = list[i]!;
    body[10 + i * 2] = clampByte(r.roomId, 1, 255);
    body[11 + i * 2] = clampByte(r.cleanCount ?? 1, 1, 3);
  }
  return buildMdSmartAa(0x02, body);
}

/** Toggle carpet mop lift / lift-drag (0x02 0x22 0x45). */
function buildSetLiftDragAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x45, enabled ? 1 : 0]);
}

/** Toggle LDS precision mode (0x02 0x22 0x46). */
function buildSetLdsPrecisionAa(enabled: boolean): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x46, enabled ? 1 : 0]);
}

/** mdSmart.message.createMessage checksum (used by plugin bridge commands). */
function buildMdSmartAa(messageType: number, payload: number[] | Buffer): Buffer {
  const body = Buffer.from(payload);
  const msg = Buffer.alloc(10 + body.length + 1);
  msg[0] = 0xaa;
  msg[1] = 10 + body.length;
  msg[2] = 0xb8;
  msg[9] = messageType;
  body.copy(msg, 10);
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += body[i]!;
  msg[msg.length - 1] =
    (1 +
      ~(msg[1]! + msg[2]! + msg[3]! + msg[4]! + msg[5]! + msg[7]! + msg[8]! + msg[9]! + sum)) &
    0xff;
  return msg;
}

/**
 * Status query — plugin requestWorkState / Lua query_type=work.
 */
function buildStatusQueryAa(): Buffer {
  return buildMdSmartAa(0x03, [0x32, 0x01]);
}

function buildQuerySettingsAa(): Buffer {
  return buildMdSmartAa(0x03, [0x32, 0x02]);
}

function buildQueryDndAa(): Buffer {
  return buildMdSmartAa(0x03, [0x32, 0x05]);
}

function buildQueryMultiMapAa(): Buffer {
  return buildMdSmartAa(0x03, [0x32, 0x08]);
}

/** Trigger robot to upload room partition map to cloud (0x03 0x35 0x03). */
function buildRequestRoomsAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x03]);
}

/** Trigger robot to upload full occupancy map to cloud (0x03 0x35 0x04). */
function buildRequestMapAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x04]);
}

/** Play "Find My Robot" audio chime (0x03 0x35 0x07). */
function buildFindRobotAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x07]);
}

/** Query charger dock position on map (0x03 0x35 0x08). */
function buildQueryDockPositionAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x08]);
}

/** Query Save Map switch (0x03 0x35 0x10). */
function buildQuerySaveMapAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x10]);
}

/** Query configured virtual walls (0x03 0x35 0x12). */
function buildQueryVirtualWallsAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x12]);
}

/** Query configured forbidden zones (0x03 0x35 0x14). */
function buildQueryForbiddenZonesAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x14]);
}

/** Query Silent OTA toggle (0x03 0x35 0x15). */
function buildQuerySilentOtaAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x15]);
}

/** Query robot Wi-Fi IP / RSSI / SSID (0x03 0x35 0x16). */
function buildQueryWifiInfoAa(): Buffer {
  return buildMdSmartAa(0x03, [0x35, 0x16]);
}

/** Query active voice pack ID (0x03 0x36). */
function buildQueryVoicePackAa(): Buffer {
  return buildMdSmartAa(0x03, [0x36]);
}

function decryptLanPacketPayload(packet5a5a: Buffer | null | undefined): Buffer | null {
  if (!packet5a5a || packet5a5a.length < 56) return null;
  if (packet5a5a[0] !== 0x5a || packet5a5a[1] !== 0x5a) return packet5a5a;
  const encrypted = packet5a5a.slice(40, packet5a5a.length - 16);
  return aesEcbDecrypt(encrypted);
}

function extractAa(buf: Buffer | null | undefined): Buffer | null {
  if (!Buffer.isBuffer(buf)) return null;
  const idx = buf.indexOf(0xaa);
  if (idx < 0) return null;
  const len = buf[idx + 1]!;
  if (idx + len + 1 > buf.length) return null;
  return buf.slice(idx, idx + len + 1);
}

function splitAaBody(aa: Buffer | null | undefined): { msgType: number; p: Buffer } | null {
  if (!aa || aa.length < 12) return null;
  let base = 0;
  if (aa[9] === 0x01) base = 1;
  if (10 + base >= aa.length) return null;
  const msgType = aa[9 + base]!;
  // Strip trailing checksum byte so payload length checks are exact.
  const p = aa.slice(10 + base, aa.length - 1);
  return { msgType, p };
}

function decodeWorkStatusAa(aa: Buffer | null | undefined): WorkStatus | null {
  const parsed = splitAaBody(aa);
  if (!parsed || !aa) return null;
  const { msgType, p } = parsed;

  const workNames: Record<number, string> = {
    1: 'charge',
    2: 'work',
    3: 'stop',
    4: 'charging_on_dock',
    5: 'reserve_task_finished',
    6: 'charge_finish',
    7: 'charging_with_wire',
    8: 'pause',
    11: 'fault',
    12: 'sleep',
    16: 'dusting',
    17: 're_dusting',
    18: 'sleep_in_station',
    22: 'dust_docking',
  };
  const fanNames: Record<number, string> = { 0: 'off', 1: 'soft', 2: 'normal', 3: 'high' };
  const waterNames: Record<number, string> = { 0: 'off', 1: 'low', 2: 'normal', 3: 'high' };
  const modeNames: Record<number, string> = {
    0: 'none',
    1: 'random',
    2: 'arc',
    3: 'edge',
    4: 'spot',
    5: 'screw',
    6: 'bed',
    7: 'wide_screw',
    8: 'auto',
    9: 'area',
    10: 'zone_index',
    11: 'zone_rect',
    12: 'path',
  };
  const functionNames: Record<number, string> = {
    0: 'dustBox',
    1: 'waterTanker',
  };
  const mopNames: Record<number, string> = {
    0: 'none',
    1: 'installed',
    2: 'lack_water',
  };

  // Ignore pure SETTING echoes (msgType 0x02) — not status
  if (msgType === 0x02) {
    return { raw: aa.toString('hex'), echo: true };
  }

  // Query reply 0x03 / 0x32 / 0x01 (50-byte status frame)
  if (msgType === 0x03 && p[0] === 0x32 && p[1] === 0x01 && p.length >= 14) {
    const code = p[2]!;
    const functionType = p[3]!;
    const control = p[4]!;
    const mode = p[6]!;
    const fan = p[7]!;
    const water = p[9]!;
    const out: WorkStatus = {
      work_status: workNames[code] || String(code),
      work_status_code: code,
      function_type: functionNames[functionType] || String(functionType),
      control_type: control === 1 ? 'manual' : control === 2 ? 'auto' : String(control),
      work_mode: modeNames[mode] || String(mode),
      fan_level: fanNames[fan] || String(fan),
      area: p[8],
      water_level: waterNames[water] || String(water),
      voice_level: p[10],
      battery_percent: p[12],
      work_time: p[13],
      raw: aa.toString('hex'),
    };
    if (p.length > 17) {
      out.mop_status_code = p[17];
      out.mop_status = mopNames[p[17]!] || String(p[17]);
    }
    if (p.length > 19) out.walk_speed = p[19];
    if (p.length > 25) out.vib_mop = p[25]! !== 0;
    if (p.length > 26) out.electro_water = p[26]! !== 0;
    if (p.length > 29) out.dust_clean_times_setting = p[29];
    if (p.length > 30) out.dust_clean_times_count = p[30];
    if (p.length > 31) out.dust_station_enabled = p[31]! !== 0;
    if (p.length > 32) out.dust_collect_duration = p[32];
    if (p.length > 34) out.extended_flags = p[34];
    // Verified from clean_robotic RESP_0x03_0x32_0x01:
    // aa[45] (p[35]) = [g_oGlobalStatus+77], aa[46] (p[36]) = child_lock ([+78]),
    // aa[47] (p[37]) = child_lock_follow_dnd ([+79])
    if (p.length > 36) out.child_lock = p[36]! !== 0;
    if (p.length > 37) out.child_lock_follow_dnd = p[37]! !== 0;
    return out;
  }

  // Async status push 0x04 / 0x42 (48-byte frame seen on LAN after control)
  if (msgType === 0x04 && p[0] === 0x42 && p.length > 11) {
    const code = p[1]!;
    const functionType = p[2]!;
    const control = p[3]!;
    const mode = p[5]!;
    const fan = p[6]!;
    const water = p[8]!;
    const out: WorkStatus = {
      work_status: workNames[code] || String(code),
      work_status_code: code,
      function_type: functionNames[functionType] || String(functionType),
      control_type: control === 1 ? 'manual' : control === 2 ? 'auto' : String(control),
      work_mode: modeNames[mode] || String(mode),
      fan_level: fanNames[fan] || String(fan),
      area: p[7],
      water_level: waterNames[water] || String(water),
      voice_level: p[9],
      battery_percent: p[11],
      work_time: p.length > 12 ? p[12] : undefined,
      raw: aa.toString('hex'),
    };
    if (p.length > 16) {
      out.mop_status_code = p[16];
      out.mop_status = mopNames[p[16]!] || String(p[16]);
    }
    if (p.length > 18) out.walk_speed = p[18];
    if (p.length > 23) out.vib_mop = p[23]! !== 0;
    if (p.length > 24) out.electro_water = p[24]! !== 0;
    if (p.length > 27) out.dust_clean_times_setting = p[27];
    if (p.length > 28) out.dust_clean_times_count = p[28];
    if (p.length > 29) out.dust_station_enabled = p[29]! !== 0;
    if (p.length > 30) out.dust_collect_duration = p[30];
    if (p.length > 32) out.extended_flags = p[32];
    // Verified from clean_robotic handleMcuMsg0x04_0x42:
    // aa[43] (p[33]) = [+77], aa[44] (p[34]) = child_lock ([+78]), aa[45] (p[35]) = child_lock_follow_dnd ([+79])
    if (p.length > 34) out.child_lock = p[34]! !== 0;
    if (p.length > 35) out.child_lock_follow_dnd = p[35]! !== 0;
    return out;
  }

  return { raw: aa.toString('hex') };
}

function decodeDndAa(aa: Buffer | null | undefined): DndSettings | null {
  const parsed = splitAaBody(aa);
  if (!parsed || !aa) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x32 || p[1] !== 0x05 || p.length < 7) return null;
  return {
    enabled: p[2]! !== 0,
    start_hour: p[3]!,
    start_minute: p[4]!,
    end_hour: p[5]!,
    end_minute: p[6]!,
    raw: aa.toString('hex'),
  };
}

function decodeMultiMapAa(aa: Buffer | null | undefined): MultiMapState | null {
  const parsed = splitAaBody(aa);
  if (!parsed || !aa) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x32 || p[1] !== 0x08 || p.length < 6) return null;
  return {
    multi_house_enabled: p[2]! !== 0,
    active_map_id: p[3]!,
    map_id_bitmask: p[4]!,
    max_maps: p[5]!,
    raw: aa.toString('hex'),
  };
}

/**
 * Decode 0x02 0x22 0x20 reply code from clean_robotic EnableMultiHouseMap:
 * 0 = success, 1 = robot busy (working/paused/returning to dock), 2 = >1 floor map saved.
 */
function decodeSetMultiHouseReplyAa(aa: Buffer | null | undefined): number | null {
  const parsed = splitAaBody(aa);
  if (!parsed) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x02 || p[0] !== 0x22 || p[1] !== 0x20 || p.length < 3) return null;
  return p[2]!;
}

function decodeSaveMapAa(aa: Buffer | null | undefined): boolean | null {
  const parsed = splitAaBody(aa);
  if (!parsed) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x35 || p[1] !== 0x10 || p.length < 3) return null;
  return p[2]! !== 0;
}

function decodeSilentOtaAa(aa: Buffer | null | undefined): boolean | null {
  const parsed = splitAaBody(aa);
  if (!parsed) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x35 || p[1] !== 0x15 || p.length < 3) return null;
  return p[2]! !== 0;
}

function decodeDockPositionAa(aa: Buffer | null | undefined): MapPoint | null {
  const parsed = splitAaBody(aa);
  if (!parsed) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x35 || p[1] !== 0x08 || p.length < 6) return null;
  // Verified live on S8+ (both LAN and Cloud): 03 35 08 returns Big-Endian uint16 grid coords (e.g. 01 69 01 85 = 361, 389 on 801x801 grid)
  return {
    x: p.readUInt16BE(2),
    y: p.readUInt16BE(4),
  };
}

function decodeVirtualWallsAa(aa: Buffer | null | undefined): VirtualWall[] | null {
  const parsed = splitAaBody(aa);
  if (!parsed) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x35 || p[1] !== 0x12 || p.length < 3) return null;
  const count = p[2]!;
  if (count === 0) return [];
  const walls: VirtualWall[] = [];
  // Standard S8+ reply entry is 10 bytes: [id_u8, type_u8, x1_i16le, y1_i16le, x2_i16le, y2_i16le]
  const stride = p.length >= 3 + count * 10 ? 10 : p.length >= 3 + count * 9 ? 9 : 0;
  if (!stride) return walls;
  for (let i = 0; i < count; i++) {
    const off = 3 + i * stride;
    const id = p[off]!;
    if (stride === 10) {
      walls.push({
        id,
        type: p[off + 1]!,
        x1: p.readInt16LE(off + 2),
        y1: p.readInt16LE(off + 4),
        x2: p.readInt16LE(off + 6),
        y2: p.readInt16LE(off + 8),
      });
    } else {
      walls.push({
        id,
        x1: p.readInt16LE(off + 1),
        y1: p.readInt16LE(off + 3),
        x2: p.readInt16LE(off + 5),
        y2: p.readInt16LE(off + 7),
      });
    }
  }
  return walls;
}

function decodeForbiddenZonesAa(aa: Buffer | null | undefined): ForbiddenZone[] | null {
  const parsed = splitAaBody(aa);
  if (!parsed) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x35 || p[1] !== 0x14 || p.length < 3) return null;

  const zones: ForbiddenZone[] = [];
  // Format A (firmware 0x35 0x14): p[2]=1, p[3]=count, then count * 17B [id, 4x(x_i16le, y_i16le)]
  if (p.length >= 4 && p[2] === 1) {
    const count = p[3]!;
    if (count === 0) return [];
    const stride = p.length >= 4 + count * 18 ? 18 : p.length >= 4 + count * 17 ? 17 : 0;
    if (stride) {
      for (let i = 0; i < count; i++) {
        const off = 4 + i * stride;
        const id = p[off]!;
        const ptsStart = off + (stride === 18 ? 2 : 1);
        const pts: [MapPoint, MapPoint, MapPoint, MapPoint] = [
          { x: p.readInt16LE(ptsStart), y: p.readInt16LE(ptsStart + 2) },
          { x: p.readInt16LE(ptsStart + 4), y: p.readInt16LE(ptsStart + 6) },
          { x: p.readInt16LE(ptsStart + 8), y: p.readInt16LE(ptsStart + 10) },
          { x: p.readInt16LE(ptsStart + 12), y: p.readInt16LE(ptsStart + 14) },
        ];
        const xs = pts.map((pt) => pt.x);
        const ys = pts.map((pt) => pt.y);
        zones.push({
          id,
          x1: Math.min(...xs),
          y1: Math.min(...ys),
          x2: Math.max(...xs),
          y2: Math.max(...ys),
          points: pts,
        });
      }
      return zones;
    }
  }

  // Format B fallback: p[2]=count, then count * 9B [id, x1, y1, x2, y2] or count * 10B [id, type, x1, y1, x2, y2]
  const count = p[2]!;
  if (count === 0) return [];
  const stride = p.length >= 3 + count * 10 ? 10 : p.length >= 3 + count * 9 ? 9 : 0;
  if (!stride) return zones;
  for (let i = 0; i < count; i++) {
    const off = 3 + i * stride;
    const coordOff = off + (stride === 10 ? 2 : 1);
    zones.push({
      id: p[off]!,
      x1: p.readInt16LE(coordOff),
      y1: p.readInt16LE(coordOff + 2),
      x2: p.readInt16LE(coordOff + 4),
      y2: p.readInt16LE(coordOff + 6),
    });
  }
  return zones;
}

function decodeWifiInfoAa(aa: Buffer | null | undefined): WifiInfo | null {
  const parsed = splitAaBody(aa);
  if (!parsed || !aa) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x35 || p[1] !== 0x16 || p.length < 8) return null;
  const ip = `${p[2]!}.${p[3]!}.${p[4]!}.${p[5]!}`;
  const rssiRaw = p[6]!;
  const rssi = rssiRaw > 0 ? -rssiRaw : 0;
  const ssidLen = p[7]!;
  const ssid =
    ssidLen > 0 && p.length >= 8 + ssidLen
      ? p.slice(8, 8 + ssidLen).toString('utf8').replace(/[\0\r\n]+$/g, '')
      : '';
  return { ip, rssi, ssid, raw: aa.toString('hex') };
}

function decodeVoicePackAa(aa: Buffer | null | undefined): number | null {
  const parsed = splitAaBody(aa);
  if (!parsed) return null;
  const { msgType, p } = parsed;
  if (msgType !== 0x03 || p[0] !== 0x36 || p.length < 2) return null;
  return p[1]!;
}

function unwrapReplyPackets(packets: Buffer[]): Buffer[] {
  const out: Buffer[] = [];
  for (const p of packets) {
    if (!p) continue;
    if (p[0] === 0xaa) {
      out.push(p);
      continue;
    }
    if (p[0] === 0x5a && p[1] === 0x5a) {
      const rawAa = extractAa(p.slice(40, p.length - 16));
      if (rawAa) {
        out.push(rawAa);
        continue;
      }
      const dec = decryptLanPacketPayload(p);
      const inner = extractAa(dec) || dec;
      if (inner) out.push(inner);
      continue;
    }
    const aa = extractAa(p);
    if (aa) out.push(aa);
  }
  return out;
}

async function openSession(cloud: CloudLanClient, opts: OpenSessionOpts): Promise<LanSession> {
  const log: LogFn = opts.log || (() => {});
  const applianceId = String(opts.applianceId);
  let ip = opts.ip;
  let port = opts.port || DEFAULT_TCP_PORT;
  let deviceId = Number(applianceId);

  if (!ip) {
    const found = await discover({ timeoutMs: opts.timeoutMs || 5000, log });
    const match =
      found.find((d) => String(d.device_id) === applianceId) ||
      (found.filter((d) => d.type === 0xb8).length === 1
        ? found.find((d) => d.type === 0xb8)
        : null);
    if (!match) {
      const b8 = found.filter((d) => d.type === 0xb8);
      if (b8.length > 1) {
        throw new Error(
          'Multiple vacuums on LAN; pass applianceId and/or --ip. Found: ' +
            b8.map((d) => `${d.device_id}@${d.ip_address}`).join(', '),
        );
      }
      throw new Error(
        'Vacuum not found on LAN. Connect to the same Wi‑Fi or pass --ip <robot-ip>',
      );
    }
    ip = match.ip_address;
    port = match.port || DEFAULT_TCP_PORT;
    deviceId = match.device_id as number;
  }

  const keys = await fetchCloudLanKeys(cloud, applianceId);
  const attempts: Array<LanKeyPair & { label: string }> = [];
  for (const [label, pair] of Object.entries(keys)) {
    const p = pair as LanKeyPair | null | undefined;
    if (p && p.token && p.key) attempts.push({ label, ...p });
  }

  let lastErr: unknown = null;
  for (const attempt of attempts) {
    try {
      const { socket, security } = await authenticateV3(
        ip,
        port,
        attempt.token,
        attempt.key,
        log,
      );
      if (opts.lanStatePath) {
        try {
          saveLanDevice(opts.lanStatePath, {
            applianceId,
            deviceId,
            ip,
            port,
            keyMethod: attempt.label,
            token: attempt.token,
            key: attempt.key,
            savedAt: new Date().toISOString(),
          });
        } catch (err) {
          log('failed to save lan state:', errMessage(err));
        }
      }
      return {
        socket,
        security,
        ip,
        port,
        deviceId,
        applianceId,
        keyMethod: attempt.label,
        token: attempt.token,
        key: attempt.key,
      };
    } catch (err) {
      lastErr = err;
      log(`auth method ${attempt.label} failed:`, errMessage(err));
    }
  }
  throw lastErr || new Error('LAN auth failed');
}

/**
 * Normalize / migrate .midea-lan.json.
 * Legacy: single flat device object with token/key.
 * Current: { version: 2, devices: { [applianceId]: device } }
 */
function loadLanStateFile(filePath: string | null | undefined): LanStateFile {
  if (!filePath || !fs.existsSync(filePath)) {
    return { version: 2, devices: {} };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, any>;
  if (!raw || typeof raw !== 'object') {
    return { version: 2, devices: {} };
  }
  if (raw.devices && typeof raw.devices === 'object') {
    return { version: 2, devices: { ...raw.devices } };
  }
  // Legacy single-device file → migrate in memory and rewrite
  if (raw.token && raw.key && raw.applianceId) {
    const id = String(raw.applianceId);
    const state: LanStateFile = {
      version: 2,
      devices: {
        [id]: {
          applianceId: id,
          deviceId: raw.deviceId != null ? raw.deviceId : Number(id),
          ip: raw.ip,
          port: raw.port || DEFAULT_TCP_PORT,
          keyMethod: raw.keyMethod,
          token: raw.token,
          key: raw.key,
          savedAt: raw.savedAt,
        },
      },
    };
    try {
      fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    } catch {
      /* keep in-memory migration even if rewrite fails */
    }
    return state;
  }
  return { version: 2, devices: {} };
}

function getLanDevice(filePath: string, applianceId: string | number): LanDeviceState | null {
  const state = loadLanStateFile(filePath);
  return state.devices[String(applianceId)] || null;
}

function listLanDevices(filePath: string): LanDeviceState[] {
  const state = loadLanStateFile(filePath);
  return Object.values(state.devices);
}

function saveLanDevice(filePath: string, device: LanDeviceState): LanDeviceState {
  const id = String(device.applianceId);
  const state = loadLanStateFile(filePath);
  state.version = 2;
  state.devices[id] = {
    applianceId: id,
    deviceId: device.deviceId != null ? device.deviceId : Number(id),
    ip: device.ip,
    port: device.port || DEFAULT_TCP_PORT,
    keyMethod: device.keyMethod,
    token: device.token,
    key: device.key,
    savedAt: device.savedAt || new Date().toISOString(),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  return state.devices[id]!;
}

function removeLanDevice(filePath: string, applianceId: string | number): boolean {
  const state = loadLanStateFile(filePath);
  const id = String(applianceId);
  const existed = Boolean(state.devices[id]);
  delete state.devices[id];
  fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  return existed;
}

async function openSessionFromState(
  state: LanDeviceState,
  log: LogFn = () => {},
): Promise<LanSession> {
  const { socket, security } = await authenticateV3(
    state.ip,
    state.port || DEFAULT_TCP_PORT,
    state.token,
    state.key,
    log,
  );
  return {
    socket,
    security,
    ip: state.ip,
    port: state.port || DEFAULT_TCP_PORT,
    deviceId: state.deviceId || Number(state.applianceId),
    applianceId: String(state.applianceId),
    keyMethod: state.keyMethod,
    token: state.token,
    key: state.key,
  };
}

async function sendAa(
  session: LanSession,
  aaFrame: Buffer,
  opts: SendOpts = {},
): Promise<Buffer[]> {
  const log: LogFn = opts.log || (() => {});
  const style = opts.style || 'encrypted';
  const packet =
    style === 'encrypted'
      ? buildLanPacket(session.deviceId, aaFrame)
      : buildLanPacketRaw(session.deviceId, aaFrame);
  log('aa', aaFrame.toString('hex'), 'style', style);
  const packets = await sendV3(
    session.socket,
    session.security,
    packet,
    log,
    opts.waitResp !== false,
  );
  return unwrapReplyPackets(packets);
}

async function sendControl(
  session: LanSession,
  aaFrame: Buffer,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  const log: LogFn = options.log || (() => {});
  const style = options.style || 'encrypted';
  const replies = await sendAa(session, aaFrame, {
    log,
    style,
    waitResp: options.waitResp,
  });
  return {
    aa: aaFrame.toString('hex'),
    style,
    replies: replies.map((r) => r && r.toString('hex')),
  };
}

function pickWorkStatus(aas: Buffer[]): WorkStatus | null {
  for (const aa of aas) {
    const st = decodeWorkStatusAa(aa);
    if (st && st.work_status && !st.echo) return st;
  }
  return null;
}

/**
 * Read pending frames for up to `ms`. Returns status if one arrives.
 * Recv timeout = nothing pending (ok). Real close/errors are rethrown.
 */
async function drainUnsolicited(
  socket: Socket,
  security: LocalSecuritySession,
  ms: number,
  log: LogFn,
): Promise<WorkStatus | null> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const waitMs = Math.min(ms, Math.max(50, deadline - Date.now()));
      const raw = await socketRecv(socket, waitMs);
      if (raw.includes(Buffer.from('ERROR'))) {
        throw new Error('LAN device returned ERROR');
      }
      const { packets } = security.decode8370(raw);
      const status = pickWorkStatus(unwrapReplyPackets(packets));
      if (status) return status;
      log('drained unsolicited non-status frame');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('TCP recv timeout')) break;
      throw err;
    }
  }
  return null;
}

async function queryWorkStatus(
  session: LanSession,
  opts: SendOpts = {},
): Promise<WorkStatus | null> {
  const style = opts.style || 'encrypted';
  const log: LogFn = opts.log || (() => {});

  // Do NOT idle-wait after auth: this robot closes TCP within ~300ms if no
  // request is sent. Query immediately; retry on the same session if the first
  // reply is a non-status frame.
  let lastReplies: Buffer[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    if (session.socket.destroyed) {
      throw new Error('TCP connection closed');
    }

    lastReplies = await sendAa(session, buildStatusQueryAa(), { ...opts, style });
    const status = pickWorkStatus(lastReplies);
    if (status) return status;

    // Short follow-up only — status sometimes trails the non-status reply.
    try {
      const trailing = await drainUnsolicited(session.socket, session.security, 200, log);
      if (trailing) return trailing;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Socket died after a useless frame — caller should open a fresh session.
      if (message.includes('closed')) throw err;
      log('trailing drain:', message);
    }

    if (session.socket.destroyed) {
      throw new Error('TCP connection closed');
    }
    if (attempt < 2) {
      log('status query got non-status frame; retrying');
    }
  }

  return lastReplies[0] ? decodeWorkStatusAa(lastReplies[0]) : null;
}

/**
 * Generic AA query helper over an active V3 LAN session:
 * sends `aaFrame`, runs `decoder(aa)` on replies and drains short trailing
 * unsolicited pushes (`0x04`) before retrying.
 */
async function queryAa<T>(
  session: LanSession,
  aaFrame: Buffer,
  decoder: (aa: Buffer) => T | null,
  opts: SendOpts & { attempts?: number } = {},
): Promise<{ value: T | null; rawReplies: string[] }> {
  const style = opts.style || 'encrypted';
  const log: LogFn = opts.log || (() => {});
  const maxAttempts = opts.attempts ?? 2;
  const rawReplies: string[] = [];

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (session.socket.destroyed) {
      throw new Error('TCP connection closed');
    }
    const replies = await sendAa(session, aaFrame, { ...opts, style });
    for (const r of replies) {
      rawReplies.push(r.toString('hex'));
      const decoded = decoder(r);
      if (decoded !== null) {
        return { value: decoded, rawReplies };
      }
    }

    const deadline = Date.now() + 200;
    while (Date.now() < deadline) {
      try {
        const waitMs = Math.min(200, Math.max(50, deadline - Date.now()));
        const raw = await socketRecv(session.socket, waitMs);
        if (raw.includes(Buffer.from('ERROR'))) {
          throw new Error('LAN device returned ERROR');
        }
        const { packets } = session.security.decode8370(raw);
        for (const aa of unwrapReplyPackets(packets)) {
          rawReplies.push(aa.toString('hex'));
          const decoded = decoder(aa);
          if (decoded !== null) {
            return { value: decoded, rawReplies };
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('TCP recv timeout')) break;
        if (message.includes('closed')) throw err;
        log('queryAa trailing drain:', message);
        break;
      }
    }
  }

  return { value: null, rawReplies };
}

async function startCleaning(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(
    session,
    buildWorkStartAa({
      fan: options.fan,
      water: options.water,
      workMode: options.workMode || 'auto',
    }),
    options,
  );
}

async function stopCleaning(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildStopAa(), options);
}

async function pauseCleaning(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildPauseAa(), options);
}

async function resumeCleaning(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildResumeAa(), options);
}

async function returnToDock(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildDockAa(), options);
}

async function manualDust(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildManualDustAa(), options);
}

async function findRobot(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildFindRobotAa(), options);
}

async function setLiveSettings(
  session: LanSession,
  settings: LiveSettingsOptions,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildLiveSettingsAa(settings), options);
}

async function setVolume(
  session: LanSession,
  volume: number,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildSetVolumeAa(volume), options);
}

async function setDnd(
  session: LanSession,
  dnd: DndSettings,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildSetDndAa(dnd), options);
}

async function goToPoint(
  session: LanSession,
  x: number,
  y: number,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildGoToPointAa(x, y), options);
}

async function zoneClean(
  session: LanSession,
  zones: CleanZone[],
  cleanTimes = 1,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildZoneCleanAa(zones, cleanTimes), options);
}

async function roomClean(
  session: LanSession,
  rooms: RoomCleanSpec[],
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildRoomCleanAa(rooms), options);
}

async function setVirtualWalls(
  session: LanSession,
  walls: VirtualWall[],
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildVirtualWallsAa(walls), options);
}

async function setForbiddenZones(
  session: LanSession,
  zones: ForbiddenZone[],
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildForbiddenZonesAa(zones), options);
}

async function setMopForbiddenZones(
  session: LanSession,
  zones: ForbiddenZone[],
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildMopForbiddenZonesAa(zones), options);
}

async function requestMap(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildRequestMapAa(), options);
}

async function rebootDevice(
  session: LanSession,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(session, buildRebootAa(), options);
}

async function queryDnd(session: LanSession, opts: SendOpts = {}): Promise<DndSettings | null> {
  return (await queryAa(session, buildQueryDndAa(), decodeDndAa, opts)).value;
}

async function querySaveMap(session: LanSession, opts: SendOpts = {}): Promise<boolean | null> {
  return (await queryAa(session, buildQuerySaveMapAa(), decodeSaveMapAa, opts)).value;
}

async function queryMultiMap(
  session: LanSession,
  opts: SendOpts = {},
): Promise<MultiMapState | null> {
  return (await queryAa(session, buildQueryMultiMapAa(), decodeMultiMapAa, opts)).value;
}

async function queryDockPosition(
  session: LanSession,
  opts: SendOpts = {},
): Promise<MapPoint | null> {
  return (await queryAa(session, buildQueryDockPositionAa(), decodeDockPositionAa, opts)).value;
}

async function queryVirtualWalls(
  session: LanSession,
  opts: SendOpts = {},
): Promise<VirtualWall[] | null> {
  return (await queryAa(session, buildQueryVirtualWallsAa(), decodeVirtualWallsAa, opts)).value;
}

async function queryForbiddenZones(
  session: LanSession,
  opts: SendOpts = {},
): Promise<ForbiddenZone[] | null> {
  return (await queryAa(session, buildQueryForbiddenZonesAa(), decodeForbiddenZonesAa, opts)).value;
}

async function querySilentOta(session: LanSession, opts: SendOpts = {}): Promise<boolean | null> {
  return (await queryAa(session, buildQuerySilentOtaAa(), decodeSilentOtaAa, opts)).value;
}

async function queryWifiInfo(session: LanSession, opts: SendOpts = {}): Promise<WifiInfo | null> {
  return (await queryAa(session, buildQueryWifiInfoAa(), decodeWifiInfoAa, opts)).value;
}

async function queryVoicePack(session: LanSession, opts: SendOpts = {}): Promise<number | null> {
  return (await queryAa(session, buildQueryVoicePackAa(), decodeVoicePackAa, opts)).value;
}

async function setFanLevel(
  session: LanSession,
  fan: string,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(
    session,
    buildWorkStartAa({
      fan,
      water: options.water || 'off',
      workMode: options.workMode || 'auto',
    }),
    options,
  );
}

async function setWaterLevel(
  session: LanSession,
  water: string,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  return sendControl(
    session,
    buildWorkStartAa({
      fan: options.fan || 'normal',
      water,
      workMode: options.workMode || 'auto',
    }),
    options,
  );
}

function closeSession(session: LanSession | null | undefined): void {
  if (session && session.socket) {
    try {
      session.socket.destroy();
    } catch {
      /* ignore */
    }
  }
}

/**
 * End-to-end probe: discover → cloud keys → auth → optional status query.
 */
async function probeLocal(cloud: CloudLanClient, opts: ProbeOpts): Promise<Record<string, any>> {
  const log: LogFn = opts.log || (() => {});
  const applianceId = String(opts.applianceId);
  const report: Record<string, any> = {
    applianceId,
    discovered: [] as DiscoverDevice[],
    matched: null as DiscoverDevice | null,
    keys: null as Record<string, unknown> | null,
    authAttempts: [] as Array<Record<string, unknown>>,
    statusReplyHex: null as string[] | null,
    statusAaHex: null as Array<string | null> | null,
    ok: false,
    error: null as string | null,
  };

  report.discovered = await discover({
    timeoutMs: opts.timeoutMs || 5000,
    ip: opts.ip,
    log,
  });

  report.matched =
    report.discovered.find((d: DiscoverDevice) => String(d.device_id) === applianceId) ||
    report.discovered.find((d: DiscoverDevice) => d.type === 0xb8) ||
    null;

  if (!report.matched && opts.ip) {
    report.matched = {
      device_id: Number(applianceId),
      ip_address: opts.ip,
      port: DEFAULT_TCP_PORT,
      protocol: 3,
      model: '(manual --ip)',
      sn: '',
      type: 0xb8,
      mac: null,
    };
    log('no discover match; using manual --ip as V3 target');
  }

  report.keys = await fetchCloudLanKeys(cloud, applianceId);
  log(
    'cloud key methods:',
    Object.keys(report.keys).filter((k) => {
      const pair = report.keys[k] as LanKeyPair | undefined;
      return pair && pair.token;
    }),
  );

  if (!report.matched) {
    report.error =
      'No LAN device discovered. Same Wi‑Fi required; try --ip <robot-ip> if you know it.';
    return report;
  }

  const attempts: Array<LanKeyPair & { label: string }> = [];
  for (const [label, pair] of Object.entries(report.keys)) {
    const p = pair as LanKeyPair | null | undefined;
    if (!p || !p.token || !p.key) continue;
    attempts.push({ label, ...p });
  }

  for (const attempt of attempts) {
    const entry: Record<string, unknown> = { label: attempt.label, ok: false, error: null };
    try {
      const { socket, security } = await authenticateV3(
        report.matched.ip_address,
        report.matched.port || DEFAULT_TCP_PORT,
        attempt.token,
        attempt.key,
        log,
      );
      entry.ok = true;
      report.authAttempts.push(entry);
      report.ok = true;
      report.workingKeyMethod = attempt.label;

      if (opts.lanStatePath) {
        try {
          saveLanDevice(opts.lanStatePath, {
            applianceId,
            deviceId: report.matched.device_id || Number(applianceId),
            ip: report.matched.ip_address,
            port: report.matched.port || DEFAULT_TCP_PORT,
            keyMethod: attempt.label,
            token: attempt.token,
            key: attempt.key,
          });
        } catch (err) {
          log('failed to save lan state:', errMessage(err));
        }
      }

      try {
        const aa = buildStatusQueryAa();
        const packet = buildLanPacket(report.matched.device_id || applianceId, aa);
        const packets = await sendV3(socket, security, packet, log);
        report.statusReplyHex = packets.map((p) => p.toString('hex'));
        report.statusAaHex = packets.map((p) => {
          const inner = decryptLanPacketPayload(p);
          return inner ? inner.toString('hex') : null;
        });
      } catch (err) {
        entry.statusError = errMessage(err);
      }

      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      break;
    } catch (err) {
      entry.error = errMessage(err);
      report.authAttempts.push(entry);
    }
  }

  if (!report.ok) {
    report.error =
      'TCP reachable? Auth failed with all token/key pairs. Device may not speak classic LAN V3.';
  }

  return report;
}

const MideaLan = {
  discover,
  fetchCloudLanKeys,
  getUdpId,
  authenticateV3,
  buildLanPacket,
  buildLanPacketRaw,
  buildMdSmartAa,
  buildStatusQueryAa,
  buildWorkStartAa,
  buildStopAa,
  buildPauseAa,
  buildResumeAa,
  buildDockAa,
  buildLiveSettingsAa,
  buildSetDndAa,
  buildSetVolumeAa,
  buildGoToPointAa,
  buildZoneCleanAa,
  buildVirtualWallsAa,
  buildForbiddenZonesAa,
  buildMopForbiddenZonesAa,
  buildSetSaveMapAa,
  buildSetCompleteCleanAa,
  buildSetVibMopAa,
  buildSetMultiHouseAa,
  buildSetElectroWaterAa,
  buildManualDustAa,
  buildSetDustTimesAa,
  buildSetDustDurationAa,
  buildSetSilentOtaAa,
  buildRebootAa,
  buildSetChildLockAa,
  buildSetChildLockFollowDndAa,
  buildRoomCleanAa,
  buildRoomCleanStartAa,
  buildSetLiftDragAa,
  buildSetLdsPrecisionAa,
  buildQuerySettingsAa,
  buildQueryDndAa,
  buildQueryMultiMapAa,
  buildRequestRoomsAa,
  buildRequestMapAa,
  buildFindRobotAa,
  buildQueryDockPositionAa,
  buildQuerySaveMapAa,
  buildQueryVirtualWallsAa,
  buildQueryForbiddenZonesAa,
  buildQuerySilentOtaAa,
  buildQueryWifiInfoAa,
  buildQueryVoicePackAa,
  sendV3,
  sendAa,
  sendControl,
  queryAa,
  openSession,
  openSessionFromState,
  closeSession,
  queryWorkStatus,
  queryDnd,
  querySaveMap,
  queryMultiMap,
  queryDockPosition,
  queryVirtualWalls,
  queryForbiddenZones,
  querySilentOta,
  queryWifiInfo,
  queryVoicePack,
  startCleaning,
  stopCleaning,
  pauseCleaning,
  resumeCleaning,
  returnToDock,
  manualDust,
  findRobot,
  setLiveSettings,
  setVolume,
  setDnd,
  goToPoint,
  zoneClean,
  roomClean,
  setVirtualWalls,
  setForbiddenZones,
  setMopForbiddenZones,
  requestMap,
  rebootDevice,
  setFanLevel,
  setWaterLevel,
  decodeWorkStatusAa,
  decodeDndAa,
  decodeMultiMapAa,
  decodeSetMultiHouseReplyAa,
  decodeSaveMapAa,
  decodeSilentOtaAa,
  decodeDockPositionAa,
  decodeVirtualWallsAa,
  decodeForbiddenZonesAa,
  decodeWifiInfoAa,
  decodeVoicePackAa,
  probeLocal,
  loadLanStateFile,
  getLanDevice,
  listLanDevices,
  saveLanDevice,
  removeLanDevice,
  DEFAULT_KEYS,
  UdpIdMethod,
};

/** Named types available via `import MideaLan = require('./midea-lan')` / namespace merge. */
type _DiscoverDevice = DiscoverDevice;
type _LanDeviceState = LanDeviceState;
type _LanSession = LanSession;
type _LanControlResult = LanControlResult;
type _WorkStatus = WorkStatus;
type _MideaCloudLanClient = MideaCloudLanClient;
type _DndSettings = DndSettings;
type _MultiMapState = MultiMapState;
type _WifiInfo = WifiInfo;
type _LiveSettingsOptions = LiveSettingsOptions;
type _RoomCleanSpec = RoomCleanSpec;

namespace MideaLan {
  export type DiscoverDevice = _DiscoverDevice;
  export type LanDeviceState = _LanDeviceState;
  export type LanSession = _LanSession;
  export type LanControlResult = _LanControlResult;
  export type WorkStatus = _WorkStatus;
  export type MideaCloudLanClient = _MideaCloudLanClient;
  export type DndSettings = _DndSettings;
  export type MultiMapState = _MultiMapState;
  export type WifiInfo = _WifiInfo;
  export type LiveSettingsOptions = _LiveSettingsOptions;
  export type RoomCleanSpec = _RoomCleanSpec;
}

export = MideaLan;
