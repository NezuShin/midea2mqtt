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
  control_type?: string | number;
  work_mode?: string | number;
  fan_level?: string | number;
  water_level?: string | number;
  area?: number;
  battery_percent?: number;
  work_time?: number;
  echo?: boolean;
  raw?: string;
  [key: string]: unknown;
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
): Promise<Buffer[]> {
  const framed = security.encode8370(lanPacket, MSGTYPE_ENCRYPTED_REQUEST);
  log('v3 send', framed.toString('hex').slice(0, 80) + '...');
  socket.write(framed);
  const raw = await socketRecv(socket);
  log('v3 recv', raw.toString('hex').slice(0, 80) + '...');
  if (raw.includes(Buffer.from('ERROR'))) {
    throw new Error('LAN device returned ERROR for command');
  }
  const { packets } = security.decode8370(raw);
  return packets;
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
  const FAN: Record<string, number> = { off: 0, soft: 1, low: 1, normal: 2, high: 3 };
  const WATER: Record<string, number> = { off: 0, low: 1, normal: 2, high: 3 };
  // plugin work_mode names; cloud Lua default is arc when work_mode omitted
  const CLEAN: Record<string, number> = {
    arc: 2,
    auto: 8,
    random: 1,
    edge: 3,
    area: 10,
    // Some firmwares expose mop modes as work_mode strings (cloud); LAN uses
    // function_type below. Keep aliases so callers can pass either.
    mop: 8,
    sweep: 8,
    sweep_and_mop: 8,
    sweep_then_mop: 8,
  };
  const fanKey = options.fan;
  const waterKey = options.water;
  const modeKey = options.workMode;
  const fan = fanKey != null && FAN[fanKey] != null ? FAN[fanKey]! : FAN.normal!;
  const water = waterKey != null && WATER[waterKey] != null ? WATER[waterKey]! : WATER.off!;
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

/** Plugin cmdManualDust — h([2,34,{key:11,val:37},{key:12,val:1}]) */
function buildManualDustAa(): Buffer {
  return buildMdSmartAa(0x02, [0x22, 0x25, 0x01]);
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

function decodeWorkStatusAa(aa: Buffer | null | undefined): WorkStatus | null {
  if (!aa || aa.length < 12) return null;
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
    8: 'auto',
    10: 'area',
  };

  // Ignore pure SETTING echoes (msgType 0x02) — not status
  let base = 0;
  if (aa[9] === 0x01) base = 1;
  const msgType = aa[9 + base]!;
  if (msgType === 0x02) {
    return { raw: aa.toString('hex'), echo: true };
  }

  const p = aa.slice(10 + base);

  // Query reply 0x03 / 0x32 / 0x01
  // Layout matches Valetudo legacy multi-one status (payload starts at 0x32 0x01).
  if (msgType === 0x03 && p[0] === 0x32 && p[1] === 0x01) {
    const code = p[2]!;
    const functionType = p[3]!;
    const control = p[4]!;
    const mode = p[6]!;
    const fan = p[7]!;
    const water = p[9]!;
    const functionNames: Record<number, string> = {
      0: 'dustBox',
      1: 'waterTanker',
    };
    return {
      work_status: workNames[code] || String(code),
      work_status_code: code,
      function_type: functionNames[functionType] || String(functionType),
      control_type: control === 1 ? 'manual' : control === 2 ? 'auto' : String(control),
      work_mode: modeNames[mode] || String(mode),
      fan_level: fanNames[fan] || String(fan),
      area: p[8],
      water_level: waterNames[water] || String(water),
      battery_percent: p[12],
      work_time: p[13],
      raw: aa.toString('hex'),
    };
  }

  // Async status push 0x04 / 0x42 (seen on LAN after control)
  if (msgType === 0x04 && p[0] === 0x42 && p.length > 11) {
    const code = p[1]!;
    return {
      work_status: workNames[code] || String(code),
      work_status_code: code,
      battery_percent: p[11],
      raw: aa.toString('hex'),
    };
  }

  return { raw: aa.toString('hex') };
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
  const packets = await sendV3(session.socket, session.security, packet, log);
  return unwrapReplyPackets(packets);
}

async function sendControl(
  session: LanSession,
  aaFrame: Buffer,
  options: ControlOptions = {},
): Promise<LanControlResult> {
  const log: LogFn = options.log || (() => {});
  const style = options.style || 'encrypted';
  const replies = await sendAa(session, aaFrame, { log, style });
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
  buildStatusQueryAa,
  buildWorkStartAa,
  buildStopAa,
  buildDockAa,
  buildManualDustAa,
  sendV3,
  sendAa,
  sendControl,
  openSession,
  openSessionFromState,
  closeSession,
  queryWorkStatus,
  startCleaning,
  stopCleaning,
  returnToDock,
  manualDust,
  setFanLevel,
  setWaterLevel,
  decodeWorkStatusAa,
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

namespace MideaLan {
  export type DiscoverDevice = _DiscoverDevice;
  export type LanDeviceState = _LanDeviceState;
  export type LanSession = _LanSession;
  export type LanControlResult = _LanControlResult;
  export type WorkStatus = _WorkStatus;
  export type MideaCloudLanClient = _MideaCloudLanClient;
}

export = MideaLan;
