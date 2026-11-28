// LowDB, /persistent/free-sleep-data/lowdb/podHealthDB.json: maintenance reminders and history, the
// normal values (baselines) the health checks compare against, and the firmware's usual boot messages.
// Not one of the job scheduler's files, so writing it reschedules nothing.
import _ from 'lodash';
import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import config from '../config.js';
// Seeds for this Pod (see docs/free-sleep.md, "Hardware health baseline"): in service since 2026-01-30;
// insert replaced 2026-10-31; water drained and refilled 2026-10-24; pumps at 100% ran 2992-2996 rpm
// in the week of 2026-10-19. Eight Sleep: replace the insert every 6-8 months, dust the hub every
// 3-8 months, no drain interval for Pod 4/5.
const defaultData = {
    inServiceSince: '2026-01-30',
    maintenance: {
        insert: {
            intervalMonths: 6,
            remindDays: 14,
            history: [{ date: '2026-10-31', source: 'manual' }],
        },
        hubDust: {
            intervalMonths: 6,
            remindDays: 14,
            firstDue: '2027-04-30',
            history: [],
        },
        water: {
            intervalMonths: null,
            remindDays: 14,
            history: [{ date: '2026-10-24', source: 'manual', note: 'Drained and refilled with tap water' }],
        },
    },
    baselines: {
        pump_rpm_full: { values: { left: 2994, right: 2996 }, since: '2026-10-19', source: 'seed' },
    },
    knownBootFaults: null,
};
const file = new JSONFile(`${config.lowDbFolder}podHealthDB.json`);
const podHealthDB = new Low(file, defaultData);
await podHealthDB.read();
// Arrays (history, boot faults) come from the file as they are; only missing keys take the defaults
podHealthDB.data = _.mergeWith({}, defaultData, podHealthDB.data, (_a, b) => (Array.isArray(b) ? b : undefined));
await podHealthDB.write();
export default podHealthDB;
//# sourceMappingURL=podHealth.js.map