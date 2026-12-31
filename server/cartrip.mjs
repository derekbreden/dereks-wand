import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_HELPER_PATH = '/usr/local/libexec/think-sleep-ctl';
export const DEFAULT_DURATION_HOURS = 12;
export const DEFAULT_BATTERY_FLOOR = 25;
export const WATCHDOG_INTERVAL_MS = 10_000;
const DISPLAY_SLEEP_COOLDOWN_MS = 30_000;
const WIFI_OFFLINE_BEFORE_NUDGE_MS = 45_000;
const WIFI_NUDGE_COOLDOWN_MS = 120_000;
const WIFI_INTERFACE = 'en0';

const THERMAL_MAP = {
  0: { level: 0, label: 'Cool', severity: 'ok' },
  1: { level: 1, label: 'Warm', severity: 'warn' },
  2: { level: 2, label: 'Hot', severity: 'hot' },
  3: { level: 3, label: 'Critical', severity: 'critical' },
  4: { level: 4, label: 'Critical', severity: 'critical' },
};

function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Ignore
  }
}

function writeJsonAtomic(filePath, data) {
  ensurePrivateDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function defaultExecFile(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: opts.timeout ?? 4000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

export function parseBatteryIoreg(output) {
  const text = String(output || '');
  const capMatch = text.match(/"CurrentCapacity"\s*=\s*(\d+)/);
  const extMatch = text.match(/"ExternalConnected"\s*=\s*(Yes|No)/);
  const chgMatch = text.match(/"IsCharging"\s*=\s*(Yes|No)/);
  const timeMatch = text.match(/"TimeRemaining"\s*=\s*(\d+)/);

  let adapterWatts = null;
  let adapterName = null;
  const adapterBlock = text.match(/"AdapterDetails"\s*=\s*\{([^}]*)\}/);
  if (adapterBlock) {
    const wMatch = adapterBlock[1].match(/"Watts"\s*=\s*(\d+)/);
    if (wMatch) adapterWatts = Number(wMatch[1]);
    const nMatch = adapterBlock[1].match(/"Name"\s*=\s*"([^"]+)"/);
    if (nMatch) adapterName = nMatch[1];
  }

  let systemPowerWatts = null;
  const powerBlock = text.match(/"PowerTelemetryData"\s*=\s*\{([^}]*)\}/);
  if (powerBlock) {
    const pMatch = powerBlock[1].match(/"SystemPowerIn"\s*=\s*(\d+)/);
    if (pMatch) {
      systemPowerWatts = Math.round((Number(pMatch[1]) / 1000) * 10) / 10;
    }
  }

  const rawTime = timeMatch ? Number(timeMatch[1]) : null;
  const timeRemainingMin = rawTime !== null && rawTime > 0 && rawTime < 65535 ? rawTime : null;

  return {
    batteryPercent: capMatch ? Number(capMatch[1]) : null,
    externalConnected: extMatch ? extMatch[1] === 'Yes' : null,
    isCharging: chgMatch ? chgMatch[1] === 'Yes' : null,
    adapterWatts,
    adapterName,
    systemPowerWatts,
    timeRemainingMin,
  };
}

export function parseClamshellIoreg(output) {
  const text = String(output || '');
  const lidMatch = text.match(/"AppleClamshellState"\s*=\s*(Yes|No)/);
  const sleepMatch = text.match(/"SleepDisabled"\s*=\s*(Yes|No)/);
  return {
    lidClosed: lidMatch ? lidMatch[1] === 'Yes' : null,
    sleepDisabled: sleepMatch ? sleepMatch[1] === 'Yes' : null,
  };
}

export function parseThermalNotify(output) {
  const match = String(output || '').match(/(\d+)\s*$/);
  if (!match) {
    return { level: null, label: 'Unknown', severity: 'unknown' };
  }
  const n = Number(match[1]);
  return THERMAL_MAP[n] || { level: n, label: n >= 3 ? 'Critical' : 'Warm', severity: n >= 3 ? 'critical' : 'warn' };
}

export function parseDisplayPowerState(output) {
  const lines = String(output || '').split('\n');
  let sawDriver = false;
  let anyAwake = false;
  for (const line of lines) {
    const m = line.match(/AppleCLCD2\s+(\d+)\s+\d+/);
    if (m) {
      sawDriver = true;
      if (Number(m[1]) > 0) anyAwake = true;
    }
  }
  return sawDriver ? anyAwake : null;
}

export function parseNetworkReachability(output) {
  const text = String(output || '');
  const hasEn0Section = /^\s*en0\s*:/m.test(text);
  const ipMatch = text.match(/^\s*en0\s*:[\s\S]*?address\s*:\s*([0-9.]+)/m);
  const reachMatch = text.match(/^\s*en0\s*:[\s\S]*?reach\s*:\s*0x[0-9a-f]+\s*\(([^)]+)\)/im);
  const reachable = Boolean(
    hasEn0Section &&
      ipMatch &&
      (!reachMatch || /Reachable/i.test(reachMatch[1])),
  );
  return {
    networkReachable: text.trim() ? reachable : null,
    wifiIp: ipMatch ? ipMatch[1] : null,
  };
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

export function createCarTripManager({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
  thinkDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  helperPath = process.env.THINK_SLEEP_HELPER || DEFAULT_HELPER_PATH,
  intervalMs = WATCHDOG_INTERVAL_MS,
  wifiOfflineBeforeNudgeMs = WIFI_OFFLINE_BEFORE_NUDGE_MS,
  wifiNudgeCooldownMs = WIFI_NUDGE_COOLDOWN_MS,
  wifiNudgeDelayMs = 1500,
  execFileFn = defaultExecFile,
  now = () => Date.now(),
  autoStart = true,
} = {}) {
  const statePath = path.join(stateDir, 'cartrip.json');
  const installScriptPath = path.join(thinkDir, 'scripts', 'install-lid-helper.sh');
  const installCommand = "sudo '" + installScriptPath.replaceAll("'", "'\\''") + "'";

  let state = loadState();
  let lastTelemetry = null;
  let lastLidClosed = null;
  let lastDisplaySleepAtMs = 0;
  let offlineSinceMs = null;
  let lastWifiNudgeAtMs = 0;
  let wifiNudgeCount = 0;
  let consecutiveHotTicks = 0;
  let helperInstalledCache = null;
  let helperCheckedAtMs = 0;
  let watchdogTimer = null;
  let tickInFlight = null;

  function loadState() {
    const defaults = {
      version: 1,
      active: false,
      activatedAt: null,
      expiresAt: null,
      durationHours: DEFAULT_DURATION_HOURS,
      batteryFloor: DEFAULT_BATTERY_FLOOR,
      sleepDisplayOnLidClose: true,
      lastAutoRevert: null,
    };
    try {
      const raw = fs.readFileSync(statePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          ...defaults,
          active: Boolean(parsed.active),
          activatedAt: typeof parsed.activatedAt === 'string' ? parsed.activatedAt : null,
          expiresAt: typeof parsed.expiresAt === 'string' ? parsed.expiresAt : null,
          durationHours: clampNumber(parsed.durationHours, 0.5, 48, DEFAULT_DURATION_HOURS),
          batteryFloor: clampNumber(parsed.batteryFloor, 15, 60, DEFAULT_BATTERY_FLOOR),
          sleepDisplayOnLidClose: parsed.sleepDisplayOnLidClose !== false,
          lastAutoRevert:
            parsed.lastAutoRevert && typeof parsed.lastAutoRevert === 'object' ? parsed.lastAutoRevert : null,
        };
      }
    } catch {
      // Fresh state
    }
    return defaults;
  }

  function saveState() {
    try {
      writeJsonAtomic(statePath, state);
    } catch {
      // Non-fatal
    }
  }

  async function checkHelperInstalled({ force = false } = {}) {
    const ts = now();
    if (!force && helperInstalledCache !== null && ts - helperCheckedAtMs < 15_000) {
      return helperInstalledCache;
    }
    try {
      await execFileFn('/usr/bin/sudo', ['-n', helperPath, 'status'], { timeout: 3000 });
      helperInstalledCache = true;
    } catch {
      helperInstalledCache = false;
    }
    helperCheckedAtMs = ts;
    return helperInstalledCache;
  }

  async function runSleepCtl(action) {
    await execFileFn('/usr/bin/sudo', ['-n', helperPath, action], { timeout: 4000 });
    helperInstalledCache = true;
    helperCheckedAtMs = now();
  }

  async function sleepDisplayNow() {
    try {
      await execFileFn('/usr/bin/pmset', ['displaysleepnow'], { timeout: 3000 });
      lastDisplaySleepAtMs = now();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Failed to sleep display' };
    }
  }

  async function nudgeWifiReconnect() {
    try {
      await execFileFn('/usr/sbin/networksetup', ['-setairportpower', WIFI_INTERFACE, 'off'], { timeout: 4000 });
      if (wifiNudgeDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, wifiNudgeDelayMs));
      }
      await execFileFn('/usr/sbin/networksetup', ['-setairportpower', WIFI_INTERFACE, 'on'], { timeout: 4000 });
      lastWifiNudgeAtMs = now();
      wifiNudgeCount += 1;
      return { ok: true };
    } catch (err) {
      // Best-effort ensure radio is left ON if off succeeded before error
      await execFileFn('/usr/sbin/networksetup', ['-setairportpower', WIFI_INTERFACE, 'on'], { timeout: 4000 }).catch(
        () => {},
      );
      lastWifiNudgeAtMs = now();
      return { ok: false, error: err?.message || 'Wi-Fi nudge failed' };
    }
  }

  async function readTelemetry() {
    const [battRes, clamRes, thermRes, dispRes, netRes] = await Promise.allSettled([
      execFileFn('/usr/sbin/ioreg', ['-rn', 'AppleSmartBattery'], { timeout: 3000 }),
      execFileFn('/usr/sbin/ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '4'], { timeout: 3000 }),
      execFileFn('/usr/bin/notifyutil', ['-g', 'com.apple.system.thermalpressurelevel'], { timeout: 2000 }),
      execFileFn('/usr/bin/pmset', ['-g', 'powerstate', 'AppleCLCD2'], { timeout: 3000 }),
      execFileFn('/usr/sbin/scutil', ['--nwi'], { timeout: 2000 }),
    ]);

    const battery = battRes.status === 'fulfilled' ? parseBatteryIoreg(battRes.value.stdout) : parseBatteryIoreg('');
    const clamshell = clamRes.status === 'fulfilled' ? parseClamshellIoreg(clamRes.value.stdout) : parseClamshellIoreg('');
    const thermal = thermRes.status === 'fulfilled' ? parseThermalNotify(thermRes.value.stdout) : parseThermalNotify('');
    const displayAwake = dispRes.status === 'fulfilled' ? parseDisplayPowerState(dispRes.value.stdout) : null;
    const net = netRes.status === 'fulfilled' ? parseNetworkReachability(netRes.value.stdout) : parseNetworkReachability('');

    lastTelemetry = {
      ...battery,
      ...clamshell,
      ...net,
      displayAwake,
      thermal,
      sampledAt: new Date(now()).toISOString(),
    };
    return lastTelemetry;
  }

  function buildStatusSnapshot(telemetry, helperInstalled) {
    const nowMs = now();
    const expiresAtMs = state.expiresAt ? Date.parse(state.expiresAt) : NaN;
    const remainingSec =
      state.active && Number.isFinite(expiresAtMs) ? Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000)) : 0;

    return {
      active: state.active,
      activatedAt: state.activatedAt,
      expiresAt: state.expiresAt,
      remainingSec,
      durationHours: state.durationHours,
      batteryFloor: state.batteryFloor,
      sleepDisplayOnLidClose: state.sleepDisplayOnLidClose,
      lastAutoRevert: state.lastAutoRevert,
      helperInstalled,
      helperPath,
      installCommand,
      wifiNudgeCount,
      telemetry: telemetry || lastTelemetry,
    };
  }

  async function disable({ reason = null, skipCtl = false } = {}) {
    if (!skipCtl) {
      try {
        await runSleepCtl('enable');
      } catch (err) {
        // Still clear active state if helper missing; throw only if caller explicitly toggled and helper failed while active
        if (!reason && helperInstalledCache) {
          throw new Error(`Could not re-enable sleep: ${err?.message || String(err)}`);
        }
      }
    }

    state.active = false;
    state.activatedAt = null;
    state.expiresAt = null;
    consecutiveHotTicks = 0;
    if (reason) {
      state.lastAutoRevert = {
        reason,
        at: new Date(now()).toISOString(),
      };
    } else {
      state.lastAutoRevert = null;
    }
    saveState();

    const [telemetry, helperInstalled] = await Promise.all([readTelemetry(), checkHelperInstalled()]);
    return buildStatusSnapshot(telemetry, helperInstalled);
  }

  async function enable({
    durationHours = state.durationHours,
    batteryFloor = state.batteryFloor,
    sleepDisplayOnLidClose = state.sleepDisplayOnLidClose,
    sleepDisplay = false,
  } = {}) {
    const clampedHours = clampNumber(durationHours, 0.5, 48, DEFAULT_DURATION_HOURS);
    const clampedFloor = clampNumber(batteryFloor, 15, 60, DEFAULT_BATTERY_FLOOR);
    const autoDisplayOff = sleepDisplayOnLidClose !== false;

    const [helperInstalled, telemetry] = await Promise.all([checkHelperInstalled({ force: true }), readTelemetry()]);
    if (!helperInstalled) {
      const err = new Error('Lid-shut helper is not installed yet. Run the one-time setup command in Terminal first.');
      err.statusCode = 409;
      err.needsInstall = true;
      err.installCommand = installCommand;
      throw err;
    }

    if (
      telemetry.externalConnected === false &&
      telemetry.batteryPercent !== null &&
      telemetry.batteryPercent <= clampedFloor
    ) {
      const err = new Error(
        `Battery is at ${telemetry.batteryPercent}% (at or below ${clampedFloor}% floor) and unplugged. Plug into power first.`,
      );
      err.statusCode = 409;
      throw err;
    }

    if (telemetry.thermal?.level !== null && telemetry.thermal.level >= 2) {
      const err = new Error(`Mac is currently ${telemetry.thermal.label.toLowerCase()} — let it cool down first.`);
      err.statusCode = 409;
      throw err;
    }

    await runSleepCtl('disable');

    const nowMs = now();
    state = {
      ...state,
      active: true,
      activatedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + Math.round(clampedHours * 3600 * 1000)).toISOString(),
      durationHours: clampedHours,
      batteryFloor: clampedFloor,
      sleepDisplayOnLidClose: autoDisplayOff,
      lastAutoRevert: null,
    };
    consecutiveHotTicks = 0;
    lastLidClosed = telemetry.lidClosed;
    saveState();

    if (sleepDisplay || (autoDisplayOff && telemetry.lidClosed === true)) {
      await sleepDisplayNow();
    }

    const freshTelemetry = await readTelemetry();
    return buildStatusSnapshot(freshTelemetry, true);
  }

  async function reconcileTick() {
    if (tickInFlight) return tickInFlight;
    tickInFlight = (async () => {
      try {
        const telemetry = await readTelemetry();
        const helperInstalled = await checkHelperInstalled();
        const nowMs = now();

        if (!state.active) {
          lastLidClosed = telemetry.lidClosed;
          offlineSinceMs = null;
          return buildStatusSnapshot(telemetry, helperInstalled);
        }

        // 1. Check if kernel SleepDisabled was externally reset (e.g., reboot or manual pmset -a disablesleep 0)
        if (telemetry.sleepDisabled === false) {
          return await disable({
            reason: 'Sleep protection was reset (Mac restarted or reverted externally).',
            skipCtl: true,
          });
        }

        // 2. Safety timer check
        const expiresAtMs = state.expiresAt ? Date.parse(state.expiresAt) : NaN;
        if (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs) {
          return await disable({
            reason: `Trip timer (${state.durationHours}h) finished — normal sleep restored.`,
          });
        }

        // 3. Low-battery floor check (only when unplugged)
        if (
          telemetry.externalConnected === false &&
          telemetry.batteryPercent !== null &&
          telemetry.batteryPercent <= state.batteryFloor
        ) {
          return await disable({
            reason: `Battery reached ${telemetry.batteryPercent}% while unplugged (floor ${state.batteryFloor}%) — normal sleep restored.`,
          });
        }

        // 4. Thermal pressure safety check
        const tLevel = telemetry.thermal?.level;
        if (tLevel !== null && tLevel >= 3) {
          return await disable({
            reason: 'Mac reached critical thermal pressure — normal sleep restored.',
          });
        }
        if (tLevel !== null && tLevel >= 2) {
          consecutiveHotTicks += 1;
          if (consecutiveHotTicks >= 2) {
            return await disable({
              reason: 'Mac stayed hot under load — normal sleep restored to protect your Air.',
            });
          }
        } else {
          consecutiveHotTicks = 0;
        }

        // 5. Force internal display off whenever the lid shuts
        if (state.sleepDisplayOnLidClose && telemetry.lidClosed === true) {
          const justClosed = lastLidClosed === false;
          const displayStillLit = telemetry.displayAwake === true;
          const cooldownElapsed = nowMs - lastDisplaySleepAtMs >= DISPLAY_SLEEP_COOLDOWN_MS;
          if (justClosed || (displayStillLit && cooldownElapsed)) {
            await sleepDisplayNow();
          }
        }

        // 6. Native Wi-Fi reconnect nudge: if completely offline for 45s+ during Car Trip Mode,
        // briefly cycle Wi-Fi so macOS airportd immediately sweeps preferred networks
        // and re-triggers native Automatic Instant Hotspot without storing any Wi-Fi password.
        if (telemetry.networkReachable === false) {
          if (offlineSinceMs === null) {
            offlineSinceMs = nowMs;
          } else if (
            nowMs - offlineSinceMs >= wifiOfflineBeforeNudgeMs &&
            nowMs - lastWifiNudgeAtMs >= wifiNudgeCooldownMs
          ) {
            await nudgeWifiReconnect();
          }
        } else if (telemetry.networkReachable === true) {
          offlineSinceMs = null;
        }

        lastLidClosed = telemetry.lidClosed;
        return buildStatusSnapshot(telemetry, helperInstalled);
      } finally {
        tickInFlight = null;
      }
    })();
    return tickInFlight;
  }

  async function getStatus({ refresh = true } = {}) {
    if (refresh) {
      return await reconcileTick();
    }
    const helperInstalled = await checkHelperInstalled();
    return buildStatusSnapshot(lastTelemetry, helperInstalled);
  }

  function startWatchdog() {
    if (watchdogTimer) return;
    // Run an immediate startup reconciliation
    reconcileTick().catch(() => {});
    if (intervalMs > 0) {
      watchdogTimer = setInterval(() => {
        reconcileTick().catch(() => {});
      }, intervalMs);
      watchdogTimer.unref?.();
    }
  }

  function close() {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  if (autoStart) {
    startWatchdog();
  }

  return {
    statePath,
    helperPath,
    installCommand,
    getStatus,
    enable,
    disable,
    sleepDisplayNow,
    reconcileTick,
    checkHelperInstalled,
    close,
  };
}
