# 上架发布指南 — dsh-comfy-monitor v1.1.0

## 1. 发布到 GitHub

```bash
cd D:/Data/reasonix/Code/comfy-monitor
git init && git add -A && git commit -m "dsh-comfy-monitor v1.1.0: universal ComfyUI monitor plugin"
git remote add origin https://github.com/lzp2021/dsh-comfy-monitor.git
git push -u origin main
git tag v1.1.0 && git push origin v1.1.0
```

GitHub 建 Release（tag v1.1.0），附件放打包产物：

```bash
pnpm pack --pack-destination dist/   # 生成 dist/dsh-comfy-monitor-1.1.0.tgz
```

## 2. 提交市场收录（awesome-dsh-plugin）

去 `https://github.com/anthropics/awesome-dsh-plugin`（市场列表仓库）提 PR，
在插件列表末尾按字母序插入一行，条目文本如下（可直接复制）：

```markdown
- **[dsh-comfy-monitor](https://github.com/lzp2021/dsh-comfy-monitor)** —
  Real-time ComfyUI monitor: generation progress, CPU, memory, and per-GPU
  utilization and temperature with graded heat alerts. Ambient status panel
  under the composer + in-session tool. BYO server: configure any ComfyUI
  host with optional HTTP Basic Auth in plugin settings. Crystools WebSocket
  source with `/system_stats` fallback.
  `tools` `client-ui` `community` `monitoring`
```

PR 合并后约 1 天，`dsh plugin market search comfy` 与插件市场站点即可搜到。

## 3. （可选）发布 npm

`package.json` 已含 repository/engines/keywords/license，直接：

```bash
npm publish --access public
```

发 npm 后用户可 `dsh plugin --profile <p> add dsh-comfy-monitor` 免构建安装。

## 4. 上架核对清单

- [x] `engines.dsh >= 0.2.1-rc.1`（市场兼容性过滤用）
- [x] `keywords` 含 dsh-plugin + 分类标签（市场卡片）
- [x] `license` + LICENSE 文件（MIT）
- [x] `repository` 字段（市场跳转源码）
- [x] `Config` schema（设置页表单 + 市场功能标签）
- [x] icon.svg（市场卡片）
- [x] README（功能/安装/配置/数据来源/隐私）
- [x] 零硬编码凭证（全目录 grep 验证）
- [x] 实测：面板挂载 / 工具四 action / 路由 401 守卫 / 基础鉴权服务器

## 5. 版本说明模板（GitHub Release 用）

> **v1.1.0 — Universal release**
>
> - Any ComfyUI host: configure address + optional HTTP Basic Auth in plugin settings
> - Live-reload config: change settings, panel reconnects within ~5s, no restart
> - Graded GPU heat alerts (warn 80°C / critical 88°C, configurable)
> - Ambient panel under the composer (1s refresh) + `comfy_monitor` tool (status/toggle/watch/history)
> - Data source: Crystools WS broadcast, `/system_stats` fallback
> - MIT licensed
