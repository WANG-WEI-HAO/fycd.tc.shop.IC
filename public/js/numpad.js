(function () {
  const overlay = document.getElementById('numpad-overlay');
  const titleEl = document.getElementById('numpad-title');
  const valEl = document.getElementById('numpad-value');
  const hintEl = document.getElementById('numpad-hint');
  const presetsEl = document.getElementById('numpad-presets');
  let targetInput = null;
  let mode = 'qty';
  let buffer = '';

  function renderDisplay() {
    valEl.textContent = buffer === '' ? (mode === 'cash' ? '留空=剛好' : '0') : buffer;
    valEl.style.fontSize = buffer.length > 12 ? '1.35rem' : '1.9rem';
    if (mode === 'cash') {
      const total = Number(window._currentCartTotal || 0);
      if (buffer === '') {
        hintEl.textContent = `應付 NT$ ${total.toLocaleString('zh-TW')} · 留空視為剛好`;
        hintEl.style.color = 'rgba(255,255,255,0.78)';
      } else {
        const recv = Number(buffer);
        const diff = recv - total;
        if (!Number.isFinite(recv) || diff < 0) {
          hintEl.textContent = `應付 NT$ ${total.toLocaleString('zh-TW')} · 尚缺 NT$ ${Math.abs(diff).toLocaleString('zh-TW')}`;
          hintEl.style.color = '#fca5a5';
        } else {
          hintEl.textContent = `應付 NT$ ${total.toLocaleString('zh-TW')} · 應找 NT$ ${diff.toLocaleString('zh-TW')}`;
          hintEl.style.color = '#86efac';
        }
      }
    } else if (mode === 'barcode') {
      hintEl.textContent = '輸入完成按「確定」自動查詢並帶入快速選單';
      hintEl.style.color = 'rgba(255,255,255,0.72)';
    } else {
      hintEl.textContent = '';
    }
  }

  function renderPresets() {
    if (mode === 'cash') {
      presetsEl.classList.remove('hidden');
      const total = Number(window._currentCartTotal || 0);
      presetsEl.innerHTML = [
        { label: '剛好', val: String(total) },
        { label: '100', val: '100' },
        { label: '500', val: '500' },
        { label: '1000', val: '1000' }
      ].map(p => `<button type="button" class="numpad-preset-btn" data-np-preset="${p.val}">${p.label}</button>`).join('');
    } else if (mode === 'qty') {
      presetsEl.classList.remove('hidden');
      presetsEl.innerHTML = ['1', '2', '5', '10']
        .map(v => `<button type="button" class="numpad-preset-btn" data-np-preset="${v}">${v}</button>`).join('');
    } else {
      presetsEl.classList.add('hidden');
      presetsEl.innerHTML = '';
    }
    presetsEl.querySelectorAll('[data-np-preset]').forEach(btn => {
      btn.onclick = () => { buffer = btn.dataset.npPreset; renderDisplay(); };
    });
  }

  function openNumpad(inputEl, label, npMode) {
    if (!inputEl) return;
    targetInput = inputEl;
    mode = npMode || 'qty';
    titleEl.textContent = label || '數字輸入';
    buffer = String(inputEl.value ?? '');
    renderPresets();
    renderDisplay();
    overlay.classList.remove('hidden');
  }

  function closeNumpad() {
    overlay.classList.add('hidden');
    targetInput = null;
  }

  function commitNumpad() {
    if (!targetInput) return closeNumpad();
    const el = targetInput;
    el.value = buffer;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    closeNumpad();
    if (mode === 'barcode' && buffer.trim()) {
      el.focus();
    }
  }

  function pressKey(k) {
    if (k === 'clear') buffer = '';
    else if (k === 'back') buffer = buffer.slice(0, -1);
    else if (k === 'ok') { commitNumpad(); return; }
    else if (k === '.') {
      if (mode === 'barcode' || mode === 'price') {
        if (!buffer.includes('.')) buffer = (buffer || '0') + '.';
      }
    } else {
      if (buffer === '0' && k !== '00' && mode !== 'barcode') buffer = k;
      else if (buffer.length < 20) buffer += k;
    }
    renderDisplay();
  }

  overlay.querySelectorAll('[data-np-key]').forEach(btn => {
    btn.addEventListener('click', () => pressKey(btn.dataset.npKey));
  });
  overlay.addEventListener('click', e => { if (e.target === overlay) closeNumpad(); });
  document.getElementById('numpad-close').addEventListener('click', closeNumpad);
  document.getElementById('numpad-sys-kb').addEventListener('click', () => {
    if (!targetInput) return closeNumpad();
    const el = targetInput;
    const prevMode = el.getAttribute('inputmode');
    el.setAttribute('inputmode', mode === 'barcode' ? 'search' : 'decimal');
    closeNumpad();
    el.focus();
    setTimeout(() => {
      if (prevMode === 'none') {
        el.addEventListener('blur', () => el.setAttribute('inputmode', 'none'), { once: true });
      }
    }, 50);
  });

  document.querySelectorAll('[data-open-numpad]').forEach(btn => {
    btn.addEventListener('click', () => {
      const el = document.getElementById(btn.dataset.openNumpad);
      openNumpad(el, btn.dataset.npLabel, btn.dataset.npMode);
    });
  });

  document.querySelectorAll('[data-auto-numpad]').forEach(el => {
    el.addEventListener('click', e => {
      if (el.getAttribute('inputmode') === 'none') {
        e.preventDefault();
        el.blur();
        openNumpad(el, el.dataset.npLabel, el.dataset.autoNumpad);
      }
    });
  });

  document.addEventListener('keydown', e => {
    if (overlay.classList.contains('hidden')) return;
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); pressKey(e.key); }
    else if (e.key === '.') { e.preventDefault(); pressKey('.'); }
    else if (e.key === 'Backspace') { e.preventDefault(); pressKey('back'); }
    else if (e.key === 'Enter') { e.preventDefault(); pressKey('ok'); }
    else if (e.key === 'Escape') { e.preventDefault(); closeNumpad(); }
  });
})();
