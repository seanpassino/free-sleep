import _ from 'lodash';
import cbor from 'cbor';
import { executeFunction } from '../../8sleep/deviceApi.js';
import logger from '../../logger.js';
import settingsDB from '../../db/settings.js';
import memoryDB from '../../db/memoryDB.js';
import { INVERTED_SETTINGS_KEY_MAPPING } from '../../8sleep/loadDeviceStatus.js';
import { fToLevel } from '../../8sleep/temperatureLevels.js';
import { bedControlEnabled, setBedSetpoint } from '../../8sleep/bedControl.js';
import { alarmRunsUntilUp } from '../../jobs/alarmScheduler.js';
// Requests outside the Pod's 59-108°F range land on the nearest end
const calculateLevelFromF = (temperatureF) => fToLevel(temperatureF).toString();
const updateSide = async (side, sideStatus) => {
    await settingsDB.read();
    const settings = settingsDB.data;
    if (side === 'left') {
        if (settings.left.awayMode) {
            logger.warn('Left side is in away mode, not updating side');
        }
    }
    else {
        if (settings.right.awayMode) {
            logger.warn('Right side is in away mode, not updating side');
        }
    }
    const controlBothSides = settings.left.awayMode || settings.right.awayMode;
    const updateLeft = side === 'left' || controlBothSides;
    const updateRight = side === 'right' || controlBothSides;
    const { isOn, targetTemperatureF, secondsRemaining, isAlarmVibrating } = sideStatus;
    if (controlBothSides) {
        logger.debug('One side is in away mode, updating both sides...');
    }
    if (isOn !== undefined) {
        const onDuration = isOn ? '43200' : '0';
        if (updateLeft)
            await executeFunction('LEFT_TEMP_DURATION', onDuration);
        if (updateRight)
            await executeFunction('RIGHT_TEMP_DURATION', onDuration);
    }
    if (targetTemperatureF) {
        // With bed control on, the requested temperature is the bed setpoint; send the water target for it
        const waterF = bedControlEnabled() ? setBedSetpoint(side, targetTemperatureF) : targetTemperatureF;
        const level = calculateLevelFromF(waterF);
        if (updateLeft)
            await executeFunction('TEMP_LEVEL_LEFT', level);
        if (updateRight)
            await executeFunction('TEMP_LEVEL_RIGHT', level);
    }
    if (secondsRemaining) {
        const seconds = Math.round(secondsRemaining).toString();
        if (updateLeft)
            await executeFunction('LEFT_TEMP_DURATION', seconds);
        if (updateRight)
            await executeFunction('RIGHT_TEMP_DURATION', seconds);
    }
    if (isAlarmVibrating !== undefined && alarmRunsUntilUp()) {
        logger.info(`Not stopping the ${side} alarm: it runs until you're out of bed`);
    }
    else if (isAlarmVibrating !== undefined) {
        logger.debug('Can only set isAlarmVibrating to false for now...');
        if (!isAlarmVibrating)
            await executeFunction('ALARM_CLEAR', 'empty');
        await memoryDB.read();
        memoryDB.data[side].isAlarmVibrating = false;
        await memoryDB.write();
    }
};
const updateSettings = async (settings) => {
    const renamedSettings = _.mapKeys(settings, (value, key) => INVERTED_SETTINGS_KEY_MAPPING[key] || key);
    const encodedBuffer = cbor.encode(renamedSettings);
    const hexString = encodedBuffer.toString('hex');
    await executeFunction('SET_SETTINGS', hexString);
};
export const updateDeviceStatus = async (deviceStatus) => {
    logger.info(`Updating device status..`);
    if (deviceStatus.isPriming)
        await executeFunction('PRIME');
    if (deviceStatus?.left)
        await updateSide('left', deviceStatus.left);
    if (deviceStatus?.right)
        await updateSide('right', deviceStatus.right);
    if (deviceStatus?.settings)
        await updateSettings(deviceStatus.settings);
    logger.info('Finished updating device status');
};
//# sourceMappingURL=updateDeviceStatus.js.map