// Vercel Function：代理 DeepSeek API，隐藏 API key
// 部署后在 Vercel 后台 Settings → Environment Variables 设置：
//   DEEPSEEK_API_KEY    必填，DeepSeek 的 sk-xxx key
//   ALLOWED_ORIGIN      允许的前端域名，多个用英文逗号分隔；默认 *（生产务必改成 https://1rc2.github.io）
//   RATE_LIMIT_PER_MIN  单 IP 每分钟最多请求数，默认 10
//
// 说明：内存限流只在单个函数实例内生效，用来挡住最基本的高频刷接口；
// 如需全局限流，建议接入 Upstash Redis / Vercel KV。

export const runtime = "nodejs";

const DEEPSEEK_URL = "https://api.deepseek.com/v1/chat/completions";
const MAX_MESSAGES = 20;
const MAX_TOTAL_CHARS = 8000;
const RATE_WINDOW_MS = 60 * 1000;

const allowedOrigins = (process.env.ALLOWED_ORIGIN || "*")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);
const allowAll = allowedOrigins.includes("*");
const rateMax = Math.max(1, parseInt(process.env.RATE_LIMIT_PER_MIN, 10) || 10);

const hits = new Map();

function resolveOrigin(req) {
  if (allowAll) return "*";
  const origin = req.headers.get("origin");
  return origin && allowedOrigins.includes(origin) ? origin : null;
}

function jsonResponse(body, status, cors) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  };
  if (cors) {
    headers["Access-Control-Allow-Origin"] = cors;
    headers["Vary"] = "Origin";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function preflight(cors) {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": cors,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    }
  });
}

function clientIp(req) {
  const forwarded = req.headers.get("x-forwarded-for");
  return (forwarded && forwarded.split(",")[0].trim())
    || req.headers.get("x-real-ip")
    || "unknown";
}

function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
  if (recent.length >= rateMax) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [key, list] of hits) {
      if (!list.length || now - list[list.length - 1] > RATE_WINDOW_MS) hits.delete(key);
    }
  }
  return false;
}

function sanitizeMessages(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGES) return null;
  const out = [];
  let total = 0;
  for (const m of raw) {
    if (!m || typeof m !== "object") return null;
    if (!["system", "user", "assistant"].includes(m.role) || typeof m.content !== "string") return null;
    total += m.content.length;
    if (total > MAX_TOTAL_CHARS) return null;
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

export default async function handler(req) {
  const cors = resolveOrigin(req);
  if (!cors) return jsonResponse({ error: "来源不被允许" }, 403, null);

  if (req.method === "OPTIONS") return preflight(cors);
  if (req.method !== "POST") return jsonResponse({ error: "仅支持 POST" }, 405, cors);

  if (rateLimited(clientIp(req))) {
    return jsonResponse({ error: "请求过于频繁，请稍后再试" }, 429, cors);
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) return jsonResponse({ error: "服务器未配置 DEEPSEEK_API_KEY 环境变量" }, 500, cors);

  let body;
  try { body = await req.json(); }
  catch (e) { return jsonResponse({ error: "请求体不是合法 JSON" }, 400, cors); }

  // 仅透传校验过的 messages，model / max_tokens 由服务端固定，前端无法越权
  const messages = sanitizeMessages(body && body.messages);
  if (!messages) {
    return jsonResponse({ error: "messages 格式不合法（最多 " + MAX_MESSAGES + " 条、总计 " + MAX_TOTAL_CHARS + " 字符）" }, 400, cors);
  }

  try {
    const upstream = await fetch(DEEPSEEK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + apiKey
      },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages,
        max_tokens: 800,
        stream: false
      })
    });

    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": cors,
        "Vary": "Origin"
      }
    });
  } catch (e) {
    return jsonResponse({ error: "上游请求失败: " + (e.message || String(e)) }, 502, cors);
  }
}
