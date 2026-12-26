// Run only via emulators:exec against an isolated demo project.
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  limit,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test, before, after } from 'node:test';

const projectId = 'demo-fycd';
const app = readFileSync('public/js/app.js', 'utf8');
const utils = readFileSync('public/js/utils.js', 'utf8');
const handlers =
  utils
    .slice(
      utils.indexOf('export function getTaipeiDateISO'),
      utils.indexOf('export function calcWeightedAvgCost'),
    )
    .replaceAll('export ', '') +
  app.slice(
    app.indexOf('const activeSales ='),
    app.indexOf('function renderMonthlyAndARAP()'),
  );

let env;
before(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(host, /^127[.]0[.]0[.]1:(8080|18234)$/);
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: '127.0.0.1',
      port: Number(host.split(':')[1]),
      rules: readFileSync('firestore.rules', 'utf8'),
    },
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const role of ['staff', 'admin', 'pos', 'accountant']) {
      await setDoc(doc(db, 'users', role), { role, status: 'approved', active: true });
    }
    for (let i = 0; i < 30; i++) {
      await setDoc(doc(db, 'products', 'p' + i), {
        barcode: '',
        category: '',
        active: true,
        name: '茶' + i,
        price: 20,
        cost: 5,
        stock: 100,
      });
    }
  });
});
after(async () => env?.cleanup());

function client(uid, count = 1) {
  const db = env.authenticatedContext(uid).firestore();
  const messages = [];
  const report = (...args) => messages.push(args);
  const ctx = {
    functions: {},
    crypto: globalThis.crypto,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    httpsCallable: () => async () => {
      throw Object.assign(new Error('Offline fallback'), { code: 'functions/not-found' });
    },
    db,
    doc,
    collection,
    runTransaction,
    serverTimestamp,
    currentUser: { uid },
    getEffectiveAccess: () => ({
      canProcessReturn: uid === 'admin',
      canDiscountOrCredit: uid !== 'staff',
    }),
    cart: Array.from({ length: count }, (_, i) => ({ id: 'p' + i, qty: 2 })),
    sales: [],
    payment: '現金',
    activeTerminalCode: 'POS-1',
    getOperatorName: () => uid,
    $: () => ({ value: '' }),
    showMsg: report,
    showToast: report,
    uiPrompt: async () => '1',
    renderPOS() {},
    showReceiptModal: (s) => {
      ctx.receipt = s;
    },
    messages,
  };
  runInNewContext(handlers, ctx);
  return ctx;
}

for (const [role, count] of [
  ['staff', 1],
  ['staff', 4],
  ['pos', 1],
  ['pos', 10],
]) {
  test(role + ' checkout ' + count, async () => {
    const c = client(role, count);
    await c.checkout();
    assert.equal(c.messages[0][0], 'success', JSON.stringify(c.messages));
    assert.equal(c.receipt.total, 40 * count);
    const db = client('admin').db;
    const saved = (await getDoc(doc(db, 'sales', c.receipt.id))).data();
    for (const pid of saved.productIds) {
      assert.equal((await getDoc(doc(db, 'products', pid))).data().lastSaleId, c.receipt.id);
    }
    for (const key of ['returnedQty', 'voidOf', 'lastVoidId']) {
      await assertFails(
        setDoc(doc(collection(c.db, 'sales')), {
          ...saved,
          createdAt: serverTimestamp(),
          [key]: key === 'returnedQty' ? {} : 'invalid',
        }),
      );
    }
  });
}

for (const partial of [true, false])
  test('legacy reversal, partial=' + partial, async () => {
    const c = client('admin');
    const id = partial ? 'partial' : 'full';
    const sale = {
      items: [{ productId: 'p0', qty: 2, name: '茶0', price: 20, cost: 5 }],
      payment: '現金',
      total: 30,
      subtotal: 40,
      profit: 20,
    };
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'sales', id), sale));
    c.sales.push({ ...sale, id });
    if (partial) await c.partialReturnSale(id, 0, 2);
    else await c.voidSale(id);
    assert.equal(c.messages[0][0], 'success', JSON.stringify(c.messages));
    const result = (await getDoc(doc(c.db, 'sales', id))).data();
    assert.equal(result.refundedTotal, partial ? 15 : 30);
    assert.equal(result.returnedQty.p0, partial ? 1 : 2);
  });

for (const kind of ['doc', 'sheet'])
  test(kind + ' access, query and revision', async () => {
    const db = client('admin').db;
    const ref = doc(db, 'collab_docs', kind + '_test');
    const record = {
      kind,
      title: '測試',
      snapshotJson: '{}',
      rev: 1,
      createdBy: 'admin',
      updatedBy: 'admin',
      updatedByName: '測試員',
      clientSessionId: 'admin_t_123456',
      updatedAt: serverTimestamp(),
      createdAt: serverTimestamp(),
    };
    await setDoc(ref, record);
    await assertFails(updateDoc(ref, { rev: 3, updatedAt: serverTimestamp() }));
    await updateDoc(ref, { rev: 2, updatedAt: serverTimestamp() });
    const results = await getDocs(
      query(collection(db, 'collab_docs'), where('kind', '==', kind), limit(40)),
    );
    assert.equal(results.size, 1);
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), ref.path)));
    await assertFails(getDoc(doc(client('staff').db, ref.path)));
    const reader = doc(client('accountant').db, ref.path);
    assert.equal((await getDoc(reader)).data().rev, 2);
    await assertFails(updateDoc(reader, { rev: 3, updatedAt: serverTimestamp() }));
  });
