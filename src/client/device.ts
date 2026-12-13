// 依操作方式補強互動：
// - 滑鼠：用自訂提示框取代瀏覽器原生的 title（較快出現、可多行），表格標出滑鼠所在的欄。
// - 觸控：讓 iOS Safari 套用 :active 按壓效果。

const TIP_DELAY = 350;

let tipEl: HTMLDivElement | null = null;
let tipTarget: Element | null = null;
let tipTimer = 0;
let colHead: HTMLElement | null = null;

/** 取出提示文字；原生 title 會移到 data-tip，避免和自訂提示同時出現 */
function tipText(el: Element): string {
  const title = el.getAttribute('title');
  if (title !== null) {
    el.removeAttribute('title');
    if (title) {
      el.setAttribute('data-tip', title);
      if (!el.hasAttribute('aria-label')) el.setAttribute('aria-description', title);
    } else el.removeAttribute('data-tip');
  }
  return el.getAttribute('data-tip') ?? '';
}

function tipOwner(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest('[title], [data-tip]') : null;
}

function hideTip() {
  window.clearTimeout(tipTimer);
  tipTarget = null;
  if (tipEl) tipEl.hidden = true;
}

function showTip(el: Element) {
  const text = tipText(el);
  if (!text || !el.isConnected) return hideTip();
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.className = 'tip';
    tipEl.setAttribute('role', 'tooltip');
    document.body.append(tipEl);
  }
  tipEl.textContent = text;
  tipEl.hidden = false;
  const r = el.getBoundingClientRect();
  const t = tipEl.getBoundingClientRect();
  const margin = 8;
  const below = r.top - t.height - margin < 60; // 頂部列下方放不下就改放下面
  const top = below ? r.bottom + margin : r.top - t.height - margin;
  const left = Math.min(Math.max(margin, r.left + r.width / 2 - t.width / 2), window.innerWidth - t.width - margin);
  tipEl.style.top = `${Math.round(top)}px`;
  tipEl.style.left = `${Math.round(left)}px`;
  tipEl.dataset.side = below ? 'below' : 'above';
}

function scheduleTip(el: Element | null) {
  if (el === tipTarget) return;
  const visible = !!tipEl && !tipEl.hidden;
  hideTip();
  if (!el) return;
  tipTarget = el;
  // 已經有提示時直接換內容，在格子間移動才不會一直等待
  tipTimer = window.setTimeout(() => tipTarget === el && showTip(el), visible ? 0 : TIP_DELAY);
}

/** 表格十字定位：標出滑鼠所在格子的欄標題（列標題用 CSS 的 tr:hover） */
function markColumn(target: EventTarget | null) {
  let head: HTMLElement | null = null;
  const cell = target instanceof Element ? target.closest('td') : null;
  const table = cell?.closest('table.hover-grid') as HTMLTableElement | null;
  if (cell && table && cell.closest('tbody') && !cell.closest('tr.section-row')) {
    // 有分組標題時，用最下面那一列（每欄一格）
    const heads = table.tHead?.rows;
    const th = heads?.[heads.length - 1]?.cells[(cell as HTMLTableCellElement).cellIndex];
    if (th && !th.classList.contains('corner')) head = th;
  }
  if (head === colHead) return;
  colHead?.classList.remove('col-hover');
  colHead = head;
  colHead?.classList.add('col-hover');
}

let installed = false;

export function installDeviceInteractions() {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    scheduleTip(tipOwner(e.target));
    markColumn(e.target);
  });
  document.addEventListener('pointerout', (e) => {
    if (e.pointerType !== 'mouse' || e.relatedTarget) return;
    // 滑鼠離開視窗
    hideTip();
    markColumn(null);
  });
  // 鍵盤移到有說明的元素時也顯示
  document.addEventListener('focusin', (e) => {
    const el = tipOwner(e.target);
    if (el && (e.target as Element).matches(':focus-visible')) scheduleTip(el);
  });
  document.addEventListener('focusout', hideTip);
  document.addEventListener('pointerdown', hideTip, true);
  window.addEventListener('scroll', hideTip, { capture: true, passive: true });
  window.addEventListener('keydown', hideTip);

  // iOS Safari 需要有 touchstart 監聽才會套用 :active
  document.addEventListener('touchstart', () => {}, { passive: true });
}
