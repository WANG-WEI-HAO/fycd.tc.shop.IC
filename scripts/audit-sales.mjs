// Read an exported snapshot locally. No Firebase connection, writes or automatic corrections.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const cents = value => Math.round(Number(value) * 100);
const timeOf = value => typeof value === 'string' ? Date.parse(value) : Number(value?.seconds ?? value?._seconds) * 1000;

export function auditSales({ sales }) {
  if (!Array.isArray(sales)) throw new Error('備份中缺少 sales 銷售清單');
  const issues = [];
  const mark = (row, reason) => issues.push({ id: row.id, receiptNo: row.receiptNo, reason });
  const originals = new Map();
  const refunds = new Map();
  const lastBySignature = new Map();
  for (const row of sales) {
    if (!row.id || !Number.isFinite(cents(row.total))) throw new Error('銷售資料缺少單據代碼或有效金額');
    if (row.isVoid) {
      const list = refunds.get(row.voidOf) || [];
      list.push(row);
      refunds.set(row.voidOf, list);
    } else {
      if (originals.has(row.id)) mark(row, '原單代碼重複');
      originals.set(row.id, row);
    }
  }
  for (const [id, list] of refunds) {
    if (!originals.has(id)) for (const row of list) mark(row, '匯出資料內找不到原單');
  }
  for (const row of [...originals.values()].sort((a,b) => timeOf(a.createdAt) - timeOf(b.createdAt))) {
    const list = refunds.get(row.id) || [];
    const refunded = -list.reduce((n, r) => n + cents(r.total), 0);
    if (refunded !== cents(row.refundedTotal ?? 0)) mark(row, '紅字合計與累計退款不符');
    if (refunded > cents(row.total) || refunded < 0) mark(row, '退款金額超過原單或符號錯誤');
    const lines = row.items || [];
    if (list.length) {
      const units = new Map();
      for (const r of list) for (const item of r.items || []) {
        units.set(item.productId, (units.get(item.productId) || 0) + Math.abs(Number(item.qty)));
      }
      if (lines.some(i => (units.get(i.productId) || 0) !== Number(row.returnedQty?.[i.productId] || 0))) {
        mark(row, '紅字件數與原單累計退貨件數不符');
      }
      if (lines.some(i => units.get(i.productId) > i.qty)) mark(row, '退貨件數超過銷售件數');
      const allReturned = lines.length > 0 && lines.every(i => units.get(i.productId) === Number(i.qty));
      if (allReturned !== Boolean(row.isFullyVoided)) mark(row, '結案狀態與退貨件數不符');
      if (allReturned && refunded !== cents(row.total)) mark(row, '全退後仍有金額差異');
      if (allReturned && list.reduce((n, r) => n + cents(r.profit), cents(row.profit)) !== 0) mark(row, '全退後毛利未歸零或缺少毛利資料');
    }
    const ms = timeOf(row.createdAt);
    if (!Number.isFinite(ms) || !row.terminalId || !lines.length) continue;
    const items = lines.map(i => [i.productId, i.qty, i.price]).sort();
    const signature = JSON.stringify([row.terminalId, row.payment, cents(row.total), items]);
    const previous = lastBySignature.get(signature);
    if (previous && ms - previous.ms <= 30000) mark(row, '30 秒內同機相同交易，請比對 ' + previous.id);
    lastBySignature.set(signature, { id: row.id, ms });
  }
  return { records: sales.length, reviewOnly: true, issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('請指定匯出 JSON 的檔案路徑');
  console.log(JSON.stringify(auditSales(JSON.parse(readFileSync(process.argv[2], 'utf8'))), null, 2));
}
