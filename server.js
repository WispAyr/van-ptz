const express = require('express');
const { SerialPort } = require('serialport');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- Config ---
const CONFIG = {
  ptPort: process.env.PT_PORT || '/dev/ttyUSB0',
  ptBaud: parseInt(process.env.PT_BAUD || '2400'),
  zoomPort: process.env.ZOOM_PORT || '/dev/ttyUSB1',
  zoomBaud: parseInt(process.env.ZOOM_BAUD || '2400'),
  cameraAddr: parseInt(process.env.CAM_ADDR || '1'),
  httpPort: parseInt(process.env.HTTP_PORT || '8080'),
};

let ptSerial = null;
let zoomSerial = null;

// --- Pelco-D Protocol ---
// Frame: FF ADDR CMD1 CMD2 DATA1 DATA2 CHECKSUM
// Checksum = (ADDR + CMD1 + CMD2 + DATA1 + DATA2) % 256

function pelcoD(addr, cmd1, cmd2, data1, data2) {
  const checksum = (addr + cmd1 + cmd2 + data1 + data2) & 0xFF;
  return Buffer.from([0xFF, addr, cmd1, cmd2, data1, data2, checksum]);
}

// Pan/Tilt commands
const CMDS = {
  // Pan/Tilt
  stop:       (addr, speed) => pelcoD(addr, 0x00, 0x00, 0x00, 0x00),
  right:      (addr, speed) => pelcoD(addr, 0x00, 0x02, speed, 0x00),
  left:       (addr, speed) => pelcoD(addr, 0x00, 0x04, speed, 0x00),
  up:         (addr, speed) => pelcoD(addr, 0x00, 0x08, 0x00, speed),
  down:       (addr, speed) => pelcoD(addr, 0x00, 0x10, 0x00, speed),
  upRight:    (addr, speed) => pelcoD(addr, 0x00, 0x0A, speed, speed),
  upLeft:     (addr, speed) => pelcoD(addr, 0x00, 0x0C, speed, speed),
  downRight:  (addr, speed) => pelcoD(addr, 0x00, 0x12, speed, speed),
  downLeft:   (addr, speed) => pelcoD(addr, 0x00, 0x14, speed, speed),
  // Zoom
  zoomIn:     (addr, speed) => pelcoD(addr, 0x00, 0x20, 0x00, 0x00),
  zoomOut:    (addr, speed) => pelcoD(addr, 0x00, 0x40, 0x00, 0x00),
  // Focus
  focusNear:  (addr, speed) => pelcoD(addr, 0x01, 0x00, 0x00, 0x00),
  focusFar:   (addr, speed) => pelcoD(addr, 0x00, 0x80, 0x00, 0x00),
  // Iris
  irisOpen:   (addr, speed) => pelcoD(addr, 0x02, 0x00, 0x00, 0x00),
  irisClose:  (addr, speed) => pelcoD(addr, 0x04, 0x00, 0x00, 0x00),
};

// --- VISCA Protocol ---
// VISCA commands for camera control (Sony protocol, common on camera heads)
// Address byte: 0x81 = camera 1, 0x82 = camera 2, etc.
function viscaCmd(addr, ...payload) {
  // VISCA: 8X ... FF  where X = address (1-7)
  const header = 0x80 | (addr & 0x07);
  return Buffer.from([header, ...payload, 0xFF]);
}

const VISCA = {
  zoomIn:    (addr) => viscaCmd(addr, 0x01, 0x04, 0x07, 0x02),  // zoom tele standard
  zoomOut:   (addr) => viscaCmd(addr, 0x01, 0x04, 0x07, 0x03),  // zoom wide standard
  zoomInFast:(addr) => viscaCmd(addr, 0x01, 0x04, 0x07, 0x27),  // zoom tele speed 7
  zoomOutFast:(addr)=> viscaCmd(addr, 0x01, 0x04, 0x07, 0x37),  // zoom wide speed 7
  zoomStop:  (addr) => viscaCmd(addr, 0x01, 0x04, 0x07, 0x00),  // zoom stop
  focusNear: (addr) => viscaCmd(addr, 0x01, 0x04, 0x08, 0x03),  // focus near
  focusFar:  (addr) => viscaCmd(addr, 0x01, 0x04, 0x08, 0x02),  // focus far
  focusStop: (addr) => viscaCmd(addr, 0x01, 0x04, 0x08, 0x00),  // focus stop
  focusAuto: (addr) => viscaCmd(addr, 0x01, 0x04, 0x38, 0x02),  // autofocus on
  focusManual:(addr)=> viscaCmd(addr, 0x01, 0x04, 0x38, 0x03),  // autofocus off
  irisOpen:  (addr) => viscaCmd(addr, 0x01, 0x04, 0x0B, 0x02),  // iris up
  irisClose: (addr) => viscaCmd(addr, 0x01, 0x04, 0x0B, 0x03),  // iris down
  irisStop:  (addr) => viscaCmd(addr, 0x01, 0x04, 0x0B, 0x00),  // iris stop
  addrSet:   ()     => Buffer.from([0x88, 0x30, 0x01, 0xFF]),    // address set broadcast
  ifClear:   (addr) => viscaCmd(addr, 0x01, 0x00, 0x01),         // IF clear
};

// --- Serial port management ---
function openPort(portPath, baud, label) {
  return new Promise((resolve, reject) => {
    try {
      const port = new SerialPort({ path: portPath, baudRate: baud, autoOpen: false });
      port.open((err) => {
        if (err) {
          console.error(`[${label}] Failed to open ${portPath}@${baud}: ${err.message}`);
          resolve(null);
        } else {
          console.log(`[${label}] Opened ${portPath} @ ${baud} baud`);
          resolve(port);
        }
      });
    } catch (e) {
      console.error(`[${label}] Error: ${e.message}`);
      resolve(null);
    }
  });
}

function sendCmd(port, label, cmdBuf) {
  if (!port || !port.isOpen) {
    return { ok: false, error: `${label} port not open` };
  }
  port.write(cmdBuf);
  const hex = cmdBuf.toString('hex').toUpperCase().match(/../g).join(' ');
  console.log(`[${label}] TX: ${hex}`);
  return { ok: true, sent: hex };
}

// --- API Routes ---

// Status
app.get('/api/status', (req, res) => {
  res.json({
    config: CONFIG,
    ptConnected: ptSerial?.isOpen || false,
    zoomConnected: zoomSerial?.isOpen || false,
  });
});

// List available serial ports
app.get('/api/ports', async (req, res) => {
  try {
    const list = await SerialPort.list();
    res.json(list);
  } catch (e) {
    res.json({ error: e.message });
  }
});

// Reconnect with new settings
app.post('/api/config', async (req, res) => {
  const { ptPort, ptBaud, zoomPort, zoomBaud, cameraAddr } = req.body;
  
  // Close existing
  if (ptSerial?.isOpen) ptSerial.close();
  if (zoomSerial?.isOpen) zoomSerial.close();
  
  if (ptPort) CONFIG.ptPort = ptPort;
  if (ptBaud) CONFIG.ptBaud = parseInt(ptBaud);
  if (zoomPort) CONFIG.zoomPort = zoomPort;
  if (zoomBaud) CONFIG.zoomBaud = parseInt(zoomBaud);
  if (cameraAddr) CONFIG.cameraAddr = parseInt(cameraAddr);
  
  ptSerial = await openPort(CONFIG.ptPort, CONFIG.ptBaud, 'PT');
  zoomSerial = await openPort(CONFIG.zoomPort, CONFIG.zoomBaud, 'ZOOM');
  
  res.json({
    config: CONFIG,
    ptConnected: ptSerial?.isOpen || false,
    zoomConnected: zoomSerial?.isOpen || false,
  });
});

// Send raw hex to a specific port (for testing)
app.post('/api/raw', (req, res) => {
  const { port, hex } = req.body; // port: 'pt' or 'zoom', hex: 'FF 01 00 02 20 00 23'
  const target = port === 'zoom' ? zoomSerial : ptSerial;
  const label = port === 'zoom' ? 'ZOOM' : 'PT';
  try {
    const buf = Buffer.from(hex.replace(/\s/g, ''), 'hex');
    res.json(sendCmd(target, label, buf));
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

// Send raw hex to ANY ttyUSB port (for discovery)
app.post('/api/probe', async (req, res) => {
  const { portPath, baud, hex } = req.body;
  let tempPort = null;
  try {
    tempPort = await openPort(portPath, parseInt(baud || 2400), 'PROBE');
    if (!tempPort) return res.json({ ok: false, error: 'Could not open port' });
    const buf = Buffer.from(hex.replace(/\s/g, ''), 'hex');
    const result = sendCmd(tempPort, 'PROBE', buf);
    // Wait a beat then close
    setTimeout(() => { try { tempPort.close(); } catch(e){} }, 500);
    res.json(result);
  } catch (e) {
    if (tempPort) try { tempPort.close(); } catch(e2){}
    res.json({ ok: false, error: e.message });
  }
});

// PTZ command
app.post('/api/ptz/:command', (req, res) => {
  const { command } = req.params;
  const speed = parseInt(req.body.speed || '32');
  const addr = CONFIG.cameraAddr;
  
  if (!CMDS[command]) {
    return res.status(400).json({ error: `Unknown command: ${command}` });
  }
  
  const cmdBuf = CMDS[command](addr, speed);
  
  // Route zoom/focus/iris commands to zoom port, everything else to PT port
  const isZoomCmd = ['zoomIn', 'zoomOut', 'focusNear', 'focusFar', 'irisOpen', 'irisClose'].includes(command);
  const target = isZoomCmd ? zoomSerial : ptSerial;
  const label = isZoomCmd ? 'ZOOM' : 'PT';
  
  // If zoom port isn't open, try PT port as fallback (some cameras use single port)
  const fallback = isZoomCmd && (!target || !target.isOpen) ? ptSerial : null;
  
  let result = sendCmd(target, label, cmdBuf);
  if (!result.ok && fallback) {
    result = sendCmd(fallback, 'PT(fallback)', cmdBuf);
  }
  
  res.json({ command, ...result });
});

// Auto-sweep: try zoom on every port/baud/addr combo (Pelco + VISCA)
app.post('/api/sweep', async (req, res) => {
  const bauds = [2400, 4800, 9600, 19200];
  const addrs = [1, 2, 3, 4];
  const ports = ['/dev/ttyUSB0', '/dev/ttyUSB1', '/dev/ttyUSB2', '/dev/ttyUSB3'];
  const results = [];
  
  // Different zoom command variants
  const zoomCmds = {
    'pelcoD-zoomIn':     (a) => pelcoD(a, 0x00, 0x20, 0x00, 0x00),
    'pelcoD-zoomIn-spd': (a) => pelcoD(a, 0x00, 0x20, 0x00, 0x33),
    'pelcoP-zoomIn':     (a) => {
      const xor = a ^ 0x00 ^ 0x20 ^ 0x00 ^ 0x00;
      return Buffer.from([0xA0, a, 0x00, 0x20, 0x00, 0x00, 0xAF, xor]);
    },
    'visca-zoomIn':      (a) => VISCA.zoomIn(a),
    'visca-zoomInFast':  (a) => VISCA.zoomInFast(a),
  };
  
  const stopCmds = {
    'pelcoD': (a) => pelcoD(a, 0x00, 0x00, 0x00, 0x00),
    'visca':  (a) => VISCA.zoomStop(a),
  };
  
  for (const portPath of ports) {
    for (const baud of bauds) {
      let tempPort = null;
      try {
        tempPort = await openPort(portPath, baud, 'SWEEP');
        if (!tempPort) continue;
        
        // Try VISCA address set first (wakes up VISCA devices)
        tempPort.write(VISCA.addrSet());
        await new Promise(r => setTimeout(r, 200));
        
        for (const addr of addrs) {
          for (const [name, cmdFn] of Object.entries(zoomCmds)) {
            const buf = cmdFn(addr);
            tempPort.write(buf);
            const hex = buf.toString('hex').toUpperCase().match(/../g).join(' ');
            results.push({ port: portPath, baud, addr, cmd: name, hex });
            console.log(`[SWEEP] ${portPath}@${baud} addr=${addr} ${name}: ${hex}`);
            
            // Hold for 1.5s so zoom is visible
            await new Promise(r => setTimeout(r, 1500));
            
            // Send both stop types
            for (const [sname, sFn] of Object.entries(stopCmds)) {
              tempPort.write(sFn(addr));
            }
            await new Promise(r => setTimeout(r, 300));
          }
        }
        
        try { tempPort.close(); } catch(e) {}
      } catch (e) {
        if (tempPort) try { tempPort.close(); } catch(e2) {}
      }
    }
  }
  
  res.json({ tested: results.length, results });
});

// Listen/sniff on a port for incoming data
app.post('/api/listen', async (req, res) => {
  const { portPath, baud, duration } = req.body;
  const baudRate = parseInt(baud || 9600);
  const listenMs = parseInt(duration || 5000);
  
  let tempPort = null;
  const received = [];
  
  try {
    tempPort = await openPort(portPath, baudRate, 'LISTEN');
    if (!tempPort) return res.json({ ok: false, error: 'Could not open port' });
    
    tempPort.on('data', (data) => {
      const hex = data.toString('hex').toUpperCase().match(/../g).join(' ');
      const ascii = data.toString('ascii').replace(/[^\x20-\x7E]/g, '.');
      received.push({ hex, ascii, time: Date.now() });
      console.log(`[LISTEN ${portPath}] RX: ${hex} | ${ascii}`);
    });
    
    // Wait for duration
    await new Promise(r => setTimeout(r, listenMs));
    
    try { tempPort.close(); } catch(e) {}
    res.json({ ok: true, port: portPath, baud: baudRate, duration: listenMs, received });
  } catch (e) {
    if (tempPort) try { tempPort.close(); } catch(e2) {}
    res.json({ ok: false, error: e.message });
  }
});

// Send ASCII text command to a port (for camera heads that use text protocols)
app.post('/api/ascii', async (req, res) => {
  const { portPath, baud, text, cr, lf } = req.body;
  const baudRate = parseInt(baud || 9600);
  
  let tempPort = null;
  const received = [];
  
  try {
    tempPort = await openPort(portPath, baudRate, 'ASCII');
    if (!tempPort) return res.json({ ok: false, error: 'Could not open port' });
    
    tempPort.on('data', (data) => {
      const hex = data.toString('hex').toUpperCase().match(/../g).join(' ');
      const ascii = data.toString('ascii').replace(/[^\x20-\x7E]/g, '.');
      received.push({ hex, ascii });
    });
    
    // Build command with optional CR/LF
    let cmd = text;
    if (cr) cmd += '\r';
    if (lf) cmd += '\n';
    
    tempPort.write(cmd);
    console.log(`[ASCII ${portPath}] TX: ${text}`);
    
    // Wait for response
    await new Promise(r => setTimeout(r, 2000));
    
    try { tempPort.close(); } catch(e) {}
    res.json({ ok: true, sent: text, received });
  } catch (e) {
    if (tempPort) try { tempPort.close(); } catch(e2) {}
    res.json({ ok: false, error: e.message });
  }
});

// Probe all ports — send a query and listen for response on each
app.post('/api/discover', async (req, res) => {
  const ports = ['/dev/ttyUSB0', '/dev/ttyUSB1', '/dev/ttyUSB2', '/dev/ttyUSB3'];
  const bauds = [2400, 4800, 9600, 19200, 38400];
  const results = [];
  
  // Common identification/query commands across protocols
  const queries = [
    { name: 'VISCA-inquiry', hex: '81 09 04 00 FF' },           // VISCA zoom position inquiry
    { name: 'VISCA-version', hex: '81 09 00 02 FF' },           // VISCA device info
    { name: 'VISCA-addrset', hex: '88 30 01 FF' },              // VISCA address set
    { name: 'ASCII-CR', hex: '0D' },                             // Just a CR
    { name: 'ASCII-CRLF', hex: '0D 0A' },                       // CR+LF
    { name: 'ASCII-?', hex: '3F 0D' },                           // ?<CR>
    { name: 'ASCII-VER', hex: '56 45 52 0D' },                   // VER<CR>
    { name: 'ASCII-ID', hex: '49 44 0D' },                       // ID<CR>
    { name: 'ASCII-STATUS', hex: '53 54 41 54 55 53 0D' },       // STATUS<CR>
    { name: 'Bosch-Osrd', hex: 'A0 01 00 00 00 00 AF 01' },     // Bosch Bi-Phase
  ];
  
  for (const portPath of ports) {
    for (const baud of bauds) {
      let tempPort = null;
      const portResults = [];
      
      try {
        tempPort = await openPort(portPath, baud, 'DISCOVER');
        if (!tempPort) continue;
        
        const received = [];
        tempPort.on('data', (data) => {
          const hex = data.toString('hex').toUpperCase().match(/../g).join(' ');
          const ascii = data.toString('ascii').replace(/[^\x20-\x7E]/g, '.');
          received.push({ hex, ascii, time: Date.now() });
        });
        
        // Listen for any unsolicited data first
        await new Promise(r => setTimeout(r, 500));
        
        if (received.length > 0) {
          portResults.push({ type: 'unsolicited', responses: [...received] });
          received.length = 0;
        }
        
        // Send each query
        for (const q of queries) {
          const buf = Buffer.from(q.hex.replace(/\s/g, ''), 'hex');
          tempPort.write(buf);
          await new Promise(r => setTimeout(r, 500));
          
          if (received.length > 0) {
            portResults.push({ query: q.name, responses: [...received] });
            received.length = 0;
          }
        }
        
        try { tempPort.close(); } catch(e) {}
        
        if (portResults.length > 0) {
          results.push({ port: portPath, baud, data: portResults });
        }
      } catch (e) {
        if (tempPort) try { tempPort.close(); } catch(e2) {}
      }
    }
  }
  
  res.json({ results });
});

// Brute force zoom — try every known protocol on specified ports
app.post('/api/bruteforce', async (req, res) => {
  const targetPorts = [
    { path: '/dev/ttyUSB1', bauds: [2400, 9600, 19200] },
    { path: '/dev/ttyUSB2', bauds: [19200, 9600, 2400] },
    { path: '/dev/ttyUSB3', bauds: [19200, 9600, 2400] },
  ];
  
  const results = [];
  let testNum = 0;
  
  for (const portInfo of targetPorts) {
    for (const baud of portInfo.bauds) {
      let tempPort = null;
      try {
        tempPort = await openPort(portInfo.path, baud, 'BRUTE');
        if (!tempPort) continue;
        
        const tests = [
          // Pelco-D zoom in (addr 1-4)
          ...([1,2,3,4].map(a => ({ name: `PelcoD-zoom-a${a}`, buf: pelcoD(a, 0x00, 0x20, 0x00, 0x00), stop: pelcoD(a, 0x00, 0x00, 0x00, 0x00) }))),
          
          // VISCA zoom in (addr 1-3)
          ...([1,2,3].map(a => ({ name: `VISCA-zoom-a${a}`, buf: VISCA.zoomIn(a), stop: VISCA.zoomStop(a) }))),
          
          // Pelco-P zoom in (addr 1-2)
          ...([1,2].map(a => {
            const xor = a ^ 0x00 ^ 0x20 ^ 0x00 ^ 0x00;
            return { name: `PelcoP-zoom-a${a}`, buf: Buffer.from([0xA0, a, 0x00, 0x20, 0x00, 0x00, 0xAF, xor]), stop: Buffer.from([0xA0, a, 0x00, 0x00, 0x00, 0x00, 0xAF, a]) };
          })),
          
          // Samsung SCP zoom in
          { name: 'Samsung-zoom', buf: Buffer.from([0xA0, 0x00, 0x01, 0x00, 0x20, 0x00, 0xC1]), stop: Buffer.from([0xA0, 0x00, 0x01, 0x00, 0x00, 0x00, 0xA1]) },
          
          // Vicon zoom in
          { name: 'Vicon-zoom', buf: Buffer.from([0x10, 0x01, 0x00, 0x20, 0x00, 0x00, 0x00, 0x31]), stop: Buffer.from([0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x11]) },
          
          // Bosch/Philips Bi-Phase (Allegiant)
          { name: 'Bosch-zoom', buf: Buffer.from([0x86, 0x01, 0x00, 0x20, 0x00, 0x00, 0xA7]), stop: Buffer.from([0x86, 0x01, 0x00, 0x00, 0x00, 0x00, 0x87]) },
          
          // AD Manchester / AD168
          { name: 'AD-zoom', buf: Buffer.from([0x8F, 0x01, 0x20, 0x00, 0xB0]), stop: Buffer.from([0x8F, 0x01, 0x00, 0x00, 0x90]) },
          
          // Simple ASCII zoom commands
          { name: 'ASCII-Z+', buf: Buffer.from('Z+\r'), stop: Buffer.from('ZS\r') },
          { name: 'ASCII-ZOOM+', buf: Buffer.from('ZOOM+\r'), stop: Buffer.from('ZOOM STOP\r') },
          { name: 'ASCII-zoom_in', buf: Buffer.from('zoom_in\r\n'), stop: Buffer.from('zoom_stop\r\n') },
          { name: 'ASCII-ZI', buf: Buffer.from('ZI\r'), stop: Buffer.from('ZS\r') },
          
          // Coax/UTC-style: just single bytes
          { name: 'SingleByte-0x20', buf: Buffer.from([0x20]), stop: Buffer.from([0x00]) },
          { name: 'SingleByte-0x01', buf: Buffer.from([0x01]), stop: Buffer.from([0x00]) },
          
          // Ernitec
          { name: 'Ernitec-zoom', buf: Buffer.from([0x80, 0x01, 0x00, 0x20, 0x00, 0x00, 0xA1]), stop: Buffer.from([0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x81]) },
          
          // Dennard 2040/860 (common UK PTZ) — Pelco-D but sometimes different framing
          { name: 'Dennard-zoom', buf: Buffer.from([0xFF, 0x01, 0x00, 0x20, 0x25, 0x00, 0x46]), stop: Buffer.from([0xFF, 0x01, 0x00, 0x00, 0x00, 0x00, 0x01]) },
          
          // Forward Vision / 360 Vision
          { name: 'FwdVision-zoom', buf: Buffer.from([0x02, 0x01, 0x00, 0x20, 0x00, 0x23, 0x03]), stop: Buffer.from([0x02, 0x01, 0x00, 0x00, 0x00, 0x01, 0x03]) },
        ];
        
        for (const test of tests) {
          testNum++;
          tempPort.write(test.buf);
          const hex = test.buf.toString('hex').toUpperCase().match(/../g).join(' ');
          console.log(`[BRUTE #${testNum}] ${portInfo.path}@${baud} ${test.name}: ${hex}`);
          results.push({ num: testNum, port: portInfo.path, baud, name: test.name, hex });
          
          // Hold 2 seconds — long enough to see zoom
          await new Promise(r => setTimeout(r, 2000));
          
          // Stop
          tempPort.write(test.stop);
          await new Promise(r => setTimeout(r, 300));
        }
        
        try { tempPort.close(); } catch(e) {}
      } catch (e) {
        if (tempPort) try { tempPort.close(); } catch(e2) {}
      }
    }
  }
  
  res.json({ tested: testNum, results });
});

// VISCA-specific endpoint
app.post('/api/visca/:command', async (req, res) => {
  const { command } = req.params;
  const { portPath, baud, addr } = req.body;
  const port = portPath || CONFIG.zoomPort;
  const baudRate = parseInt(baud || CONFIG.zoomBaud);
  const camAddr = parseInt(addr || 1);
  
  if (!VISCA[command]) {
    return res.status(400).json({ error: `Unknown VISCA command: ${command}` });
  }
  
  // Use zoom serial if it matches, otherwise open temp port
  let target = zoomSerial;
  let tempPort = null;
  
  if (!target || !target.isOpen || port !== CONFIG.zoomPort) {
    tempPort = await openPort(port, baudRate, 'VISCA');
    target = tempPort;
  }
  
  if (!target || !target.isOpen) {
    return res.json({ ok: false, error: 'Could not open port' });
  }
  
  const buf = VISCA[command](camAddr);
  target.write(buf);
  const hex = buf.toString('hex').toUpperCase().match(/../g).join(' ');
  console.log(`[VISCA] ${command}: ${hex}`);
  
  if (tempPort) {
    setTimeout(() => { try { tempPort.close(); } catch(e){} }, 1000);
  }
  
  res.json({ ok: true, sent: hex, protocol: 'VISCA' });
});

// Stop all
app.post('/api/stop', (req, res) => {
  const addr = CONFIG.cameraAddr;
  const stopBuf = CMDS.stop(addr, 0);
  const r1 = sendCmd(ptSerial, 'PT', stopBuf);
  const r2 = sendCmd(zoomSerial, 'ZOOM', stopBuf);
  res.json({ pt: r1, zoom: r2 });
});

// --- Start ---
async function start() {
  ptSerial = await openPort(CONFIG.ptPort, CONFIG.ptBaud, 'PT');
  zoomSerial = await openPort(CONFIG.zoomPort, CONFIG.zoomBaud, 'ZOOM');
  
  app.listen(CONFIG.httpPort, '0.0.0.0', () => {
    console.log(`\n🎯 Van PTZ Controller running on http://0.0.0.0:${CONFIG.httpPort}`);
    console.log(`   PT:   ${CONFIG.ptPort} @ ${CONFIG.ptBaud}`);
    console.log(`   Zoom: ${CONFIG.zoomPort} @ ${CONFIG.zoomBaud}`);
    console.log(`   Addr: ${CONFIG.cameraAddr}\n`);
  });
}

start();
