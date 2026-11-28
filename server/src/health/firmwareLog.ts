// Reads the firmware's own log (journalctl _COMM=frankenfirmware) for the Pod health page: cooling
// module current at each unlock, pump speeds, fans, the daily prime, the water tank, sensor sampling
// and the hardware check at boot. parseFirmwareLines is pure, so it can be tested on a saved journal.
import { execFile } from 'child_process';

export type HubSide = '' | 'left' | 'right';
// last/max/min: one value per metric per bucket (seconds), keeping the newest, highest or lowest
export type BucketMode = 'last' | 'max' | 'min';
export type Sample = { ts: number; metric: string; side: HubSide; value: number; bucket?: number; mode?: BucketMode };
export type ParsedEvent = { ts: number; kind: string; level: 'ok' | 'info' | 'warn'; title: string; detail?: string };
export type BootReport = { ts: number; faults: string[] };
export type LogLine = { ts: number; msg: string };

export type ParserState = {
  boot: BootReport | null; // collecting the messages printed just after a (re)start
  prime: { ts: number; purges: number | null; rpm: { left?: number; right?: number } } | null;
  tankFull: boolean | null;
  tankLowSince: number | null;
  sensorSamples: number | null;
  sensorDrops: number | null;
  fsWriteFail: number | null;
  dewPointC: number | null;
  lastNoWaterEvent: number;
};

export const newParserState = (): ParserState => ({
  boot: null, prime: null, tankFull: null, tankLowSince: null, sensorSamples: null, sensorDrops: null,
  fsWriteFail: null, dewPointC: null, lastNoWaterEvent: 0,
});

export type ParseResult = {
  samples: Sample[];
  events: ParsedEvent[];
  boots: BootReport[];
  refills: number[]; // timestamps the tank went from low/empty back to full
};

const HOUR = 3600;
// Messages after a boot that count as the hardware check
const BOOT_WINDOW_S = 180;
const BOOT_FAULT = /fail|unavailable|error|\bfault|not found|missing/i;
const BOOT_FAULT_IGNORE = /reads failed out of|resolve ec|Connection attempt|tec\[|dac_loop err|\[Upload\]/;
// A tank that read low for less than this and then full again is the level sensor flickering
const REFILL_MIN_LOW_S = 120;

const SIDE = (s: string): 'left' | 'right' => (s === 'left' ? 'left' : 'right');

// "DBG:41777237 frozen.cpp:292 handleCommand|[frozen] -> FW: 224 [gst] failed" -> "[frozen] -> FW: # [gst] failed"
export const normalizeBootMessage = (msg: string) => msg
  .replace(/^[A-Z]+:\d+\s+\S+\s+/, '')
  .replace(/^[A-Za-z_]+\|/, '')
  .replace(/\d+(\.\d+)?/g, '#')
  .trim();

const closeBoot = (state: ParserState, result: ParseResult) => {
  if (!state.boot) return;
  result.boots.push({ ts: state.boot.ts, faults: [...new Set(state.boot.faults)].sort() });
  state.boot = null;
};

export const parseFirmwareLines = (lines: LogLine[], state: ParserState, nowTs = Date.now() / 1000): ParseResult => {
  const result: ParseResult = { samples: [], events: [], boots: [], refills: [] };
  const sample = (ts: number, metric: string, side: HubSide, value: number, bucket?: number, mode: BucketMode = 'last') => {
    if (Number.isFinite(value)) result.samples.push({ ts, metric, side, value, bucket, mode });
  };
  let m: RegExpMatchArray | null;

  for (const { ts, msg } of lines) {
    if (state.boot && ts > state.boot.ts + BOOT_WINDOW_S) closeBoot(state, result);

    if (msg.includes('frankenfirmware initialized!')) {
      closeBoot(state, result);
      state.boot = { ts, faults: [] };
      continue;
    }
    if (state.boot && BOOT_FAULT.test(msg) && !BOOT_FAULT_IGNORE.test(msg)) {
      state.boot.faults.push(normalizeBootMessage(msg));
    }

    // Cooling modules: current measured each time a side unlocks
    if ((m = msg.match(/tec\[(left|right)\] current: ([\d.]+) A/))) {
      sample(ts, 'tec_current', SIDE(m[1]), Number(m[2]));
      continue;
    }
    if ((m = msg.match(/tec\[(left|right)\] (.*)$/))) {
      const what = m[2].trim();
      if (what === 'safe, unlocking' || what === 'locked (pump)' || what === 'locked (temp_invalid)') continue;
      result.events.push({
        ts, kind: `tec_${m[1]}`, level: 'warn',
        title: `${m[1] === 'left' ? 'Left' : 'Right'} cooling module: ${what}`,
        detail: 'Unusual message from the cooling module. The usual ones are locked while the pump is off and at boot.',
      });
      continue;
    }

    // Pumps: "pump[left] slow @ 50% (1876 rpm) [water]"
    if ((m = msg.match(/pump\[(left|right)\] (\w+) @ (\d+)% \((\d+) rpm\) \[([^\]]*)\]/))) {
      const side = SIDE(m[1]);
      const pct = Number(m[3]);
      const rpm = Number(m[4]);
      if (m[2] === 'fast' && pct === 100) {
        sample(ts, 'pump_rpm_full', side, rpm);
        if (state.prime) state.prime.rpm[side] = rpm;
      } else if (m[2] === 'slow' && pct > 0) {
        sample(ts, 'pump_rpm_slow', side, rpm, HOUR, 'min');
        sample(ts, 'pump_pct_slow', side, pct, HOUR);
      }
      if (m[5] !== 'water' && pct > 0 && ts - state.lastNoWaterEvent > 6 * HOUR) {
        state.lastNoWaterEvent = ts;
        result.events.push({
          ts, kind: 'no_water', level: 'warn', title: `${side === 'left' ? 'Left' : 'Right'} pump reports [${m[5]}]`,
          detail: 'The pump ran without sensing water. Normal for a moment while priming after a refill.',
        });
      }
      continue;
    }

    if ((m = msg.match(/\[flowrate\] t0: ([\d.]+), t1: ([\d.]+)/))) {
      sample(ts, 'flow_sensor', 'left', Number(m[1]), HOUR);
      sample(ts, 'flow_sensor', 'right', Number(m[2]), HOUR);
      continue;
    }

    // Fans: "[top-fan] 0.234800 @ 402 rpm"
    if ((m = msg.match(/\[(top|bottom)-fan\] ([\d.]+) @ (\d+) rpm/))) {
      const fan = m[1];
      const duty = Number(m[2]);
      const rpm = Number(m[3]);
      sample(ts, `fan_${fan}_rpm`, '', rpm, HOUR, 'max');
      sample(ts, `fan_${fan}_duty`, '', duty, HOUR, 'max');
      if (duty >= 0.15) {
        sample(ts, `fan_${fan}_ratio`, '', rpm / duty, HOUR, 'min');
        if (rpm < 100) sample(ts, `fan_${fan}_stalled`, '', 1, HOUR, 'max');
      }
      continue;
    }

    // Water tank, every ~15 min: "water full", "needs priming 0"
    if ((m = msg.match(/-> FW: water (\w+)\s*$/))) {
      const full = m[1] === 'full';
      sample(ts, 'tank_full', '', full ? 1 : 0, HOUR, 'min');
      if (state.tankFull !== false && !full) {
        state.tankLowSince = ts;
        result.events.push({ ts, kind: 'tank', level: 'warn', title: `Water tank reads ${m[1]}` });
      } else if (state.tankFull === false && full) {
        if (state.tankLowSince !== null && ts - state.tankLowSince >= REFILL_MIN_LOW_S) result.refills.push(ts);
        result.events.push({ ts, kind: 'tank', level: 'info', title: 'Water tank full again' });
        state.tankLowSince = null;
      }
      state.tankFull = full;
      continue;
    }
    if ((m = msg.match(/needs priming (\d+)/))) {
      sample(ts, 'needs_prime', '', Number(m[1]), HOUR, 'max');
      continue;
    }

    // Priming: start, purge count, done
    if (/\[priming\] start/.test(msg)) {
      state.prime = { ts, purges: null, rpm: {} };
      continue;
    }
    if ((m = msg.match(/\[priming\] .*finished w\/ (\d+) successful purge/))) {
      if (state.prime) state.prime.purges = Number(m[1]);
      continue;
    }
    if ((m = msg.match(/\[priming\] done(.*)$/))) {
      const how = m[1].trim();
      const prime = state.prime;
      if (prime) {
        const ok = !/empty|fail|abort|timeout/i.test(how);
        const pumps = prime.rpm.left && prime.rpm.right ? `pumps ${prime.rpm.left} / ${prime.rpm.right} rpm at 100%` : null;
        const purges = prime.purges === null ? null : `${prime.purges} air pocket${prime.purges === 1 ? '' : 's'} cleared`;
        result.events.push({
          ts: prime.ts, kind: 'prime', level: ok ? 'ok' : 'warn',
          title: ok ? 'Prime completed' : `Prime stopped early ${how}`.trim(),
          detail: [purges, pumps].filter(Boolean).join(' · ') || undefined,
        });
        sample(prime.ts, 'prime_ok', '', ok ? 1 : 0);
        if (prime.purges !== null) sample(prime.ts, 'prime_purges', '', prime.purges);
        state.prime = null;
      }
      continue;
    }

    // Temperature sensor reads: "[temps] 0 reads failed out of 1200"
    if ((m = msg.match(/\[temps\] (\d+) reads failed out of (\d+)/))) {
      const total = Number(m[2]);
      if (total > 0) sample(ts, 'temps_fail_pct', '', Number(m[1]) / total * 100, HOUR, 'max');
      continue;
    }

    // Firmware counters every 10 min (cumulative since the sensor board started)
    if ((m = msg.match(/\[sysi\] (\w+): (\d+)/))) {
      const value = Number(m[2]);
      if (m[1] === 'SENSOR_SAMPLES') state.sensorSamples = value;
      else if (m[1] === 'SENSOR_SAMPLE_DROPS') state.sensorDrops = value;
      else if (m[1] === 'SENSOR_UP') sample(ts, 'sensor_up', '', value, HOUR, 'min');
      else if (m[1] === 'FS_WRITE_FAIL') {
        sample(ts, 'fs_write_fail', '', value, HOUR, 'max');
        if (state.fsWriteFail !== null && value > state.fsWriteFail) {
          result.events.push({
            ts, kind: 'fs_write_fail', level: 'warn', title: 'The hub failed to write to its storage',
            detail: `${value} failed writes since boot`,
          });
        }
        state.fsWriteFail = value;
      }
      if (m[1] === 'SENSOR_SAMPLE_DROPS' && state.sensorSamples && state.sensorDrops !== null) {
        sample(ts, 'sensor_drop_pct', '', state.sensorDrops / state.sensorSamples * 100, HOUR);
      }
      continue;
    }

    // Heart-rate sensor: "[sampling] avg rates 499.99Hz/499.99Hz, 12.03/11.78 stale samples/sec"
    if ((m = msg.match(/\[sampling\] avg rates ([\d.]+)Hz\/([\d.]+)Hz, ([\d.]+)\/([\d.]+) stale/))) {
      sample(ts, 'piezo_rate', 'left', Number(m[1]), HOUR, 'min');
      sample(ts, 'piezo_rate', 'right', Number(m[2]), HOUR, 'min');
      sample(ts, 'piezo_stale', 'left', Number(m[3]), HOUR, 'max');
      sample(ts, 'piezo_stale', 'right', Number(m[4]), HOUR, 'max');
      continue;
    }

    // Inside the hub: "[condensation] temp: 43.128860, humidity: 12.013275, dew point: 7.571421" (°C)
    if ((m = msg.match(/\[condensation\] temp: ([-\d.]+), humidity: ([-\d.]+), dew point: ([-\d.]+)/))) {
      state.dewPointC = Number(m[3]);
      sample(ts, 'hub_dew_point_c', '', Number(m[3]), HOUR, 'max');
      sample(ts, 'hub_humidity', '', Number(m[2]), HOUR, 'max');
      continue;
    }
  }
  // A boot whose window has passed with no later line in this batch
  if (state.boot && nowTs > state.boot.ts + BOOT_WINDOW_S) closeBoot(state, result);
  return result;
};

// "1795842907.123456 eight-pod frank[384]: DBG:..." -> { ts, msg }; the cursor comes last
export const splitJournal = (text: string): { lines: LogLine[]; cursor: string | null } => {
  const lines: LogLine[] = [];
  let cursor: string | null = null;
  for (const raw of text.split('\n')) {
    if (raw.startsWith('-- cursor: ')) {
      cursor = raw.slice('-- cursor: '.length).trim();
      continue;
    }
    const m = raw.match(/^(\d+(?:\.\d+)?) \S+ [^:]+: (.*)$/);
    if (m) lines.push({ ts: Number(m[1]), msg: m[2] });
  }
  return { lines, cursor };
};

// New firmware log lines since the cursor (or since `sinceSeconds` ago without one)
export const readFirmwareJournal = (cursor: string | null, sinceSeconds: number): Promise<{ lines: LogLine[]; cursor: string | null }> => {
  const args = ['_COMM=frankenfirmware', '-o', 'short-unix', '--no-pager', '--show-cursor', '-q'];
  args.push(cursor ? `--after-cursor=${cursor}` : `--since=-${Math.round(sinceSeconds)}s`);
  return new Promise((resolve, reject) => {
    execFile('journalctl', args, { maxBuffer: 256 * 1024 * 1024, timeout: 120_000 }, (error, stdout) => {
      if (error && !stdout) {
        reject(error);
        return;
      }
      resolve(splitJournal(stdout));
    });
  });
};
