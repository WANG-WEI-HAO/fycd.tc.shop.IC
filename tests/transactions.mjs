// Run the actual checkout/return handlers with an in-memory Firestore transaction.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const handlers = app.slice(
  app.indexOf('async function checkout()'),
  app.indexOf('function renderMonthlyAndARAP()'),
);
const product = { name: '茶', price: 20, cost: 5, stock: 8, active: true };
const original = {
  id: 'orig',
  items: [{ productId: 'p', name: '茶', qty: 2, price: 20, cost: 5 }],
  subtotal: 40,
  total: 30,
  profit: 20,
  payment: '現金',
};

function setup({ sale = original, live = sale, deleted = false, count = 1, input = '1' } = {}) {
  const writes = new Map();
  const messages = [];
  const report = (...args) => messages.push(args);
  const tx = {
    get: async (ref) => ({
      exists: () => ref.path === 'sales' || !deleted,
      data: () => (ref.path === 'sales' ? live : product),
    }),
    set: (ref, data) => writes.set(ref.path + '/' + ref.id, structuredClone(data)),
    update: (ref, data) => tx.set(ref, data),
  };
  const context = {
    db: {},
    functions: {},
    httpsCallable: () => async () => {
      throw Object.assign(new Error("Offline fallback"), { code: "functions/not-found" });
    },
    currentUser: { uid: 'staff' },
    sales: [sale],
    payment: '現金',
    activeTerminalCode: 'POS-1',
    cart: Array.from({ length: count }, (_, i) => ({ id: 'p' + i, qty: 1 })),
    getEffectiveAccess: () => ({ canProcessReturn: true, canDiscountOrCredit: false }),
    uiPrompt: async () => input,
    getOperatorName: () => 'test',
    showMsg: report,
    showToast: report,
    $: () => ({ value: '' }),
    renderPOS() {},
    showReceiptModal() {},
    collection: (_, path) => ({ path }),
    doc: (base, path, id) => ({ path: path || base.path, id: id || 'new' }),
    serverTimestamp: () => 123,
    runTransaction: (_, work) => work(tx),
    allocateSeqTx: async (_, prefix) => ({
      cRef: { path: 'counters', id: prefix },
      next: 1,
      receiptNo: prefix + '20260101-001',
    }),
  };
  runInNewContext(handlers, context);
  return { writes, messages, ...context };
}

test('volunteer checkout records matching IDs, quantities and stock', async () => {
  const c = setup({ count: 4 });
  await c.checkout();
  assert.equal(c.messages[0][0], 'success', JSON.stringify(c.messages));
  const sale = c.writes.get('sales/new');
  assert.equal(sale.total, 80);
  assert.deepEqual(sale.productIds, Object.keys(sale.stockDeltas));
  for (const id of sale.productIds) assert.equal(c.writes.get('products/' + id).stock, 7);
});
test('21 volunteer lines are rejected before writing', async () => {
  const c = setup({ count: 21 });
  await c.checkout();
  assert.match(c.messages[0][1], /20 項/);
  assert.equal(c.writes.size, 0);
});
for (const legacy of [true, false])
  test('full reversal, legacy=' + legacy, async () => {
    const c = setup({ sale: legacy ? original : { ...original, stockDeltas: { p: 2 } } });
    await c.voidSale('orig');
    assert.equal(c.messages[0][0], 'success', JSON.stringify(c.messages));
    const rev = c.writes.get('sales/new');
    assert.deepEqual(rev.productIds, legacy ? ['p'] : undefined);
    assert.deepEqual(rev.stockDeltas, { p: 2 });
    assert.deepEqual(c.writes.get('sales/orig').returnedQty, { p: 2 });
    assert.equal(c.writes.get('products/p').stock, 10);
  });
for (const deleted of [true, false])
  test('discounted partial return, deleted=' + deleted, async () => {
    const c = setup({ deleted });
    await c.partialReturnSale('orig', 0, 2);
    assert.equal(c.messages[0][0], 'success', JSON.stringify(c.messages));
    assert.equal(c.writes.get('sales/new').total, -15);
    assert.deepEqual(c.writes.get('sales/new').stockDeltas, { p: 1 });
    assert.deepEqual(c.writes.get('sales/orig').returnedQty, { p: 1 });
    assert.equal(c.writes.get('products/p')?.stock, deleted ? undefined : 9);
  });
for (const [label, update] of Object.entries({
  concurrent: { returnedQty: { p: 2 } },
  untracked: { refundedTotal: 10 },
  changed: { items: [{ ...original.items[0], price: 1 }] },
  closed: { isFullyVoided: true },
}))
  test('reject stale partial return: ' + label, async () => {
    const c = setup({ live: { ...original, ...update } });
    await c.partialReturnSale('orig', 0, 2);
    assert.equal(c.messages[0][0], 'error');
    assert.equal(c.writes.size, 0);
  });

test('fractional return quantities are rejected before writing', async () => {
  const c = setup({ input: '1.5' });
  await c.partialReturnSale('orig', 0, 2);
  assert.match(c.messages[0][1], /整數/);
  assert.equal(c.writes.size, 0);
});

test('fallback rejects five volunteer lines without writing', async () => {
  const c = setup({ count: 5 });
  await c.checkout();
  assert.match(c.messages[0][1], /4 項/);
  assert.equal(c.writes.size, 0);
});
