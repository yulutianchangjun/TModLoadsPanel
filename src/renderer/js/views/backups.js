import { h, icon, clear, bytes, dateTime, relTime, toast, dialog } from '../ui.js';
import { state, subscribe, refreshBackups, isRunning } from '../store.js';

let root = null;

async function doRestore(snap) {
  if (isRunning()) {
    toast('先停止服务端再还原', 'err');
    return;
  }
  dialog({
    title: `还原到 ${dateTime(snap.mtime)} 的快照？`,
    body: h(
      'div',
      {},
      h('p', {}, `快照包含 ${snap.files.filter((f) => f.endsWith('.wld') || f.endsWith('.twld')).join('、')}。`),
      h(
        'p',
        { style: 'margin-top:8px;color:var(--muted)' },
        '还原会覆盖当前的世界文件。面板会先把现在的存档再拍一张快照，命名里带 before-restore，误操作也能退回去。'
      )
    ),
    confirmText: '还原',
    danger: true,
    onConfirm: async () => {
      try {
        await window.panel.restoreBackup(snap.dir ? snap.id : snap.id);
        await refreshBackups();
        clear(root).append(...body());
        toast('已还原，快照中的文件已写回世界目录', 'ok');
      } catch (e) {
        toast(e.message, 'err');
      }
    },
  });
}

async function doRemove(snap) {
  dialog({
    title: '删除这份快照？',
    body: `快照 ${snap.id}（${bytes(snap.bytes)}）会从磁盘上删掉，不能撤销。`,
    confirmText: '删除',
    danger: true,
    onConfirm: async () => {
      try {
        await window.panel.removeBackup(snap.id);
        await refreshBackups();
        clear(root).append(...body());
        toast('已删除', 'ok');
      } catch (e) {
        toast(e.message, 'err');
      }
    },
  });
}

function snapshotRow(s) {
  const files = s.files.filter((f) => !f.endsWith('.json'));
  return h(
    'div',
    { class: 'row' },
    h(
      'div',
      { class: 'row-main' },
      h(
        'div',
        { class: 'row-name' },
        dateTime(s.mtime),
        s.files.some((f) => f.endsWith('.json')) ? h('span', { class: 'tag' }, '面板快照') : '',
        s.hasTwld ? h('span', { class: 'tag', title: '包含模组世界数据' }, '+twld') : ''
      ),
      h(
        'div',
        { class: 'row-meta' },
        h('span', {}, s.world),
        h('span', {}, bytes(s.bytes)),
        h('span', {}, relTime(s.mtime)),
        h('span', {}, files.join(' '))
      )
    ),
    h(
      'div',
      { class: 'row-actions' },
      h(
        'button',
        { class: 'btn btn-sm', onclick: () => doRestore(s), title: isRunning() ? '需要先停止服务端' : '写回这个快照' },
        icon('undo'),
        '还原'
      ),
      h(
        'button',
        { class: 'btn btn-sm btn-ghost', onclick: () => window.panel.revealPath(s.dir) },
        icon('folder')
      ),
      h('button', { class: 'btn btn-sm btn-ghost', onclick: () => doRemove(s), title: '删除' }, icon('trash'))
    )
  );
}

function body() {
  const { snapshots = [], game = [] } = state.backups || {};
  const s = state.config;

  const configNote = h(
    'p',
    { class: 'field-hint', style: 'margin-bottom:24px' },
    s?.backup?.enabled
      ? `自动快照已开启：每 ${s.backup.intervalMin} 分钟一次，每个世界保留 ${s.backup.keep} 份。世界没选中时不会拍。`
      : '自动快照未开启。可以在设置里打开，也可以随时点「立即快照」。'
  );

  if (!snapshots.length && !game.length) {
    return [
      configNote,
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'empty-title' }, '还没有任何备份'),
        h(
          'p',
          { class: 'empty-body' },
          '面板的快照是按目录整份复制世界文件，出问题时可以直接把文件拷回去。游戏自己也会在 Worlds\\Backups 里留 zip，这里一并列出来。'
        ),
        h(
          'div',
          { class: 'empty-actions' },
          h(
            'button',
            {
              class: 'btn btn-primary',
              onclick: async () => {
                try {
                  await window.panel.createBackup();
                  await refreshBackups();
                  clear(root).append(...body());
                  toast('快照已创建', 'ok');
                } catch (e) {
                  toast(e.message, 'err');
                }
              },
            },
            icon('plus'),
            '立即快照'
          )
        )
      ),
    ];
  }

  const out = [configNote];

  if (snapshots.length) {
    out.push(
      h(
        'div',
        { class: 'sect-head' },
        h('h2', { class: 'sect-title' }, '面板快照'),
        h('span', { class: 'sect-note' }, `${snapshots.length} 份`)
      ),
      h('div', { class: 'list' }, ...snapshots.map(snapshotRow))
    );
  }

  if (game.length) {
    out.push(
      h(
        'div',
        { class: 'sect-head', style: 'margin-top:32px' },
        h('h2', { class: 'sect-title' }, '游戏自带的回滚包'),
        h('span', { class: 'sect-note' }, 'Worlds\\Backups 下的 zip')
      ),
      h(
        'div',
        { class: 'list' },
        ...game.map((g) =>
          h(
            'div',
            { class: 'row' },
            h(
              'div',
              { class: 'row-main' },
              h('div', { class: 'row-name' }, g.name),
              h('div', { class: 'row-meta' }, h('span', {}, bytes(g.size)), h('span', {}, dateTime(g.modified)))
            ),
            h(
              'div',
              { class: 'row-actions' },
              h('button', { class: 'btn btn-sm btn-ghost', onclick: () => window.panel.revealPath(g.path) }, icon('folder'))
            )
          )
        )
      ),
      h(
        'p',
        { class: 'field-hint', style: 'margin-top:16px' },
        '这些 zip 由 tModLoader 自己生成，面板不接管。要还原它们，解压后把 .wld 放回 Worlds 目录即可。'
      )
    );
  }

  return out;
}

export function mount(el) {
  root = el;
  clear(root).append(...body());
  subscribe((keys) => {
    if (keys.some((k) => ['backups', 'config', 'boot'].includes(k))) clear(root).append(...body());
  });
}
