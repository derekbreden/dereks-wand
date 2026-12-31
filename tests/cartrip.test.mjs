import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createThinkServer } from '../server/app.mjs';
import {
  createCarTripManager,
  parseBatteryIoreg,
  parseClamshellIoreg,
  parseDisplayPowerState,
  parseNetworkReachability,
  parseThermalNotify,
} from '../server/cartrip.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMockSystem(overrides = {}) {
  const sys = {
    helperInstalled: true,
    batteryPercent: 82,
    externalConnected: true,
    isCharging: true,
    adapterWatts: 27,
    adapterName: 'USB-C PD',
    systemPowerWatts: 9.4,
    lidClosed: false,
    sleepDisabled: false,
    displayAwake: true,
    thermalLevel: 0,
    networkReachable: true,
    calls: [],
    ...overrides,
  };

  async function execFileFn(cmd, args) {
    sys.calls.push({ cmd, args });

    if (cmd === '/usr/bin/sudo') {
      const action = args[2];
      if (!sys.helperInstalled) {
        const err = new Error('sudo: a password is required');
        throw err;
      }
      if (action === 'status') return { stdout: 'System-wide power settings:\n', stderr: '' };
      if (action === 'disable') {
        sys.sleepDisabled = true;
        return { stdout: '', stderr: '' };
      }
      if (action === 'enable') {
        sys.sleepDisabled = false;
        return { stdout: '', stderr: '' };
      }
    }

    if (cmd === '/usr/bin/pmset' && args[0] === 'displaysleepnow') {
      sys.displayAwake = false;
      return { stdout: '', stderr: '' };
    }

    if (cmd === '/usr/bin/pmset' && args[0] === '-g' && args[1] === 'powerstate') {
      return {
        stdout: `      Driver ID  Current State  Max State  Current State Description\nAppleCLCD2                  ${sys.displayAwake ? 1 : 0}          1  ${sys.displayAwake ? 'USEABLE' : 'OFF'}\n`,
        stderr: '',
      };
    }

    if (cmd === '/usr/sbin/ioreg' && args.includes('AppleSmartBattery')) {
      return {
        stdout: `
          "ExternalConnected" = ${sys.externalConnected ? 'Yes' : 'No'}
          "CurrentCapacity" = ${sys.batteryPercent}
          "IsCharging" = ${sys.isCharging ? 'Yes' : 'No'}
          "AdapterDetails" = {"Watts"=${sys.adapterWatts},"Name"="${sys.adapterName}"}
          "PowerTelemetryData" = {"SystemPowerIn"=${Math.round(sys.systemPowerWatts * 1000)}}
          "TimeRemaining" = 65535
        `,
        stderr: '',
      };
    }

    if (cmd === '/usr/sbin/ioreg' && args.includes('AppleClamshellState')) {
      return {
        stdout: `
          "AppleClamshellState" = ${sys.lidClosed ? 'Yes' : 'No'}
          "SleepDisabled" = ${sys.sleepDisabled ? 'Yes' : 'No'}
        `,
        stderr: '',
      };
    }

    if (cmd === '/usr/bin/notifyutil') {
      return {
        stdout: `com.apple.system.thermalpressurelevel ${sys.thermalLevel}\n`,
        stderr: '',
      };
    }

    if (cmd === '/usr/sbin/scutil') {
      if (sys.networkReachable) {
        return {
          stdout: `IPv4 network interface information\n     en0 : flags      : 0x5 (IPv4,DNS)\n           address    : 172.20.10.2\n           reach      : 0x00000002 (Reachable)\n`,
          stderr: '',
        };
      }
      return {
        stdout: `IPv4 network interface information\n   No IPv4 states found\n`,
        stderr: '',
      };
    }

    if (cmd === '/usr/sbin/networksetup' && args[0] === '-setairportpower') {
      return { stdout: '', stderr: '' };
    }

    throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`);
  }

  return { sys, execFileFn };
}

test('parsers extract real macOS telemetry cleanly', () => {
  const batt = parseBatteryIoreg(`
    "CurrentCapacity" = 80
    "ExternalConnected" = Yes
    "IsCharging" = No
    "AdapterDetails" = {"Watts"=30,"Name"="30W USB-C Power Adapter"}
    "PowerTelemetryData" = {"SystemPowerIn"=8025}
    "TimeRemaining" = 240
  `);
  assert.equal(batt.batteryPercent, 80);
  assert.equal(batt.externalConnected, true);
  assert.equal(batt.isCharging, false);
  assert.equal(batt.adapterWatts, 30);
  assert.equal(batt.adapterName, '30W USB-C Power Adapter');
  assert.equal(batt.systemPowerWatts, 8);
  assert.equal(batt.timeRemainingMin, 240);

  const clam = parseClamshellIoreg(`"AppleClamshellState" = Yes\n"SleepDisabled" = Yes`);
  assert.equal(clam.lidClosed, true);
  assert.equal(clam.sleepDisabled, true);

  assert.equal(parseThermalNotify('com.apple.system.thermalpressurelevel 0').label, 'Cool');
  assert.equal(parseThermalNotify('com.apple.system.thermalpressurelevel 2').label, 'Hot');
  assert.equal(parseDisplayPowerState('AppleCLCD2 1 1 USEABLE'), true);
  assert.equal(parseDisplayPowerState('AppleCLCD2 0 1 OFF'), false);

  const onlineNet = parseNetworkReachability(
    'en0 : flags : 0x5 (IPv4,DNS)\n  address : 192.0.2.171\n  reach : 0x00000002 (Reachable)\n',
  );
  assert.equal(onlineNet.networkReachable, true);
  assert.equal(onlineNet.wifiIp, '192.0.2.171');
  assert.equal(parseNetworkReachability('No IPv4 states found').networkReachable, false);
});

test('Car Trip watchdog nudges native Wi-Fi reconnect only when active and offline past threshold', async () => {
  const stateDir = makeTempDir('think-wifi-nudge-');
  let fakeNow = Date.parse('2026-12-23T14:00:00Z');
  const { sys, execFileFn } = createMockSystem({ networkReachable: false });
  const mgr = createCarTripManager({
    stateDir,
    execFileFn,
    now: () => fakeNow,
    wifiOfflineBeforeNudgeMs: 45_000,
    wifiNudgeCooldownMs: 120_000,
    wifiNudgeDelayMs: 0,
    autoStart: false,
  });

  const countWifiCalls = () => sys.calls.filter((c) => c.cmd === '/usr/sbin/networksetup').length;

  try {
    // Inactive -> never touches Wi-Fi even if offline for minutes
    await mgr.reconcileTick();
    fakeNow += 60_000;
    await mgr.reconcileTick();
    assert.equal(countWifiCalls(), 0);

    // Enable Car Trip Mode while online -> never touches Wi-Fi
    sys.networkReachable = true;
    await mgr.enable({ durationHours: 6 });
    fakeNow += 60_000;
    await mgr.reconcileTick();
    assert.equal(countWifiCalls(), 0);

    // Drop offline: first tick starts offline clock, does not nudge yet
    sys.networkReachable = false;
    await mgr.reconcileTick();
    assert.equal(countWifiCalls(), 0);

    // 30s offline -> still under 45s threshold
    fakeNow += 30_000;
    await mgr.reconcileTick();
    assert.equal(countWifiCalls(), 0);

    // 50s offline -> cycles en0 off then on (2 calls)
    fakeNow += 20_000;
    const afterNudge = await mgr.reconcileTick();
    assert.equal(countWifiCalls(), 2);
    assert.equal(afterNudge.wifiNudgeCount, 1);

    // Still offline 30s later -> respects 120s cooldown
    fakeNow += 30_000;
    await mgr.reconcileTick();
    assert.equal(countWifiCalls(), 2);

    // Still offline 125s after nudge -> nudges once more
    fakeNow += 95_000;
    await mgr.reconcileTick();
    assert.equal(countWifiCalls(), 4);

    // Reconnects -> resets offline clock cleanly
    sys.networkReachable = true;
    fakeNow += 10_000;
    await mgr.reconcileTick();
    assert.equal(countWifiCalls(), 4);
  } finally {
    mgr.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('Car Trip Mode refuses cleanly when helper is not installed', async () => {
  const stateDir = makeTempDir('think-cartrip-');
  const { execFileFn } = createMockSystem({ helperInstalled: false });
  const mgr = createCarTripManager({ stateDir, execFileFn, autoStart: false });

  try {
    const status = await mgr.getStatus();
    assert.equal(status.helperInstalled, false);
    assert.equal(status.active, false);

    await assert.rejects(
      () => mgr.enable({ durationHours: 6 }),
      (err) => err.statusCode === 409 && err.needsInstall === true && typeof err.installCommand === 'string',
    );
  } finally {
    mgr.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('Car Trip Mode enables lid-shut protection, sleeps display on lid close, and persists state', async () => {
  const stateDir = makeTempDir('think-cartrip-');
  let fakeNow = Date.parse('2026-12-23T12:00:00Z');
  const { sys, execFileFn } = createMockSystem();
  const mgr = createCarTripManager({
    stateDir,
    execFileFn,
    now: () => fakeNow,
    autoStart: false,
  });

  try {
    const enabled = await mgr.enable({ durationHours: 6, batteryFloor: 25 });
    assert.equal(enabled.active, true);
    assert.equal(sys.sleepDisabled, true);
    assert.equal(sys.displayAwake, true, 'display stays awake while lid is still open');
    assert.equal(enabled.remainingSec, 6 * 3600);

    // Now close the laptop lid -> watchdog should immediately sleep the display
    sys.lidClosed = true;
    await mgr.reconcileTick();
    assert.equal(sys.displayAwake, false, 'closing lid must force display off');
    assert.equal(sys.sleepDisabled, true, 'sleep stays disabled while lid is shut');

    // Fresh manager instance loads persisted state smoothly without dropping trip
    const mgr2 = createCarTripManager({
      stateDir,
      execFileFn,
      now: () => fakeNow + 60_000,
      autoStart: false,
    });
    const status2 = await mgr2.getStatus();
    assert.equal(status2.active, true);
    assert.equal(status2.telemetry.lidClosed, true);
    mgr2.close();

    // Disable restores normal sleep
    const disabled = await mgr.disable();
    assert.equal(disabled.active, false);
    assert.equal(sys.sleepDisabled, false);
  } finally {
    mgr.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('Car Trip watchdog auto-reverts on low unplugged battery, sustained heat, timer expiry, and external reset', async () => {
  const stateDir = makeTempDir('think-cartrip-');
  let fakeNow = Date.parse('2026-12-23T12:00:00Z');
  const { sys, execFileFn } = createMockSystem({ batteryPercent: 60, externalConnected: true });
  const mgr = createCarTripManager({
    stateDir,
    execFileFn,
    now: () => fakeNow,
    autoStart: false,
  });

  try {
    // 1. Low battery floor while unplugged
    await mgr.enable({ durationHours: 12, batteryFloor: 25 });
    sys.externalConnected = false;
    sys.batteryPercent = 40;
    await mgr.reconcileTick();
    assert.equal(sys.sleepDisabled, true, '40% on battery stays active for car-to-house carry');

    sys.batteryPercent = 24;
    const afterBatt = await mgr.reconcileTick();
    assert.equal(afterBatt.active, false);
    assert.equal(sys.sleepDisabled, false);
    assert.match(afterBatt.lastAutoRevert.reason, /Battery reached 24%/);

    // 2. Sustained thermal pressure (2 consecutive hot ticks)
    sys.externalConnected = true;
    sys.batteryPercent = 80;
    await mgr.enable({ durationHours: 12, batteryFloor: 25 });
    sys.thermalLevel = 2; // Hot tick 1 (no immediate trip)
    await mgr.reconcileTick();
    assert.equal(sys.sleepDisabled, true);
    const afterHeat = await mgr.reconcileTick(); // Hot tick 2 -> revert
    assert.equal(afterHeat.active, false);
    assert.equal(sys.sleepDisabled, false);
    assert.match(afterHeat.lastAutoRevert.reason, /hot/i);

    // 3. Trip safety timer expiration
    sys.thermalLevel = 0;
    await mgr.enable({ durationHours: 2, batteryFloor: 25 });
    fakeNow += 2 * 3600 * 1000 + 1000;
    const afterTimer = await mgr.reconcileTick();
    assert.equal(afterTimer.active, false);
    assert.equal(sys.sleepDisabled, false);
    assert.match(afterTimer.lastAutoRevert.reason, /timer/i);

    // 4. External reset (e.g. Mac rebooted -> LaunchDaemon set SleepDisabled=No)
    await mgr.enable({ durationHours: 6, batteryFloor: 25 });
    sys.sleepDisabled = false;
    const afterReboot = await mgr.reconcileTick();
    assert.equal(afterReboot.active, false);
    assert.match(afterReboot.lastAutoRevert.reason, /reset/i);
  } finally {
    mgr.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

function httpReq(port, { method = 'GET', reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('HTTP /api/cartrip routes are fail-closed remotely, Origin-checked, and toggle live state', async () => {
  const rootDir = makeTempDir('think-ct-root-');
  const stateDir = makeTempDir('think-ct-state-');
  const { sys, execFileFn } = createMockSystem();
  const carTrip = createCarTripManager({ stateDir, execFileFn, autoStart: false });

  const app = createThinkServer({
    engines: [],
    presets: {},
    rootDir,
    stateDir,
    publicUrl: 'https://wand.example.com',
    port: 0,
    carTrip,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    // 1. Remote unauthenticated GET -> 401
    const unauth = await httpReq(port, {
      reqPath: '/api/cartrip',
      headers: { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.9' },
    });
    assert.equal(unauth.status, 401);

    // 2. Cross-origin POST -> 403
    const badOrigin = await httpReq(port, {
      method: 'POST',
      reqPath: '/api/cartrip/enable',
      headers: { Host: `127.0.0.1:${port}`, Origin: 'https://evil.example' },
      body: { durationHours: 6 },
    });
    assert.equal(badOrigin.status, 403);

    // 3. Local GET -> 200 with live telemetry
    const localGet = await httpReq(port, {
      reqPath: '/api/cartrip',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(localGet.status, 200);
    assert.equal(localGet.json.active, false);
    assert.equal(localGet.json.telemetry.batteryPercent, 82);

    // 4. Local POST enable -> 200 and flips SleepDisabled
    const en = await httpReq(port, {
      method: 'POST',
      reqPath: '/api/cartrip/enable',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { durationHours: 6, batteryFloor: 30 },
    });
    assert.equal(en.status, 200);
    assert.equal(en.json.active, true);
    assert.equal(en.json.batteryFloor, 30);
    assert.equal(sys.sleepDisabled, true);

    // 5. Sleep display endpoint -> 200
    const disp = await httpReq(port, {
      method: 'POST',
      reqPath: '/api/cartrip/sleep-display',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {},
    });
    assert.equal(disp.status, 200);
    assert.equal(sys.displayAwake, false);

    // 6. Local POST disable -> 200 and restores normal sleep
    const dis = await httpReq(port, {
      method: 'POST',
      reqPath: '/api/cartrip/disable',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {},
    });
    assert.equal(dis.status, 200);
    assert.equal(dis.json.active, false);
    assert.equal(sys.sleepDisabled, false);
  } finally {
    await app.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
