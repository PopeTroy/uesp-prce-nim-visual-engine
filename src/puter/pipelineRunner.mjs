export async function runDiagnosticFrame(store, nim, job) {
  await store.initWorkspace();

  const runId = job.runId;
  const baseRel = `frames/base/${runId}.png`;
  const editRel = `frames/edited/${runId}.png`;
  const videoRel = `videos/${runId}.mp4`;
  const reportRel = `reports/${runId}.json`;

  // 1. Generate base diagram and persist to puter.fs
  const baseBytes = await nim.generateBase(job.prompt, job.genModel);
  await store.writeFile(baseRel, new Blob([baseBytes], { type: "image/png" }));

  // 2. Edit diagnostic state and persist
  const editedBytes = await nim.editDiagnosticState(baseBytes, job.editInstruction, job.editModel);
  await store.writeFile(editRel, new Blob([editedBytes], { type: "image/png" }));

  // 3. Verify artifacts via stat() before animating
  const [baseStat, editStat] = await Promise.all([store.stat(baseRel), store.stat(editRel)]);

  // 4. Animate only if diagnostic gates pass
  let videoMeta = null;
  if (job.report.passed) {
    const clip = await nim.animateTransition(job.motionPrompt, job.videoModel);
    await store.writeFile(videoRel, new Blob([clip.bytes], { type: "video/mp4" }));
    videoMeta = await store.stat(videoRel);
  } else {
    await store.copy(editRel, `archive/${runId}_rejected.png`);
  }

  const report = {
    runId,
    metrics: job.report,
    artifacts: { baseStat, editStat, videoMeta },
    updatedAt: new Date().toISOString(),
  };
  await store.writeJson(reportRel, report);
  return report;
}
