// Synthetic test only. Hold the real part response after rendering, before live admission.
import { access, rename } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "../backend/node_modules/pg/lib/index.js";

const directory = process.env.ITEM64_9_GATE_DIR;
const url = new URL(process.env.DATABASE_URL);
if (!directory || process.env.STAGE1_MOCK_DATA !== "ONLY_SYNTHETIC" ||
    url.hostname !== "127.0.0.1" || !/^\/stage1_mock_run_delete_[a-f0-9]{8}$/.test(url.pathname))
  throw new Error("Synthetic response gate requires a dedicated API");

// Observe both pool-dispatched and retained-client admissions at the same SQL boundary.
const query = pg.Client.prototype.query;
pg.Client.prototype.query = function (...args) {
  const [sql, params] = args;
  const runId = params?.[0];
  if (typeof sql !== "string" || !sql.includes("SELECT 'READ',id,200,'SUCCESS',NULL,'ok'") ||
      typeof runId !== "string" || !/^[a-f0-9-]{36}$/.test(runId))
    return query.apply(this, args);
  return (async () => {
    const marker = join(directory, runId + ".holding");
    const held = await rename(join(directory, runId + ".arm"), marker).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (held) {
      const deadline = Date.now() + 25000;
      while (await access(marker).then(() => true, () => false)) {
        if (Date.now() >= deadline) throw new Error("Synthetic response gate timed out");
        await delay(25);
      }
    }
    return query.apply(this, args);
  })();
};
