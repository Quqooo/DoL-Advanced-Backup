async function measure(work, args, config) {
  const rows = [];
  for (let i = 0; i < config.warmup + config.rounds; i++) {
    const selected = args[0];
    const restore = Array.isArray(selected);
    if (restore) await window.benchmarkRecords(selected, true);
    if (window.gc) window.gc();
    const tasks = [];
    const observer = new PerformanceObserver(list => tasks.push(...list.getEntries()));
    observer.observe({ type: 'longtask' });
    const mib = bytes => Math.round(bytes / (1024 * 1024) * 10) / 10;
    const heapBefore = performance.memory?.usedJSHeapSize ?? 0;
    let heapObserved = heapBefore;
    let phase = 'start';
    const heapByPhase = {};
    const sample = progress => {
      if (progress?.phase) phase = progress.phase;
      const heap = performance.memory?.usedJSHeapSize ?? 0;
      heapObserved = Math.max(heapObserved, heap);
      heapByPhase[phase] = Math.max(heapByPhase[phase] ?? 0, mib(heap));
    };
    const timer = setInterval(sample, 10);
    const start = performance.now();
    try {
      const result = await work(sample, ...args);
      sample();
      const end = performance.now();
      clearInterval(timer);
      if (restore) await window.benchmarkRecords(selected, false);
      await new Promise(done => setTimeout(done, 25));
      tasks.push(...observer.takeRecords());
      const durations = tasks.filter(task => task.startTime >= start && task.startTime <= end).map(task => task.duration);
      rows.push({
        ms: end - start, warmup: i < config.warmup, heapBefore: mib(heapBefore), heapObserved: mib(heapObserved),
        longTasks: durations.length, maxLongMs: Math.round(Math.max(0, ...durations)),
        longMs: Math.round(durations.reduce((sum, duration) => sum + duration, 0)), heapByPhase, ...result,
      });
    } finally {
      clearInterval(timer);
      observer.disconnect();
    }
  }
  return rows;
}

async function benchmarkRecords(selected, replace) {
  for (const addr of selected) {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open(addr.slice(4));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('parts', replace ? 'readwrite' : 'readonly');
        const store = tx.objectStore('parts');
        const read = replace ? store.put({ small: 'modified before restore' }, 0) : store.get(0);
        tx.onabort = () => { db.close(); reject(tx.error); };
        tx.oncomplete = () => {
          db.close();
          if (!replace && read.result?.small !== '记录 0') reject(new Error('恢复后合成记录不一致'));
          else resolve();
        };
      };
    });
  }
}

function seedStorage(count) {
  for (const key of Object.keys(localStorage)) if (key.startsWith('P2BenchKey:')) localStorage.removeItem(key);
  for (let i = 0; i < count; i++) localStorage.setItem('P2BenchKey:' + i, '小值 ' + i);
  if (count) localStorage.setItem('P2BenchKey:big', '界😀'.repeat(180000));
  return true;
}

async function scan(sample) {
  const before = window.AdvancedBackup.debug.scanCount();
  const selector = '[data-advbk-pane="export"] [data-advbk-refresh]';
  const button = document.querySelector(selector);
  if (!button || button.disabled) throw new Error('重扫入口不可用');
  button.click();
  const deadline = performance.now() + 30000;
  while (document.querySelector(selector)?.disabled || window.AdvancedBackup.debug.scanCount() === before) {
    if (performance.now() > deadline) throw new Error('重扫未完成');
    await new Promise(done => setTimeout(done, 10));
    sample();
  }
  return { rows: document.querySelectorAll('[data-advbk-pane="export"] .advbk-row[data-addr]').length };
}

async function seedDatabases(spec, seed) {
  for (const [index, name] of ['P2BenchSolo', 'P2BenchA', 'P2BenchB', 'P2BenchC'].entries()) {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('parts');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('parts', 'readwrite');
        const store = tx.objectStore('parts');
        const bytes = binary(spec.binary / (index === 0 ? 1 : 4), seed + index);
        store.put({ text: '界😀abc'.repeat(spec.history * (index === 0 ? 32 : 8)), binary: bytes }, 'large');
        store.put(binary(spec.binary / 8, seed + 8), 'shared');
        for (let i = 0; i < spec.records; i++) store.put({ small: '记录 ' + i }, i);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  }
  return true;
}

async function prepareExport(mode) {
  if (mode === 'file') {
    const opfs = await navigator.storage.getDirectory();
    const file = await opfs.getFileHandle('ab-bench.zip', { create: true });
    window.showSaveFilePicker = async () => file;
  } else {
    window.showSaveFilePicker = undefined;
    if (!window.__benchmarkCapture) {
      window.__benchmarkCapture = true;
      URL.createObjectURL = blob => { window.__p2Payload = blob; return 'blob:advbk-bench'; };
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { if (this.href !== 'blob:advbk-bench') click.call(this); };
    }
  }
  return true;
}

async function exportPackage(sample, compression, wrapped = false) {
  window.__p2Payload = null;
  const result = await window.AdvancedBackup.export({
    selected: ['idb:P2BenchSolo', 'idb:P2BenchA', 'idb:P2BenchB', 'idb:P2BenchC'],
    createdAt: '2026-01-01T00:00:00Z',
    options: { compression, modpackWrap: wrapped, selfScript: wrapped ? new Uint8Array([59]) : null },
    onProgress: sample,
  });
  if (result.cancelled || !result.bytes) throw new Error('合成导出没有写入');
  return { written: result.bytes, method: result.method };
}

async function restoreBlob(sample, selected) {
  const blob = window.__p2Payload;
  let loaded = 0;
  blob.slice = function (...args) { const part = Blob.prototype.slice.apply(this, args); loaded += part.size; return part; };
  try {
    const result = await window.AdvancedBackup.import({ source: blob, mode: 'merge', selected, onProgress: sample });
    if (result.failed || result.applied !== selected.length) throw new Error('Blob 恢复未成功：' + JSON.stringify(result));
    return { loaded, applied: result.applied };
  } finally {
    delete blob.slice;
  }
}

async function prepareZip() {
  const loader = window.modUtils.getModLoader();
  const register = loader.lazyRegisterNewMod;
  let received;
  // 由宿主解析；截取交给注册器的句柄，不安装合成模组。
  loader.lazyRegisterNewMod = async zip => { received = zip; return true; };
  try {
    const bytes = new Uint8Array(await window.__p2Payload.arrayBuffer());
    const ok = await window.modUtils.lazyRegisterNewModZipData(bytes);
    if (!ok || !received) throw new Error('宿主未交出 ZIP 句柄');
    window.__p2Zip = { files: received.files };
    window.__p2Payload = null;
    return true;
  } finally {
    loader.lazyRegisterNewMod = register;
  }
}

async function restoreHandle(sample, selected) {
  const zip = window.__p2Zip;
  let loaded = 0;
  let maxBacking = 0;
  const undo = [];
  for (const entry of Object.values(zip.files)) {
    const read = entry.async;
    entry.async = async function (type) {
      const bytes = await read.call(this, type);
      loaded += bytes.byteLength;
      maxBacking = Math.max(maxBacking, bytes.buffer.byteLength - bytes.byteLength);
      return bytes;
    };
    undo.push(() => { entry.async = read; });
  }
  try {
    const bundle = await window.AdvbkBench.bundleOfZip(zip);
    const result = await window.AdvbkBench.importBundle({ bundle, selected, mode: 'merge', selfPack: true, onProgress: sample });
    if (result.failed || result.applied !== selected.length) throw new Error('句柄恢复未成功：' + JSON.stringify(result));
    return { loaded, maxExtraBackingBytes: maxBacking, applied: result.applied };
  } finally {
    undo.forEach(restore => restore());
  }
}

export { measure, benchmarkRecords, seedStorage, scan, seedDatabases, prepareExport, exportPackage, restoreBlob, prepareZip, restoreHandle };
