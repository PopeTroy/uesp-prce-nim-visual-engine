export class PuterFsStore {
  constructor(puterClient = globalThis.puter, rootDir = "uesp-prce") {
    if (!puterClient?.fs) {
      throw new Error("puter.fs is not available. Load Puter.js or pass a puter client.");
    }
    this.puter = puterClient;
    this.fs = puterClient.fs;
    this.rootDir = rootDir.replace(/^\/+|\/+$/g, "");
  }

  path(rel = "") {
    const clean = rel.replace(/^\/+/, "");
    return clean ? `${this.rootDir}/${clean}` : this.rootDir;
  }

  async initWorkspace() {
    const dirs = ["", "runs", "frames/base", "frames/edited", "videos", "reports", "archive"];
    for (const d of dirs) {
      await this.mkdir(d, { createMissingParents: true });
    }
  }

  async mkdir(relDir, options = {}) {
    return this.fs.mkdir(this.path(relDir), {
      createMissingParents: true,
      overwrite: false,
      dedupeName: false,
      ...options,
    });
  }

  async writeFile(relPath, data, options = {}) {
    return this.fs.write(this.path(relPath), data, {
      createMissingParents: true,
      overwrite: true,
      dedupeName: false,
      ...options,
    });
  }

  async writeJson(relPath, payload, options = {}) {
    return this.writeFile(relPath, JSON.stringify(payload, null, 2), options);
  }

  async readBlob(relPath) {
    return this.fs.read(this.path(relPath));
  }

  async readText(relPath) {
    const blob = await this.readBlob(relPath);
    return typeof blob === "string" ? blob : blob.text();
  }

  async readJson(relPath) {
    return JSON.parse(await this.readText(relPath));
  }

  async stat(relPath) {
    return this.fs.stat(this.path(relPath));
  }

  async exists(relPath) {
    try {
      await this.stat(relPath);
      return true;
    } catch {
      return false;
    }
  }

  async readdir(relDir = "") {
    return this.fs.readdir(this.path(relDir));
  }

  async copy(srcRel, destRel) {
    return this.fs.copy(this.path(srcRel), this.path(destRel));
  }

  async move(srcRel, destRel) {
    return this.fs.move(this.path(srcRel), this.path(destRel));
  }

  async rename(srcRel, newName) {
    return this.fs.rename(this.path(srcRel), newName);
  }

  async delete(relPathOrArray, options = {}) {
    const targets = Array.isArray(relPathOrArray)
      ? relPathOrArray.map((p) => this.path(p))
      : this.path(relPathOrArray);
    return this.fs.delete(targets, {
      recursive: true,
      descendantsOnly: false,
      ...options,
    });
  }
}
