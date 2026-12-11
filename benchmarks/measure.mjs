const memoryKeys = ['rss', 'heapUsed', 'arrayBuffers'];

export function summarize(rows) {
  const times = rows.filter(row => !row.warmup).map(row => row.ms).sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  return { min: times[0], median: (times[mid] + times[Math.floor((times.length - 1) / 2)]) / 2, max: times.at(-1) };
}

export async function sample(run, { rounds, warmup }, { prepare, verify } = {}) {
  const rows = [];
  for (let index = 0; index < warmup + rounds; index++) {
    const prepared = await prepare?.();
    globalThis.gc?.();
    const before = process.memoryUsage();
    const peak = Object.fromEntries(memoryKeys.map(key => [key, before[key]]));
    const phasePeak = {};
    const observe = progress => {
      const usage = process.memoryUsage();
      const phase = progress?.phase;
      if (phase) phasePeak[phase] ??= {};
      for (const key of memoryKeys) {
        peak[key] = Math.max(peak[key], usage[key]);
        if (phase) phasePeak[phase][key] = Math.max(phasePeak[phase][key] ?? 0, usage[key]);
      }
    };
    const timer = setInterval(observe, 10);
    const start = performance.now();
    try {
      const result = await run(prepared, observe);
      const ms = performance.now() - start;
      observe();
      const measurements = await verify?.(result, prepared);
      rows.push({ ms, warmup: index < warmup, memoryBefore: before, sampledMemoryPeak: peak, phasePeak, ...measurements });
    } finally {
      clearInterval(timer);
    }
  }
  return rows;
}
