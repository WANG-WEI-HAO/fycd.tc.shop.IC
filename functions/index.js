// 崇元福利社智慧核 — Cloud Functions v2（後端 Admin SDK 原子結帳）
// 支援一般收銀（admin / pos / editPrice）單筆最多 50 項、機動志工（staff）單筆原價最多 20 項。
// 所有商品單價、成本、啟用狀態、折扣權限、找零金額與庫存扣減皆於伺服器端重新驗證與計算。

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

initializeApp();
const db = getFirestore();

const BOOTSTRAP_ADMIN_EMAILS = ['wayne0909133601@gmail.com'];
const VALID_ROLES = ['admin', 'accountant', 'warehouse', 'pos', 'staff'];
const NORMAL_MAX_ITEMS = 50;
const VOLUNTEER_MAX_ITEMS = 20;
const MAX_QTY_PER_ITEM = 200;

function getTaipeiDateISO(dateObj = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dateObj);
}

function getProfileRoles(profile) {
  const raw = Array.isArray(profile?.roles) && profile.roles.length
    ? profile.roles
    : [profile?.role || 'staff'];
  const valid = VALID_ROLES.filter(r => raw.includes(r));
  return valid.length ? valid : ['staff'];
}

function roundMoney(v) {
  return Math.round(Number(v || 0) * 100) / 100;
}

exports.posCheckout = onCall(
  {
    region: 'asia-east1',
    maxInstances: 5,
    timeoutSeconds: 30,
    memory: '256MiB',
    cors: true
  },
  async request => {
    const auth = request.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', '請先登入帳號再進行結帳');
    }

    const uid = auth.uid;
    const tokenEmail = typeof auth.token?.email === 'string' ? auth.token.email.toLowerCase() : '';
    const isBoot = Boolean(
      auth.token?.email_verified === true &&
      tokenEmail &&
      BOOTSTRAP_ADMIN_EMAILS.includes(tokenEmail)
    );

    const userSnap = await db.collection('users').doc(uid).get();
    const profile = userSnap.exists ? (userSnap.data() || {}) : {};
    const approved = isBoot || (profile.status === 'approved' && profile.active === true);
    if (!approved) {
      throw new HttpsError('permission-denied', '帳號尚未核准或已停用，無法結帳');
    }

    const roles = isBoot
      ? Array.from(new Set(['admin', ...getProfileRoles(profile)]))
      : getProfileRoles(profile);
    const perms = (profile.permissions && typeof profile.permissions === 'object') ? profile.permissions : {};
    const isAdmin = isBoot || roles.includes('admin');
    const canPos = isAdmin || roles.includes('pos') || roles.includes('staff') || perms.checkout === true;
    const canDiscountOrCredit = isAdmin || roles.includes('pos') || perms.editPrice === true;

    if (!canPos) {
      throw new HttpsError('permission-denied', '目前帳號無 POS 收銀結帳權限');
    }

    const data = request.data || {};
    const payment = String(data.payment || '').trim();
    const allowedPayments = canDiscountOrCredit ? ['現金', '轉帳', '記帳'] : ['現金', '轉帳'];
    if (!allowedPayments.includes(payment)) {
      throw new HttpsError(
        'permission-denied',
        canDiscountOrCredit ? '不支援的付款方式' : '機動志工帳號僅開放原價現金或轉帳結帳'
      );
    }

    const rawItems = Array.isArray(data.items) ? data.items : [];
    if (rawItems.length < 1) {
      throw new HttpsError('invalid-argument', '購物車為空，無法結帳');
    }
    const maxItems = canDiscountOrCredit ? NORMAL_MAX_ITEMS : VOLUNTEER_MAX_ITEMS;
    if (rawItems.length > maxItems) {
      throw new HttpsError(
        'invalid-argument',
        canDiscountOrCredit
          ? `單筆結帳上限為 ${NORMAL_MAX_ITEMS} 項商品，請分單結帳`
          : `機動志工單筆原價結帳上限為 ${VOLUNTEER_MAX_ITEMS} 項商品，請分單結帳`
      );
    }

    const seenIds = new Set();
    const normalizedItems = [];
    for (const raw of rawItems) {
      const id = String(raw?.id || '').trim();
      const qty = Number(raw?.qty);
      if (!id || id.length > 128 || id.includes('/')) {
        throw new HttpsError('invalid-argument', '商品代碼格式錯誤');
      }
      if (seenIds.has(id)) {
        throw new HttpsError('invalid-argument', '購物車內含重複商品品項，請合併後再結帳');
      }
      if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_ITEM) {
        throw new HttpsError('invalid-argument', `商品數量須為 1～${MAX_QTY_PER_ITEM} 的整數`);
      }
      seenIds.add(id);

      let discountPrice = null;
      let discountNote = '';
      if (raw?.discountPrice !== null && raw?.discountPrice !== undefined && raw?.discountPrice !== '') {
        if (!canDiscountOrCredit) {
          throw new HttpsError('permission-denied', '機動志工帳號不可修改商品單價');
        }
        const dp = Number(raw.discountPrice);
        if (!Number.isFinite(dp) || dp < 0 || dp > 100000000) {
          throw new HttpsError('invalid-argument', '商品折扣價格式錯誤');
        }
        discountPrice = roundMoney(dp);
        discountNote = String(raw.discountNote || '').trim().slice(0, 60);
      }

      normalizedItems.push({ id, qty, discountPrice, discountNote });
    }

    const rawOrderDisc = Number(data.orderDiscount || 0);
    if (rawOrderDisc > 0 && !canDiscountOrCredit) {
      throw new HttpsError('permission-denied', '機動志工帳號不可使用整單折扣');
    }
    const reqOrderDisc = (canDiscountOrCredit && Number.isFinite(rawOrderDisc) && rawOrderDisc > 0)
      ? Math.round(rawOrderDisc)
      : 0;
    const discountReason = reqOrderDisc > 0 ? String(data.discountReason || '').trim().slice(0, 200) : '';
    const creditCustomer = payment === '記帳' ? String(data.creditCustomer || '').trim().slice(0, 100) : '';
    const terminalId = String(data.terminalId || profile.terminalId || 'POS-1').trim().slice(0, 50) || 'POS-1';
    const cashierName = String(data.cashierName || profile.displayName || auth.token?.name || '收銀員').trim().slice(0, 100) || '收銀員';

    let rawCashInput = null;
    if (payment === '現金' && data.cashReceived !== null && data.cashReceived !== undefined && data.cashReceived !== '') {
      const parsedCash = Number(data.cashReceived);
      if (!Number.isFinite(parsedCash) || parsedCash < 0 || parsedCash > 100000000) {
        throw new HttpsError('invalid-argument', '實收金額格式錯誤');
      }
      rawCashInput = parsedCash;
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const dateKey = getTaipeiDateISO(nowDate).replace(/-/g, '');

    const result = await db.runTransaction(async tx => {
      // 1. 先讀取序號計數器與所有商品主檔
      const cRef = db.collection('counters').doc(`S_${dateKey}`);
      const prodRefs = normalizedItems.map(ci => db.collection('products').doc(ci.id));
      const [cSnap, ...prodSnaps] = await Promise.all([
        tx.get(cRef),
        ...prodRefs.map(ref => tx.get(ref))
      ]);

      const nextSeq = cSnap.exists ? (Number(cSnap.data()?.seq || 0) + 1) : 1;
      const receiptNo = `S${dateKey}-${String(nextSeq).padStart(3, '0')}`;

      let subtotal = 0;
      let totalCost = 0;
      const items = [];
      const stockDeltas = {};
      const entries = [];

      for (let i = 0; i < normalizedItems.length; i++) {
        const ci = normalizedItems[i];
        const pSnap = prodSnaps[i];
        if (!pSnap.exists) {
          throw new HttpsError('not-found', '購物車內有商品已被刪除，請重新確認');
        }
        const pd = pSnap.data() || {};
        if (pd.active === false) {
          throw new HttpsError('failed-precondition', `商品「${pd.name || ci.id}」已停用，無法結帳`);
        }
        const origPrice = Number(pd.price || 0);
        const cost = Number(pd.cost || 0);
        const hasDisc = canDiscountOrCredit && ci.discountPrice !== null && ci.discountPrice !== origPrice;
        const unitPrice = hasDisc ? ci.discountPrice : origPrice;
        const discount = Math.max(0, roundMoney(origPrice - unitPrice));

        subtotal += unitPrice * ci.qty;
        totalCost += cost * ci.qty;
        stockDeltas[ci.id] = ci.qty;

        items.push({
          productId: ci.id,
          name: String(pd.name || '').slice(0, 200),
          qty: ci.qty,
          origPrice,
          price: unitPrice,
          cost,
          ...(discount > 0 ? { discount } : {}),
          ...(hasDisc && ci.discountNote ? { discountNote: ci.discountNote } : {})
        });
        entries.push({ ref: prodRefs[i], pd, ci });
      }

      subtotal = roundMoney(subtotal);
      const orderDiscount = Math.min(subtotal, reqOrderDisc);
      const total = Math.max(0, roundMoney(subtotal - orderDiscount));
      const profit = roundMoney(total - totalCost);

      let received = total;
      let change = 0;
      if (payment === '現金' && rawCashInput !== null) {
        if (rawCashInput < total) {
          throw new HttpsError('failed-precondition', `實收金額不足（應收 NT$ ${total.toLocaleString('zh-TW')}）`);
        }
        received = rawCashInput;
        change = roundMoney(received - total);
      }

      // 2. 原子寫入：序號 + 扣庫 + 異動流水 + 銷售單
      const saleRef = db.collection('sales').doc();
      tx.set(cRef, { seq: nextSeq, updatedAt: FieldValue.serverTimestamp() });

      for (const { ref, pd, ci } of entries) {
        const beforeStock = Number(pd.stock || 0);
        const afterStock = beforeStock - ci.qty;
        tx.update(ref, {
          stock: afterStock,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: uid,
          lastSaleId: saleRef.id
        });
        const adjRef = db.collection('inventory_adjustments').doc();
        tx.set(adjRef, {
          productId: ref.id,
          productName: String(pd.name || '').slice(0, 200),
          type: '銷售扣庫',
          beforeStock,
          delta: -ci.qty,
          afterStock,
          reason: `${terminalId} 結帳扣庫`,
          refNo: receiptNo,
          saleId: saleRef.id,
          operatorName: cashierName,
          terminalId,
          createdAt: FieldValue.serverTimestamp(),
          createdBy: uid
        });
      }

      const saleDoc = {
        receiptNo,
        isVoid: false,
        payment,
        ...(payment === '記帳' ? { creditCustomer, creditStatus: 'unpaid' } : {}),
        subtotal,
        ...(orderDiscount > 0 ? { orderDiscount } : {}),
        ...(orderDiscount > 0 && discountReason ? { discountReason } : {}),
        total,
        profit,
        received,
        change,
        terminalId,
        cashierName,
        items,
        stockDeltas,
        productIds: items.map(i => i.productId),
        createdAt: FieldValue.serverTimestamp(),
        createdBy: uid
      };
      tx.set(saleRef, saleDoc);

      return {
        id: saleRef.id,
        ...saleDoc,
        createdAt: nowIso
      };
    });

    return result;
  }
);
