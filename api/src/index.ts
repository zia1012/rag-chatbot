// Must stay the first import: it loads .env before ./app.js reads WEB_ORIGIN.
import 'dotenv/config';
import { app } from './app.js';
import { runSchema } from './db.js';

const port = Number(process.env.PORT ?? 4000);

await runSchema();
app.listen(port, () => {
  console.log(`API listening on port ${port}`);
});
