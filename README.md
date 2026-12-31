# CPA Quota for Kettu

[![Test](https://github.com/DeH40/kettu-cpa-quota/actions/workflows/test.yml/badge.svg)](https://github.com/DeH40/kettu-cpa-quota/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

一个 [Kettu](https://github.com/KettuAI/Kettu) 本地插件：在「用量 › 套餐额度」中按账号显示 **CLIProxyAPI（CPA）/ CPA Manager Plus** 账号池里每个 Codex 账号的剩余额度。

> 只读。不会调用模型，不会消耗额度。

## 功能

- 每个启用的 Codex 账号一张卡片，显示 5 小时与每周两个额度窗口。
- 直接读取 CPA 管理接口 `GET /v0/management/auth-files` 中的 `quota.signals`（`X-Codex-Primary-*`、`X-Codex-Secondary-*`）。
- 重置时间已经过去的窗口会标记为过期（stale），不再显示上一周期的旧百分比。
- 跳过没有额度信号的账号（例如 Antigravity）；可选显示已停用的 Codex 账号。
- 管理员密钥保存在 Kettu 密钥串中，只发送到你在插件设置里填写的 CPA 地址。

## 环境要求

- Kettu `>= 0.1.98`（在 Kettu 0.2.1 上验证）。
- CLIProxyAPI v8.x + CPA Manager Plus 1.x（在 CLIProxyAPI v8.0.40 + CPAMP 1.14.9 上验证）。
- 你的 CPA 站点需要对 Kettu 暴露 `/v0/management/auth-files`（CPAMP 面板默认会代理这个接口），并使用 **CPAMP 管理员密钥** 鉴权。

> 这里需要的是 **CPA Manager Plus 的管理员密钥**（`cpamp_admin_key`），不是模型 API Key，也通常不是 CPA Management Key。
> 在常见的 Docker Compose 部署里，它位于服务器的 `secrets/cpamp-admin-key`，容器内挂载为 `/run/secrets/cpamp_admin_key`。

## 安装

### 方式一：本地文件夹（推荐开发/自用）

1. 克隆仓库：

   ```bash
   git clone https://github.com/DeH40/kettu-cpa-quota.git
   ```

2. 打开 Kettu → **市场** → **已安装** → **＋ 添加** → **文件夹或文件**。
3. 选择 `kettu-cpa-quota` 文件夹（或 Release 里的 zip）。
4. 在安装确认页勾选 **CPA Quota** 并安装。

> 某些 Kettu 版本对 `.zip` 本地导入支持不完整；如果提示“不是文件夹”，请改选解压后的文件夹。

### 方式二：Release 包

从 [Releases](https://github.com/DeH40/kettu-cpa-quota/releases) 下载 `kettu-cpa-quota.zip`，在「市场 → 已安装 → 添加 → 文件夹或文件」里选择该 zip。

## 配置

安装后在插件设置页填写：

| 设置项 | 必填 | 说明 |
| --- | --- | --- |
| CPA 地址 | 是 | 你的 CPA / CPA Manager Plus 站点根地址，例如 `https://cpa.example.com`，不要带结尾斜杠。 |
| CPAMP 管理员密钥 | 是 | CPA Manager Plus 管理员密钥，只保存在本机 Kettu 密钥串中。 |
| 显示已停用的账号 | 否 | 默认关闭；打开后已停用的 Codex 账号也会显示。 |

保存后打开 **用量 → 套餐额度**，等待读取完成，CPA 分组会出现在订阅账号下方。

## 工作方式

插件声明了一个 Kettu `quotaSource`（id: `cpa`），监听 `quota.read`：

```http
GET <CPA 地址>/v0/management/auth-files
Authorization: Bearer <CPAMP 管理员密钥>
Accept: application/json
```

对每个 `provider == "codex"` 且 `quota.signals` 非空的账号生成一张卡片：

| 窗口 | CPA 信号 | 说明 |
| --- | --- | --- |
| 5 小时 | `X-Codex-Primary-Used-Percent`、`X-Codex-Primary-Reset-At`、`X-Codex-Primary-Window-Minutes` | `window: primary` |
| 每周 | `X-Codex-Secondary-Used-Percent`、`X-Codex-Secondary-Reset-At`、`X-Codex-Secondary-Window-Minutes` | `window: secondary` |

- `X-Codex-Plan-Type` 作为卡片上的套餐标签（`team` / `plus` 等）。
- `quota.observed_at` 作为读数时间；重置时间早于当前时间时，该窗口 `usedPercent` 置空并让卡片进入 `stale` 状态。
- 输出遵循 Kettu 外部额度 v1 结构：`{ version: 1, nextRefreshSeconds: 60, cards: [...] }`。

## 安全与隐私

- 插件只申请 `network.custom` 权限，只能连接你在 URL 设置项中填写的 CPA 地址。
- 管理员密钥只存在 Kettu 本机密钥串；不会写入仓库、日志或遥测。
- 读取到的账号邮箱、套餐和额度只在本机 Kettu 中展示。

## 已知限制

- 目前只解析 Codex 账号的额度窗口；其他供应商（Antigravity 等）没有统一的额度信号，会被跳过。
- 额度来自 CPA 最近一次观察到的响应头；如果账号很久没有被请求，读数可能过期，卡片会显示读数时间。
- Kettu 0.2.1 中外部额度源主要在打开页面或手动刷新时读取，`minRefreshSeconds` 是刷新提示而非严格定时器。
- 若 CPA 管理接口返回 403 并提示 IP 被封禁，等待封禁时间结束后在 Kettu 里点“重试”即可。

## 开发与测试

```bash
npm test
```

测试使用 Node 内置 test runner 和合成数据，不依赖网络。插件源码在 `sh.kettu/main.js`；从本地文件夹安装后，在插件页「更多操作 → 重新载入」即可应用修改（新增权限时需要重新确认）。

## 许可证

[MIT](LICENSE)
