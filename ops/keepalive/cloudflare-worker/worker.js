/**
 * Supabase 免费项目保活 · Cloudflare Worker
 * ---------------------------------------------------------------
 * 每天由 Cron Trigger 触发一次，对 reviews 表发一条最小 REST 查询。
 * 免费项目 7 天没有 API 请求会被暂停，每天打一次就永远不会触发。
 *
 * 部署见 ../README.md「方案 B」。手动访问 Worker 地址也能立刻探一次，
 * 返回 JSON 方便在浏览器里确认状态。
 */

async function ping(env) {
  const base = String(env.SUPABASE_URL).replace(/\/+$/, "");
  const table = env.SUPABASE_TABLE || "reviews";
  const key = env.SUPABASE_KEY;
  const target = `${base}/rest/v1/${table}?select=id&limit=1`;

  const startedAt = Date.now();
  try {
    const response = await fetch(target, {
      method: "GET",
      headers: { apikey: key, Accept: "application/json" }
    });
    const body = await response.text();
    const elapsed = Date.now() - startedAt;

    if (response.ok) {
      console.log(`[keepalive] ok ${response.status} ${elapsed}ms`);
      return { ok: true, status: response.status, elapsed_ms: elapsed };
    }

    const paused = [540, 502, 503].includes(response.status);
    console.error(`[keepalive] ${paused ? "paused" : "fail"} ${response.status} ${elapsed}ms ${body.slice(0, 200)}`);
    return { ok: false, paused, status: response.status, elapsed_ms: elapsed, body: body.slice(0, 200) };
  } catch (error) {
    console.error(`[keepalive] error ${error.message}`);
    return { ok: false, status: 0, error: error.message };
  }
}

export default {
  /** Cron Trigger 入口 */
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(ping(env));
  },

  /** 手动探测入口：浏览器打开 Worker 地址即可 */
  async fetch(_request, env) {
    const result = await ping(env);
    return new Response(JSON.stringify(result, null, 2), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }
};
