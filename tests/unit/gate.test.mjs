import { load, check, eq } from '../support/unit.mjs';

const { createTaskGate } = await load('ui/panel/gate.ts', 'gate');

const gate = createTaskGate();
let notified = 0;
gate.subscribe(() => {
  notified++;
});

eq('初始空闲', gate.current(), null);

const releaseExport = gate.take('export');
eq('占用后记下任务名', gate.current(), 'export');
check('占用成功返回释放函数', typeof releaseExport === 'function');
eq('占用时通知订阅者', notified, 1);

eq('已有任务时抢占失败', gate.take('snapshot'), null);
eq('抢占失败不改占用者', gate.current(), 'export');
eq('抢占失败不通知', notified, 1);

releaseExport();
eq('释放后回到空闲', gate.current(), null);
eq('释放时通知订阅者', notified, 2);

// 同一次占用重复释放不能把后来者的锁放掉
const releaseSnapshot = gate.take('snapshot');
const takeRestore = gate.take('restore');
eq('释放后可以重新占用', gate.current(), 'snapshot');
eq('占着时别的任务仍被挡', takeRestore, null);
releaseExport();
eq('迟到的重复释放无副作用', gate.current(), 'snapshot');
releaseSnapshot();
eq('正确释放后空闲', gate.current(), null);

const releaseRestore = gate.take('restore');
eq('第三个任务也能占用', gate.current(), 'restore');
releaseRestore();

/* ---------- 来源代次：迟到的读包结果不能覆盖新的来源 ---------- */

const { createSourceRun } = await load('ui/panel/source-run.ts', 'source-run');

const run = createSourceRun();
const first = run.begin();
check('第一次来源有效', run.current(first));
const second = run.begin();
check('新来源让旧的失效', !run.current(first));
check('新来源自己有效', run.current(second));
const third = run.begin();
check('连续切换只认最后一次', !run.current(second) && run.current(third));

// 代次只增不减：同一个值不会被后来的选择复用
const seen = new Set([first, second, third]);
check('代次互不相同', seen.size === 3);
