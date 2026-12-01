import { h, icon, clear, bytes, relTime } from '../ui.js';
import { state, subscribe, refreshMods } from '../store.js';

let root = null;

function body() {
  const { mods = [], modpacks = [], enabled = [] } = state.mods || {};

  if (!mods.length) {
    return [
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'empty-title' }, '存档目录里没有已安装的模组'),
        h(
          'p',
          { class: 'empty-body' },
          '面板在这里找 .tmod 文件：',
          h('br'),
          h('code', {}, `${state.paths.saveDir || '（未指定）'}\\Mods`),
          h('br'),
          '原版泰拉瑞亚的存档不会有这个目录，要在 tModLoader 客户端的模组浏览器里装过模组才会出现。'
        ),
        h(
          'div',
          { class: 'empty-actions' },
          h(
            'button',
            { class: 'btn', onclick: () => window.panel.openPath(state.paths.saveDir) },
            icon('folder'),
            '打开存档目录'
          ),
          h(
            'button',
            {
              class: 'btn btn-ghost',
              onclick: async () => {
                await refreshMods();
              },
            },
            icon('restart'),
            '重新扫描'
          )
        )
      ),
    ];
  }

  const enabledCount = mods.filter((m) => m.enabled).length;
  const head = h(
    'div',
    { class: 'row-meta', style: 'padding:0 10px 10px' },
    h('span', {}, `已安装 ${mods.length} 个`),
    h('span', {}, `启用 ${enabledCount} 个`),
    modpacks.length ? h('span', {}, `模组包 ${modpacks.length} 个`) : ''
  );

  const rows = mods.map((m) =>
    h(
      'div',
      { class: 'row' },
      h(
        'div',
        { class: 'row-main' },
        h(
          'div',
          { class: 'row-name' },
          m.name,
          m.enabled ? h('span', { class: 'tag', dataset: { tone: 'ok' } }, '已启用') : h('span', { class: 'tag' }, '未启用')
        ),
        h('div', { class: 'row-meta' }, h('span', {}, bytes(m.size)), h('span', {}, relTime(m.modified)))
      ),
      h(
        'div',
        { class: 'row-actions' },
        h(
          'button',
          {
            class: 'btn btn-sm btn-ghost',
            title: '在文件管理器里显示',
            onclick: () => window.panel.revealPath(m.file),
          },
          icon('folder')
        )
      )
    )
  );

  const packs = modpacks.length
    ? [
        h(
          'div',
          { class: 'sect-head', style: 'margin-top:32px' },
          h('h2', { class: 'sect-title' }, '模组包'),
          h('span', { class: 'sect-note' }, '启动时指定，只加载包里的模组')
        ),
        h(
          'div',
          { class: 'list' },
          ...modpacks.map((p) =>
            h(
              'div',
              { class: 'row' },
              h('div', { class: 'row-main' }, h('div', { class: 'row-name' }, p.name), h('div', { class: 'row-meta' }, h('span', {}, relTime(p.modified)))),
              h(
                'div',
                { class: 'row-actions' },
                h(
                  'button',
                  {
                    class: 'btn btn-sm',
                    onclick: () => window.panel.revealPath(p.file),
                  },
                  icon('folder')
                )
              )
            )
          )
        ),
      ]
    : [];

  return [
    head,
    h('div', { class: 'list' }, ...rows),
    ...packs,
    h(
      'p',
      { class: 'field-hint', style: 'margin-top:24px' },
      '面板不负责下载模组。装模组请在 tModLoader 客户端的模组浏览器里装，装完这里就能看到；朋友那边要装同一批模组才能进。'
    ),
  ];
}

export function mount(el) {
  root = el;
  clear(root).append(...body());
  subscribe((keys) => {
    if (keys.some((k) => ['mods', 'boot'].includes(k))) clear(root).append(...body());
  });
}
