// LowDB, stores comfort settings in /persistent/free-sleep-data/lowdb/comfortDB.json: room compensation,
// bed control, auto power and presence following. GET/POST /api/comfort (routes/comfort) or edit the file;
// it is re-read before every scheduled adjustment and every minute by bed control.
//
// ambientCompensation: bedroom temperature the schedules were tuned in (baseRoomF), °F of warming per °F
//   the room is below it (gain), maxOffsetF; steps of at least wakeStepMinF are the wake-up spike (applied
//   as scheduled, and re-checks stop until the next night).
// surfaceControl (8sleep/bedControl.ts): when enabled, the temperature shown and set everywhere is the
//   bed surface temperature, held at its setpoint by adjusting the water (false = water temperatures).
//   probe: 'cen' (center/torso zone), 'avg'/'max'/'min', or 'body' (the probes where capacitance finds
//   the sleeper, center when the side is empty). roomCompensation of bed setpoints (scheduled steps,
//   power-on and 15-min re-checks): the same bed feels colder in a colder room (chosen setpoints
//   2026-10-29 to 11-15: ~75 at a 71-72°F room, 82-84 at 64-66°F); offset = gain x (baseRoomF - room),
//   rounded, within [minOffsetF, maxOffsetF]. entryHandoffMinutes: getting into a pre-warmed bed, the
//   time constant over which the water eases from the empty-bed target to the occupied-bed one (0 = at
//   once). emptyMaxAboveSetpointF: an empty bed's water at most this far above the setpoint (default 8).
// autoPower (jobs/autoPower.ts), presence and alarm (jobs/alarmScheduler.ts): see comfortSchema.ts.
import _ from 'lodash';
import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import config from '../config.js';
const defaultData = {
    ambientCompensation: {
        enabled: true,
        baseRoomF: 76,
        gain: 1,
        maxOffsetF: 10,
        wakeStepMinF: 85,
    },
    surfaceControl: {
        enabled: false,
        probe: 'cen',
        roomCompensation: {
            enabled: false,
            baseRoomF: 72,
            gain: 0.6,
            minOffsetF: -3,
            maxOffsetF: 6,
        },
        entryHandoffMinutes: 20,
    },
    autoPower: {
        stayOnWhileInBed: true,
        offWhenEmpty: true,
        emptyMinutes: 15,
        maxExtraMinutes: 180,
    },
    presence: {
        followToAwaySide: true,
    },
    alarm: {
        untilOutOfBed: false,
    },
};
const file = new JSONFile(`${config.lowDbFolder}comfortDB.json`);
const comfortDB = new Low(file, defaultData);
await comfortDB.read();
comfortDB.data = _.merge({}, defaultData, comfortDB.data);
await comfortDB.write();
export default comfortDB;
//# sourceMappingURL=comfort.js.map