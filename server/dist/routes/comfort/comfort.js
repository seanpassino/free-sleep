// GET/POST /api/comfort: the comfort settings (lowdb/comfortDB.json, see db/comfortSchema.ts). POST takes
// any part of them; keys the schema doesn't know are dropped. Bed control and auto power re-read the file
// every minute, so a change applies within a minute, no restart.
import _ from 'lodash';
import express from 'express';
import logger from '../../logger.js';
import comfortDB from '../../db/comfort.js';
import { ComfortSchema } from '../../db/comfortSchema.js';
const router = express.Router();
router.get('/comfort', async (req, res) => {
    await comfortDB.read();
    res.json(comfortDB.data);
});
router.post('/comfort', async (req, res) => {
    const validationResult = ComfortSchema.deepPartial().safeParse(req.body);
    if (!validationResult.success) {
        logger.error('Invalid comfort settings update:', validationResult.error);
        res.status(400).json({
            error: 'Invalid request data',
            details: validationResult?.error?.errors,
        });
        return;
    }
    await comfortDB.read();
    _.merge(comfortDB.data, validationResult.data);
    await comfortDB.write();
    logger.info(`Comfort settings changed: ${JSON.stringify(validationResult.data)}`);
    res.status(200).json(comfortDB.data);
});
export default router;
//# sourceMappingURL=comfort.js.map