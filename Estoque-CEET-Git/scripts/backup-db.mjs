import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { backupSnapshot } from "../db/backup.ts";
import { getFileContent } from "../db/ceetStore.ts";
import { closePool } from "../db/index.ts";
try {
  const snapshot = await backupSnapshot();
  for (const file of snapshot.database.files)
    file.content_base64 = (await getFileContent(file.id)).content.toString(
      "base64",
    );
  const root = path.resolve("backups");
  fs.mkdirSync(root, { recursive: true });
  const name =
    "ceet_complete_" +
    new Date().toISOString().replace(/[:.]/g, "-") +
    ".json.gz";
  const file = path.join(root, name);
  fs.writeFileSync(file, gzipSync(Buffer.from(JSON.stringify(snapshot))), {
    mode: 0o600,
  });
  const retention = Number(
    snapshot.database.settings.backup_retention_days || 30,
  );
  for (const entry of fs.readdirSync(root)) {
    if (!/^ceet_complete_.*\.json\.gz$/.test(entry)) continue;
    const target = path.join(root, entry);
    if (Date.now() - fs.statSync(target).mtimeMs > retention * 86400000)
      fs.unlinkSync(target);
  }
  console.log(
    "Cópia completa criada:",
    file,
    "| anexos:",
    snapshot.database.files.length,
  );
} catch (error) {
  console.error("Falha no backup:", error.message);
  process.exitCode = 1;
} finally {
  await closePool();
}
