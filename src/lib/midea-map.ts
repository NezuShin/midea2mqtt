import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export interface MapPoint {
  x: number;
  y: number;
  /** Optional Midea track point type: 20 = cleaning path, 10 = transit/returning. */
  type?: number;
}

export interface RobotPosition extends MapPoint {
  angle?: number;
  estimated?: boolean;
}

export interface VirtualWall {
  id: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  type?: number;
}

export interface ForbiddenZone {
  id: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Optional 4-corner polygon when read back from 0x03 0x35 0x14. */
  points?: [MapPoint, MapPoint, MapPoint, MapPoint];
}

export interface CleanZone {
  id: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface RobotBorders {
  virtual_walls: VirtualWall[];
  forbidden_zones: ForbiddenZone[];
  mop_forbidden_zones: ForbiddenZone[];
  updatedAt?: string;
}

export interface MapRoom {
  id: number;
  name?: string;
  center?: MapPoint;
  bounds?: { left: number; bottom: number; right: number; top: number };
}

export interface RobotMapSnapshot {
  applianceId: string;
  mapId: number;
  width: number;
  height: number;
  /** Grid resolution in millimeters per pixel (S8+ config.ini default: 50mm). */
  resolutionMm: number;
  originX: number;
  originY: number;
  /**
   * True when world Y increases upward (Midea S8+ `info_map` / `map_zone` convention),
   * while `gridBase64` rows are stored top-to-bottom (`row 0 => y = originY + height - 1`).
   */
  yFlipped?: boolean;
  /**
   * Normalized occupancy grid encoded as base64 bytes (width * height):
   * 0 = unknown, 1 = free floor, 2 = wall/obstacle, 10..250 = room id + 10.
   */
  gridBase64: string;
  dock?: MapPoint | null;
  robot?: RobotPosition | null;
  track: MapPoint[];
  rooms: MapRoom[];
  borders: RobotBorders;
  source: 'cloud' | 'local-file' | 'synthesized';
  updatedAt: string;
  cloudError?: string;
  rawMeta?: Record<string, unknown>;
}

/** Normalize raw Midea S8+ occupancy values (10=wall, 128=unknown, 255=free) to 0/1/2. */
function normalizeOccupancyByte(v: number): number {
  if (v === 10 || v === 0 || v === 1 || v === 254) return 2; // wall / obstacle
  if (v === 255 || v === 250 || v === 200 || (v >= 200 && v <= 255)) return 1; // free floor
  if (v === 128 || v === 127) return 0; // unknown
  if (v < 64) return 2;
  if (v > 190) return 1;
  return 0;
}

/**
 * Try to decompress a zlib or gzip buffer; if not compressed, returns original buffer.
 */
export function maybeDecompress(buf: Buffer): Buffer {
  if (buf.length >= 2) {
    // gzip header 1f 8b
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      try {
        return zlib.gunzipSync(buf);
      } catch {
        // fall through
      }
    }
    // zlib header (78 01 / 78 5e / 78 9c / 78 da)
    if (buf[0] === 0x78 && (buf[1] === 0x01 || buf[1] === 0x5e || buf[1] === 0x9c || buf[1] === 0xda)) {
      try {
        return zlib.inflateSync(buf);
      } catch {
        // fall through
      }
    }
  }
  return buf;
}

/**
 * Parse binary P6 PPM images such as /userdata/logs/app/slam/InitMap.ppm or AreaSide.ppm.
 */
export function parsePpmMap(
  buf: Buffer,
  applianceId: string,
): Partial<RobotMapSnapshot> | null {
  if (buf.length < 16 || buf[0] !== 0x50 || (buf[1] !== 0x36 && buf[1] !== 0x35)) {
    return null;
  }
  const isRgb = buf[1] === 0x36; // P6 vs P5
  let i = 2;
  const tokens: string[] = [];
  while (i < buf.length && tokens.length < 3) {
    // skip whitespace
    while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x09 || buf[i] === 0x0a || buf[i] === 0x0d)) {
      i++;
    }
    if (i < buf.length && buf[i] === 0x23) {
      // comment line
      while (i < buf.length && buf[i] !== 0x0a) i++;
      continue;
    }
    const start = i;
    while (i < buf.length && buf[i] !== 0x20 && buf[i] !== 0x09 && buf[i] !== 0x0a && buf[i] !== 0x0d) {
      i++;
    }
    if (i > start) {
      tokens.push(buf.slice(start, i).toString('ascii'));
    }
  }
  if (tokens.length < 3) return null;
  // skip single whitespace char after maxval
  if (i < buf.length && (buf[i] === 0x0a || buf[i] === 0x20 || buf[i] === 0x0d)) i++;

  const width = parseInt(tokens[0]!, 10);
  const height = parseInt(tokens[1]!, 10);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > 4096 || height > 4096) {
    return null;
  }

  const stride = isRgb ? 3 : 1;
  const expected = width * height * stride;
  if (buf.length - i < expected) return null;

  const grid = Buffer.alloc(width * height);
  for (let p = 0; p < width * height; p++) {
    const off = i + p * stride;
    if (isRgb) {
      const r = buf[off]!;
      const g = buf[off + 1]!;
      const b = buf[off + 2]!;
      // InitMap/AreaSide.ppm: dark/black = obstacle/wall or unknown, gray 127/128 = unknown, white/light = free, colored = robot/path/wall
      if (r === g && g === b) {
        if (r >= 220) grid[p] = 1; // free
        else if (r <= 40) grid[p] = 2; // wall
        else grid[p] = 0; // unknown gray (127/128)
      } else if (r > 200 && g < 80 && b < 80) {
        grid[p] = 2; // highlighted obstacle/boundary
      } else {
        grid[p] = 1; // covered/free
      }
    } else {
      grid[p] = normalizeOccupancyByte(buf[off]!);
    }
  }

  return {
    applianceId,
    mapId: 1,
    width,
    height,
    resolutionMm: 50,
    originX: 0,
    originY: 0,
    gridBase64: grid.toString('base64'),
    source: 'local-file',
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Normalize Midea M7/S8+ `info_map` / `map_zone` inflated pixel buffer into our
 * top-to-bottom grid format:
 *   0 = unknown, 1 = free floor, 2 = wall/obstacle, 11..109 = roomId + 10.
 *
 * Supported Midea S8+/M7 formats:
 * - Room-segmented (`raw[0] === 170`):
 *     0 = unknown, 1..98 = room id, 99/255 = wall/obstacle, 100..199 = free floor/carpet.
 * - Live unsegmented SLAM (`raw[0] !== 170`, all bytes in `0..3`):
 *     0 = unknown, 1 = free floor, 2 (or 3) = wall/obstacle.
 * - Classic grayscale occupancy (e.g. 10=wall, 128=unknown, 255=free).
 *
 * Midea's raw buffer is indexed bottom-to-top (`row 0 => y = bottom`), so we flip
 * rows vertically into top-to-bottom image order (`yFlipped = true`).
 */
function normalizeMideaGridBuffer(raw: Buffer, width: number, height: number): Buffer {
  const isSegmented = raw.length > 0 && raw[0] === 170;
  let isEnumOccupancy = false;
  if (!isSegmented && raw.length > 0) {
    let maxVal = 0;
    const limit = Math.min(raw.length, width * height);
    for (let i = 0; i < limit; i++) {
      const b = raw[i]!;
      if (b > maxVal) maxVal = b;
      if (maxVal > 3) break;
    }
    isEnumOccupancy = maxVal <= 3;
  }

  const out = Buffer.alloc(width * height);
  for (let row = 0; row < height; row++) {
    const dstRow = height - 1 - row; // flip vertically: row 0 = top
    const srcOff = row * width;
    const dstOff = dstRow * width;
    for (let col = 0; col < width; col++) {
      const idx = srcOff + col;
      if (idx >= raw.length) break;
      const v = raw[idx]!;
      if (isSegmented) {
        if (idx === 0 && v === 170) {
          out[dstOff + col] = 0;
        } else if (v === 0) {
          out[dstOff + col] = 0;
        } else if (v === 99 || v === 255) {
          out[dstOff + col] = 2; // wall / obstacle
        } else if (v >= 1 && v <= 98) {
          out[dstOff + col] = Math.min(250, 10 + v); // room id + 10
        } else if (v >= 100 && v <= 199) {
          out[dstOff + col] = 1; // free floor / carpet
        } else {
          out[dstOff + col] = 1;
        }
      } else if (isEnumOccupancy) {
        // Live unsegmented SLAM map: 0 = unknown, 1 = free floor, 2/3 = wall/obstacle
        out[dstOff + col] = v === 0 ? 0 : v === 1 ? 1 : 2;
      } else {
        out[dstOff + col] = normalizeOccupancyByte(v);
      }
    }
  }
  return out;
}

/**
 * Parse official Midea S8+/M7 `info_map` cloud string:
 *   "info_map <ts> <left> <bottom> <right> <top> <zlib+base64>"
 */
export function parseMideaInfoMapString(
  text: string,
  applianceId: string,
  source: 'cloud' | 'local-file' = 'cloud',
): Partial<RobotMapSnapshot> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('info_map ')) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 7) return null;
  const left = parseInt(parts[2]!, 10);
  const bottom = parseInt(parts[3]!, 10);
  const right = parseInt(parts[4]!, 10);
  const top = parseInt(parts[5]!, 10);
  const b64 = parts[6]!;
  if (![left, bottom, right, top].every(Number.isFinite) || right < left || top < bottom) {
    return null;
  }
  const inflated = maybeDecompress(Buffer.from(b64, 'base64'));
  const wPlus = right - left + 1;
  const hPlus = top - bottom + 1;
  const wDiff = right - left;
  const hDiff = top - bottom;
  let width = wPlus;
  let height = hPlus;
  if (inflated.length === wDiff * hDiff) {
    width = wDiff;
    height = hDiff;
  } else if (inflated.length !== wPlus * hPlus) {
    if (inflated.length < wDiff * hDiff) return null;
  }
  const grid = normalizeMideaGridBuffer(inflated, width, height);
  return {
    applianceId,
    mapId: 1,
    width,
    height,
    resolutionMm: 50,
    originX: left,
    originY: bottom,
    yFlipped: true,
    gridBase64: grid.toString('base64'),
    source,
    updatedAt: new Date().toISOString(),
    rawMeta: { format: 'info_map', left, bottom, right, top, segmented: inflated[0] === 170 },
  };
}

/**
 * Parse official Midea S8+/M7 `map_zone` partition string:
 *   "map_zone <w> <h> <left> <bottom> <right> <top> <roomCount> (<id> <l> <b> <r> <t>)* <zlib+base64>"
 */
export function parseMideaPartitionMapString(
  text: string,
  roomNames: Record<string, string> | null | undefined,
  applianceId: string,
  source: 'cloud' | 'local-file' = 'cloud',
): Partial<RobotMapSnapshot> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('map_zone ')) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 9) return null;
  const width = parseInt(parts[1]!, 10);
  const height = parseInt(parts[2]!, 10);
  const left = parseInt(parts[3]!, 10);
  const bottom = parseInt(parts[4]!, 10);
  const right = parseInt(parts[5]!, 10);
  const top = parseInt(parts[6]!, 10);
  const roomCount = parseInt(parts[7]!, 10);
  if (
    ![width, height, left, bottom, right, top, roomCount].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    roomCount < 0
  ) {
    return null;
  }

  const rooms: MapRoom[] = [];
  let idx = 8;
  for (let r = 0; r < roomCount && idx + 4 < parts.length; r++, idx += 5) {
    const id = parseInt(parts[idx]!, 10);
    const rl = parseInt(parts[idx + 1]!, 10);
    const rb = parseInt(parts[idx + 2]!, 10);
    const rr = parseInt(parts[idx + 3]!, 10);
    const rt = parseInt(parts[idx + 4]!, 10);
    if (!Number.isFinite(id)) continue;
    const name = roomNames?.[String(id)] || `Room ${id}`;
    rooms.push({
      id,
      name,
      center: { x: Math.round((rl + rr) / 2), y: Math.round((rb + rt) / 2) },
      bounds: { left: rl, bottom: rb, right: rr, top: rt },
    });
  }

  const b64 = parts[idx];
  let gridBase64: string | undefined;
  let segmented = false;
  if (b64 && b64.length > 16) {
    const inflated = maybeDecompress(Buffer.from(b64, 'base64'));
    if (inflated.length >= width * height) {
      segmented = inflated[0] === 170;
      gridBase64 = normalizeMideaGridBuffer(inflated, width, height).toString('base64');
    }
  }

  return {
    applianceId,
    mapId: 1,
    width,
    height,
    resolutionMm: 50,
    originX: left,
    originY: bottom,
    yFlipped: true,
    ...(gridBase64 ? { gridBase64 } : {}),
    rooms,
    source,
    updatedAt: new Date().toISOString(),
    rawMeta: { format: 'map_zone', left, bottom, right, top, roomCount, segmented },
  };
}

/**
 * Parse Midea cloud `m7/virtual/get` string: `"line x1 y1 x2 y2 ... <mapId>"`.
 */
export function parseMideaCloudVirtualWalls(data: unknown): VirtualWall[] {
  if (typeof data !== 'string') return [];
  let s = data.trim();
  if (!s) return [];
  if (s.startsWith('line ')) s = s.slice(5).trim();
  const nums = (s.match(/-?\d+/g) || []).map((n) => parseInt(n, 10));
  // Trailing single token is mapId when count % 4 === 1
  const usable = nums.length % 4 === 1 ? nums.length - 1 : nums.length;
  const walls: VirtualWall[] = [];
  for (let i = 0; i + 3 < usable && walls.length < 15; i += 4) {
    walls.push({
      id: walls.length + 1,
      x1: nums[i]!,
      y1: nums[i + 1]!,
      x2: nums[i + 2]!,
      y2: nums[i + 3]!,
    });
  }
  return walls;
}

/**
 * Parse Midea cloud `m7/forbidden/get` or `m7/mop/forbidden/get` string:
 * `"forbid_zone x1 y1 x2 y2 ... <mapId>"`.
 */
export function parseMideaCloudForbiddenZones(data: unknown): ForbiddenZone[] {
  if (typeof data !== 'string') return [];
  let s = data.trim();
  if (!s) return [];
  if (s.startsWith('forbid_zone ')) s = s.slice(12).trim();
  const nums = (s.match(/-?\d+/g) || []).map((n) => parseInt(n, 10));
  const usable = nums.length % 4 === 1 ? nums.length - 1 : nums.length;
  const zones: ForbiddenZone[] = [];
  for (let i = 0; i + 3 < usable && zones.length < 15; i += 4) {
    const x1 = nums[i]!;
    const y1 = nums[i + 1]!;
    const x2 = nums[i + 2]!;
    const y2 = nums[i + 3]!;
    zones.push({
      id: zones.length + 1,
      x1: Math.min(x1, x2),
      y1: Math.min(y1, y2),
      x2: Math.max(x1, x2),
      y2: Math.max(y1, y2),
    });
  }
  return zones;
}

/**
 * Parse Midea `iot_node_msmart` zlib+base64 encoded map payload (from cloud map responses
 * or `UserGridMap01.map` / `.map.gz`).
 *
 * Supports:
 * - Official Midea S8+/M7 cloud `"info_map <ts> <left> <bottom> <right> <top> <zlib+base64>"`
 * - Official Midea S8+/M7 partition `"map_zone <w> <h> <left> <bottom> <right> <top> ... <zlib+base64>"`
 * - P5/P6 PPM (`InitMap.ppm` / `AreaSide.ppm`)
 * - Pre-parsed JSON map snapshots
 * - Binary UserGridMap files (header + raw occupancy bytes)
 */
export function parseMideaMapPayload(
  input: Buffer | string,
  applianceId: string,
  source: 'cloud' | 'local-file' = 'cloud',
): Partial<RobotMapSnapshot> | null {
  // 0. Check text-framed Midea cloud strings before attempting base64 decode
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('info_map ')) {
      const parsed = parseMideaInfoMapString(trimmed, applianceId, source);
      if (parsed) return parsed;
    }
    if (trimmed.startsWith('map_zone ')) {
      const parsed = parseMideaPartitionMapString(trimmed, null, applianceId, source);
      if (parsed) return parsed;
    }
  } else if (input.length > 16) {
    const prefix = input.slice(0, 12).toString('ascii');
    if (prefix.startsWith('info_map ')) {
      const parsed = parseMideaInfoMapString(input.toString('utf8'), applianceId, source);
      if (parsed) return parsed;
    }
    if (prefix.startsWith('map_zone ')) {
      const parsed = parseMideaPartitionMapString(input.toString('utf8'), null, applianceId, source);
      if (parsed) return parsed;
    }
  }

  let raw = Buffer.isBuffer(input) ? input : Buffer.from(input, 'base64');
  raw = maybeDecompress(raw);
  if (raw.length < 16) return null;

  // 1. Check PPM format first (InitMap.ppm / AreaSide.ppm)
  const ppm = parsePpmMap(raw, applianceId);
  if (ppm) return ppm;

  // 2. Check JSON format (pre-parsed map snapshot)
  if (raw[0] === 0x7b) {
    try {
      const obj = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (typeof obj.width === 'number' && typeof obj.height === 'number' && typeof obj.gridBase64 === 'string') {
        return {
          applianceId,
          mapId: Number(obj.mapId ?? 1),
          width: obj.width,
          height: obj.height,
          resolutionMm: Number(obj.resolutionMm ?? 50),
          originX: Number(obj.originX ?? 0),
          originY: Number(obj.originY ?? 0),
          yFlipped: Boolean(obj.yFlipped),
          gridBase64: obj.gridBase64,
          dock: (obj.dock as MapPoint | null) ?? null,
          robot: (obj.robot as (MapPoint & { angle?: number }) | null) ?? null,
          track: Array.isArray(obj.track) ? (obj.track as MapPoint[]) : [],
          rooms: Array.isArray(obj.rooms) ? (obj.rooms as MapRoom[]) : [],
          source,
          updatedAt: new Date().toISOString(),
        };
      }
    } catch {
      // not JSON
    }
  }

  // 3. Check raw binary-prefixed `info_map ... \0 <raw grid>` stream
  const headAscii = raw.slice(0, Math.min(256, raw.length)).toString('ascii');
  if (headAscii.startsWith('info_map')) {
    const nulIdx = raw.indexOf(0x00);
    const nlIdx = raw.indexOf(0x0a);
    const sep = nulIdx > 0 && nulIdx < 256 ? nulIdx : nlIdx > 0 && nlIdx < 256 ? nlIdx : -1;
    const headerStr = sep > 0 ? raw.slice(0, sep).toString('ascii') : headAscii;
    const nums = (headerStr.match(/-?\d+/g) || []).map((n) => parseInt(n, 10));
    const payloadStart = sep > 0 ? sep + 1 : 0;
    const payload = raw.slice(payloadStart);
    const dims = findMatchingDims(nums, payload.length);
    if (dims) {
      const grid = Buffer.alloc(dims.width * dims.height);
      for (let i = 0; i < grid.length; i++) {
        grid[i] = normalizeOccupancyByte(payload[i]!);
      }
      return {
        applianceId,
        mapId: 1,
        width: dims.width,
        height: dims.height,
        resolutionMm: 50,
        originX: dims.originX,
        originY: dims.originY,
        gridBase64: grid.toString('base64'),
        source,
        updatedAt: new Date().toISOString(),
        rawMeta: { headerNums: nums },
      };
    }
  }

  // 4. Check raw Midea binary UserGridMap header (common M7/S8+ layouts: 16..64B header + width*height bytes)
  for (const headerSize of [16, 20, 24, 28, 32, 36, 40, 48, 64]) {
    if (raw.length <= headerSize) continue;
    const bodyLen = raw.length - headerSize;
    for (let off = 0; off + 8 <= headerSize; off += 4) {
      const a = raw.readInt32LE(off);
      const b = raw.readInt32LE(off + 4);
      if (a > 8 && b > 8 && a <= 2048 && b <= 2048 && a * b === bodyLen) {
        const grid = Buffer.alloc(bodyLen);
        for (let i = 0; i < bodyLen; i++) {
          grid[i] = normalizeOccupancyByte(raw[headerSize + i]!);
        }
        const ox = off >= 8 ? raw.readInt32LE(0) : 0;
        const oy = off >= 8 ? raw.readInt32LE(4) : 0;
        return {
          applianceId,
          mapId: 1,
          width: a,
          height: b,
          resolutionMm: 50,
          originX: Math.abs(ox) < 20000 ? ox : 0,
          originY: Math.abs(oy) < 20000 ? oy : 0,
          gridBase64: grid.toString('base64'),
          source,
          updatedAt: new Date().toISOString(),
          rawMeta: { headerSize, dimOffset: off },
        };
      }
    }
    for (let off = 0; off + 4 <= headerSize; off += 2) {
      const a = raw.readUInt16LE(off);
      const b = raw.readUInt16LE(off + 2);
      if (a > 8 && b > 8 && a <= 2048 && b <= 2048 && a * b === bodyLen) {
        const grid = Buffer.alloc(bodyLen);
        for (let i = 0; i < bodyLen; i++) {
          grid[i] = normalizeOccupancyByte(raw[headerSize + i]!);
        }
        return {
          applianceId,
          mapId: 1,
          width: a,
          height: b,
          resolutionMm: 50,
          originX: 0,
          originY: 0,
          gridBase64: grid.toString('base64'),
          source,
          updatedAt: new Date().toISOString(),
          rawMeta: { headerSize, dimOffset16: off },
        };
      }
    }
  }

  // 5. Fallback: square grid (Midea default SLAM canvas is 801x801 or power-of-two)
  const side = Math.round(Math.sqrt(raw.length));
  if (side >= 16 && side <= 2048 && side * side === raw.length) {
    const grid = Buffer.alloc(raw.length);
    for (let i = 0; i < raw.length; i++) {
      grid[i] = normalizeOccupancyByte(raw[i]!);
    }
    return {
      applianceId,
      mapId: 1,
      width: side,
      height: side,
      resolutionMm: 50,
      originX: 0,
      originY: 0,
      gridBase64: grid.toString('base64'),
      source,
      updatedAt: new Date().toISOString(),
    };
  }

  return null;
}

function findMatchingDims(
  nums: number[],
  bodyLen: number,
): { width: number; height: number; originX: number; originY: number } | null {
  for (let i = 0; i + 1 < nums.length; i++) {
    const w = nums[i]!;
    const h = nums[i + 1]!;
    if (w > 8 && h > 8 && w <= 2048 && h <= 2048 && w * h === bodyLen) {
      const originX = i >= 2 ? nums[i - 2]! : 0;
      const originY = i >= 2 ? nums[i - 1]! : 0;
      return {
        width: w,
        height: h,
        originX: Math.abs(originX) < 20000 ? originX : 0,
        originY: Math.abs(originY) < 20000 ? originY : 0,
      };
    }
  }
  return null;
}

/**
 * Parse Midea track payload:
 * - Official S8+/M7 cloud `m7/track/whole/get`: zlib+base64 CSV triples `"x,y,type,x,y,type,..."`
 *   (type 20 = cleaning, type 10 = transit/return).
 * - Legacy space-separated `x y` integers, JSON arrays, or binary int16 LE pairs.
 * The last point represents the robot's latest reported position on the map.
 */
export function parseMideaTrackPayload(input: Buffer | string): MapPoint[] {
  let raw = Buffer.isBuffer(input) ? input : Buffer.from(input, 'base64');
  raw = maybeDecompress(raw);
  const points: MapPoint[] = [];

  // Try JSON array of {x,y} or [x,y]
  if (raw.length > 2 && (raw[0] === 0x5b || raw[0] === 0x7b)) {
    try {
      const parsed = JSON.parse(raw.toString('utf8')) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : (parsed as Record<string, unknown>)?.points || (parsed as Record<string, unknown>)?.track;
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (Array.isArray(item) && item.length >= 2) {
            points.push({ x: Number(item[0]), y: Number(item[1]) });
          } else if (item && typeof item === 'object' && 'x' in item && 'y' in item) {
            points.push({ x: Number((item as MapPoint).x), y: Number((item as MapPoint).y) });
          }
        }
        return points;
      }
    } catch {
      // fall through
    }
  }

  const text = raw.toString('ascii').trim();

  // Official S8+/M7 comma-separated triples: "400,400,20,400,399,20,..."
  if (text.includes(',') && /^[\s\d,.-]+$/.test(text)) {
    const nums = text
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((s) => parseInt(s, 10));
    if (nums.length >= 3) {
      for (let i = 0; i + 2 < nums.length; i += 3) {
        const x = nums[i]!;
        const y = nums[i + 1]!;
        const type = nums[i + 2]!;
        if (Number.isFinite(x) && Number.isFinite(y)) {
          points.push({ x, y, type });
        }
      }
      return points;
    }
  }

  // Space-separated integer pairs
  if (/^[\s\dA-Za-z_:-]+$/.test(text)) {
    const nums = (text.match(/-?\d+/g) || []).map((n) => parseInt(n, 10));
    let start = 0;
    if (nums.length > 2 && Math.abs(nums[0]!) > 100000) start = 1;
    for (let i = start; i + 1 < nums.length; i += 2) {
      points.push({ x: nums[i]!, y: nums[i + 1]! });
    }
    return points;
  }

  // Binary int16 LE pairs
  if (raw.length >= 4 && raw.length % 4 === 0) {
    for (let i = 0; i + 3 < raw.length; i += 4) {
      points.push({ x: raw.readInt16LE(i), y: raw.readInt16LE(i + 2) });
    }
  }
  return points;
}

export function createEmptyMapSnapshot(applianceId: string): RobotMapSnapshot {
  // Midea S8+ SLAM workspace is 801x801 grid cells (50mm/cell, center ~400,400)
  const width = 801;
  const height = 801;
  const grid = Buffer.alloc(width * height, 0);
  return {
    applianceId,
    mapId: 1,
    width,
    height,
    resolutionMm: 50,
    originX: 0,
    originY: 0,
    yFlipped: true,
    gridBase64: grid.toString('base64'),
    dock: null,
    robot: null,
    track: [],
    rooms: [],
    borders: {
      virtual_walls: [],
      forbidden_zones: [],
      mop_forbidden_zones: [],
    },
    source: 'synthesized',
    updatedAt: new Date().toISOString(),
  };
}

export function getMapStorePath(mapsDir: string, applianceId: string): string {
  const safeId = String(applianceId).replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(mapsDir, `${safeId}.json`);
}

export function loadCachedMap(mapsDir: string, applianceId: string): RobotMapSnapshot | null {
  const filePath = getMapStorePath(mapsDir, applianceId);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as RobotMapSnapshot;
  } catch {
    return null;
  }
}

export function saveCachedMap(mapsDir: string, snapshot: RobotMapSnapshot): void {
  if (!fs.existsSync(mapsDir)) {
    fs.mkdirSync(mapsDir, { recursive: true });
  }
  const filePath = getMapStorePath(mapsDir, snapshot.applianceId);
  fs.writeFileSync(filePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
}
