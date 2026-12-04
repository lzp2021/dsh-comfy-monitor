# dsh-comfy-monitor

DeepSeek Harness 插件：实时监控任意 ComfyUI 服务器 —— 出图进度、CPU、内存、显卡利用率与**温度**。输入框下方常驻实时面板，会话内工具随时可查，GPU 温度分级告警。

<p align="center"><img src="icon.svg" width="96" alt="dsh-comfy-monitor"></p>

## 功能

- **实时面板**：GUI 输入框下方常驻监控条，1 秒刷新 —— GPU 温度（<75 绿 / 75 橙 / 80 深橙 / 88+ 红）、GPU/显存/CPU/内存占用、出图进度（百分比 + 当前节点 + 步数）、队列长度；右侧 ON/OFF 按钮直接开关后台采样。
- **会话工具**：`comfy_monitor`，四个 action：
  - `status` — 一次性仪表盘（当前值 + 5 分钟趋势 + 告警）
  - `toggle` — 开/关后台实时采样
  - `watch` — 持续采样直到任务跑完或超时，返回全程轨迹
  - `history` — 最近 N 条历史快照
- **温度告警**：超过告警阈值（默认 80°C）/ 严重阈值（默认 88°C）时在 status/watch 中突出提示，60 秒去重防刷屏。
- **通用接入**：任意 ComfyUI 地址 + 可选 HTTP Basic Auth，全部在插件设置页配置，改完断线重连即生效。

## 安装

- **插件市场**：插件 → 插件市场 → 搜索 `comfy-monitor` → 安装。
- **命令行**：`dsh plugin --profile <profile> add dsh-comfy-monitor`，或 GitHub Release 的预构建 tgz。

## 配置

装好后到 **设置 → 插件 → dsh-comfy-monitor** 填你的服务器：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `comfyBase` | `http://127.0.0.1:8188` | ComfyUI 地址（支持 nginx 反代） |
| `comfyUser` / `comfyPassword` | 空 | HTTP Basic Auth；服务器无认证就留空 |
| `autoStart` | `true` | 插件加载即开始后台采样 |
| `intervalSec` | `5` | 后台采样间隔（2–120 秒） |
| `tempWarn` / `tempCrit` | `80` / `88` | GPU 温度告警 / 严重阈值（°C） |
| `watchMaxSec` | `180` | 单次 watch 最长秒数 |
| `historyKeep` | `360` | 内存历史快照条数 |

改连接配置无需重启：面板断线重连时自动使用新地址（约 5 秒内生效）。

## 数据来源

- **首选**：服务器端 [Crystools](https://github.com/crystian/ComfyUI-Crystools) 插件的 WebSocket 广播 —— 提供全部指标（含 GPU 温度，P100/4090 等均可）。Crystools 是 ComfyUI 最常用的监控插件，Manager 里一键安装。
- **兜底**：ComfyUI 原生 `/system_stats`（无温度、低频）；`status` 的 `source` 字段会标明当前来源。

所有数据只在你的 DSH 与你配置的 ComfyUI 之间流动；面板通过 DSH 签名 Cookie 鉴权，本机其他进程访问监控接口会被 401 拒绝。

## 环境

- DeepSeek Harness >= 0.2.1（含 Web GUI 实时面板）
- 无 CPU 架构限制；插件本体零硬编码配置，凭证不出本机
