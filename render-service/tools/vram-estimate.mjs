#!/usr/bin/env node
// vram-estimate CLI:  node tools/vram-estimate.mjs <a.vrm> [b.vrm ...] [--fixed 120]
import { estimate, sceneVramMiB } from '../vram-estimate.mjs';
const args = process.argv.slice(2), fixedAt = args.indexOf('--fixed'), FIXED = fixedAt >= 0 ? +args.splice(fixedAt, 2)[1] : 120;
const rows = args.map(estimate); console.table(rows);
const sum = rows.reduce((s, r) => s + r.modelMiB, 0);
console.log(`model-dependent part: ${rows.map((r) => r.modelMiB).join(' + ')} = ${sum.toFixed(1)} MiB; fixed part ${FIXED} MiB  =>  estimated peak for these ${rows.length} actors in one scene: ${sceneVramMiB(rows.map((r) => r.modelMiB), FIXED)} MiB`);
console.log('uncertainty: x0.6 .. x1.5 on the model part (estimator vs. real driver allocation: alignment, driver copies, MSAA resolve, shader cache); the fixed part is a guess');
console.log('anchor: a flat single-VRM /jobs run on the 3090 measured +420..456 MiB in total (memory/2026-11-06) — compare with row 1 + the fixed part');
