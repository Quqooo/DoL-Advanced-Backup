import { setTimeout as sleep } from 'node:timers/promises';

// 对需要用户手势、页面重载或设备仿真的场景使用 Playwright 管理的 CDP 会话。
export async function gameCdp(page, context) {
  const session = await context.newCDPSession(page);
  const errors = [];
  const dialogs = [];
  const logs = [];
  const trace = [];
  const warns = [];
  page.on('dialog', dialog => {
    dialogs.push(`${dialog.type()}: ${dialog.message()}`);
    void dialog.accept().catch(() => {});
  });
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  session.on('Runtime.consoleAPICalled', ({ type, args }) => {
    const message = args.map(arg => arg.value ?? arg.description ?? '').join(' ');
    logs.push(`${type}: ${message.slice(0, 1000)}`);
    if (logs.length > 200) logs.shift();
    if (trace.length < 4000 && /JSZip|ModZipReader|IndexDBLoader|Cannot|Error/i.test(message)) {
      trace.push(`${type}: ${message.slice(0, 400)}`);
    }
    if (type === 'warning' && message.includes('[AdvancedBackup]')) warns.push(message);
  });
  await session.send('Runtime.enable');
  await session.send('Page.enable');

  async function evaluate(expression, timeout = 180_000) {
    let timer;
    try {
      const result = await Promise.race([
        session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`浏览器未在 ${timeout} ms 内返回 JavaScript 执行结果`)), timeout);
        }),
      ]);
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      }
      return result.result.value;
    } finally {
      clearTimeout(timer);
    }
  }

  async function waitFor(expression, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(`(() => { try { return Boolean(${expression}); } catch { return false; } })()`, deadline - Date.now())) {
          return true;
        }
      } catch (error) {
        if (page.isClosed()) throw error;
      }
      await sleep(Math.min(200, Math.max(0, deadline - Date.now())));
    }
    return false;
  }

  return { send: (method, params) => session.send(method, params), evaluate, waitFor, errors, dialogs, logs, trace, warns };
}
