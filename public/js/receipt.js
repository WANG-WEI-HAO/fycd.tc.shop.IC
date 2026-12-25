// 共用銷售明細／收據渲染、複製明細與列印模組（支援一般結帳明細與後台「補印」標註）
import { fmtTime } from './utils.js?v=1.24.16';

const $ = id => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildReceiptText(rcpt, options = {}) {
  const r = rcpt || {};
  const isReprint = Boolean(options.isReprint);
  const isVoid = Boolean(r.isVoid);
  const reprintAt = options.reprintAt || new Date().toISOString();
  const titleTag = isVoid
    ? (isReprint ? '【補印｜沖銷紅字】' : '【沖銷紅字】')
    : (isReprint ? '【補印】' : '');

  const lines = [
    `【崇元福利社智慧核】銷售明細${titleTag ? ' ' + titleTag : ''}`,
    `單號：${r.receiptNo || r.id?.slice(0, 8) || '—'}`,
    `時間：${fmtTime(r.createdAt)}｜機台：${r.terminalId || 'POS-1'}`,
    ...(r.cashierName ? [`收銀：${r.cashierName}`] : []),
    ...(isReprint ? [`補印時間：${fmtTime(reprintAt)}`] : []),
    '----------------',
    ...(r.items || []).map(i => {
      const origP = Number(i.origPrice ?? i.price);
      const curP = Number(i.price);
      const discTag = origP > curP ? `（原價$${origP}，${i.discountNote || `折$${origP - curP}`}）` : '';
      return `${i.name} × ${i.qty}${discTag}  NT$ ${(curP * Number(i.qty)).toLocaleString('zh-TW')}`;
    }),
    '----------------',
    ...(Number(r.orderDiscount || 0) > 0 ? [`整單折讓${r.discountReason ? `（${r.discountReason}）` : ''}：-NT$ ${Number(r.orderDiscount).toLocaleString('zh-TW')}`] : []),
    ...(isVoid && r.voidReason ? [`沖銷原因：${r.voidReason}`] : []),
    `總金額：NT$ ${Number(r.total || 0).toLocaleString('zh-TW')}（${r.payment || '—'}${r.payment === '記帳' && r.creditCustomer ? `｜${r.creditCustomer}` : ''}）`,
    ...(r.payment === '現金' && !isVoid
      ? [`實收：NT$ ${Number(r.received ?? r.total ?? 0).toLocaleString('zh-TW')}｜找零：NT$ ${Number(r.change ?? 0).toLocaleString('zh-TW')}`]
      : [])
  ];
  return lines.join('\n');
}

export function populateReceiptModal(rcpt, options = {}) {
  const modal = $('receipt-modal');
  if (!modal || !rcpt) return false;
  const isReprint = Boolean(options.isReprint);
  const isVoid = Boolean(rcpt.isVoid);
  const reprintAt = options.reprintAt || new Date().toISOString();

  const headerEl = $('rcpt-header');
  const titleEl = $('rcpt-title');
  const okBtn = $('receipt-ok-btn');
  if (headerEl) {
    headerEl.classList.remove('bg-success', 'bg-warning', 'bg-danger', 'text-white', 'text-dark');
    if (isVoid) {
      headerEl.classList.add('bg-danger', 'text-white');
    } else if (isReprint) {
      headerEl.classList.add('bg-warning', 'text-dark');
    } else {
      headerEl.classList.add('bg-success', 'text-white');
    }
  }
  const closeBtn = $('close-receipt-btn');
  if (closeBtn) {
    closeBtn.classList.toggle('text-white', !isReprint || isVoid);
  }
  if (titleEl) {
    if (isVoid) titleEl.textContent = isReprint ? '↩ 沖銷紅字明細（補印）' : '↩ 沖銷紅字明細';
    else if (isReprint) titleEl.textContent = '🖨 銷售明細（補印）';
    else titleEl.textContent = '✓ 結帳完成';
  }
  if (okBtn) {
    okBtn.textContent = isReprint ? '關閉' : '確定 / 下一位 (Enter)';
  }

  const reprintBadge = $('rcpt-reprint-badge');
  if (reprintBadge) {
    reprintBadge.classList.toggle('hidden', !isReprint);
    if (isReprint) {
      reprintBadge.textContent = `【 補 印 】 補印時間：${fmtTime(reprintAt)}`;
    }
  }

  const noEl = $('rcpt-no');
  if (noEl) noEl.textContent = rcpt.receiptNo || rcpt.id?.slice(0, 8) || '—';

  const metaEl = $('rcpt-meta');
  if (metaEl) {
    metaEl.textContent = `${fmtTime(rcpt.createdAt)} · ${rcpt.terminalId || 'POS-1'} · ${rcpt.cashierName || '—'}`;
  }

  const itemsEl = $('rcpt-items');
  if (itemsEl) {
    const itemsHtml = (rcpt.items || []).map(i => {
      const origP = Number(i.origPrice ?? i.price);
      const curP = Number(i.price);
      const qty = Number(i.qty || 0);
      const hasD = origP > curP;
      return `
      <div class="d-flex justify-content-between py-1 border-bottom">
        <span>${escapeHtml(i.name)} × ${qty}${hasD ? ` <small class="text-danger">(${escapeHtml(i.discountNote || `折$${origP - curP}`)})</small>` : ''}</span>
        <span class="tabular-nums font-weight-bold">${hasD ? `<small class="text-muted mr-1" style="text-decoration:line-through;">$${origP * qty}</small>` : ''}NT$ ${(curP * qty).toLocaleString('zh-TW')}</span>
      </div>`;
    }).join('');
    const discHtml = Number(rcpt.orderDiscount || 0) > 0
      ? `<div class="d-flex justify-content-between py-1 border-bottom text-danger small"><span>整單折讓${rcpt.discountReason ? `（${escapeHtml(rcpt.discountReason)}）` : ''}</span><span class="tabular-nums">-NT$ ${Number(rcpt.orderDiscount).toLocaleString('zh-TW')}</span></div>`
      : '';
    const voidHtml = isVoid && rcpt.voidReason
      ? `<div class="py-1 text-danger small font-weight-bold">沖銷原因：${escapeHtml(rcpt.voidReason)}</div>`
      : '';
    itemsEl.innerHTML = itemsHtml + discHtml + voidHtml;
  }

  const payEl = $('rcpt-pay');
  if (payEl) {
    payEl.textContent = rcpt.payment === '記帳' && rcpt.creditCustomer
      ? `${rcpt.payment}（${rcpt.creditCustomer}）`
      : (rcpt.payment || '—');
  }
  const totalEl = $('rcpt-total');
  if (totalEl) totalEl.textContent = `NT$ ${Number(rcpt.total || 0).toLocaleString('zh-TW')}`;

  const isCash = rcpt.payment === '現金' && !isVoid;
  $('rcpt-recv-row')?.classList.toggle('hidden', !isCash);
  $('rcpt-change-row')?.classList.toggle('hidden', !isCash);
  const recvEl = $('rcpt-recv');
  if (recvEl) recvEl.textContent = `NT$ ${Number(rcpt.received ?? rcpt.total ?? 0).toLocaleString('zh-TW')}`;
  const changeEl = $('rcpt-change');
  if (changeEl) changeEl.textContent = `NT$ ${Number(rcpt.change ?? 0).toLocaleString('zh-TW')}`;

  return true;
}

export function showReceiptModal(rcpt, options = {}) {
  if (!populateReceiptModal(rcpt, options)) return;
  const modal = $('receipt-modal');
  modal.classList.remove('hidden');
  setTimeout(() => $('receipt-ok-btn')?.focus(), 40);
}

export function triggerReceiptPrint(rcpt, options = {}) {
  if (rcpt) {
    populateReceiptModal(rcpt, options);
  }
  document.body.classList.add('printing-receipt');
  const cleanup = () => document.body.classList.remove('printing-receipt');
  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
  setTimeout(cleanup, 1200);
}
