import { h, icon, clear, mountNodes, bytes, relTime, toast, dialog } from '../ui.js';
import { state, subscribe, refreshWorlds, worldCompatible, maxWorldFormat, selectWorld, isRunning } from '../store.js';

let root = null;

/* ------------------------------------------------------------ 新建世界 */

const SIZE_LABEL = { 1: '小世界', 2: '中世界', 3: '大世界' };
const DIFF_LABEL = { 0: '经典', 1: '专家', 2: '大师' };

function field(label, node, hint) {
  return h(
    'div',
    { style: 'margin-bottom:14px' },
    h('div', { style: 'font-size:13px;margin-bottom:6px;color:var(--ink)' }, label),
    node,
    hint ? h('p', { class: 'field-hint', style: 'margin-top:4px' }, hint) : null
  );
}

export function openCreateDialog() {
  if (isRunning()) {
    toast('先停止服务端再建图', 'err');
    return;
  }

  const nameInput = h('input', { type: 'text', placeholder: '例如：周末联机', style: 'width:100%', maxlength: '24' });
  const sizeSel = h('select', { style: 'width:100%' }, ...Object.entries(SIZE_LABEL).map(([v, t]) => h('option', { value: v }, t)));
  const diffSel = h('select', { style: 'width:100%' }, ...Object.entries(DIFF_LABEL).map(([v, t]) => h('option', { value: v }, t)));
  const seedInput = h('input', { type: 'text', placeholder: '留空则随机', style: 'width:100%' });

  const form = h(
    'div',
    {},
    field('世界名', nameInput, '生成后可以在这里改名。注意：泰拉瑞亚把名字写在存档内部，改名要求新旧名字字节数一致'),
    field('尺寸', sizeSel, '大世界生成约 1–3 分钟，期间面板会显示进度'),
    field('难度', diffSel, null),
    field('种子', seedInput, '想复刻某个地形就填种子，留空随机')
  );

  dialog({
    title: '新建世界',
    body: form,
    confirmText: '开始生成',
    onConfirm: async () => {
      const name = nameInput.value.trim();
      if (!name) {
        toast('先给世界起个名字', 'err');
        throw new Error('缺少世界名');
      }
      await window.panel.createWorld({
        name,
        size: Number(sizeSel.value),
        difficulty: Number(diffSel.value),
        seed: seedInput.value.trim(),
      });
      showCreateProgress(name);
    },
  });
}

/** 建图是长任务，单独开一层浮层把服务端输出滚给用户看 */
function showCreateProgress(name) {
  const logBox = h('div', {
    style:
      'font-family:var(--font-data);font-size:11px;line-height:1.7;color:var(--ink-2);max-height:200px;overflow:auto;margin-top:12px;white-space:pre-wrap',
  });
  const fill = h('div', { class: 'load-fill', style: 'width:0%' });
  const pctText = h('span', {}, '0%');
  const backdrop = h(
    'div',
    { class: 'dialog-backdrop' },
    h(
      'div',
      { class: 'dialog' },
      h('h2', { class: 'dialog-title' }, `正在生成「${name}」`),
      h('p', { class: 'dialog-body' }, '服务端在后台建图，别关面板。小世界十几秒，大世界可能两三分钟。'),
      h('div', { style: 'margin-top:16px' }, h('div', { class: 'load-track' }, fill), h('div', { class: 'load-label' }, h('span', {}, '生成进度'), pctText)),
      logBox
    )
  );
  document.body.append(backdrop);

  const offLog = window.panel.onWorldCreateLog((line) => {
    logBox.append(h('div', {}, line));
    logBox.scrollTop = logBox.scrollHeight;
  });
  const offProgress = window.panel.onWorldCreateProgress((p) => {
    fill.style.width = `${p.percent}%`;
    pctText.textContent = `${p.percent}%`;
  });
  const offDone = window.panel.onWorldCreateDone(() => finish(true));
  const offFail = window.panel.onWorldCreateFail((msg) => finish(false, msg));

  async function finish(ok, msg) {
    offLog();
    offProgress();
    offDone();
    offFail();
    backdrop.remove();
    if (ok) {
      await refreshWorlds();
      mountNodes(root, body());
      toast(`世界「${name}」已生成`, 'ok');
    } else {
      toast(msg || '建图失败', 'err');
    }
  }
}

/* -------------------------------------------------------------- 改名 */

function openRenameDialog(world) {
  if (isRunning()) {
    toast('先停止服务端再改名', 'err');
    return;
  }
  const input = h('input', { type: 'text', value: world.name, style: 'width:100%' });
  const info = h('p', { class: 'field-hint', style: 'margin-top:8px' }, '');
  const update = () => {
    const oldLen = new TextEncoder().encode(world.name).length;
    const newLen = new TextEncoder().encode(input.value.trim()).length;
    info.textContent = `原名 ${oldLen} 字节，新名 ${newLen} 字节 —— ${oldLen === newLen ? '一致，可以改' : '不一致，不能安全改写'}`;
    info.style.color = oldLen === newLen ? 'var(--muted)' : 'var(--warn)';
  };
  input.addEventListener('input', update);
  update();

  dialog({
    title: `重命名「${world.name}」`,
    body: h(
      'div',
      {},
      input,
      info,
      h(
        'p',
        { class: 'field-hint', style: 'margin-top:10px' },
        '只改文件名是没用的——游戏读的是存档内部记录的名字。面板会就地改写文件里的名字段，因此要求新旧名字字节数完全相同：四个汉字换四个汉字最稳，英文按字母数算。长度不同的话，请在游戏里新建世界搬过去。'
      )
    ),
    confirmText: '改名',
    onConfirm: async () => {
      const next = input.value.trim();
      if (!next || next === world.name) throw new Error('名字没有变化');
      await window.panel.renameWorld(world.name, next);
      await refreshWorlds();
      mountNodes(root, body());
      toast('已改名', 'ok');
    },
  });
}

/* -------------------------------------------------------------- 删除 */

function openDeleteDialog(world) {
  if (isRunning()) {
    toast('先停止服务端再删除世界', 'err');
    return;
  }
  dialog({
    title: `删除「${world.name}」？`,
    body: h(
      'div',
      {},
      h('p', {}, `会移走 ${world.name}.wld 和它的全部回滚备份。`),
      h(
        'p',
        { style: 'margin-top:8px;color:var(--muted)' },
        '不是真删：文件会挪到 Worlds\\.trash\\ 下面，想找回来把文件拷回 Worlds 就能用。'
      )
    ),
    confirmText: '移入回收目录',
    danger: true,
    onConfirm: async () => {
      await window.panel.removeWorld(world.name);
      await refreshWorlds();
      mountNodes(root, body());
      toast('已移入 Worlds\\.trash', 'ok');
    },
  });
}

/* ---------------------------------------------------------------- 列表 */

function formatTag(world) {
  if (!world.format) return null;
  const ok = worldCompatible(world);
  const tone = ok === false ? 'bad' : ok === true ? 'ok' : undefined;
  return h(
    'span',
    { class: 'tag', dataset: tone ? { tone } : {}, title: ok === false ? '服务端读不了这个格式的世界' : `世界格式 ${world.format}` },
    ok === false ? `v${world.format} 过新` : `v${world.format}`
  );
}

function worldRow(world) {
  const isSelected = world.name === state.selectedWorld;
  const isLive = state.server.state === 'running' && state.server.world === world.name;

  return h(
    'div',
    { class: 'row', dataset: isSelected ? { selected: '1' } : {} },
    h(
      'div',
      { class: 'row-main' },
      h(
        'div',
        { class: 'row-name' },
        world.name,
        formatTag(world) ?? '',
        isLive ? h('span', { class: 'tag', dataset: { tone: 'accent' } }, '运行中') : '',
        world.hasTmodData ? h('span', { class: 'tag', title: '带 tModLoader 世界数据（.twld）' }, '含模组数据') : ''
      ),
      h(
        'div',
        { class: 'row-meta' },
        h('span', {}, bytes(world.size)),
        h('span', {}, relTime(world.modified)),
        world.formatLabel ? h('span', {}, world.formatLabel) : '',
        world.hasBackup ? h('span', {}, '有回滚备份') : ''
      )
    ),
    h(
      'div',
      { class: 'row-actions' },
      h(
        'button',
        {
          class: `btn btn-sm ${isSelected ? '' : 'btn-primary'}`,
          onclick: async () => {
            try {
              await selectWorld(world.name);
              mountNodes(root, body());
            } catch (e) {
              toast(e.message, 'err');
            }
          },
        },
        isSelected ? '已选中' : '选它'
      ),
      h('button', { class: 'btn btn-sm btn-ghost', title: '重命名', onclick: () => openRenameDialog(world) }, '改名'),
      h('button', { class: 'btn btn-sm btn-ghost', title: '移入回收目录', onclick: () => openDeleteDialog(world) }, icon('trash')),
      h(
        'button',
        { class: 'btn btn-sm btn-ghost', title: '在文件管理器里显示', onclick: () => window.panel.revealPath(world.file) },
        icon('folder')
      )
    )
  );
}

function body() {
  const worlds = state.worlds || [];
  if (!worlds.length) {
    return [
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'empty-title' }, '还没有世界'),
        h(
          'p',
          { class: 'empty-body' },
          '面板在这个目录下找 .wld 文件：',
          h('br'),
          h('code', {}, state.paths.saveDir || '（未指定）'),
          h('br'),
          '可以直接在这里建一个，不用先进游戏。'
        ),
        h(
          'div',
          { class: 'empty-actions' },
          h('button', { class: 'btn btn-primary', onclick: openCreateDialog }, icon('plus'), '新建世界'),
          h(
            'button',
            {
              class: 'btn',
              onclick: async () => {
                try {
                  await window.panel.pickSave();
                  const data = await window.panel.bootstrap();
                  state.paths = data.paths;
                  await refreshWorlds();
                  mountNodes(root, body());
                } catch (e) {
                  toast(e.message, 'err');
                }
              },
            },
            icon('folder'),
            '换个存档目录'
          )
        )
      ),
    ];
  }

  const max = maxWorldFormat();
  const head = h(
    'div',
    { class: 'row-meta', style: 'padding:0 10px 10px;gap:16px' },
    h('span', {}, `共 ${worlds.length} 个世界`),
    max ? h('span', {}, `服务端可读格式 ≤ v${max}`) : h('span', {}, '启动过一次后即可判断格式兼容性'),
    h('span', {}, state.paths.saveDir)
  );

  return [head, h('div', { class: 'list' }, ...worlds.map(worldRow))];
}

export function mount(el) {
  root = el;
  mountNodes(root, body());
  subscribe((keys) => {
    if (keys.some((k) => ['worlds', 'server', 'selectedWorld', 'boot'].includes(k))) mountNodes(root, body());
  });
}
