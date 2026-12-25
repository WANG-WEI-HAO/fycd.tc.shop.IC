// 崇元福利社智慧核 — /sheets 與 /docs 共用強化觸控手勢控制器
// 支援：
// 1. 單指拖動捲動 + 慣性滑動（Inertia Momentum）
// 2. 雙指捏合縮放（Pinch-to-Zoom via ctrl+wheel）+ 雙指同步平移（瀏覽模式與編輯模式皆可用）
// 3. 單指長按 420ms（震動回饋 + 切換編輯模式並定位游標，可直接拖曳選取）
// 4. 連點兩下快速進入編輯模式
// 5. 防鍵盤誤觸鎖定（inputmode="none"）

function findMainCanvas(containerSelector) {
  const canvases = Array.from(document.querySelectorAll(`${containerSelector} canvas`));
  if (!canvases.length) return null;
  // 選面積最大的 canvas（Univer 主畫布）
  return canvases.reduce((best, c) => {
    const ba = (best.clientWidth || 0) * (best.clientHeight || 0);
    const ca = (c.clientWidth || 0) * (c.clientHeight || 0);
    return ca > ba ? c : best;
  }, canvases[0]);
}

function dispatchWheel(canvas, { deltaX = 0, deltaY = 0, clientX = 0, clientY = 0, ctrlKey = false }) {
  if (!canvas) return;
  canvas.dispatchEvent(new WheelEvent('wheel', {
    deltaX,
    deltaY,
    ctrlKey,
    clientX,
    clientY,
    bubbles: true,
    cancelable: true
  }));
}

function forwardTapPointer(canvas, clientX, clientY) {
  if (!canvas) return;
  const opts = { clientX, clientY, bubbles: true, cancelable: true, button: 0, buttons: 1 };
  try {
    canvas.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerType: 'touch', isPrimary: true }));
    canvas.dispatchEvent(new MouseEvent('mousedown', opts));
    canvas.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0, pointerType: 'touch', isPrimary: true }));
    canvas.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
    canvas.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 }));
  } catch {}
}

function touchDistance(t1, t2) {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

function touchMidpoint(t1, t2) {
  return {
    x: (t1.clientX + t2.clientX) / 2,
    y: (t1.clientY + t2.clientY) / 2
  };
}

export function attachUniverTouchController({
  containerSelector,
  shield,
  modeBtn,
  toast,
  targetLabel = '內容'
}) {
  if (!modeBtn || !shield) return () => {};
  const container = document.querySelector(containerSelector);
  const isTouchOrNarrow = window.innerWidth <= 900 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
  let readMode = isTouchOrNarrow;
  let shownTapHint = false;

  // 慣性動畫狀態
  let rafId = null;
  let velX = 0;
  let velY = 0;
  let lastClientX = 0;
  let lastClientY = 0;

  // 單指狀態
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let lastTime = 0;
  let moved = false;
  let lastTapAt = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let longPressTimer = null;
  let longPressTriggered = false;

  // 雙指狀態
  let pinching = false;
  let prevPinchDist = 0;
  let prevMidX = 0;
  let prevMidY = 0;

  function stopInertia() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    velX = 0;
    velY = 0;
  }

  function clearLongPress() {
    if (longPressTimer !== null) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function startInertia() {
    stopInertia();
    // px/ms 轉為每 16ms frame 的像素位移
    let dx = velX * 16;
    let dy = velY * 16;
    const speed = Math.hypot(dx, dy);
    if (speed < 2.2) return;

    const maxStep = 65;
    if (speed > maxStep) {
      const ratio = maxStep / speed;
      dx *= ratio;
      dy *= ratio;
    }

    const step = () => {
      dx *= 0.92;
      dy *= 0.92;
      if (Math.hypot(dx, dy) < 0.45) {
        rafId = null;
        return;
      }
      const canvas = findMainCanvas(containerSelector);
      dispatchWheel(canvas, {
        deltaX: dx,
        deltaY: dy,
        clientX: lastClientX,
        clientY: lastClientY
      });
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  }

  function applyKeyboardLock() {
    shield.classList.toggle('hidden', !readMode);
    modeBtn.classList.toggle('is-edit', !readMode);
    modeBtn.textContent = readMode ? '👁 瀏覽模式（鎖鍵盤）' : '✎ 編輯模式（可打字）';
    document.querySelectorAll(`${containerSelector} [contenteditable], ${containerSelector} textarea, ${containerSelector} input`).forEach(el => {
      if (readMode) {
        el.setAttribute('inputmode', 'none');
        el.blur?.();
      } else {
        el.removeAttribute('inputmode');
      }
    });
  }

  function enterEditModeAt(clientX, clientY, reason) {
    stopInertia();
    clearLongPress();
    readMode = false;
    applyKeyboardLock();
    const canvas = findMainCanvas(containerSelector);
    if (canvas && clientX !== undefined && clientY !== undefined) {
      setTimeout(() => forwardTapPointer(canvas, clientX, clientY), 30);
    }
    toast(reason || `已進入編輯模式（可點選或拖曳${targetLabel}）`);
  }

  modeBtn.onclick = () => {
    stopInertia();
    clearLongPress();
    readMode = !readMode;
    applyKeyboardLock();
    toast(readMode ? '已切換為瀏覽模式（鍵盤已鎖定）' : `已切換為編輯模式（可編輯${targetLabel}）`);
  };

  function handlePinchStart(touches) {
    stopInertia();
    clearLongPress();
    pinching = true;
    prevPinchDist = touchDistance(touches[0], touches[1]);
    const mid = touchMidpoint(touches[0], touches[1]);
    prevMidX = mid.x;
    prevMidY = mid.y;
  }

  function handlePinchMove(e) {
    if (e.touches.length !== 2) return;
    e.preventDefault();
    const curDist = touchDistance(e.touches[0], e.touches[1]);
    const mid = touchMidpoint(e.touches[0], e.touches[1]);
    const canvas = findMainCanvas(containerSelector);

    const deltaDist = curDist - prevPinchDist;
    if (Math.abs(deltaDist) > 0.6) {
      dispatchWheel(canvas, {
        deltaY: -deltaDist * 1.9,
        ctrlKey: true,
        clientX: mid.x,
        clientY: mid.y
      });
    }

    const mdx = prevMidX - mid.x;
    const mdy = prevMidY - mid.y;
    if (Math.abs(mdx) > 0.4 || Math.abs(mdy) > 0.4) {
      dispatchWheel(canvas, {
        deltaX: mdx,
        deltaY: mdy,
        clientX: mid.x,
        clientY: mid.y
      });
    }

    prevPinchDist = curDist;
    prevMidX = mid.x;
    prevMidY = mid.y;
  }

  function elementUnderShield(clientX, clientY) {
    const prev = shield.style.pointerEvents;
    shield.style.pointerEvents = 'none';
    const el = document.elementFromPoint(clientX, clientY);
    shield.style.pointerEvents = prev;
    return el;
  }

  function isTextInputEl(el) {
    if (!el || !el.closest) return false;
    return Boolean(el.closest('input, textarea, [contenteditable="true"], [contenteditable=""]'));
  }

  let tappedUIControl = null;

  // 瀏覽模式：透明保護層接管畫布單指拖動、慣性滑動、長按與雙指縮放平移；
  // 輕點工具列按鈕、工作表分頁、選單等非畫布元素時，直接穿透點擊且維持鎖鍵盤！
  shield.addEventListener('touchstart', e => {
    if (!readMode) return;
    stopInertia();
    clearLongPress();
    longPressTriggered = false;
    tappedUIControl = null;

    if (e.touches.length === 2) {
      handlePinchStart(e.touches);
      return;
    }
    if (e.touches.length !== 1) return;

    pinching = false;
    const t = e.touches[0];
    startX = lastX = lastClientX = t.clientX;
    startY = lastY = lastClientY = t.clientY;
    lastTime = performance.now();
    moved = false;

    const under = elementUnderShield(t.clientX, t.clientY);
    const onMainCanvas = under && under.tagName === 'CANVAS';
    if (under && !onMainCanvas && !isTextInputEl(under)) {
      tappedUIControl = under;
      return;
    }

    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (!readMode || moved || pinching || tappedUIControl) return;
      longPressTriggered = true;
      try { navigator.vibrate?.(25); } catch {}
      enterEditModeAt(startX, startY, `已長按進入編輯模式（完成後點上方可鎖回瀏覽）`);
    }, 420);
  }, { passive: true });

  shield.addEventListener('touchmove', e => {
    if (!readMode) return;
    if (e.touches.length === 2) {
      if (!pinching) handlePinchStart(e.touches);
      handlePinchMove(e);
      return;
    }
    if (e.touches.length !== 1 || pinching) return;

    e.preventDefault();
    const t = e.touches[0];
    const now = performance.now();
    const dt = Math.max(1, now - lastTime);

    let dx = lastX - t.clientX;
    let dy = lastY - t.clientY;
    const totalDrift = Math.hypot(t.clientX - startX, t.clientY - startY);
    if (totalDrift > 7) {
      moved = true;
      clearLongPress();
    }

    // 輕微軸向阻尼，避免單純上下滑時左右抖動
    if (Math.abs(dy) > Math.abs(dx) * 3.2) dx *= 0.25;
    else if (Math.abs(dx) > Math.abs(dy) * 3.2) dy *= 0.25;

    const instVx = dx / dt;
    const instVy = dy / dt;
    velX = velX * 0.35 + instVx * 0.65;
    velY = velY * 0.35 + instVy * 0.65;

    lastX = lastClientX = t.clientX;
    lastY = lastClientY = t.clientY;
    lastTime = now;

    const canvas = findMainCanvas(containerSelector);
    dispatchWheel(canvas, {
      deltaX: dx * 1.15,
      deltaY: dy * 1.15,
      clientX: t.clientX,
      clientY: t.clientY
    });
  }, { passive: false });

  shield.addEventListener('touchend', e => {
    clearLongPress();
    if (e.touches.length < 2) pinching = false;
    if (!readMode || longPressTriggered) return;

    if (moved) {
      tappedUIControl = null;
      // 只有手指剛停下不久才啟動慣性（避免按住停頓後放開仍滑動）
      const idleMs = performance.now() - lastTime;
      if (idleMs < 90) startInertia();
      return;
    }

    // 輕點工具列按鈕 / 分頁 / 非畫布 UI：直接穿透執行點擊，且不跳出鍵盤
    if (tappedUIControl) {
      const target = tappedUIControl;
      tappedUIControl = null;
      forwardTapPointer(target, startX, startY);
      setTimeout(applyKeyboardLock, 120);
      return;
    }

    const now = Date.now();
    const distFromLastTap = Math.hypot(startX - lastTapX, startY - lastTapY);
    if (now - lastTapAt < 320 && distFromLastTap < 28) {
      lastTapAt = 0;
      enterEditModeAt(startX, startY, `已進入編輯模式（可點擊或拖曳${targetLabel}）`);
    } else {
      lastTapAt = now;
      lastTapX = startX;
      lastTapY = startY;
      if (!shownTapHint) {
        shownTapHint = true;
        toast('可點分頁／工具按鈕 · 單指滑動捲動 · 雙指縮放 · 長按編輯');
      }
    }
  });

  // 桌面版滑鼠處於瀏覽模式時，同樣允許點擊工具列與分頁按鈕
  shield.addEventListener('click', e => {
    if (!readMode) return;
    const under = elementUnderShield(e.clientX, e.clientY);
    if (under && under.tagName !== 'CANVAS' && !isTextInputEl(under)) {
      forwardTapPointer(under, e.clientX, e.clientY);
      setTimeout(applyKeyboardLock, 120);
    }
  });

  shield.addEventListener('touchcancel', () => {
    clearLongPress();
    stopInertia();
    pinching = false;
    tappedUIControl = null;
  });

  // 編輯模式：雙指仍可隨時捏合縮放與雙指平移（不干擾單指選取與拖曳）
  if (container) {
    container.addEventListener('touchstart', e => {
      if (readMode || e.touches.length !== 2) return;
      handlePinchStart(e.touches);
    }, { capture: true, passive: true });
    container.addEventListener('touchmove', e => {
      if (readMode || e.touches.length !== 2) return;
      if (!pinching) handlePinchStart(e.touches);
      handlePinchMove(e);
    }, { capture: true, passive: false });
    container.addEventListener('touchend', e => {
      if (e.touches.length < 2) pinching = false;
    }, { capture: true, passive: true });
  }

  applyKeyboardLock();
  setTimeout(applyKeyboardLock, 1200);
  return applyKeyboardLock;
}
