import { h, icon, clear, mountNodes, bytes, relTime, toast } from '../ui.js';
import { state, subscribe, refreshMods, isRunning } from '../store.js';

let root = null;

/** 改动后要重启才生效，说清楚比让用户自己猜强 */
function pendingHint() {
  if (!isRunning()) return null;
  return h(
    'p',
    { class: 'field-hint', style: 'margin-bottom:16px;color:var(--warn)' },
    '服务端正在运行，改动能写入配置，但要重启服务端才会按新列表加载。'
  );
}

async function toggle(mod, on) {
  try {
    const info = await window.panel.setModEnabled(mod.name, on);
    state.mods = info;
    mountNodes(root, body());
    toast(on ? `已启用 ${mod.name}` : `已关闭 ${mod.name}`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function toggleAll(on) {
  const names = (state.mods?.mods || []).filter((m) => m.enabled !== on).map((m) => m.name);
  if (!names.length) {
    toast(on ? '已经全部启用了' : '已经全部关闭了');
    return;
  }
  try {
    const info = await window.panel.setAllMods(names, on);
    state.mods = info;
    mountNodes(root, body());
    toast(on ? `已启用 ${names.length} 个模组` : `已关闭 ${names.length} 个模组`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

function modRow(mod) {
  const checkbox = h('input', {
    type: 'checkbox',
    checked: mod.enabled,
    onchange: (e) => toggle(mod, e.target.checked),
  });

  return h(
    'div',
    { class: 'row', dataset: mod.enabled ? { selected: '1' } : {} },
    h(
      'label',
      { class: 'row-main', style: 'cursor:pointer;flex-direction:row;align-items:center;gap:12px' },
      h('span', { class: 'check', style: 'padding:0' }, checkbox),
      h(
        'span',
        { style: 'display:flex;flex-direction:column;gap:3px;min-width:0' },
        h(
          'span',
          { class: 'row-name' },
          mod.name,
          h('span', { class: 'tag', dataset: mod.source === 'workshop' ? { tone: 'accent' } : {} }, mod.sourceLabel),
          mod.enabled ? h('span', { class: 'tag', dataset: { tone: 'ok' } }, '已启用') : h('span', { class: 'tag' }, '已关闭')
        ),
        h(
          'span',
          { class: 'row-meta' },
          h('span', {}, bytes(mod.size)),
          mod.buildVersion ? h('span', {}, `构建 ${mod.buildVersion}`) : null,
          mod.builds && mod.builds.length > 1 ? h('span', {}, `${mod.builds.length} 个版本可选`) : null,
          h('span', {}, relTime(mod.modified))
        )
      )
    ),
    h(
      'div',
      { class: 'row-actions' },
      h(
        'button',
        {
          class: 'btn btn-sm btn-ghost',
          title: '在文件管理器里显示',
          onclick: () => window.panel.revealPath(mod.file),
        },
        icon('folder')
      )
    )
  );
}

function body() {
  const info = state.mods || { mods: [], orphans: [] };
  const mods = info.mods || [];
  const enabledCount = mods.filter((m) => m.enabled).length;
  const hint = pendingHint();

  if (!mods.length) {
    return [
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'empty-title' }, '没有找到任何模组'),
        h(
          'p',
          { class: 'empty-body' },
          '面板看这两个地方：',
          h('br'),
          h('code', {}, `${state.paths.saveDir || '（未指定）'}\\Mods`),
          h('br'),
          h('code', {}, 'Steam 库\\steamapps\\workshop\\content\\1281930'),
          h('br'),
          '都没有的话，就是还没在 tModLoader 里订阅或安装过模组。'
        ),
        h(
          'div',
          { class: 'empty-actions' },
          h('button', { class: 'btn', onclick: () => window.panel.openPath(state.paths.saveDir) }, icon('folder'), '打开存档目录'),
          h('button', { class: 'btn btn-ghost', onclick: () => refreshMods() }, icon('restart'), '重新扫描')
        )
      ),
    ];
  }

  const head = h(
    'div',
    { class: 'row-meta', style: 'padding:0 10px 10px;gap:16px' },
    h('span', {}, `共 ${mods.length} 个`),
    h('span', {}, `已启用 ${enabledCount} 个`),
    h('span', {}, `创意工坊 ${info.workshopCount || 0} 个`),
    info.tmlVersion ? h('span', {}, `按 tModLoader ${info.tmlVersion} 选的构建`) : null
  );

  const bulk = h(
    'div',
    { class: 'field-inline', style: 'margin-bottom:16px;gap:8px' },
    h('button', { class: 'btn btn-sm btn-primary', onclick: () => toggleAll(true) }, icon('check'), '全部启用'),
    h('button', { class: 'btn btn-sm', onclick: () => toggleAll(false) }, '全部关闭'),
    enabledCount === 0
      ? h(
          'span',
          { class: 'field-hint', style: 'margin:0 0 0 8px;color:var(--warn)' },
          '现在一个都没启用——服务端会跑成纯净版，和你装了模组的朋友版本对不上。'
        )
      : null
  );

  const orphanNote =
    info.orphans && info.orphans.length
      ? h(
          'div',
          { style: 'margin-top:24px' },
          h(
            'p',
            { class: 'field-hint' },
            `enabled.json 里还有 ${info.orphans.length} 个找不到文件的条目：${info.orphans.join('、')}`
          ),
          h(
            'button',
            {
              class: 'btn btn-sm',
              style: 'margin-top:8px',
              onclick: async () => {
                try {
                  const next = await window.panel.pruneMods();
                  state.mods = next;
                  mountNodes(root, body());
                  toast('已清理失效条目', 'ok');
                } catch (e) {
                  toast(e.message, 'err');
                }
              },
            },
            '清理这些条目'
          )
        )
      : null;

  return [
    hint,
    info.restored
      ? h(
          'p',
          { class: 'field-hint', style: 'margin-bottom:14px;color:var(--ok)' },
          `这 ${info.restored} 个模组的启用记录之前被 tModLoader 清掉了，已经按你的选择还原。以后每次开服面板都会把它们写回去，不用再进游戏手动启用。`
        )
      : null,
    bulk,
    head,
    h('div', { class: 'list' }, ...mods.map(modRow)),
    orphanNote,
    h(
      'p',
      { class: 'field-hint', style: 'margin-top:24px' },
      '面板不下载模组。订阅和更新请在 tModLoader 客户端里做，装完这里重新扫描就能看到；朋友那边要装同一批模组才能进。'
    ),
  ];
}

export function mount(el) {
  root = el;
  mountNodes(root, body());
  subscribe((keys) => {
    if (keys.some((k) => ['mods', 'server', 'boot'].includes(k))) mountNodes(root, body());
  });
}
