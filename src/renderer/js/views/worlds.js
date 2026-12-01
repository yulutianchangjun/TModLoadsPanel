import { h, icon, clear, bytes, relTime, toast, dialog } from '../ui.js';
import { state, subscribe, refreshWorlds, worldCompatible, maxWorldFormat } from '../store.js';

let root = null;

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
            const next = await window.panel.saveConfig({ server: { world: world.name } });
            state.config = next;
            state.selectedWorld = world.name;
            clear(root).append(...body());
          },
        },
        isSelected ? '已选中' : '选它'
      ),
      h(
        'button',
        {
          class: 'btn btn-sm',
          title: '给这个世界立刻拍一张快照',
          onclick: async () => {
            if (world.name !== state.selectedWorld) {
              toast('请先把这个世界设为当前选择', 'err');
              return;
            }
            try {
              await window.panel.createBackup();
              toast('快照已创建', 'ok');
            } catch (e) {
              toast(e.message, 'err');
            }
          },
        },
        icon('plus'),
        '快照'
      ),
      h(
        'button',
        {
          class: 'btn btn-sm btn-ghost',
          title: '在文件管理器里显示',
          onclick: () => window.panel.revealPath(world.file),
        },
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
        h('div', { class: 'empty-title' }, '这个存档目录里没有世界'),
        h(
          'p',
          { class: 'empty-body' },
          '面板在这个目录下找 .wld 文件：',
          h('br'),
          h('code', {}, state.paths.saveDir || '（未指定）'),
          h('br'),
          '没找到可能是选错了存档目录，或者世界还在游戏里没生成。'
        ),
        h(
          'div',
          { class: 'empty-actions' },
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
                  clear(root).append(...body());
                } catch (e) {
                  toast(e.message, 'err');
                }
              },
            },
            icon('folder'),
            '换个存档目录'
          ),
          h(
            'button',
            { class: 'btn btn-ghost', onclick: () => window.panel.openPath(state.paths.saveDir) },
            '打开当前目录'
          )
        )
      ),
    ];
  }

  const max = maxWorldFormat();
  const head = h(
    'div',
    { class: 'row-meta', style: 'padding:0 10px 10px' },
    h('span', {}, `共 ${worlds.length} 个世界`),
    h('span', {}, `目录 ${state.paths.saveDir}`),
    max ? h('span', {}, `服务端可读格式 ≤ v${max}`) : h('span', {}, '启动过一次后即可判断格式兼容性')
  );

  return [head, h('div', { class: 'list' }, ...worlds.map(worldRow))];
}

export function mount(el) {
  root = el;
  clear(root).append(...body());
  subscribe((keys) => {
    if (keys.some((k) => ['worlds', 'server', 'boot'].includes(k))) clear(root).append(...body());
  });
}
