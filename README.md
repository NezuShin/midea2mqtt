# midea2mqtt

My vibe-coded tool to control my midea vcr s8+ robot (device type `0xB8`). Inspired by [this project](https://github.com/ndgmedia/homey-midea-vacuum). Theoretically should work with another midea robots. Please contact me at [here](https://discord.com/users/384342831369814017), [here](https://t.me/nezushin) or [here](mailto:nezunezushin@gmail.com) or just open issue if you have issues with another midea robots 

![](./images/example_1.png)



## Suggested setup

1. Register robot via cloud
2. Run this program and setup local connection (performs automatically)
3. Disable internet access for robot forever on your router 

## Requirements

- Node.js 18+ or bun
- MQTT broker
- Same WiFi as the robot for local control
- LAN token cache in `data/.midea-lan.json` (created automatically when cloud discovery runs once)

## Quick start

```bash
npm install
cp data/config.example.json data/config.json
# Edit data/config.json
npm start
```

Other scripts:

| Script | Description |
|--------|-------------|
| `npm start` / `npm run dev` | Run with `tsx` (TypeScript directly) |
| `npm run build` | Compile to `dist/` |
| `npm run start:dist` | Build then run compiled JS |

## Configuration

File: [`data/config.json`](data/config.json) (copy from [`data/config.example.json`](data/config.example.json); JSON5 — comments allowed).

```json5
{
  "account": {
    "email": "you@example.com",
    "password": "secret",
    "country": "US",//Should accept: RU, EU, US
    // false = never call Midea cloud; use LAN cache only
    "connectCloud": true
  },
  "mqtt": {
    "host": "127.0.0.1",
    "port": 1883,
    "username": "",
    "password": "",
    "topicPrefix": "midea2mqtt",
    "retain": true
  },
  // Built-in Web UI (map viewer, virtual walls / forbidden zones, and all robot settings).
  "web": {
    "enabled": true,
    "host": "127.0.0.1",
    "port": 8080
  },
  // Optional overrides for the Midea Robotics M7/S8+ cloud map server (auto-resolved by default).
  // "cloudMap": {
  //   "mapServerUrl": "https://api-ru.mzrobo.com",
  //   "sn8": "75000025"
  // },
  // Status poll intervals in ms. 0 = disabled.
  "cloudQueryInterval": 60000,
  "localQueryInterval": 60000,
  // Log retention days under ./logs. 0 = do not write log files.
  "storLogDays": 30
}
```

## Communication policy

1. Prefer an open LAN session when available.
2. If LAN fails and `connectCloud` is `true`, fall back to cloud.
3. If LAN fails and cloud is disabled, the command errors.

Published messages include:

```json
"midea2mqtt": {
  "communication_type": "local" | "cloud"
}
```

## MQTT topics

Below, `{p}` = `mqtt.topicPrefix` (e.g. `midea2mqtt`), `{id}` = appliance id.

Payloads may use JSON5. Published events use JSON. Retain follows `mqtt.retain`.

### Commands (subscribe / publish to bridge)

#### ` {p}/bridge/command/request-devices `

Refresh device list and try to open LAN sessions.

- With cloud: lists vacuums from the account, then connects LAN per device.
- Without cloud: uses entries from `data/.midea-lan.json`.

Also runs automatically on program start.

Payload: ignored (empty is fine).

Publishes: `{p}/bridge/devices`, then status for each device.

---

#### ` {p}/device/{id}/status/query `

Force a status read (LAN preferred) and publish status.

Payload: ignored.

Publishes: `{p}/device/{id}/status`

---

#### ` {p}/device/{id}/command/start `

Start cleaning. Optional JSON body sets work parameters for this run (you can also adjust fan/water/walk speed live mid-run via `settings/set`).

```json
{ "fan_level": "high", "water_level": "low", "work_mode": "auto" }
```

Typical values:

- `fan_level`: `off` \| `soft` \| `normal` \| `high`
- `water_level`: `off` \| `low` \| `normal` \| `high`
- `work_mode`: `auto` (default, full map) \| `edge` (follow wall) \| `spot` (off-dock only — ignored by firmware while docked)

Mopping: any `water_level` other than `off` selects water-tank mode (`function_type` / `function_mode=waterTanker`). `water_level` alone previously left the robot in dust-box mode, so mopping never engaged. The physical mop tank must still be installed/filled — status `mop: lack_water` means the robot will not mop.

Publishes: `{p}/device/{id}/status`

---

#### ` {p}/device/{id}/command/stop `

Stop cleaning.

---

#### ` {p}/device/{id}/command/dock `

Return to dock / charge.

---

#### ` {p}/device/{id}/command/dust `

Manual dust collection (auto-empty). Works over LAN; cloud fallback via transparent binary when `connectCloud` is true. Dock Bluetooth link must be healthy.

---

#### Additional LAN + Cloud Commands (`{p}/device/{id}/command/+`)

All commands below prefer LAN and automatically fall back to Cloud  when `connectCloud` is `true`:

- `pause` — Pause active cleaning.
- `resume` — Resume paused cleaning.
- `find` — Play "Find My Robot" chime.
- `reboot` — Remote reboot.
- `request-map` — Trigger robot to upload its current map.
- `go-to-point` — Payload `{ "x": 150, "y": 200 }`.
- `zone-clean` — Payload `{ "zones": [{ "id": 1, "x1": 100, "y1": 100, "x2": 220, "y2": 180 }], "clean_times": 1 }`.
- `room-clean` — Payload `{ "rooms": [{ "roomId": 1, "cleanCount": 1, "fan": "normal", "water": "off" }] }` (sets per-room options, then starts room clean).

---

#### ` {p}/device/{id}/settings/query ` & ` {p}/device/{id}/settings/set `

Read or update all robot settings over LAN or Cloud.

Publishes: `{p}/device/{id}/settings`

Supported keys in `settings/set` (any subset may be sent):
- Live power without restart: `fan_level`, `water_level`, `walk_speed`
- Audio & DND: `voice_level` (`0..100`), `dnd` (`{ enabled, start_hour, start_minute, end_hour, end_minute }`)
- Dust station: `dust_clean_times_setting` (`0..10`), `dust_collect_duration` (`5..30`)
- Switches: `vib_mop`, `electro_water`, `lift_drag`, `lds_precision`, `save_map`, `complete_clean`, `multi_house_enabled`, `child_lock`, `child_lock_follow_dnd`, `silent_ota`
  - Note: `multi_house_enabled` can only be changed while the robot is stopped/docked (firmware rejects it while cleaning/paused/returning to dock, or when disabling with >1 saved floor map).

---

#### ` {p}/device/{id}/borders/query ` & ` {p}/device/{id}/borders/set `

Read or push virtual walls, forbidden / no-go zones, and mop-forbidden zones over LAN or Cloud.

```json
{
  "virtual_walls": [{ "id": 1, "x1": 100, "y1": 100, "x2": 220, "y2": 100 }],
  "forbidden_zones": [{ "id": 1, "x1": 150, "y1": 150, "x2": 210, "y2": 210 }],
  "mop_forbidden_zones": [{ "id": 1, "x1": 60, "y1": 180, "x2": 120, "y2": 240 }]
}
```

Publishes: `{p}/device/{id}/borders`

---

#### ` {p}/device/{id}/map/query `

On-demand map sync (never runs automatically): reads local dock position + local borders first, fetches cloud map/rooms/track ONLY when `account.connectCloud` is `true`, and publishes the updated snapshot to `{p}/device/{id}/map`.

---

## Web Interface & HTTP API

When `web.enabled` is `true` (default), open `http://127.0.0.1:8080` in your browser for:
- **Live Map & Robot Position**: displays cached or uploaded occupancy map (supports both room-segmented and unsegmented live SLAM maps), cleaning track, charger dock, and live robot position (local dock when docked; lightweight cloud track `/v1/app2pro/m7/track/whole/get` only when `connectCloud: true` and moving). Full map fetch runs only when you click **Fetch Cloud Map & Sync** or publish `{p}/device/{id}/map/query`.
- **Interactive Border Editor**: visually draw, delete, sync from robot, save to robot, and clear **Virtual Walls**, **Forbidden (No-Go) Zones**, **Mop-Forbidden (No-Mop) Zones**, **Zone Clean** boxes, **Room Clean** selection, and **Go-To-Point** targets.
- **All Robot Settings**: live fan/water/walk speed, voice volume, DND schedule, auto-empty station frequency & duration, vibration mop, electrolyzed water, carpet mop lift, LDS precision, save map, resume after charge, multi-floor maps, child lock, child lock follows DND, silent OTA, Wi-Fi diagnostics, and remote reboot.
- **Themes**: includes Light (white), Dark, and Auto (device theme, enabled by default) modes switchable from the top bar.
- **Embeddable Map Widget (`/widget`)**: clean standalone HTML page showing the map, robot position, charger dock, virtual walls, and forbidden zones — ready to embed via `<iframe>` in dashboards (e.g. Home Assistant, Node-RED, custom panels). Supports `/widget`, `/widget.html`, or `/widget/:id`, plus query options: `device`, `theme=system|light|dark`, `bg=transparent`, `labels=1|0`, `track=1|0`, `grid=1|0`, `legend=1|0`, `status=1|0`, `controls=1|0`, `interactive=1|0`, `poll=<seconds>`.

> **Local-first & Cloud policy:** All data supported over LAN (status, settings, dock coordinates, virtual walls, forbidden zones, and control commands) is always fetched locally over TCP/6444. Cloud endpoints are only contacted when `account.connectCloud` is `true`: lightweight live moving position (`GET /api/devices/:id/position` and `robot_position` on status while non-docked) and on-demand full map fetch (`POST /api/devices/:id/map/refresh` / MQTT `map/query`). When `connectCloud` is `false`, zero cloud calls are made.

HTTP endpoints exposed by the built-in server:

| Method & Path | Description |
|---------------|-------------|
| `GET /`, `GET /widget`, `GET /widget/:id` | Main Web UI and embeddable HTML map widget |
| `GET /api/devices`, `POST /api/devices/refresh` | List / refresh devices and `connectCloud` flag |
| `GET /api/devices/:id/status`, `POST /api/devices/:id/status/refresh` | Cached or live status (includes `robot_position`) |
| `GET /api/devices/:id/position` | Live robot position (local dock when docked; lightweight cloud track if `connectCloud: true` and moving) |
| `GET /api/devices/:id/settings`, `POST /api/devices/:id/settings` | Read or update robot settings |
| `GET /api/devices/:id/borders`, `POST /api/devices/:id/borders` | Sync or save virtual walls, forbidden zones & mop-forbidden zones |
| `GET /api/devices/:id/map`, `POST /api/devices/:id/map/refresh` | Read cached map / trigger on-demand map sync |
| `POST /api/devices/:id/map/upload` | Upload local `.map` / `.map.gz` / `.ppm` / `.json` map file |
| `POST /api/devices/:id/command/:cmd` | Send `start`, `stop`, `pause`, `resume`, `dock`, `dust`, `find`, `reboot`, `request-map`, `go-to-point`, `zone-clean`, `room-clean` |

---

### Events (published by the bridge)

#### ` {p}/bridge/devices `

Array of devices:

```json
[
  {
    "id": "153931628527778",
    "name": "Robot",
    "model": "...",
    "online": true,
    "midea2mqtt": { "communication_type": "local" }
  }
]
```

In local-only mode, `name` may be the appliance id and `model` empty.

---

#### ` {p}/device/{id}/status `

Device status snapshot (fields depend on firmware), plus bridge metadata:

```json
{
  "applianceId": "153931628527778",
  "work_status": "charging_on_dock",
  "work_mode": "auto",
  "fan_level": "normal",
  "water_level": "off",
  "battery_percent": 100,
  "robot_position": {
    "x": 397,
    "y": 396,
    "source": "local-dock"
  },
  "midea2mqtt": {
    "communication_type": "local"
  }
}
```

Example status fields you may see: `work_status`, `work_mode`, `fan_level`, `water_level`, `battery_percent`, `area`, `work_time`, `voice_level`, `mop_status`, `walk_speed`, `vib_mop`, `electro_water`, `child_lock`, `child_lock_follow_dnd`, `dust_station_enabled`, `dust_clean_times_setting`, `dust_clean_times_count`, `dust_collect_duration`, `robot_position` (`source`: `"local-dock"` when docked, `"cloud-track"` when moving with `connectCloud: true`), etc.

Status is also pushed on the poll intervals and after successful commands.

## Topic cheat sheet

| Direction | Topic | Action |
|-----------|--------|--------|
| in | `{p}/bridge/command/request-devices` | List devices + try LAN |
| in | `{p}/device/{id}/status/query` | Force status |
| in | `{p}/device/{id}/command/start` | Start clean (optional JSON settings) |
| in | `{p}/device/{id}/command/stop` | Stop |
| in | `{p}/device/{id}/command/dock` | Dock (Will not activeate dust collection automatically) |
| in | `{p}/device/{id}/command/dust` | Dust collection |
| in | `{p}/device/{id}/command/pause` | Pause cleaning |
| in | `{p}/device/{id}/command/resume` | Resume cleaning |
| in | `{p}/device/{id}/command/find` | Play Find My Robot chime |
| in | `{p}/device/{id}/command/reboot` | Remote reboot |
| in | `{p}/device/{id}/command/go-to-point` | Go to `(x, y)` |
| in | `{p}/device/{id}/command/zone-clean` | Rectangular zone clean |
| in | `{p}/device/{id}/command/room-clean` | Room-by-room clean |
| in | `{p}/device/{id}/command/request-map` | Request map upload push |
| in | `{p}/device/{id}/settings/query` | Query all robot settings |
| in | `{p}/device/{id}/settings/set` | Update robot settings (JSON) |
| in | `{p}/device/{id}/borders/query` | Query virtual walls & forbidden zones |
| in | `{p}/device/{id}/borders/set` | Save virtual walls / no-go / no-mop zones |
| in | `{p}/device/{id}/map/query` | Refresh & publish map snapshot |
| out | `{p}/bridge/devices` | Device list |
| out | `{p}/device/{id}/status` | Status |
| out | `{p}/device/{id}/settings` | Full robot settings |
| out | `{p}/device/{id}/borders` | Virtual walls & forbidden zones |
| out | `{p}/device/{id}/map` | Map snapshot (grid, dock, robot, borders) |

## Logs

Written under `./logs/` as daily rotated files (`midea2mqtt-YYYY-MM-DD.log`) when `storLogDays` > 0. `0` disables file logging (console only).

