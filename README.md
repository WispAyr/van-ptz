# Van PTZ Controller

## Overview
Web-based PTZ (Pan/Tilt/Zoom) controller for the BTP ANPR camera system mounted on the enforcement van. Controls the camera via USB serial (MosChip MCS7840 4-port adapter).

**Status:** Pan/Tilt WORKING ✅ | Zoom/Focus/Iris NOT YET RESOLVED ❌

## Hardware

### Camera System
- **Origin:** Ex-British Transport Police (BTP) ANPR level crossing enforcement van
- **Type:** Two identical PTZ camera units with ANPR capability
- **Positioner:** Pan/tilt base controlled via Pelco-D protocol
- **Camera head:** Unknown manufacturer — zoom/focus/iris protocol TBD
- **Note:** There are TWO identical camera setups on the van, each with their own cable pair

### Serial Adapter
- **Device:** MosChip MCS7840 USB-to-4-port serial adapter
- **USB ID:** `9710:7840`
- **Ports:** `/dev/ttyUSB0` through `/dev/ttyUSB3`
- **Connection:** USB Hub (Cypress `04b4:0101`) → MCS7840

### Port Assignments (Current)
| Port | Default Baud | Status | Function |
|------|-------------|--------|----------|
| `/dev/ttyUSB0` | 2400 | ✅ Working | Pan/Tilt (Pelco-D, Address 1) |
| `/dev/ttyUSB1` | 2400 | ❓ Unknown | Unconfirmed |
| `/dev/ttyUSB2` | 19200 | ❓ Unknown | Previously set to 19200 by someone |
| `/dev/ttyUSB3` | 19200 | ❓ Unknown | Previously set to 19200 by someone |

**Note:** USB2 and USB3 were found at 19200 baud (via `stty -F`), suggesting prior use at that speed. This may be significant for identifying the camera head protocol.

### Other USB Devices on the Pi
- `0bda:2832` — Realtek RTL2832U DVB-T (SDR radio dongle)
- `174c:55aa` — ASMedia SATA bridge (SSD)
- `152e:1640` — LG SATA Bridge
- `05e3:0608` — Genesys Logic USB Hub

### Cabling
- **Two serial cables** run from the MCS7840 adapter to the camera
- **Two cables per camera** — one for pan/tilt positioner, one for camera head (zoom/focus/iris)
- Second camera pair cables available but not currently connected
- Physical cable tracing needed to confirm which USB port maps to which function

## Pi Details

### Connection
- **Hostname:** halio
- **User:** wispayr
- **Password:** 1234
- **ZeroTier IP:** 192.168.195.161 (Skynet network `b15644912edba5c9`)
- **Local IPs:** 192.168.1.161 (eth0), 192.168.1.162 (wlan0)
- **SSH from PU2:** 
  ```bash
  sshpass -p '1234' ssh -o KexAlgorithms=curve25519-sha256 -o PreferredAuthentications=password -o PubkeyAuthentication=no wispayr@192.168.195.161
  ```
  ⚠️ **IMPORTANT:** Must use `-o KexAlgorithms=curve25519-sha256` — the default post-quantum kex (`sntrup761x25519-sha512`) causes the SSH connection to hang/timeout on this Pi over ZeroTier.

### Software
- **Node.js:** v20.19.2
- **npm:** 10.8.2
- **User groups:** dialout (serial access ✅), docker, gpio, i2c, spi
- **PM2:** Available (via npx)

## Web App

### Location
- **On Pi:** `~/van-ptz/`
- **Source copy:** `/Users/noc/operations/van-ptz/` (on PU2)
- **PM2 process:** `van-ptz`
- **HTTP port:** 8080

### Access URLs
- Local: `http://192.168.1.161:8080`
- ZeroTier: `http://192.168.195.161:8080`
- On Pi: `http://localhost:8080`

### Architecture
```
Browser (phone/laptop)
    ↓ HTTP
Express server (server.js:8080)
    ↓ serialport library
/dev/ttyUSB0-3 (MCS7840)
    ↓ RS-485/RS-232
Camera positioner + Camera head
```

### Features
1. **Pan/Tilt D-pad** — 8 directions + stop, press-and-hold with touch support
2. **Speed slider** — 1-63 (Pelco-D speed range)
3. **Zoom/Focus/Iris** — Pelco-D controls (for when protocol is confirmed)
4. **VISCA controls** — Separate section with configurable port/baud
5. **Port Configuration** — Change PT/Zoom port, baud rate, camera address
6. **Port Probe** — Test individual ports with pan/zoom commands
7. **Sweep All** — Tries all port/baud/addr combos with Pelco-D + VISCA
8. **Auto-Discover** — Sends ID queries, listens for responses on all ports
9. **Brute Force Zoom** — Nuclear option: tries every known PTZ protocol
10. **Keyboard shortcuts** — Arrow keys for pan/tilt, +/- for zoom, space for stop

### API Endpoints
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/status` | Current config and connection status |
| GET | `/api/ports` | List available serial ports |
| POST | `/api/config` | Update port/baud/address config |
| POST | `/api/ptz/:command` | Send Pelco-D PTZ command |
| POST | `/api/stop` | Stop all movement |
| POST | `/api/raw` | Send raw hex to PT or Zoom port |
| POST | `/api/probe` | Send raw hex to any port (temp open) |
| POST | `/api/visca/:command` | Send VISCA command |
| POST | `/api/ascii` | Send ASCII text command |
| POST | `/api/listen` | Listen for data on a port |
| POST | `/api/discover` | Auto-discover protocol (all ports) |
| POST | `/api/sweep` | Sweep zoom on all port/baud combos |
| POST | `/api/bruteforce` | Try every known protocol |

## What's Been Tried (Zoom)

### Protocols tested (no response on any USB port):
- ✅ **Pelco-D** — addresses 1-4, bauds 2400/4800/9600/19200 → pan/tilt works, zoom doesn't
- ❌ **Pelco-P** — addresses 1-2, bauds 2400/4800/9600/19200
- ❌ **VISCA (Sony)** — addresses 1-3, bauds 9600/19200/38400, with addr set + IF clear
- ❌ **Samsung SCP**
- ❌ **Vicon**
- ❌ **Bosch/Philips Bi-Phase (Allegiant)**
- ❌ **AD Manchester/AD168**
- ❌ **Ernitec**
- ❌ **Dennard 2040/860**
- ❌ **Forward Vision / 360 Vision**
- ❌ **ASCII text commands** (Z+, ZOOM+, ZI, VER, ID, STATUS, ?)
- ❌ **Raw single bytes** (0x20, 0x01)

### Discovery results:
- No responses received from any port at any baud rate
- Camera head appears to be receive-only (no acknowledgement) OR correct cable/protocol not yet found

## Next Steps

### Priority 1: Physical cable tracing
1. Trace which USB port each cable actually connects to
2. The two cables from camera 1 need to be identified:
   - Which one is pan/tilt? (confirmed USB0 works)
   - Which one is camera head? (might not be connected to USB1/2/3)
3. Try cables from camera 2 (second identical camera on van)

### Priority 2: Camera identification
1. Look for **any labels/markings** on the camera head (lens unit)
2. Look for labels on the **positioner** (pan/tilt base)
3. Check inside any junction boxes for wiring labels
4. The "MAV" brand was mentioned — MAV Systems made mobile ANPR units for UK police

### Priority 3: Protocol investigation
1. If physical cable check shows camera head IS connected:
   - Try RS-232 vs RS-485 — the MCS7840 ports may need level conversion
   - Some camera heads need RTS/CTS flow control enabled
   - Try different serial settings: 7-bit, even parity, 2 stop bits
2. Look up MAV Systems camera protocols if branding is confirmed
3. Some camera heads are controlled via **coaxial UTC** (up-the-coax), not serial at all

### Priority 4: Alternative approaches
1. If serial zoom can't be found, consider:
   - Adding a LANC controller if camera has LANC port
   - Motorized zoom via servo on the lens ring
   - IP-based control if camera has network capability

## Deployment

### Update from PU2
```bash
# Copy files
sshpass -p '1234' scp -o KexAlgorithms=curve25519-sha256 -o PreferredAuthentications=password -o PubkeyAuthentication=no /Users/noc/operations/van-ptz/server.js wispayr@192.168.195.161:~/van-ptz/server.js

sshpass -p '1234' scp -o KexAlgorithms=curve25519-sha256 -o PreferredAuthentications=password -o PubkeyAuthentication=no /Users/noc/operations/van-ptz/public/index.html wispayr@192.168.195.161:~/van-ptz/public/index.html

# Restart
sshpass -p '1234' ssh -o KexAlgorithms=curve25519-sha256 -o PreferredAuthentications=password -o PubkeyAuthentication=no wispayr@192.168.195.161 'cd ~/van-ptz && npx pm2 restart van-ptz'
```

### PM2 management on Pi
```bash
npx pm2 status          # Check status
npx pm2 restart van-ptz # Restart
npx pm2 logs van-ptz    # View logs (shows all serial TX/RX)
npx pm2 stop van-ptz    # Stop
```

---
*Created: 2026-02-14*
*Last updated: 2026-02-14*
