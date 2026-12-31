# AI 代理服务

Vercel Function，代理 DeepSeek API，让前端调用时不暴露 API key。

## 部署步骤

### 1. 把这个仓库推到 GitHub
```bash
cd ai-proxy
git init && git add . && git commit -m "AI proxy"
git branch -M main
git remote add origin https://github.com/你的用户名/ai-proxy.git
git push -u origin main
```

或者直接在 GitHub 网页新建仓库 `ai-proxy`，把 `api/chat.js` 和 `vercel.json` 上传过去。

### 2. 在 Vercel 导入
- 打开 https://vercel.com → 用 GitHub 账号登录
- 点 `Add New` → `Project` → 选刚才的 `ai-proxy` 仓库
- 一路 `Continue`，点 `Deploy`（不需要改任何配置）

### 3. 设置环境变量
- 部署完成后进入项目 → `Settings` → `Environment Variables`
- 新增以下环境变量：
  - Key: `DEEPSEEK_API_KEY`，Value: 你的 DeepSeek key（`sk-xxx`，从 https://platform.deepseek.com 获取）
  - Key: `ALLOWED_ORIGIN`，Value: `https://1rc2.github.io`（生产务必配置，多个域名用英文逗号分隔；默认 `*` 允许任何来源）
  - Key: `RATE_LIMIT_PER_MIN`（可选，默认 `10`）：单 IP 每分钟最多请求数
- 保存后点 `Redeploy` 让变量生效

### 4. 拿到代理 URL
- 项目首页顶部能看到部署域名，形如 `https://ai-proxy-xxx.vercel.app`
- 完整接口地址：`https://ai-proxy-xxx.vercel.app/api/chat`

### 5. 回填到 index.html
在主页仓库的 `CONFIG.ai` 中填入 `proxyUrl`：
```js
ai: {
  proxyUrl: "https://ai-proxy-xxx.vercel.app/api/chat",  // ← 填这里
  apiKey: "",   // 留空，前端不再需要 key
  ...
}
```
提交推送，1rc2.github.io 上即可使用，key 不再暴露。

## 限制来源域名（生产必配）
在 Vercel 环境变量加 `ALLOWED_ORIGIN = https://1rc2.github.io`，只允许你的站点调用。
未配置时默认 `*`，任何人都能调这个代理消耗你的 DeepSeek 余额。

## 说明

- 接口已做 来源校验、单 IP 限流、messages 数量与总长度校验，`model` / `max_tokens` 由服务端固定。
- 限流保存在函数实例内存中，只挡基本刷量；如需跨实例严格限制，可接入 Upstash Redis / Vercel KV。

---

# 管理后台密码验证

`api/admin.js` 提供管理后台登录验证，密码保存在 Vercel 环境变量中，前端不暴露。

## 部署

与 `api/chat.js` 同一个 Vercel 项目，无需额外部署。

## 环境变量

在 Vercel 项目 → Settings → Environment Variables 中添加：

| Key | 必填 | 说明 |
|-----|------|------|
| `ADMIN_PASSWORD` | 是 | 管理后台登录密码 |
| `ALLOWED_ORIGIN` | 否 | 允许的前端域名，多个用英文逗号分隔；默认 `*`（生产务必配置） |
| `ADMIN_SESSION_TTL` | 否 | 会话有效期（秒），默认 86400（1天） |

登录接口已做单 IP 限流：15 分钟内失败 5 次将暂时锁定，返回 429。

保存后点 `Redeploy` 生效。

## 接口

- `POST /api/admin`，body: `{ "action": "login", "password": "xxx" }`
  - 成功：`{ "ok": true, "token": "...", "expireIn": 86400 }`
  - 失败：`{ "error": "密码错误" }`（401）
- `POST /api/admin`，body: `{ "action": "verify", "token": "..." }`
  - 有效：`{ "ok": true }`
  - 无效：`{ "error": "未登录或会话已过期" }`（401）

会话 token 用 `ADMIN_PASSWORD` 做 HMAC-SHA256 签名，含过期时间，服务端无状态。
