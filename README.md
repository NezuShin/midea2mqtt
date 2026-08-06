# midea2mqtt

My ai-generated tool to control my midea vcr s8+ robot (device type `0xB8`). Inspired by [this project](https://github.com/ndgmedia/homey-midea-vacuum). Theoretically should work with another midea robots. Please contact me at [here](https://discord.com/users/384342831369814017), [here](https://t.me/nezushin) or [here](mailto:nezunezushin@gmail.com) or just open issue if you have issues with another midea robots 


## Suggested setup

1. Register robot via cloud
2. Run this program and setup local connection (performs automatically)
3. Disable internet access for robot forever on your router 

## Requirements

- Node.js 18+ or bun
- MQTT broker
- Same Wi‑Fi as the robot for local control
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

Start cleaning. Optional JSON body sets work parameters for this run (fan/water share the protocol “start work” frame, so there is no separate settings topic).

Empty / omitted fields keep the current device values from status. Hardcoded fallbacks only if status has no value: `fan_level=normal`, `water_level=off`, `work_mode=auto`.

```json
{ "fan_level": "high", "water_level": "low", "work_mode": "auto" }
```

Typical values:

- `fan_level`: `soft` \| `normal` \| `high` (also `off` / `low` / `max` on some firmwares)
- `water_level`: `off` \| `low` \| `normal` \| `high`
- `work_mode`: e.g. `auto`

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

Manual dust collection (auto-empty). Works over LAN; cloud fallback only if `connectCloud` is true. Dock Bluetooth link must be healthy.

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
  "work_status": "charge",
  "fan_level": "normal",
  "water_level": "off",
  "battery_percent": "100",
  "midea2mqtt": {
    "communication_type": "local"
  }
}
```

Example status fields you may see: `work_status`, `work_mode`, `fan_level`, `water_level`, `battery_percent`, `area`, `work_time`, `voice_level`, `error_desc`, mop/sensor flags, etc.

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
| out | `{p}/bridge/devices` | Device list |
| out | `{p}/device/{id}/status` | Status |

## Logs

Written under `./logs/` as daily rotated files (`midea2mqtt-YYYY-MM-DD.log`) when `storLogDays` > 0. `0` disables file logging (console only).

