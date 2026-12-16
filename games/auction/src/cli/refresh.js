// One-off data refresh from the command line: npm run refresh-data
import { loadConfig } from '../config.js';
import { openDb } from '../db.js';
import { DataService } from '../data/dataService.js';

const config = loadConfig();
const db = openDb(config.dbPath);
const data = new DataService({ db, config, seedPath: config.seedPath });
const res = await data.refresh();
if (!res.ok) {
  console.error(`Refresh failed: ${res.error}`);
  process.exit(1);
}
const st = data.status();
console.log(`${st.meta.label}, ${st.meta.season}: ${st.count} players. ${st.needsReview} need position review.`);
db.close();
