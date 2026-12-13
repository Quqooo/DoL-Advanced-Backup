// Node 的 spec 报告直接输出日志，TAP 在诊断行前加 "# "。
export function matrixResult(content, code) {
  const lines = content.split(/\r?\n/).map(line => line.replace(/^# /, ''));
  const summary = lines.find(line => /^回归完成：\d+ 项通过，\d+ 项跳过$/.test(line))?.slice('回归完成：'.length);
  const details = lines.filter(line => /^\[(?:SKIP|FAIL)\]/.test(line));
  return { ok: code === 0 && Boolean(summary) && !details.some(line => line.startsWith('[FAIL]')), summary, details };
}
