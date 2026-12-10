#!/usr/bin/env node
/**
 * Supabase 免费项目保活探针
 * ---------------------------------------------------------------
 * 免费版项目连续 7 天没有任何 API 请求就会被自动暂停。
 * 这个脚本对 reviews 表发一次真实的最小查询，足以重置计时器：
 *   - 走 PostgREST -> 会在 API 日志里留下一条 REST 请求
 *   - 只 select 一列、limit 1，几乎不产生计算量
 *   - 用的是公开的 publishable key，权限等同于匿名访客，只能读已发布内容
 *
 * 用法：
 *   node ops/keepalive/ping.mjs
 *   node ops/keepalive/ping.mjs --quiet          # 只在失败时输出
 *   node ops/keepalive/ping.mjs --proxy http://127.0.0.1:12450
 *   node ops/keepalive/ping.mjs --no-proxy       # 强制直连
 *
 * 代理：不指定时会依次尝试 环境变量 HTTPS_PROXY/ALL_PROXY -> Windows 系统代理。
 * 走代理时改用 curl 发请求（Node 的 fetch 不认系统代理，这台机器必须走代理）。
 *
 * 可用环境变量覆盖：
 *   SUPABASE_URL / SUPABASE_KEY / SUPABASE_TABLE / TIMEOUT_MS
 *
 * 退出码：
 *   0 = 项目活着（HTTP 200）
 *   2 = 项目已被暂停（HTTP 540 / 502 / 503，需要去面板 Restore）
 *   1 = 其它网络或鉴权错误（值得看一眼）
 */

import { execFileSync, spawnSync } from "node:child_process";

const URL_BASE = (process.env.SUPABASE_URL || "https://uscbzksprwxsgosyhmwc.supabase.co").replace(/\/+$/, "");
const KEY = process.env.SUPABASE_KEY || "sb_publishable_Y2lLcvvRKJodYuCS54I9tA_Yro_dLLk";
const TABLE = process.env.SUPABASE_TABLE || "reviews";
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 15000);
const QUIET = process.argv.includes("--quiet");
const NO_PROXY = process.argv.includes("--no-proxy");

const target = `${URL_BASE}/rest/v1/${TABLE}?select=id&limit=1`;

function log(...args) {
  if (!QUIET) console.log(...args);
}

/** 从命令行 / 环境变量 / Windows 系统代理里找代理 */
function resolveProxy() {
  if (NO_PROXY) return null;

  const idx = process.argv.indexOf("--proxy");
  if (idx !== -1 && process.argv[idx + 1]) return normalizeProxy(process.argv[idx + 1]);

  for (const name of ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]) {
    if (process.env[name]) return normalizeProxy(process.env[name]);
  }

  if (process.platform !== "win32") return null;

  try {
    const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
    const dump = execFileSync("reg", ["query", key], { encoding: "utf8", timeout: 5000 });
    if (!/ProxyEnable\s+REG_DWORD\s+0x1/i.test(dump)) return null;
    const line = dump.split(/\r?\n/).find(item => /ProxyServer\s+REG_SZ/i.test(item));
    if (!line) return null;
    const raw = line.split(/REG_SZ\s+/i)[1].trim();
    // 形如 "http=127.0.0.1:7890;https=127.0.0.1:7890" 时取 https 那项
    const httpsMatch = raw.match(/https=([^;]+)/i);
    return normalizeProxy(httpsMatch ? httpsMatch[1] : raw);
  } catch {
    return null;
  }
}

function normalizeProxy(value) {
  const trimmed = String(value).trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  return /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/** 走代理：交给 curl，免去手写 CONNECT 隧道 */
function probeViaCurl(proxy, attempt) {
  const startedAt = Date.now();
  const result = spawnSync(
    "curl",
    [
      "-sS", "-m", String(Math.ceil(TIMEOUT_MS / 1000)), "--proxy", proxy,
      "-H", `apikey: ${KEY}`, "-H", "Accept: application/json",
      "-w", "\n__STATUS__%{http_code}", "--url", target
    ],
    { encoding: "utf8", windowsHide: true }
  );

  if (result.error) {
    console.error(`[fail] 第 ${attempt} 次请求失败：调用 curl 出错 ${result.error.message}`);
    return -1;
  }
  if (result.status !== 0) {
    console.error(`[fail] 第 ${attempt} 次请求失败：curl 退出码 ${result.status} · ${(result.stderr || "").trim()}`);
    return -1;
  }

  const out = result.stdout || "";
  const marker = out.lastIndexOf("__STATUS__");
  const status = Number(out.slice(marker + "__STATUS__".length).trim());
  const body = out.slice(0, marker).trim();
  const elapsed = Date.now() - startedAt;

  if (status === 200) {
    log(`[ok] HTTP 200 · ${elapsed}ms · ${body ? "有数据" : "空表"} · ${TABLE} · via ${proxy}`);
    return 0;
  }
  if ([540, 502, 503].includes(status)) {
    console.error(`[paused] HTTP ${status} · ${elapsed}ms · ${body.slice(0, 200)}`);
    console.error("         项目很可能已被暂停，去 Dashboard → 项目 → Restore project 恢复。");
    return 2;
  }
  console.error(`[fail] HTTP ${status} · ${elapsed}ms · ${body.slice(0, 200)}`);
  return 1;
}

/** 直连：用内置 fetch */
async function probeDirect(attempt) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const response = await fetch(target, {
      method: "GET",
      headers: { apikey: KEY, Accept: "application/json" },
      signal: controller.signal
    });
    const body = await response.text();
    const elapsed = Date.now() - startedAt;

    if (response.ok) {
      const rows = (() => {
        try {
          return JSON.parse(body);
        } catch {
          return null;
        }
      })();
      log(`[ok] HTTP ${response.status} · ${elapsed}ms · ${Array.isArray(rows) ? `${rows.length} 行` : "?"} · ${TABLE}`);
      return 0;
    }
    if ([540, 502, 503].includes(response.status)) {
      console.error(`[paused] HTTP ${response.status} · ${elapsed}ms · ${body.slice(0, 200)}`);
      console.error("         项目很可能已被暂停，去 Dashboard → 项目 → Restore project 恢复。");
      return 2;
    }
    console.error(`[fail] HTTP ${response.status} · ${elapsed}ms · ${body.slice(0, 200)}`);
    return 1;
  } catch (error) {
    const reason = error.name === "AbortError" ? `超时 >${TIMEOUT_MS}ms` : error.message;
    console.error(`[fail] 第 ${attempt} 次请求失败：${reason}${error.cause?.code ? ` (${error.cause.code})` : ""}`);
    return -1;
  } finally {
    clearTimeout(timer);
  }
}

const proxy = resolveProxy();
log(`探活 ${target}${proxy ? `  (via ${proxy})` : "  (直连)"}`);

let code = proxy ? probeViaCurl(proxy, 1) : await probeDirect(1);
if (code === -1) {
  log("重试一次…");
  await new Promise(resolve => setTimeout(resolve, 3000));
  code = proxy ? probeViaCurl(proxy, 2) : await probeDirect(2);
}

process.exit(code === -1 ? 1 : code);
