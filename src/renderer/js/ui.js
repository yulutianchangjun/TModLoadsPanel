/** 小工具集合：建 DOM、图标、格式化、提示条、对话框 */

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/**
 * 用一组节点重绘容器。
 * 必须过滤 null/undefined —— 直接 append(null) 会在界面上渲染出一个字面量「null」。
 */
export function mountNodes(el, nodes) {
  clear(el);
  el.append(...nodes.filter((n) => n !== null && n !== undefined && n !== false));
  return el;
}

/* ------------------------------------------------------------- 格式化 */

export function bytes(n) {
  if (!n && n !== 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function relTime(ms) {
  if (!ms) return '—';
  const diff = Date.now() - ms;
  const min = Math.round(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(ms).toLocaleDateString('zh-CN');
}

export function dateTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function uptime(ms) {
  if (!ms) return '—';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const hr = Math.floor((s % 86400) / 3600);
  const min = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} 天 ${hr} 小时`;
  if (hr > 0) return `${hr} 小时 ${min} 分`;
  if (min > 0) return `${min} 分 ${s % 60} 秒`;
  return `${s} 秒`;
}

export function clockTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export const STATE_TEXT = {
  stopped: '已停止',
  starting: '正在启动',
  running: '运行中',
  stopping: '正在停止',
  error: '出错',
};

/* --------------------------------------------------------------- 提示 */

let toastHost = null;

export function toast(message, tone = 'info') {
  if (!toastHost) toastHost = document.querySelector('[data-toasts]');
  if (!toastHost) return;
  const el = h('div', { class: 'toast', dataset: { tone } }, message);
  toastHost.append(el);
  setTimeout(() => {
    el.style.transition = 'opacity 200ms';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 220);
  }, 3600);
}

/* ------------------------------------------------------------- 对话框 */

export function dialog({ title, body, confirmText = '确定', cancelText = '取消', danger = false, onConfirm }) {
  const backdrop = h('div', { class: 'dialog-backdrop' });
  const close = () => backdrop.remove();

  const confirmBtn = h(
    'button',
    {
      class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
      onclick: async () => {
        confirmBtn.disabled = true;
        try {
          await onConfirm?.();
          close();
        } finally {
          confirmBtn.disabled = false;
        }
      },
    },
    confirmText
  );

  const box = h(
    'div',
    { class: 'dialog', role: 'dialog', 'aria-modal': 'true' },
    h('h2', { class: 'dialog-title' }, title),
    h('div', { class: 'dialog-body' }, body),
    h(
      'div',
      { class: 'dialog-actions' },
      h('button', { class: 'btn btn-ghost', onclick: close }, cancelText),
      confirmBtn
    )
  );

  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) close();
  });
  const onKey = (e) => {
    if (e.key === 'Escape') {
      close();
      document.removeEventListener('keydown', onKey);
    }
  };
  document.addEventListener('keydown', onKey);

  backdrop.append(box);
  document.body.append(backdrop);
  confirmBtn.focus();
  return close;
}

/* --------------------------------------------------------------- 复制 */

export async function copy(text) {
  const value = String(text ?? '');
  try {
    // 优先走主进程剪贴板：file:// 页面不是安全上下文，navigator.clipboard 常常不可用
    if (window.panel?.writeClipboard) {
      await window.panel.writeClipboard(value);
    } else {
      await navigator.clipboard.writeText(value);
    }
    toast(`已复制 ${value}`, 'ok');
  } catch {
    try {
      await navigator.clipboard.writeText(value);
      toast(`已复制 ${value}`, 'ok');
    } catch {
      toast('复制失败，请手动选中', 'err');
    }
  }
}
