// Vercel Function：管理后台密码验证
// 部署后在 Vercel 后台 Settings → Environment Variables 设置：
//   ADMIN_PASSWORD      必填，管理后台登录密码
//   ALLOWED_ORIGIN      允许的前端域名，多个用英文逗号分隔；默认 *（生产务必改成 https://1rc2.github.io）
//   ADMIN_SESSION_TTL   会话有效期（秒），默认 86400（1天）
//
// 说明：登录失败限流保存在函数实例内存中，可挡住最基本的撞库；
// 如需跨实例强限制，建议接 Upstash Redis / Vercel KV。

const crypto = require("crypto");

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 5;
const failLog = new Map(); // ip -> { count, resetAt }

function resolveOrigin(req) {
  const raw = (process.env.ALLOWED_ORIGIN || "*").trim();
  if (raw === "*") return "*";
  const list = raw.split(",").map(s => s.trim()).filter(Boolean);
  const origin = req.headers.origin;
  return origin && list.includes(origin) ? origin : null;
}

function setCors(res, cors) {
  if (!cors) return;
  res.setHeader("Access-Control-Allow-Origin", cors);
  res.setHeader("Vary", "Origin");
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return (raw && String(raw).split(",")[0].trim()) || req.headers["x-real-ip"] || "unknown";
}

function isLocked(ip) {
  const rec = failLog.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) {
    failLog.delete(ip);
    return false;
  }
  return rec.count >= LOGIN_MAX_FAILS;
}

function recordFail(ip) {
  const now = Date.now();
  const rec = failLog.get(ip);
  if (!rec || now > rec.resetAt) {
    failLog.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    rec.count++;
  }
  if (failLog.size > 5000) {
    for (const [key, val] of failLog) {
      if (now > val.resetAt) failLog.delete(key);
    }
  }
}

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// 会话 token：base64url(过期时间戳) + "." + base64url(HMAC-SHA256(时间戳, 密码))
function makeToken(password, ttl) {
  const expireAt = Date.now() + ttl * 1000;
  const payload = String(expireAt);
  const sig = crypto.createHmac("sha256", password).update(payload).digest("base64url");
  return Buffer.from(payload).toString("base64url") + "." + sig;
}

function verifyToken(token, password) {
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return false;
    const expireAt = parseInt(Buffer.from(parts[0], "base64url").toString(), 10);
    if (!expireAt || expireAt < Date.now()) return false;
    const expected = crypto
      .createHmac("sha256", password)
      .update(String(expireAt))
      .digest("base64url");
    const a = Buffer.from(parts[1]);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

module.exports = async (req, res) => {
  const cors = resolveOrigin(req);

  if (req.method === "OPTIONS") {
    if (!cors) return res.status(403).json({ error: "来源不被允许" });
    res.setHeader("Access-Control-Allow-Origin", cors);
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
    res.setHeader("Vary", "Origin");
    return res.status(204).end();
  }

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  setCors(res, cors);

  if (!cors) return res.status(403).json({ error: "来源不被允许" });
  if (req.method !== "POST") return res.status(405).json({ error: "仅支持 POST" });

  const password = process.env.ADMIN_PASSWORD;
  if (!password) return res.status(500).json({ error: "服务器未配置 ADMIN_PASSWORD 环境变量" });

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) body = {};

  const action = typeof body.action === "string" && body.action ? body.action : "login";
  const ip = clientIp(req);

  // 登录：验证密码，返回会话 token
  if (action === "login") {
    if (isLocked(ip)) {
      return res.status(429).json({ error: "失败次数过多，请稍后再试" });
    }
    if (typeof body.password !== "string" || !safeEqual(body.password, password)) {
      recordFail(ip);
      return res.status(401).json({ error: "密码错误" });
    }
    failLog.delete(ip);
    const ttl = parseInt(process.env.ADMIN_SESSION_TTL, 10) || 86400;
    const token = makeToken(password, ttl);
    return res.status(200).json({ ok: true, token, expireIn: ttl });
  }

  // 其他操作需要携带有效 token
  const token = body.token;
  if (typeof token !== "string" || !verifyToken(token, password)) {
    return res.status(401).json({ error: "未登录或会话已过期" });
  }

  if (action === "verify") return res.status(200).json({ ok: true });

  return res.status(400).json({ error: "未知操作" });
};
