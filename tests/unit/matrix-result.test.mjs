import assert from 'node:assert/strict';
import test from 'node:test';
import { matrixResult } from '../game/matrix-result.mjs';

for (const prefix of ['', '# ']) {
  test('宿主矩阵识别 ' + (prefix ? 'TAP' : 'spec') + ' 日志并保留失败状态', () => {
    const log = prefix + '[SKIP] optional\r\n' + prefix + '回归完成：12 项通过，1 项跳过\r\n';
    assert.deepEqual(matrixResult(log, 0), { ok: true, summary: '12 项通过，1 项跳过', details: ['[SKIP] optional'] });
    assert.equal(matrixResult(log, 1).ok, false);
    assert.equal(matrixResult(log, null).ok, false);
    assert.equal(matrixResult(log + prefix + '[FAIL] bad', 0).ok, false);
    assert.equal(matrixResult(prefix + '[PASS] partial', 0).ok, false);
  });
}
