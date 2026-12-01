import { h, icon, clear, mountNodes, toast } from '../ui.js';
import { state, subscribe, selectWorld } from '../store.js';

let root = null;
let draft = null;

function field(label, control, hint) {
  return h(
    'div',
    { class: 'field' },
    h('label', { class: 'field-label' }, label),
    h('div', { class: 'field-control' }, control, hint ? h('p', { class: 'field-hint' }, hint) : null)
  );
}

function textInput(key, opts = {}) {
  const input = h('input', {
    type: opts.type || 'text',
    value: draft[key] ?? '',
    placeholder: opts.placeholder || '',
    oninput: (e) => {
      draft[key] = opts.type === 'number' ? Number(e.target.value) : e.target.value;
    },
  });
  return input;
}

function pathRow(kind, value, hint) {
  const input = h('input', { type: 'text', value: value || '', readonly: true, placeholder: '未指定' });
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'path-row' },
      input,
      h(
        'button',
        {
          class: 'btn',
          onclick: async () => {
            try {
              const info = kind === 'install' ? await window.panel.pickInstall() : await window.panel.pickSave();
              if (!info) return;
              const boot = await window.panel.bootstrap();
              state.paths = boot.paths;
              state.installs = boot.installs;
              state.saves = boot.saves;
              mountNodes(root, body());
              toast('路径已保存', 'ok');
            } catch (e) {
              toast(e.message, 'err');
            }
          },
        },
        icon('folder'),
        '选择'
      ),
      value
        ? h('button', { class: 'btn btn-ghost', title: '打开目录', onclick: () => window.panel.openPath(value) }, icon('external'))
        : null
    ),
    hint ? h('p', { class: 'field-hint' }, hint) : null
  );
}

function check(label, checked, onChange, hint) {
  return h(
    'label',
    { class: 'check' },
    h('input', { type: 'checkbox', checked: Boolean(checked), onchange: (e) => onChange(e.target.checked) }),
    h('span', { class: 'check-text' }, label, hint ? h('span', { style: 'display:block;color:var(--muted);font-size:11px;margin-top:2px' }, hint) : null)
  );
}

function body() {
  const worlds = state.worlds || [];
  const s = draft;

  /* 路径 */
  const pathSection = h(
    'div',
    { class: 'field-set' },
    h('div', { class: 'sect-head' }, h('h2', { class: 'sect-title' }, '路径')),
    field(
      'tModLoader 安装目录',
      pathRow('install', state.paths.installDir, state.installs.length ? `自动探测到 ${state.installs.length} 处安装：${state.installs.map((i) => i.dir).join('；')}` : '没有自动探测到，请手动选择包含 tModLoader.dll 的目录'),
      null
    ),
    field(
      '存档目录',
      pathRow('save', state.paths.saveDir, state.saves.length ? `探测到 ${state.saves.length} 个候选存档位置` : '没有自动探测到，请手动选择包含 Worlds 或 Mods 的目录'),
      null
    )
  );

  /* 服务端 */
  const worldSelect = h(
    'select',
    {
      onchange: async (e) => {
        try {
          await selectWorld(e.target.value);
          mountNodes(root, body());
        } catch (err) {
          toast(err.message, 'err');
        }
      },
    },
    h('option', { value: '' }, worlds.length ? '未选择' : '没有可选的世界'),
    ...worlds.map((w) => h('option', { value: w.name, selected: w.name === s.world }, w.name))
  );

  const serverSection = h(
    'div',
    { class: 'field-set' },
    h('div', { class: 'sect-head' }, h('h2', { class: 'sect-title' }, '服务端')),
    field('世界', worldSelect, '启动时加载这个世界。世界列表来自存档目录，改动后回「世界」页重新扫描。'),
    field('端口', textInput('port', { type: 'number' }), '默认 7777。改完记得在路由器上映射同一个端口。'),
    field('最大人数', textInput('maxPlayers', { type: 'number' }), '1 到 255。'),
    field('密码', textInput('password', { placeholder: '留空表示不设密码' }), null),
    field('进服欢迎语', textInput('motd', { placeholder: '显示在服务器列表里' }), null),
    field(
      '联机方式',
      h(
        'div',
        {},
        check('自动端口映射（UPnP）', s.upnp, (v) => (draft.upnp = v), '路由器支持 UPnP 时会自动开端口，免去手工映射'),
        check('作弊防护（secure）', s.secure, (v) => (draft.secure = v), '会拒绝部分客户端行为，装了某些模组时可能出现异常'),
        h(
          'p',
          { class: 'field-hint', style: 'margin-top:10px' },
          'Steam 支持现在是常开的：创意工坊订阅的模组只存在 Steam 目录里，一旦用 -nosteam 启动，服务端就看不到它们，会跑成纯净版，还会把 enabled.json 清空。所以面板不会关闭 Steam 支持。'
        )
      ),
      null
    )
  );

  /* 行为 */
  const behaviorSection = h(
    'div',
    { class: 'field-set' },
    h('div', { class: 'sect-head' }, h('h2', { class: 'sect-title' }, '常驻行为')),
    field(
      '自动重启',
      check('服务端意外退出后自动拉起', s.autoRestart, (v) => (draft.autoRestart = v), `15 分钟内最多重启 ${s.maxRestarts} 次，避免崩溃后无限重启`),
      null
    ),
    field('自动存档', textInput('autoSaveMin', { type: 'number' }), '单位分钟。填 0 关闭，服务端数据只在有人在线时才会自己存。'),
    field(
      '面板启动时',
      check('打开面板就自动开服', s.autoStartOnLaunch, (v) => (draft.autoStartOnLaunch = v), '配合开机自启，可以做到开机后无人值守'),
      null
    ),
    field(
      '系统集成',
      h(
        'div',
        {},
        check('开机自动启动面板', s.startWithWindows, (v) => (draft.startWithWindows = v), null),
        check('服务端运行时阻止系统睡眠', s.keepAwake, (v) => (draft.keepAwake = v), '只阻止睡眠，不阻止关屏')
      ),
      null
    ),
    field(
      '关闭窗口时',
      h('p', { class: 'field-hint', style: 'margin:6px 0 0' }, '收进系统托盘，服务端继续运行。要真正退出，用托盘菜单里的「退出」。'),
      null
    )
  );

  /* 备份 */
  const backupSection = h(
    'div',
    { class: 'field-set' },
    h('div', { class: 'sect-head' }, h('h2', { class: 'sect-title' }, '备份')),
    field(
      '自动快照',
      h(
        'div',
        {},
        check('按间隔自动给当前世界拍快照', s.backupEnabled, (v) => (draft.backupEnabled = v), null),
        h(
          'div',
          { class: 'field-inline', style: 'margin-top:8px' },
          h('span', { style: 'font-size:12px;color:var(--muted)' }, '每'),
          textInput('backupInterval', { type: 'number' }),
          h('span', { style: 'font-size:12px;color:var(--muted)' }, '分钟一次，保留'),
          textInput('backupKeep', { type: 'number' }),
          h('span', { style: 'font-size:12px;color:var(--muted)' }, '份')
        )
      ),
      null
    )
  );

  /* 关于 */
  const aboutSection = h(
    'div',
    { class: 'field-set' },
    h('div', { class: 'sect-head' }, h('h2', { class: 'sect-title' }, '关于')),
    h(
      'div',
      { class: 'row-meta', style: 'padding:0 0 8px;gap:16px' },
      h('span', {}, `面板 ${state.versions.app}`),
      h('span', {}, `Electron ${state.versions.electron}`),
      h('span', {}, `Node ${state.versions.node}`),
      h('span', {}, `服务端 Terraria ${state.server.versions?.terraria || '未启动过'}`),
      h('span', {}, `tModLoader ${state.server.versions?.tml || '未启动过'}`)
    ),
    h(
      'div',
      { class: 'field-inline' },
      h('button', { class: 'btn btn-sm', onclick: () => window.panel.openConfigFolder() }, icon('folder'), '打开数据目录'),
      h('button', { class: 'btn btn-sm btn-ghost', onclick: () => window.panel.openPath(state.configFile) }, '配置文件'),
      h(
        'button',
        {
          class: 'btn btn-sm btn-danger btn-ghost',
          onclick: async () => {
            await window.panel.quit();
          },
        },
        '退出面板'
      )
    )
  );

  const saveBar = h(
    'div',
    { class: 'field-actions', style: 'padding-left:0;margin-top:8px' },
    h(
      'button',
      {
        class: 'btn btn-primary',
        onclick: async () => {
          try {
            const next = await window.panel.saveConfig({
              server: {
                world: draft.world,
                port: draft.port,
                maxPlayers: draft.maxPlayers,
                password: draft.password,
                motd: draft.motd,
                upnp: draft.upnp,
                secure: draft.secure,
              },
              behavior: {
                autoRestart: draft.autoRestart,
                autoSaveMin: draft.autoSaveMin,
                maxRestarts: draft.maxRestarts,
                autoStartOnLaunch: draft.autoStartOnLaunch,
                startWithWindows: draft.startWithWindows,
                keepAwake: draft.keepAwake,
              },
              backup: {
                enabled: draft.backupEnabled,
                intervalMin: draft.backupInterval,
                keep: draft.backupKeep,
              },
            });
            state.config = next;
            state.selectedWorld = next.server.world;
            toast('设置已保存', 'ok');
          } catch (e) {
            toast(e.message, 'err');
          }
        },
      },
      '保存设置'
    ),
    h(
      'button',
      {
        class: 'btn btn-ghost',
        onclick: () => {
          buildDraft();
          mountNodes(root, body());
          toast('已还原为上次保存的值');
        },
      },
      '放弃改动'
    )
  );

  return [
    h('div', { class: 'form' }, pathSection, serverSection, behaviorSection, backupSection, aboutSection, saveBar),
  ];
}

function buildDraft() {
  const s = state.config || { server: {}, behavior: {}, backup: {} };
  draft = {
    world: s.server?.world || state.selectedWorld || '',
    port: s.server?.port ?? 7777,
    maxPlayers: s.server?.maxPlayers ?? 8,
    password: s.server?.password ?? '',
    motd: s.server?.motd ?? '',
    upnp: s.server?.upnp ?? true,
    secure: s.server?.secure ?? false,
    autoRestart: s.behavior?.autoRestart ?? true,
    autoSaveMin: s.behavior?.autoSaveMin ?? 10,
    maxRestarts: s.behavior?.maxRestarts ?? 6,
    autoStartOnLaunch: s.behavior?.autoStartOnLaunch ?? false,
    startWithWindows: s.behavior?.startWithWindows ?? false,
    keepAwake: s.behavior?.keepAwake ?? true,
    backupEnabled: s.backup?.enabled ?? true,
    backupInterval: s.backup?.intervalMin ?? 30,
    backupKeep: s.backup?.keep ?? 10,
  };
}

export function mount(el) {
  root = el;
  buildDraft();
  mountNodes(root, body());
  subscribe((keys) => {
    // 只在路径变化时重画，避免正在输入的字段被冲掉
    if (keys.some((k) => ['paths', 'worlds'].includes(k))) {
      mountNodes(root, body());
    }
  });
}
