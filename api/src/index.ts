// Must stay the first import: it loads .env before ./app.js reads WEB_ORIGIN.
import 'dotenv/config';
import { app } from './app.js';
import { runSchema } from './db.js';
import { envProblems } from './lib/env.js';

// Checked before the database or the port is touched, so a missing setting fails the deploy with the reason in the log.
const problems = envProblems(process.env);
if (problems.length > 0) {
  for (const problem of problems) console.error(`Configuration error: ${problem}`);
  process.exit(1);
}

const port = Number(process.env.PORT ?? 4000);

await runSchema();
app.listen(port, () => {
  console.log(`API listening on port ${port}`);
});
