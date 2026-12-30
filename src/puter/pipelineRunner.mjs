import { resolveNimConfig, redactKey } from "../config/nimSecrets.mjs";
import { createNimClient } from "../nim/nimClient.mjs";
import { PuterFsStore } from "./fsStore.mjs";

export async function runDiagnosticFrame(store, job, authSources = {}) {
  const nimCfg = await resolveNimConfig(authSources);
  const nim = createNimClient(nimCfg);
  await store.initWorkspace();

  const runId = job.runId;
  const baseRel = `frames/base/${runId}.png`;
  const editRel = `frames/edited/${runId}.png`;
  const videoRel = `videos/${runId}.mp4`;
  const reportRel = `reports/${runId}.json`;

  const baseBytes = await nim.generateBase(job.prompt, job.genModel, job.size);
  await store.writeFile(baseRel, new Blob([baseBytes], { type: "image/png" }));

  const editedBytes = await nim.editDiagnosticState(
    baseBytes,
    job.editInstruction,
    job.editModel
  );
  await store.writeFile(editRel, new Blob([editedBytes], { type: "image/png" }));

  const [baseStat, editStat] = await Promise.all([
    store.stat(baseRel),
    store.stat(editRel),
  ]);

  let videoMeta = null;
  if (job.report?.passed) {
    const clip = await nim.animateTransition(job.motionPrompt, job.videoModel);
    if (clip.bytes) {
      await store.writeFile(videoRel, new Blob([clip.bytes], { type: "video/mp4" }));
      videoMeta = await store.stat(videoRel);
    } else {
      videoMeta = clip.meta;
    }
  } else {
    await store.copy(editRel, `archive/${runId}_rejected.png`);
  }

  const report = {
    runId,
    authSource: nimCfg.source,
    keyFingerprint: redactKey(nimCfg.apiKey),
    metrics: job.report,
    artifacts: { baseStat, editStat, videoMeta },
    updatedAt: new Date().toISOString(),
  };

  await store.writeJson(reportRel, report);
  return report;
}

// CLI entry point for local / CI dry-run verification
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
  } else if (globalThis.puter?.fs) {
    const store = new PuterFsStore(globalThis.puter, process.env.PUTER_ROOT_DIR || "uesp-prce");
    const out = await runDiagnosticFrame(store, {
      runId: "diag-001",
      prompt: "UESP PRCE diagnostic topology diagram, clean vector grid, high contrast",
      editInstruction: "Highlight node PRCE-02 resonance fault in amber with crisp callout",
      motionPrompt: "Smooth telemetry pulse along UESP PRCE diagnostic bus",
      genModel: "black-forest-labs/flux.1-dev",
      editModel: "black-forest-labs/flux.1-kontext-dev",
      videoModel: "wan-ai/wan2.2",
      size: "1024x1024",
      report: { passed: true, td: 0.14, shi: 0.91, apexStrength: 0.0 },
    });
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log("Set globalThis.puter.fs for full run, or pass --verify-auth to validate NVIDIA_API_KEY.");
  }
}
