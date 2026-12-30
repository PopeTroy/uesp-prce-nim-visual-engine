import fs from "node:fs/promises";
import path from "node:path";
import { resolveNimConfig, redactKey } from "../config/nimSecrets.mjs";
import { createNimClient } from "../nim/nimClient.mjs";
import { PuterFsStore } from "./fsStore.mjs";
import { sha256Buffer, writeSha256Manifest } from "../artifacts/sha256Manifest.mjs";
import { uploadMediaToWordPress } from "../wp/mediaUploader.mjs";

export function parseReferenceLinks(raw = "") {
  return String(raw)
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s));
}

export async function runDiagnosticFrame(store, job, authSources = {}) {
  const nimCfg = await resolveNimConfig(authSources);
  const nim = createNimClient(nimCfg);

  const runId = job.runId || `run-${Date.now()}`;
  const artifactsRoot = path.resolve(job.artifactsRoot || "artifacts");
  const outDir = path.join(artifactsRoot, runId);
  await fs.mkdir(outDir, { recursive: true });

  const links = parseReferenceLinks(job.referenceLinks);
  const linkContext = links.length ? `\nReference URLs: ${links.join(", ")}` : "";
  const effectivePrompt = `${job.prompt}${linkContext}`;

  const baseFile = path.join(outDir, `${runId}_base.png`);
  const baseFallbackSvgFile = path.join(outDir, `${runId}_base_fallback.svg`);
  const editFile = path.join(outDir, `${runId}_edited.png`);
  const editFallbackSvgFile = path.join(outDir, `${runId}_edited_fallback.svg`);
  const videoFile = path.join(outDir, `${runId}_motion.mp4`);

  let baseResult;
  let editResult;
  let clip = null;
  let videoBytes = null;
  let videoUploaded = false;

  const hashes = {
    basePngSha256: null,
    baseFallbackSvgSha256: null,
    editedPngSha256: null,
    editedFallbackSvgSha256: null,
    videoMp4Sha256: null,
  };

  try {
    baseResult = await nim.generateBase(effectivePrompt, job.genModel, job.size || "1024x1024");
    const baseBytes = Buffer.from(baseResult.bytes);
    await fs.writeFile(baseFile, baseBytes);
    hashes.basePngSha256 = sha256Buffer(baseBytes);

    if (baseResult.svg) {
      const baseSvgBytes = Buffer.from(baseResult.svg);
      await fs.writeFile(baseFallbackSvgFile, baseSvgBytes);
      hashes.baseFallbackSvgSha256 = sha256Buffer(baseSvgBytes);
    }

    editResult = await nim.editDiagnosticState(
      baseBytes,
      `${job.editInstruction}${linkContext}`,
      job.editModel
    );
    const editedBytes = Buffer.from(editResult.bytes);
    await fs.writeFile(editFile, editedBytes);
    hashes.editedPngSha256 = sha256Buffer(editedBytes);

    if (editResult.svg) {
      const editSvgBytes = Buffer.from(editResult.svg);
      await fs.writeFile(editFallbackSvgFile, editSvgBytes);
      hashes.editedFallbackSvgSha256 = sha256Buffer(editSvgBytes);
    }

    if (job.report?.passed !== false) {
      clip = await nim.animateTransition(job.motionPrompt, job.videoModel);
      if (clip?.bytes) {
        videoBytes = Buffer.from(clip.bytes);
        await fs.writeFile(videoFile, videoBytes);
        hashes.videoMp4Sha256 = sha256Buffer(videoBytes);
        videoUploaded = true;
      }
    }

    // Optional mirror to puter.fs when available
    let puterMirrored = false;
    if (store) {
      await store.initWorkspace();
      await store.writeFile(`frames/base/${runId}.png`, new Blob([baseBytes], { type: "image/png" }));
      if (baseResult.svg) {
        await store.writeFile(
          `frames/base/${runId}_fallback.svg`,
          new Blob([baseResult.svg], { type: "image/svg+xml" })
        );
      }
      await store.writeFile(`frames/edited/${runId}.png`, new Blob([editedBytes], { type: "image/png" }));
      if (editResult.svg) {
        await store.writeFile(
          `frames/edited/${runId}_fallback.svg`,
          new Blob([editResult.svg], { type: "image/svg+xml" })
        );
      }
      if (videoBytes) {
        await store.writeFile(`videos/${runId}.mp4`, new Blob([videoBytes], { type: "video/mp4" }));
      }
      puterMirrored = true;
    }

    // WordPress media uploads (image + video), guarded against 1x1 fallback PNGs
    const wpUploads = { image: null, video: null };
    const allowFallbackWpUpload =
      String(process.env.WP_ALLOW_FALLBACK_UPLOAD || "false").toLowerCase() === "true";

    if (job.uploadWordPress) {
      const wpOpts = {
        wpBaseUrl: process.env.WP_BASE_URL,
        wpUsername: process.env.WP_USERNAME,
        wpAppPassword: process.env.WP_APP_PASSWORD,
        wpBearerToken: process.env.WP_BEARER_TOKEN,
      };

      if (editResult.source !== "fallback" || allowFallbackWpUpload) {
        wpUploads.image = await uploadMediaToWordPress(editFile, {
          ...wpOpts,
          mimeType: "image/png",
          title: `UESP PRCE ${runId} Diagnostic Frame`,
          altText: job.prompt.slice(0, 120),
          caption: `run=${runId} | source=${editResult.source}`,
          sha256: hashes.editedPngSha256,
        });
      } else {
        wpUploads.image = {
          skipped: true,
          reason: `Skipped fallback image upload (editSource=${editResult.source})`,
        };
      }

      if (videoUploaded) {
        wpUploads.video = await uploadMediaToWordPress(videoFile, {
          ...wpOpts,
          mimeType: "video/mp4",
          title: `UESP PRCE ${runId} Motion`,
          caption: `run=${runId}`,
          sha256: hashes.videoMp4Sha256,
        });
      }
    }

    const diagnostics = {
      baseSource: baseResult.source, // "openrouter" | "infer" | "genai" | "fallback"
      baseModelUsed: baseResult.modelUsed || job.genModel,
      baseError: baseResult.error || null,
      editSource: editResult.source, // "openrouter" | "infer" | "genai" | "fallback"
      editModelUsed: editResult.modelUsed || job.editModel,
      editError: editResult.error || null,
      videoSource: clip?.meta?.source || (clip?.bytes ? "remote" : "skipped"),
    };

    const report = {
      runId,
      status: "ok",
      authSource: nimCfg.source,
      keyFingerprint: redactKey(nimCfg.apiKey),
      prompt: job.prompt,
      referenceLinks: links,
      diagnostics,
      hashes,
      puterMirrored,
      wpUploads,
      updatedAt: new Date().toISOString(),
    };

    await fs.writeFile(path.join(outDir, `${runId}_report.json`), JSON.stringify(report, null, 2), "utf8");

    const manifest = await writeSha256Manifest(artifactsRoot, {
      runId,
      status: "ok",
      githubRunId: process.env.GITHUB_RUN_ID || null,
      githubSha: process.env.GITHUB_SHA || null,
      referenceLinks: links,
      diagnostics,
      wpUploads,
    });

    if (store) {
      await store.writeJson(`reports/${runId}.json`, { ...report, manifest });
    }

    return { report, manifest };
  } catch (err) {
    const errorReport = {
      runId,
      status: "failed",
      authSource: nimCfg.source,
      keyFingerprint: redactKey(nimCfg.apiKey),
      error: err.message,
      endpoints: nimCfg.endpoints,
      models: {
        genModel: job.genModel,
        editModel: job.editModel,
        videoModel: job.videoModel,
      },
      referenceLinks: links,
      hashes,
      updatedAt: new Date().toISOString(),
    };

    await fs.writeFile(
      path.join(outDir, `${runId}_error.json`),
      JSON.stringify(errorReport, null, 2),
      "utf8"
    );

    const manifest = await writeSha256Manifest(artifactsRoot, {
      runId,
      status: "failed",
      githubRunId: process.env.GITHUB_RUN_ID || null,
      githubSha: process.env.GITHUB_SHA || null,
      error: err.message,
    });

    if (store) {
      await store.initWorkspace();
      await store.writeJson(`reports/${runId}_error.json`, { ...errorReport, manifest });
    }

    throw err;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--verify-auth")) {
    const cfg = await resolveNimConfig();
    console.log(
      JSON.stringify({
        ok: true,
        source: cfg.source,
        key: redactKey(cfg.apiKey),
        endpoints: cfg.endpoints,
      })
    );
  } else if (args.has("--execute")) {
    const store = globalThis.puter?.fs
      ? new PuterFsStore(globalThis.puter, process.env.PUTER_ROOT_DIR || "uesp-prce")
      : null;

    const runId =
      (process.env.PIPELINE_RUN_ID || "").trim() ||
      `run-${process.env.GITHUB_RUN_ID || Date.now()}`;

    const uploadWp =
      String(process.env.PIPELINE_UPLOAD_WP || "true").toLowerCase() === "true";

    const result = await runDiagnosticFrame(store, {
      runId,
      artifactsRoot: "artifacts",
      prompt:
        process.env.PIPELINE_PROMPT ||
        "UESP PRCE diagnostic topology diagram, clean vector grid, high contrast",
      editInstruction:
        process.env.PIPELINE_EDIT_INSTRUCTION ||
        "Highlight node PRCE-02 resonance fault in amber with crisp callout",
      motionPrompt:
        process.env.PIPELINE_MOTION_PROMPT ||
        "Smooth telemetry pulse along UESP PRCE diagnostic bus",
      referenceLinks: process.env.PIPELINE_REFERENCE_LINKS || "",
      genModel: process.env.PIPELINE_GEN_MODEL || "black-forest-labs/flux.1-dev",
      editModel: process.env.PIPELINE_EDIT_MODEL || "black-forest-labs/flux.1-kontext-dev",
      videoModel: process.env.PIPELINE_VIDEO_MODEL || "wan-ai/wan2.2",
      uploadWordPress: uploadWp,
      report: { passed: true },
    });

    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log("Usage: --verify-auth | --execute");
  }
}
