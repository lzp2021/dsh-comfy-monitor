# ComfyUI 监控插件

带开关的会话内实时监控：**ComfyUI 出图进度** + 服务器 **CPU、内存、显卡利用率与温度**（重点监控显卡温度）。

## 开关用法

会话里直接说（模型会调用 `comfy_monitor` 工具）：

- 「打开 comfy 监控」→ `toggle`，后台开始实时采样
- 「看下 comfy 状态」→ `status`，即时仪表盘快照
- 「盯一下这张图出完」→ `watch`，持续采样直到任务结束或超时，返回进度轨迹
- 「最近采样记录」→ `history`，返回最近 N 条快照

开关状态保存在插件运行期内；`autoStart: true` 时插件加载即自动开启。

## 数据来源

| 指标 | 来源 |
| --- | --- |
| 出图进度 %、当前节点、队列 | ComfyUI WebSocket `/ws`（`progress`/`executing`/`status`）+ HTTP `/queue` |
| CPU 利用率、内存、显卡利用率/**温度**/显存 | 服务器上已安装的 Crystools 插件经 WS 广播（`crystools.monitor`） |
| 兜底 | WS 不可用时退化为 HTTP `/system_stats`（仅内存/显存，无温度） |

温度告警阈值：≥ `tempWarn`(默认 80°C) 警告，≥ `tempCrit`(默认 88°C) 严重，会写入 alerts 并在 status/watch 结果中带出。

## 配置（设置 → 插件 → dsh-comfy-monitor；schema 见 index.js `export const Config`）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| comfyBase | http://127.0.0.1:8188 | ComfyUI 地址（支持 nginx 反代）；改动在下次重连生效，无需重启 |
| comfyUser / comfyPassword | 空 | HTTP Basic Auth 凭证；两者全空时不发送 Authorization 头 |
| autoStart | true | 插件加载时是否自动开监控 |
| intervalSec | 5 | 后台采样间隔（2–120 秒） |
| tempWarn / tempCrit | 80 / 88 | 显卡温度告警阈值（°C） |
| watchMaxSec | 180 | 单次 watch 最长秒数（10–600） |
| historyKeep | 360 | 内存环形缓冲保留条数 |

config 字段在设置页保存后可能以 live value 形式传入：连接地址与凭证在每次 (重) 连接时重新解析（monitor.js `target()`），阈值类在插件加载时快照。

## 已知限制（v1）

- 进度百分比依赖 WS `progress` 事件；WS 经 nginx 已验证可用（101 Upgrade）。
- 切换开关不持久化：DSH 重启后回到 `autoStart` 决定的状态。
- watch 单次最长 `watchMaxSec` 秒；更长任务请多次调用 watch。
