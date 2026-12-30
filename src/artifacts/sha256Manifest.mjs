import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function walkFiles(dir, baseDir = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full, baseDir)));
    } else if (
      entry.isFile() &&
      entry.name !== "SHA256SUMS.txt" &&
      entry.name !== "manifest.json"
    ) {
      files.push({
        fullPath: full,
        relPath: path.relative(baseDir, full).split(path.sep).join("/"),
      });
    }
  }
  return files;
}

export async function writeSha256Manifest(artifactsDir, extraMetadata = {}) {
  const files = await walkFiles(artifactsDir);
  const records = [];
  const sumLines = [];

  for (const f of files.sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    const buf = await fs.readFile(f.fullPath);
    const digest = sha256Buffer(buf);
    records.push({
      path: f.relPath,
      bytes: buf.length,
      sha256: digest,
    });
    sumLines.push(`${digest}  ${f.relPath}`);
  }

  await fs.writeFile(
    path.join(artifactsDir, "SHA256SUMS.txt"),
    sumLines.join("\n") + (sumLines.length ? "\n" : ""),
    "utf8"
  );

  const manifest = {
    algorithm: "sha256",
    generatedAt: new Date().toISOString(),
    fileCount: records.length,
    files: records,
    ...extraMetadata,
  };

  await fs.writeFile(
    path.join(artifactsDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf8"
  );

  return manifest;
}
