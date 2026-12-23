import { app } from './app.js';
import { seed } from './auth.js';
import { config } from './config.js';
import { startWorker } from './dispatch.js';

seed();
startWorker();
app().listen(config.port, () => console.log(`Tomato Live on :${config.port}`));
