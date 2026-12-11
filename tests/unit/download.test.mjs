// 落盘句柄：文件流、下载、安卓壳三条路径的收尾语义（用假句柄，不碰真浏览器）
import { load, check, eq } from '../support/unit.mjs';


// download.ts 只在函数体里碰 window / document / URL，模块加载不需要它们
const saved = { blob: null, name: '' };
globalThis.URL.createObjectURL = blob => {
  saved.blob = blob;
  return 'blob:fake';
};
globalThis.URL.revokeObjectURL = () => undefined;
globalThis.document = {
  // detectLang 查页面文本；这份桩只测下载路径
  querySelector: () => null,
  createElement: () => ({
    href: '',
    download: '',
    rel: '',
    click() {
      saved.name = this.download;
    },
    remove() {},
  }),
  body: { appendChild() {} },
};

const { openSink } = await load('host/download.ts', 'download');

/* ---------- 文件流：picker ---------- */
const writables = [];
globalThis.window = {
  showSaveFilePicker: async () => ({
    createWritable: async () => {
      const target = {
        parts: [],
        closed: false,
        aborted: false,
        async write(chunk) {
          target.parts.push([...chunk]);
        },
        async close() {
          target.closed = true;
        },
        async abort() {
          target.aborted = true;
        },
      };
      writables.push(target);
      return target;
    },
  }),
};

const picker = await openSink('AdvancedBackup-1.zip');
eq('有选择器时走 picker', picker.method, 'picker');

const stream = picker.stream();
await stream.write(new Uint8Array([1, 2]));
await stream.write(new Uint8Array([3]));
await stream.close('final.zip');
const first = writables.at(-1);
eq('文件流按顺序写入', first.parts.flat(), [1, 2, 3]);
check('文件流 close 之后落定', first.closed);

// 中途放弃：掐断句柄，且之后 close 不再碰它
const second = picker.stream();
await second.write(new Uint8Array([9]));
await second.abort();
const target = writables.at(-1);
check('abort 掐断文件流', target.aborted);
await second.close();
check('abort 之后 close 不写', target.closed === false);

// close 失败不是成功终态：调用方收尾时仍能中止底层可写会话
const failedClose = picker.stream();
await failedClose.write(new Uint8Array([4]));
const failedTarget = writables.at(-1);
failedTarget.close = async () => { throw new Error('close failed'); };
let closeError = '';
try { await failedClose.close(); } catch (error) { closeError = error.message; }
eq('close 失败原样抛出', closeError, 'close failed');
await failedClose.abort();
check('close 失败后仍可 abort', failedTarget.aborted);

// 文件流是惰性打开的：abort 之前没写过就完全没碰过句柄
const untouched = picker.stream();
await untouched.close();
check('没写过就 close 只落定空文件', writables.at(-1).closed === true && writables.at(-1).parts.length === 0);

/* ---------- 下载：没有选择器时的回退 ---------- */
delete globalThis.window.showSaveFilePicker;
const download = await openSink('fallback.zip');
eq('没有选择器时走下载', download.method, 'download');
const downloadStream = download.stream();
await downloadStream.write(new Uint8Array([7, 8]));
await downloadStream.close('pkg.zip');
check('下载拿到的是 Blob', saved.blob instanceof Blob);
eq('下载 Blob 的大小', saved.blob.size, 2);
eq('下载用最终文件名', saved.name, 'pkg.zip');

/* ---------- 安卓壳：插件只收整块 Blob ---------- */
let received = null;
globalThis.window.cordova = {
  plugins: {
    saveDialog: {
      async saveFile(blob, name) {
        received = { size: blob.size, name };
      },
    },
  },
};
const native = await openSink('android.zip');
eq('有安卓插件时走 cordova', native.method, 'cordova');
const nativeStream = native.stream();
await nativeStream.write(new Uint8Array([5, 6, 7]));
await nativeStream.close('pkg2.zip');
eq('安卓插件拿到 Blob 与最终名字', received, { size: 3, name: 'pkg2.zip' });

// 壳里没有插件时应报错，不能显示「已导出」
// 文案走词条（`messageError`），所以断言渲染后的句子而不是 `error.message`（那是 id）
globalThis.window.cordova = {};
let failed = '';
try {
  await openSink('android.zip');
} catch (error) {
  failed = error.id;
}
eq('安卓版无法保存文件时报错', failed, 'androidNoSaveDialog');

/* ---------- 导出：准备阶段失败也要收掉已打开的句柄 ---------- */

// 句柄在压缩之前就打开了（选择器要用户手势），之后任何一步抛错都不能把它晾着：
// 文件流是一个已开的可写会话，不 abort 会留下半份临时文件。
const { exportPackage } = await load('app/export.ts', 'export-cleanup', {
  plugins: [{
    name: 'export-probe',
    setup(build) {
      build.onResolve({ filter: /host\/download$/ }, () => ({ path: 'download', namespace: 'probe' }));
      build.onResolve({ filter: /\.\/scan$/ }, () => ({ path: 'scan', namespace: 'probe' }));
      build.onLoad({ filter: /^download$/, namespace: 'probe' }, () => ({
        loader: 'js',
        contents: `export async function openSink() { return globalThis.__exportProbe.sink(); }`,
      }));
      build.onLoad({ filter: /^scan$/, namespace: 'probe' }, () => ({
        loader: 'js',
        contents: `export async function scan() { return globalThis.__exportProbe.scan(); }`,
      }));
    },
  }],
});

function fakeSink(log) {
  return {
    method: 'picker',
    stream: () => ({
      async write() {},
      async close() { log.push('close'); },
      async abort() { log.push('abort'); },
    }),
    async write() {},
  };
}

const exportLog = [];
globalThis.__exportProbe = {
  sink: () => fakeSink(exportLog),
  scan: async () => { throw new Error('采集失败'); },
};

let exportError = '';
try {
  await exportPackage({});
} catch (error) {
  exportError = error.message;
}
eq('准备阶段失败时错误原样抛出', exportError, '采集失败');
eq('准备阶段失败也 abort 文件流', exportLog, ['abort']);
// 正常路径依赖真 IndexedDB 才能跑完整打包，留给 e2e；这里只钉住失败路径的清理

delete globalThis.__exportProbe;
