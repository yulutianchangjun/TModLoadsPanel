import { h, icon, clear, clockTime, toast, STATE_TEXT } from '../ui.js';
import { state, subscribe } from '../store.js';

let logEl = null;
let formEl = null;
let inputEl = null;
let stateTag = null;
let metaEl = null;
let rendered = 0; // 已经画到第几条
let stickToBottom = true;

function lineEl(l) {
  return h(
    'div',
    { class: 'console-line', dataset: { level: l.level } },
    h('time', {}, clockTime(l.t)),
    h('span', { class: 'msg' }, l.text)
  );
}

function appendLines(lines) {
  if (!logEl || !lines.length) return;
  logEl.querySelector('.console-empty')?.remove();
  const frag = document.createDocumentFragment();
  for (const l of lines) frag.append(lineEl(l));
  logEl.append(frag);
  // 留个上限，长跑一晚上也不会把内存吃光
  while (logEl.childElementCount > 2500) logEl.firstElementChild.remove();
  if (stickToBottom) logEl.scrollTop = logEl.scrollHeight;
}

function renderAll() {
  clear(logEl);
  rendered = 0;
  const lines = state.logLines || [];
  if (!lines.length) {
    logEl.append(
      h(
        'div',
        { class: 'console-empty' },
        '还没有输出。启动服务端之后，这里会实时显示它自己打印的每一行——加载进度、玩家进出、报错都在里面。'
      )
    );
    return;
  }
  appendLines(lines);
  rendered = lines.length;
}

function syncNew() {
  const lines = state.logLines || [];
  if (lines.length < rendered) {
    // 清屏过或服务端重启过
    renderAll();
    return;
  }
  if (lines.length === rendered) return;
  appendLines(lines.slice(rendered));
  rendered = lines.length;
}

function statusTag() {
  const st = state.server.state;
  const tone = st === 'running' ? 'ok' : st === 'starting' || st === 'stopping' ? 'warn' : undefined;
  stateTag.textContent = st === 'running' ? '已连接' : STATE_TEXT[st] || st;
  stateTag.dataset.tone = tone || '';
  metaEl.textContent = st === 'running' ? `:${state.server.port} · ${state.server.world}` : '服务端未运行，命令暂时发不出去';
  inputEl.disabled = st !== 'running';
  inputEl.placeholder =
    st === 'running' ? '输入命令，如 say 准备开打 / playing / save' : '服务端没开，先在总览页启动';
}

export function mount(el) {
  logEl = el.querySelector('[data-console-log]');
  formEl = el.querySelector('[data-console-form]');
  inputEl = el.querySelector('[data-console-input]');
  stateTag = el.querySelector('[data-console-state]');
  metaEl = el.querySelector('[data-console-meta]');

  logEl.addEventListener('scroll', () => {
    const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
    stickToBottom = nearBottom;
  });

  // 历史命令
  const history = [];
  let hIndex = -1;

  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cmd = inputEl.value.trim();
    if (!cmd) return;
    try {
      await window.panel.command(cmd);
      history.push(cmd);
      hIndex = history.length;
      inputEl.value = '';
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && history.length) {
      hIndex = Math.max(0, (hIndex < 0 ? history.length : hIndex) - 1);
      inputEl.value = history[hIndex] || '';
      e.preventDefault();
    }
    if (e.key === 'ArrowDown' && history.length) {
      hIndex = Math.min(history.length, hIndex + 1);
      inputEl.value = history[hIndex] || '';
      e.preventDefault();
    }
  });

  renderAll();
  statusTag();

  subscribe((keys) => {
    if (keys.includes('log')) syncNew();
    if (keys.some((k) => ['server', 'boot'].includes(k))) statusTag();
  });
}

export function clearScreen() {
  state.logLines = [];
  renderAll();
  rendered = 0;
}
