// Keep form controls as the source of truth, including dynamically generated rows.
const picker = 'select:not([multiple]):not([size])';
const editable = 'input[data-suggestions]';
const control = el => el instanceof Element && !el.closest('#univer-container,#univer-doc-container') &&
  el.matches(picker) && !el.matches(':disabled');
let current;

function close(restore = false) {
  if (!current) return;
  const { anchor, panel, observer } = current;
  current = null;
  observer.disconnect();
  panel.remove();
  anchor.setAttribute('aria-expanded', 'false');
  anchor.removeAttribute('aria-controls');
  anchor.removeAttribute('aria-activedescendant');
  if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
}

function place() {
  if (!current) return;
  const { anchor, panel } = current;
  const box = anchor.getBoundingClientRect();
  if (!anchor.isConnected || !box.width || !box.height || box.bottom < 0 || box.top > innerHeight) return close();
  const view = window.visualViewport;
  const height = view?.height || innerHeight;
  const width = view?.width || innerWidth;
  const top = view?.offsetTop || 0;
  const left = view?.offsetLeft || 0;
  const below = height + top - box.bottom - 13;
  const above = box.top - top - 13;
  const up = below < 260 && above > below;
  panel.style.width = Math.min(width - 16, Math.max(210, box.width)) + 'px';
  panel.style.maxHeight = Math.min(360, Math.max(80, up ? above : below)) + 'px';
  panel.style.left = Math.max(left + 8, Math.min(box.left, left + width - panel.offsetWidth - 8)) + 'px';
  const y = up ? box.top - panel.offsetHeight - 5 : box.bottom + 5;
  panel.style.top = Math.max(top + 8, Math.min(y, top + height - panel.offsetHeight - 8)) + 'px';
}

function make(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  return el;
}

function icon(type) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(ns, 'path');
  shape.setAttribute('d', type === 'barcode'
    ? 'M2 4v14M5 4v14M7 4v14M11 4v14M15 4v14M17 4v14M20 4v14'
    : type === 'small' ? 'M2 6h18v10H2zM5 10h6M15 10h2M5 13h3'
      : 'M2 3h18v16H2zM5 7h12M5 11h5M5 15h3M14 11h3v4h-3z');
  shape.setAttribute('stroke', 'currentColor');
  shape.setAttribute('stroke-width', '1.6');
  shape.setAttribute('fill', 'none');
  svg.append(shape);
  return svg;
}

export function openChoiceMenu(anchor, items, choose, initial = '') {
  if (current?.anchor === anchor) return close(true);
  close();
  const typing = anchor.matches(editable);
  const actions = anchor.tagName === 'BUTTON';
  const panel = make('div', 'fy-choice-panel');
  const list = make('div', 'fy-choice-list');
  list.id = 'fy-choices';
  list.tabIndex = -1;
  list.setAttribute('role', actions ? 'menu' : 'listbox');
  list.setAttribute('aria-label', anchor.getAttribute('aria-label') || anchor.labels?.[0]?.textContent || anchor.title || '選擇項目');
  const search = !typing && !actions && items.length > 10 ? make('input', 'fy-search') : null;
  if (search) {
    search.placeholder = '搜尋選項…';
    search.setAttribute('aria-label', '搜尋選項');
    search.setAttribute('role', 'combobox');
    search.setAttribute('aria-controls', list.id);
    search.setAttribute('aria-expanded', 'true');
    panel.append(search);
  }
  panel.append(list);
  document.body.append(panel);
  anchor.setAttribute('aria-controls', list.id);
  anchor.setAttribute('aria-expanded', 'true');
  const focus = typing ? anchor : search || list;
  let enabled = [];
  let active = -1;

  function highlight(index) {
    enabled[active]?.classList.remove('fy-active');
    active = index;
    const row = enabled[index];
    focus.removeAttribute('aria-activedescendant');
    if (!row) return;
    row.classList.add('fy-active');
    focus.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  }

  function draw(query = '') {
    const fragment = document.createDocumentFragment();
    let group = '';
    let selected = -1;
    enabled = [];
    active = -1;
    const term = query.trim().toLowerCase();
    items.forEach((item, index) => {
      if (term && !item.label.toLowerCase().includes(term) && !item.value.value?.toLowerCase().includes(term)) return;
      if (item.group && group !== item.group) fragment.append(make('div', 'fy-choice-note', item.group));
      group = item.group;
      const row = make('button', 'fy-option');
      row.type = 'button';
      row.tabIndex = -1;
      row.id = 'fy-choice-' + index;
      row.disabled = !!item.disabled;
      row.setAttribute('role', actions ? 'menuitem' : 'option');
      if (!actions) row.setAttribute('aria-selected', String(!!item.selected));
      if (item.icon) row.append(icon(item.icon));
      const text = make('span', '', item.label);
      if (item.detail) text.append(make('small', '', item.detail));
      row.append(text);
      if (!row.disabled) {
        if (item.selected) selected = enabled.length;
        enabled.push(row);
        row.onclick = e => {
          e.stopPropagation();
          close(true);
          choose(item.value);
        };
      }
      fragment.append(row);
    });
    if (!fragment.childElementCount) fragment.append(make('div', 'fy-choice-note', '沒有符合的選項'));
    list.replaceChildren(fragment);
    place();
    highlight(selected >= 0 ? selected : typing || !enabled.length ? -1 : 0);
  }

  function navigate(e) {
    if (e.isComposing) return;
    if (e.key === 'Tab') { close(!typing); return; }
    if (e.key === 'Escape') close(true);
    else if (e.key === 'ArrowDown') highlight(active + 1 >= enabled.length ? 0 : active + 1);
    else if (e.key === 'ArrowUp') highlight(active <= 0 ? enabled.length - 1 : active - 1);
    else if (e.key === 'Enter' || (e.key === ' ' && !typing && !search)) {
      if (typing && !enabled[active]) { close(); return; }
      enabled[active]?.click();
    } else if (!search && !typing && e.key === 'Home') highlight(0);
    else if (!search && !typing && e.key === 'End') highlight(enabled.length - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const observer = new ResizeObserver(place);
  current = { panel, anchor, draw, navigate, observer };
  observer.observe(anchor);
  panel.onmousedown = e => { if (e.target !== search) e.preventDefault(); };
  if (search) {
    search.value = initial;
    search.oninput = () => draw(search.value);
  }
  draw(initial);
  focus.focus({ preventScroll: true });
}

function showField(field, query = '') {
  const typing = field.matches(editable);
  const source = typing ? document.getElementById(field.dataset.suggestions) : field;
  if (!source?.options.length) return;
  const rows = Array.from(source.options).filter(o => !o.hidden && !o.parentElement.hidden).map(o => ({
    label: o.label || o.value, value: o, selected: !typing && o.selected,
    disabled: o.matches(':disabled'), group: o.closest('optgroup')?.label
  }));
  openChoiceMenu(field, rows, option => {
    if (!source.contains(option) || field.matches(':disabled')) return;
    if (typing) field.value = option.value;
    else {
      if (option.selected) return;
      field.selectedIndex = option.index;
    }
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }, query);
}

document.documentElement.classList.add('fy-choices');
document.addEventListener('pointerdown', e => {
  if (current && !current.panel.contains(e.target) && !current.anchor.contains(e.target)) close();
}, true);
document.addEventListener('mousedown', e => {
  if (control(e.target)) e.preventDefault();
}, true);
document.addEventListener('click', e => {
  if (control(e.target)) {
    e.preventDefault();
    showField(e.target);
  } else if (e.target.matches?.(editable) && !e.target.readOnly && current?.anchor !== e.target) showField(e.target);
}, true);
document.addEventListener('input', e => {
  if (!e.isTrusted || !e.target.matches?.(editable)) return;
  if (current?.anchor === e.target) current.draw(e.target.value);
  else showField(e.target, e.target.value);
}, true);
window.addEventListener('keydown', e => {
  if (current) {
    if (e.key === 'F4') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    return current.navigate(e);
  }
  if (e.ctrlKey || e.metaKey || e.isComposing) return;
  if (control(e.target)) {
    const text = e.key.length === 1 && e.key !== ' ';
    if (!text && ![' ', 'Enter', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    showField(e.target, text ? e.key : '');
  } else if (e.target.matches?.(editable) && e.key === 'ArrowDown') showField(e.target);
}, true);
document.addEventListener('focusin', e => {
  if (current && !current.panel.contains(e.target) && e.target !== current.anchor) close();
});
document.addEventListener('scroll', e => {
  if (current && !current.panel.contains(e.target)) place();
}, true);
window.addEventListener('resize', place);
window.visualViewport?.addEventListener('resize', place);
window.addEventListener('pagehide', () => close());
