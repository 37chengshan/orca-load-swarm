<p align="center">
  <img src="./images/icon.png" width="96" height="96" alt="负载与协作插件图标" />
</p>

<h1 align="center">负载与协作 (Orca Load &amp; Swarm)</h1>

<p align="center">
  一款轻量级的 <a href="https://onorca.dev">Orca</a> 右侧栏插件：实时查看本机硬件负载（温度 / CPU / 显卡 / 功耗 / 风扇 / 内存 / 硬盘余量与总量）、当前未关闭的 Agent 会话，以及多 Agent 协作关系图与实时消息飞线。
</p>

<p align="center">
  <img src="./images/cover.png" width="100%" alt="负载与协作面板总览" />
</p>

> **Lightweight Orca right-sidebar plugin** for macOS hardware monitoring (temperature, CPU, GPU, power draw, fan control, memory, disk free/total), live open-session overview, and real-time multi-agent swarm topology & message feed. Zero npm dependencies, no build step.

---

## 蜂群协作动态演示（17 秒 · 60fps 实录）

展示真实多 Agent 蜂群流程：关系图从 3 节点自适应扩展到 21 节点（4 → 6 列）、实时群聊消息发送、跨 Agent 彗星飞线与涟漪动效、一键「藏起做完的」开关隐藏，以及「关系图」折叠/展开查看全文：

<p align="center">
  <img src="./images/swarm-demo.gif" width="380" alt="蜂群关系图生成、消息飞线动画与开关隐藏演示" />
</p>

<p align="center">
  <a href="https://github.com/37chengshan/orca-load-swarm/releases/download/v0.2.1/swarm-demo.mp4">▶ 下载 / 查看完整高清 60fps 原视频（swarm-demo.mp4，840×1640）</a>
</p>

---

## 核心功能

### 1. 电脑状态（Load）
- **6 项实时仪表盘 + 迷你趋势图**：温度（含风扇转速）、CPU（核心数与功耗）、显卡（GPU 功耗）、整机功耗（芯片功耗 + 电池/插电状态）、内存（已用/总量 + 压力）、硬盘（**剩余 GB** + **已用 / 总共 GB**）。
- **风扇快捷控制**：显示实时风扇转速与占比，提供 `自动` / `中速` / `满速` 三档切换（支持 `smc` 免密控制、自定义命令或一键打开 `Stats.app`）。
- **会话状态总览**：一眼看清当前有几个 Agent **工作中 / 等你 / 空闲 / 未关闭**；点「展开」列出全部未关闭会话，点击任意会话直接跳进详情页看对话记录。
- **底部状态栏自定义**：一键勾选要在 Orca 底栏显示的指标（CPU / 显卡 / 内存 / 硬盘 / 功耗 / 温度 / 活跃数）。
- **进程占用 Top 8**：自动带 macOS 应用真实图标，按 CPU 排序显示内存与占比。

### 2. 正在发生（Swarm）
- **自适应协作关系图**：自动识别多 Agent 分工与跨 Bot 协作连线；节点增多时自动扩展为 4 → 8 列并缩小比例，完整保留历史完工会话。
- **自由拖拽与删除**：支持拖拽排布并持久化保存；悬停点击 `×` 或按 `Delete` 手动移除多余节点，6 秒内可一键撤销。
- **实时对话流与详情页**：自动过滤系统提示词，将 Orca 编排消息与多会话指令同步渲染为群聊，并附彗星飞线动效；点击节点可查看完整任务、当前工具与最近几轮对话。

### 3. 消息（Messages）
- 汇总 Orca 编排数据库（只读）与本地事件流中的全部往来消息，支持 Markdown 折叠展开。

---

## 安装方式

### 方式一：通过 Orca 社区插件安装（推荐）
在 Orca 设置 → Plugins → 社区插件中搜索 **`load-swarm`**（或 **`负载与协作`**）一键安装，或者在终端运行：

```bash
orca plugin install 37chengshan/orca-load-swarm
```

### 方式二：本地开发模式加载
```bash
git clone https://github.com/37chengshan/orca-load-swarm.git
orca plugin dev load ./orca-load-swarm --approve
```

更新代码后热重载：
```bash
orca plugin dev reload ./orca-load-swarm
```

停用插件：
```bash
orca plugin disable local.load-swarm
```

---

## 可选硬件配置（macOS）

### 1. 启用温度 / 功耗 / 显卡 / 风扇读数（推荐）
安装轻量级 Apple Silicon 传感器工具 [`macmon`](https://github.com/vladkens/macmon)（MIT，无需 sudo）：

```bash
brew install macmon
```

未安装 `macmon` 时，硬盘、进程、会话状态与多 Agent 协作功能仍可正常使用。

### 2. 启用面板直接控风扇
macOS 修改 SMC 风扇转速需要管理员权限。本插件支持三种方式（按优先级自动识别）：

1. **配合 Stats.app（最省心）**  
   如果已安装开源免费的 [Stats](https://github.com/exelban/stats)，当未配置命令行权限时，点击面板内的「打开 Stats」即可直接跳转调节风扇。
2. **命令行免密 `smc`（支持在面板内直接点「自动 / 中速 / 满速」）**  
   安装 `smc` 工具（如 `brew install --cask smcfancontrol` 或开源 `smc` CLI，确保位于 `/opt/homebrew/bin/smc` 或 `/usr/local/bin/smc`），然后用 `sudo visudo -f /etc/sudoers.d/orca-smc` 仅放行 `smc` 二进制：
   ```text
   <你的用户名> ALL=(root) NOPASSWD: /opt/homebrew/bin/smc
   ```
3. **自定义风扇脚本**  
   设置环境变量 `LOAD_SWARM_FAN_CMD`（例如指向你自己的控制脚本），点击三档按钮时会调用 `$LOAD_SWARM_FAN_CMD auto|mid|max`。

---

## 外部脚本接入协作面板

任何脚本或自定义 Agent 都可以通过 `bin/say.mjs` 向协作面板发一条消息：

```bash
node bin/say.mjs 架构师 前端 接口文档已更新到 docs/api.md
```

消息会追加到 `~/.orca-load-swarm/events.jsonl` 并在关系图和消息流中实时显示。

---

## 性能优化说明

- **隐藏即暂停**：侧边栏切走或窗口隐藏时，前端通过 `visibilitychange` 立刻停止轮询，后台扫描自动降频至 15 秒一次。
- **低开销采集**：`macmon` 采用 3 秒采样间隔，退出插件时自动发送 `SIGTERM` 清理子进程。
- **文件按 `mtime` 缓存**：标题表、角色名片与 `orchestration.db` 均按修改时间戳缓存，避免重复同步读盘与重复启动 `orca worktree ps`。
- **增量渲染**：关系图通过状态指纹跳过无变化帧，消息流按版本号增量下发，未变化时不重复传输。

---

## 隐私与本地数据

- 所有运行数据仅保存在本机 `~/.orca-load-swarm/`（权限 `0700` / `0600`），包括界面布局（`ui.json`）、节点记录（`agents.json`）、消息缓存（`events.jsonl`）与缓存的应用图标（`icons/`）。
- 插件不发起任何外部网络请求。

---

## 本地开发与测试

```bash
# 运行全部单元测试
orca plugin test .

# 校验插件清单与发布合规性
orca plugin validate .
orca plugin check .

# 脱离 Orca 单独在浏览器中预览面板（http://127.0.0.1:8793）
bun checks/serve.ts
```

## License

[MIT](./LICENSE) © 2026 37chengshan
