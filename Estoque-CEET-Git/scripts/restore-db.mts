import "dotenv/config";
import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { restoreSnapshot } from "../db/backup";
import { closePool } from "../db/index";
const file = process.argv.find(
  (a) => a.endsWith(".json") || a.endsWith(".json.gz"),
);
try {
  if (!file || !process.argv.includes("--confirm-restore"))
    throw new Error(
      "Uso: npm run restore -- arquivo.json.gz --confirm-restore. A operação substitui os dados do banco configurado.",
    );
  const bytes = fs.readFileSync(file);
  const input = JSON.parse(
    (file.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString(),
  );
  console.log(await restoreSnapshot(input));
} catch (error) {
  console.error("Restauração não realizada:", (error as Error).message);
  process.exitCode = 1;
} finally {
  await closePool();
}
