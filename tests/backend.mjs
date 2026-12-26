// Execute the production handlers with Admin SDK-shaped snapshots and atomic writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');

function setup(role = 'admin', count = 1) {
  let id = 0;
  let docs = { 'users/u': { role, status: 'approved', active: true } };
  const items = Array.from({ length: count }, (_, i) => {
    docs['products/p' + i] = { name: '茶', price: 10, cost: 3, stock: 6 };
    return { id: 'p' + i, qty: 2 };
  });
  const db = {
    collection: name => ({
      doc(key = String(++id)) {
        const path = name + '/' + key;
        return { id: key, path, get: async () => ({
          exists: Object.hasOwn(docs, path), data: () => structuredClone(docs[path]),
        }) };
      },
    }),
    async runTransaction(fn) {
      const next = structuredClone(docs);
      const result = await fn({
        get: ref => ref.get(),
        set: (ref, data) => { next[ref.path] = data; },
        update: (ref, data) => Object.assign(next[ref.path], data),
      });
      docs = next;
      return result;
    },
  };
  const api = {};
  const sdk = {
    initializeApp() {}, getFirestore: () => db, FieldValue: { serverTimestamp: () => 123 },
    onCall: (_, handler) => handler, onSchedule() {},
    HttpsError: class extends Error {
      constructor(code, message) { super(message); this.code = code; }
    },
  };
  runInNewContext(source, { exports: api, require: () => sdk });
  const call = (name, data) => api[name]({ auth: { uid: 'u' }, data });
  return {
    call, get docs() { return docs; },
    checkout: () => call('posCheckout', { items, payment: '現金' }),
  };
}

for (const [role, max] of [['staff', 20], ['admin', 50]]) {
  test(role + ' checkout limit', async () => {
    const c = setup(role, max);
    const sale = await c.checkout();
    assert.equal(sale.total, max * 20);
    assert.equal(c.docs['products/p0'].stock, 4);
    await assert.rejects(setup(role, max + 1).checkout(), { code: 'invalid-argument' });
    if (role === 'admin') {
      const data = { saleId: sale.id };
      await c.call('posVoidSale', data);
      assert.equal(c.docs['products/p0'].stock, 6);
      await assert.rejects(c.call('posVoidSale', data), { code: 'failed-precondition' });
    }
  });
}

for (const deleted of [false, true]) {
  test('partial refund and inventory, deleted=' + deleted, async () => {
    const c = setup();
    const { id } = await c.checkout();
    if (deleted) delete c.docs['products/p0'];
    const data = { saleId: id, itemIdx: 0, qty: 1 };
    await assert.rejects(c.call("posPartialReturn", { ...data, qty: 1.5 }), { code: "invalid-argument" });
    const result = await c.call('posPartialReturn', data);
    assert.equal(result.restocked, !deleted);
    assert.equal(c.docs['sales/' + result.id].total, -10);
    assert.equal(c.docs['sales/' + id].returnedQty.p0, 1);
    assert.equal(c.docs['products/p0']?.stock, deleted ? undefined : 5);
    const before = structuredClone(c.docs);
    await assert.rejects(c.call('posPartialReturn', { ...data, qty: 2 }), { code: 'failed-precondition' });
    assert.deepEqual(structuredClone(c.docs), before);
  });
}

test('checkout, partial return and reversal replay once per request', async () => {
  for (const operation of ['posPartialReturn', 'posVoidSale']) {
    const c = setup();
    const data = { requestId: crypto.randomUUID(), items: [{ id: 'p0', qty: 2 }], payment: '現金' };
    const sale = await c.call('posCheckout', data);
    assert.equal((await c.call('posCheckout', data)).id, sale.id);
    assert.equal(c.docs['products/p0'].stock, 4);
    await assert.rejects(c.call('posCheckout', { ...data, payment: '轉帳' }), { code: 'already-exists' });
    const refund = { requestId: crypto.randomUUID(), saleId: sale.id, itemIdx: 0, qty: 1 };
    const result = await c.call(operation, refund);
    assert.equal((await c.call(operation, refund)).id, result.id);
    assert.equal(c.docs['products/p0'].stock, operation === 'posVoidSale' ? 6 : 5);
  }
});

for (const orderDiscount of [20, 26, 30]) {
  test('return all units in three steps, discount ' + orderDiscount, async () => {
    const c = setup();
    const sale = await c.call('posCheckout', { items: [{ id: 'p0', qty: 3 }], payment: '記帳', orderDiscount });
    let profit = sale.profit;
    for (let i = 1; i <= 3; i++) {
      const r = await c.call('posPartialReturn', { saleId: sale.id, itemIdx: 0, qty: 1 });
      profit += c.docs['sales/' + r.id].profit;
      assert.equal(!!c.docs['sales/' + sale.id].isFullyVoided, i === 3);
    }
    assert.equal(c.docs['sales/' + sale.id].refundedTotal, sale.total);
    assert.ok(Math.abs(profit) < 0.001);
    assert.equal(c.docs['products/p0'].stock, 6);
  });
}
