import { h, icon, clear, uptime, copy, clockTime, toast, relTime, STATE_TEXT } from '../ui.js';
import { state, currentWorld, subscribe, worldCompatible } from '../store.js';

let root = null;
let asideEl = null;
let stageEl = null;

/* ------------------------------------------------------------ 主面板 */

function modeOf() {
  return state.server.state;
}

function primaryAction() {
  const st = modeOf();
  if (st === 'running') {
    return h(
      'button',
      { class: 'btn btn-lg btn-danger', onclick: onStop },
      icon('stop'),
      '停止服务端'
    );
  }
  if (st === 'starting' || st === 'stopping') {
    return h('button', { class: 'btn btn-lg', disabled: true }, icon('restart'), st === 'starting' ? '正在启动…' : '正在停止…');
  }
  // 没有世界可开时，主操作就是去选一个，别让用户点了才知道
  if (!currentWorld()) {
    return h(
      'button',
      {
        class: 'btn btn-lg btn-primary',
        onclick: () => document.querySelector('[data-route="worlds"]')?.click(),
      },
      icon('world'),
      '选择一个世界'
    );
  }
  return h('button', { class: 'btn btn-lg btn-primary', onclick: onStart }, icon('play'), '启动服务端');
}

async function onStart() {
  const world = currentWorld();
  if (!world) {
    document.querySelector('[data-route="worlds"]')?.click();
    toast('先选一个世界', 'err');
    return;
  }
  try {
    await window.panel.start({ world: world.name, worldFile: world.file });
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function onStop() {
  try {
    await window.panel.stop();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function onRestart() {
  try {
    await window.panel.restart();
  } catch (e) {
    toast(e.message, 'err');
  }
}

function uptimeNow() {
  const s = state.server;
  if (s.state !== 'running') return s.uptimeMs || 0;
  // 用开始时间算，而不是缓存一个"已运行多久"，否则页面重绘时数字会归零
  return s.startedAt ? Date.now() - s.startedAt : s.uptimeMs || 0;
}

function factsRow() {
  const s = state.server;
  const st = s.state;
  const facts = [];

  facts.push(
    h(
      'span',
      { class: 'field-inline', style: 'gap:8px' },
      h('span', { class: 'dot', dataset: { state: st }, 'data-stage-dot': '' }),
      h('span', { style: 'font-weight:500' }, STATE_TEXT[st] || st)
    )
  );

  if (st === 'running' || st === 'stopping') {
    const up = uptimeNow();
    facts.push(h('span', { class: 'sep' }));
    facts.push(h('span', { class: 'tnum' }, `已运行 ${uptime(up)}`));
  }
  if (s.port) {
    facts.push(h('span', { class: 'sep' }));
    facts.push(h('span', { class: 'tnum' }, `端口 ${s.port}`));
  }
  if (st === 'running') {
    facts.push(h('span', { class: 'sep' }));
    facts.push(h('span', { class: 'tnum' }, `${s.players.length} 人在线`));
  }
  if (s.versions?.terraria) {
    facts.push(h('span', { class: 'sep' }));
    facts.push(h('span', { class: 'num', style: 'color:var(--muted)' }, `Terraria ${s.versions.terraria}`));
  }
  return h('div', { class: 'stage-facts' }, ...facts);
}

function loadBar() {
  const s = state.server;
  const show = s.state === 'starting';
  const pct = Math.max(0, Math.min(100, s.loadPercent ?? 0));
  const label = state.progress?.label || '正在加载世界数据';
  return h(
    'div',
    { class: 'load-bar', dataset: show ? { show: '1' } : {} },
    h('div', { class: 'load-track' }, h('div', { class: 'load-fill', style: `width:${pct}%` })),
    h('div', { class: 'load-label' }, h('span', {}, label), h('span', {}, `${pct}%`))
  );
}

function addressBlock() {
  const port = state.server.port || state.config?.server?.port || 7777;
  const lan = (state.net.lan || []).filter((a) => !a.linkLocal).slice(0, 2);
  const rows = [];

  // 整行就是一个复制按钮：发给别人时点一下就走，不用先瞄再对准小图标
  const addrRow = (kind, addressText) =>
    h(
      'button',
      {
        class: 'addr-row',
        title: `点击复制 ${addressText}`,
        onclick: () => copy(addressText),
      },
      h('span', { class: 'addr-kind' }, kind),
      h('span', { class: 'addr-value' }, addressText),
      h('span', { class: 'addr-copy' }, icon('copy'))
    );

  for (const a of lan) {
    rows.push(addrRow(a.virtual ? '虚拟网卡' : '局域网', `${a.address}:${port}`));
  }

  if (state.net.publicIp) {
    rows.push(addrRow('公网', `${state.net.publicIp}:${port}`));
  }

  if (!rows.length) {
    rows.push(h('div', { class: 'addr-row', style: 'color:var(--muted)' }, '没有探测到可用的网络地址'));
  }

  return h(
    'div',
    {},
    h(
      'div',
      { class: 'sect-head' },
      h('h2', { class: 'sect-title' }, '连接地址'),
      h('span', { class: 'sect-note' }, `点一下复制 · 端口 ${port}`)
    ),
    h('div', { class: 'addr-list' }, ...rows),
    h(
      'p',
      { class: 'stage-hint', style: 'margin-top:10px' },
      state.net.publicIp
        ? '公网地址需要在路由器上把该端口映射到本机；没有映射权限就用内网穿透工具转发同一个端口。'
        : '只探测到局域网地址。跨网络联机需要路由器映射端口，或用内网穿透工具。'
    )
  );
}

function stageBody() {
  const world = currentWorld();
  const st = state.server.state;
  const wrap = [];

  wrap.push(
    h(
      'div',
      { class: 'stage-head' },
      h('div', { class: `stage-world ${world ? '' : 'is-empty'}` }, world ? world.name : '还没有选择世界'),
      world
        ? h(
            'button',
            {
              class: 'btn btn-sm btn-ghost stage-switch',
              title: '切换世界：去世界页挑另一个',
              onclick: () => document.querySelector('[data-route="worlds"]')?.click(),
            },
            icon('switch'),
            '切换世界'
          )
        : null
    )
  );

  wrap.push(factsRow());

  const actions = [primaryAction()];
  if (st === 'running' || st === 'starting') {
    actions.push(
      h('button', { class: 'btn', onclick: onRestart, disabled: st !== 'running' }, icon('restart'), '重启'),
      h(
        'button',
        {
          class: 'btn',
          disabled: st !== 'running',
          onclick: async () => {
            try {
              await window.panel.saveWorld();
              toast('已发送存档指令', 'ok');
            } catch (e) {
              toast(e.message, 'err');
            }
          },
        },
        icon('save'),
        '立即存档'
      )
    );
  }
  wrap.push(h('div', { class: 'stage-actions' }, ...actions));

  wrap.push(loadBar());

  // 世界格式高于服务端能读的版本时，先把话说明白，别让用户看着"点了没反应"
  const compat = world ? worldCompatible(world) : null;
  if (world && compat === false) {
    wrap.push(
      h(
        'p',
        { class: 'stage-hint', style: 'color:var(--warn);margin-top:12px' },
        `这个世界的格式是 v${world.format}（${world.formatLabel}），高于服务端内置的 Terraria 版本所能读取的上限，服务端会直接退回世界选择菜单。`
      )
    );
  }

  if (st === 'stopped' && !world) {
    wrap.push(
      h(
        'p',
        { class: 'stage-hint' },
        '面板会从存档目录里读出所有世界，选一个就能开。开起来之后，这个窗口可以收进托盘，服务端不会停。'
      )
    );
  }

  // 停着的时候把这次要用的参数念一遍，省得进设置页去核对
  if (st === 'stopped' && world) {
    const s = state.config?.server || {};
    wrap.push(
      h(
        'p',
        { class: 'stage-hint' },
        `${s.maxPlayers || 8} 人上限 · ${s.password ? '有密码' : '无密码'} · UPnP ${s.upnp ? '已开' : '关'} · 这个世界的加载大约要 15 秒`
      )
    );
  }

  if (state.server.lastError && st !== 'running') {
    wrap.push(
      h(
        'p',
        { class: 'stage-hint', style: 'color:var(--bad);margin-top:12px' },
        state.server.lastError
      )
    );
  }

  wrap.push(h('div', { class: 'stage-foot' }, addressBlock(), envSection()));
  return wrap;
}

/* -------------------------------------------------------------- 侧栏 */

function playersSection() {
  const list = state.server.players || [];
  const body =
    list.length === 0
      ? h(
          'p',
          { class: 'events-empty' },
          state.server.state === 'running' ? '现在没有人在线。' : '服务端没开，自然也没人。'
        )
      : h(
          'div',
          { class: 'players' },
          ...list.map((p) =>
            h(
              'div',
              { class: 'player' },
              h('span', { class: 'dot', dataset: { state: 'running' }, style: 'width:5px;height:5px' }),
              h('span', { class: 'player-name' }, p.name),
              h(
                'span',
                { class: 'player-addr' },
                p.address || ''
              ),
              h(
                'button',
                {
                  class: 'btn btn-sm btn-ghost',
                  title: '踢出',
                  onclick: async () => {
                    try {
                      await window.panel.kick(p.name);
                      toast(`已踢出 ${p.name}`, 'ok');
                    } catch (e) {
                      toast(e.message, 'err');
                    }
                  },
                },
                '踢出'
              )
            )
          )
        );

  return h(
    'div',
    {},
    h(
      'div',
      { class: 'sect-head' },
      h('h2', { class: 'sect-title' }, '在线玩家'),
      h('span', { class: 'sect-note' }, `${list.length}/${state.config?.server?.maxPlayers || 8}`)
    ),
    body
  );
}

function eventsSection() {
  const lines = (state.logLines || []).slice(-9).reverse();
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'sect-head' },
      h('h2', { class: 'sect-title' }, '刚刚发生'),
      h(
        'button',
        {
          class: 'sect-note',
          style: 'color:var(--muted)',
          onclick: () => document.querySelector('[data-route="console"]')?.click(),
        },
        '看全部'
      )
    ),
    lines.length
      ? h(
          'div',
          { class: 'events' },
          ...lines.map((l) =>
            h('div', { class: 'event' }, h('time', {}, clockTime(l.t)), h('span', { title: l.text }, l.text))
          )
        )
      : h('p', { class: 'events-empty' }, '还没有日志。启动服务端后，这里的每一条都来自服务端本身。')
  );
}

function envSection() {
  const s = state.config || {};
  const mods = state.mods?.mods || [];
  const modsEnabled = mods.filter((m) => m.enabled).length;
  const snaps = state.backups?.snapshots || [];
  const lastSnap = snaps[0];

  const fact = (label, value, title) =>
    h(
      'div',
      { class: 'fact' },
      h('span', { class: 'fact-key' }, label),
      h('span', { class: 'fact-val', title: title || value }, value)
    );

  return h(
    'div',
    {},
    h(
      'div',
      { class: 'sect-head' },
      h('h2', { class: 'sect-title' }, '运行环境'),
      h('span', { class: 'sect-note' }, '自动探测')
    ),
    h(
      'div',
      { class: 'fact-list' },
      fact('存档', state.paths.saveDir || '未指定', state.paths.saveDir),
      fact('模组', mods.length ? `${modsEnabled} 启用 / 共 ${mods.length}` : '没有安装模组'),
      fact('快照', lastSnap ? relTime(lastSnap.mtime) : '还没有快照'),
      fact('自动存档', s.behavior?.autoSaveMin ? `每 ${s.behavior.autoSaveMin} 分钟` : '已关闭')
    )
  );
}

/* -------------------------------------------------------------- 渲染 */

function render() {
  if (!root) return;
  const body = stageEl.querySelector('[data-stage-body]');
  clear(body).append(...stageBody());
  stageEl.dataset.live = state.server.state === 'running' ? '1' : '0';

  clear(asideEl).append(playersSection(), eventsSection());

  // 副标题随状态走一句，避免整页都是静态说明
  const sub = document.querySelector('[data-overview-sub]');
  if (sub) {
    sub.textContent =
      state.server.state === 'running'
        ? '服务端在后台跑着，这个窗口关掉也不影响——朋友照样能进。'
        : '选一个世界，把面板留在后台，人不在也能继续联机。';
  }
}

export function mount(el) {
  root = el;
  stageEl = el.querySelector('[data-stage]');
  asideEl = el.querySelector('[data-aside]');
  render();
  subscribe((keys) => {
    if (keys.some((k) => ['server', 'worlds', 'net', 'config', 'boot', 'progress', 'mods', 'backups', 'selectedWorld'].includes(k))) render();
  });

  // 运行时长每秒走一格：只改那一行文字，不重绘整页
  setInterval(() => {
    if (state.server.state !== 'running') return;
    const stage = stageEl?.querySelector('[data-stage-body]');
    const facts = stage?.querySelector('.stage-facts');
    if (!facts) return;
    const target = [...facts.children].find((el) => el.textContent.startsWith('已运行'));
    if (target) target.textContent = `已运行 ${uptime(uptimeNow())}`;
  }, 1000);
}
