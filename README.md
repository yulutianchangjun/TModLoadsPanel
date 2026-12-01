# TModLoads Panel

> tModLoader 专用服务器面板 —— 房主离线也能持续联机

一个 Windows 桌面应用，把 tModLoader 服务端的日常管理收进一个窗口：选世界、开关模组、看实时日志、定时备份，然后最小化到托盘，服务器继续跑——不需要开着游戏客户端，也不需要每次进游戏手动启用模组。

## 它能做什么

- **绕开游戏客户端**：直接拉起 `dotnet tModLoader.dll -server`，房主不用挂机在游戏里
- **世界管理**：扫描存档目录、新建世界、改名、软删除，总览里一键切换当前世界
- **模组管理**：扫描 Steam 创意工坊（AppID `1281930`）与本地 `Mods/`，逐个或批量启用/停用，不用再进游戏的模组菜单
- **控制台**：基于原生 ConPTY 的真实终端，服务端输出原样呈现，可直接发命令（`say` / `playing` / `save`）
- **备份**：定时快照 + 手动快照，还原前先给当前存档留一份底
- **连接地址**：整行点击即复制，方便发给朋友
- **干净的启停**：停止时等待进程退出并确认端口释放，避免「关了旧服再开新服，连上的还是旧服」
- **其他**：系统托盘、异常自动重启、开机自启、UPnP、服务器密码、MOTD、语言与进程优先级设置

## 页面

| 页面 | 用途 |
| --- | --- |
| 总览 | 当前服务器状态、连接地址、运行环境、一键启停/重启、切换世界 |
| 世界 | 世界列表、新建、改名、删除、重新扫描、打开存档目录 |
| 模组 | 模组列表与启用开关、全选/全不选、重新扫描 |
| 控制台 | 服务端原始输出、清屏、导出日志、发送命令 |
| 备份 | 快照列表、立即快照、还原 |
| 设置 | 安装/存档路径、端口、人数、密码、行为与自动重启策略 |

## 环境要求

- Windows x64
- 已安装 tModLoader（Steam 版）及其 .NET 运行时
- 仅开发/构建需要 Node.js 与 npm

首次启动会在 `userData/config.json` 写入默认配置。**所有路径默认留空**，由探测引擎自动寻找 tModLoader 安装目录与存档目录，也可以在「设置」里手动指定——源码里不写死任何目录。

模组需与服务端版本、构建目录匹配；构建过旧的模组可能不会被加载。服务端固定以英文运行，控制台命令请同样使用英文。

## 开发运行

```bash
npm install
npm start        # 启动面板
npm run dev      # 带 --dev 启动
```

## 打包

```bash
npm run dist
```

依次执行三步：

1. `pack` — `electron-builder --win dir`，产出 `dist/win-unpacked/`
2. `patch` — `scripts/sign-exe.js` 用 rcedit 写入 exe 图标与版本信息
3. `setup` — 以 `--prepackaged` 封出 NSIS 安装包 `dist/TModLoads Panel Setup 1.0.0.exe`

`build/icon.ico` 是随仓库走的设计资产，打包不会重新生成它。ico 必须保持「小尺寸 DIB + 256px PNG」的组合，否则 Windows 资源管理器会把 exe 显示成通用程序图标；改图时请手动执行 `npm run icon`，打包后可用 `scripts/inspect-icon-resources.js` 校验。

`dist/` 与 `node_modules/` 不入库，用 `npm install` 和 `npm run dist` 即可重建。

## 目录结构

```
src/main/        主进程：配置、路径探测、服务端生命周期、模组/世界/备份、网络
src/preload/     IPC 桥接（contextIsolation）
src/renderer/    界面：原生 ES Module + CSS，无前端框架
scripts/         图标生成、exe 资源写入与校验
build/           图标资源
```

## 技术栈

Electron 34 · electron-builder 25 · `@homebridge/node-pty-prebuilt-multiarch`（ConPTY）· 原生 JavaScript / CSS Variables

## 说明

本项目是第三方工具，与 Re-Logic、Terraria 及 tModLoader 官方无关。

## 许可证

[MIT](LICENSE)
