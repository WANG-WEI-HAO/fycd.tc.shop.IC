import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditSales } from '../scripts/audit-sales.mjs';

const row = { id: 's', terminalId: 'POS-1', createdAt: { seconds: 100 }, total: 20, profit: 6, items: [{ productId: 'p', qty: 2, price: 10 }] };
const refund = { id: 'r', isVoid: true, voidOf: 's', total: -10, profit: -3, items: [{ productId: 'p', qty: 1 }] };

test('matched partial returns do not raise an alert or mutate the source', () => {
  const data = { sales: [{ ...row, refundedTotal: 10, returnedQty: { p: 1 } }, refund] };
  const before = structuredClone(data);
  assert.deepEqual(auditSales(data).issues, []);
  assert.deepEqual(data, before);
});

test('flags refund discrepancies, missing originals and possible duplicate sales', () => {
  const data = { sales: [row, refund, { ...row, id: 's2', createdAt: { seconds: 123 } }, { ...refund, id: 'r2', voidOf: 'missing' }] };
  const result = auditSales(data);
  assert.ok(result.issues.some(i => i.reason.includes('退款不符')));
  assert.ok(result.issues.some(i => i.reason.includes('找不到原單')));
  assert.ok(result.issues.some(i => i.reason.includes('30 秒')));
});
