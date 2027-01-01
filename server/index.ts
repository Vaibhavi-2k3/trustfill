import { createApp, registerQueueHandlers } from './app.js';
import { closeDb, initDb } from './db.js';
import { getConfig } from './env.js';
import { logger } from './logger.js';
import { jobQueue } from './queue.js';

initDb();
registerQueueHandlers();
jobQueue.startWorker(600);

const app = createApp();
const port = getConfig().port;
const server = app.listen(port, () => {
  logger.info('server.started', { port });
  console.log(`[TrustFill] API running on http://localhost:${port}`);
  console.log(`[TrustFill] Health:  http://localhost:${port}/health`);
  console.log(`[TrustFill] Metrics: http://localhost:${port}/metrics`);
});

function shutdown(signal: string) {
  logger.info('server.shutdown', { signal });
  jobQueue.stopWorker();
  server.close(() => {
    closeDb();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
