# Supabase 免费项目保活

## 为什么需要这个

Supabase 免费版项目**连续 7 天没有 API 请求就会被自动暂停**。本项目用的是
`uscbzksprwxsgosyhmwc`，前端（GitHub Pages 静态站）只把 `reviews` 表当匿名
读写后端用，站点没人访问的日子就会攒够 7 天空窗。

暂停后并没有数据危险：

- 数据保留，**暂停后一年内**都能在 Dashboard 里 `Restore project` 唤醒（约几分钟）
- 但期间 `https://uscbzksprwxsgosyhmwc.supabase.co` 返回 540，前端会 fallback 到
  `assets/js/data.js` 里的静态快照：老评价还在，新评价读不到、也提交不了

保活成本：**0 元**。一次最小查询就足以重置计时器，每天一次绰绰有余。

## 探针在做什么

```
GET https://uscbzksprwxsgosyhmwc.supabase.co/rest/v1/reviews?select=id&limit=1
apikey: sb_publishable_Y2lLcvvRKJodYuCS54I9tA_Yro_dLLk
```

- 走 PostgREST，会在 API 日志里算一次真实请求（只打落地页 / 根路径不一定算）
- `select=id&limit=1`：几乎不产生计算量与出网流量
- 用的是和浏览器一样的 publishable key，受 RLS 约束，只能读 `published = true` 的行
- **不要**换成 `service_role`：没必要，且泄露风险大得多

手动验证：

```powershell
node ops/keepalive/ping.mjs            # 退出码 0 = 活着，2 = 已暂停，1 = 网络问题
node ops/keepalive/ping.mjs --quiet    # 只在失败时输出，适合塞进计划任务
```

### 本机挂着代理时（这台机器就是）

`curl` / `git` / Node 默认**都不读 Windows 系统代理**，而 sing-box 这类 TUN 客户端会把域名
解析成 `198.18.x.x` 的 fake-ip，直连就是 `ECONNRESET`。`ping.mjs` 已经自动处理：依次尝试
`HTTPS_PROXY` / `ALL_PROXY` 环境变量 → 注册表里的系统代理，走代理时改用 `curl` 发请求。

```powershell
node ops/keepalive/ping.mjs --proxy http://127.0.0.1:12450   # 手动指定
node ops/keepalive/ping.mjs --no-proxy                       # 强制直连
```

## 方案 A：cron-job.org（5 分钟，不用写代码）

1. 打开 <https://cron-job.org> 注册（免费，邮箱验证一下）
2. **Create cronjob**
   - Title：`redblack-supabase-keepalive`
   - URL：`https://uscbzksprwxsgosyhmwc.supabase.co/rest/v1/reviews?select=id&limit=1`
   - Schedule：`Every 12 hours`（或 `Every 1 day`，都够）
3. 展开 **Advanced**，加一个请求头：

   | Header | Value |
   | --- | --- |
   | `apikey` | `sb_publishable_Y2lLcvvRKJodYuCS54I9tA_Yro_dLLk` |

4. 保存后点 **TEST RUN**，期望 `HTTP 200`、响应体是 `[]` 或 `[{"id":"…"}]`
5. 建议打开 **Failure notification**（默认会发邮件）——顺带当监控用

> 注意：cron-job.org 会定期发邮件要求确认 job 仍然有效，看到点一下确认即可，
> 否则 job 可能被停用。

## 方案 B：Cloudflare Worker Cron Trigger（更稳，推荐长期用）

不依赖第三方定时服务的免费额度政策，跑在 Cloudflare 免费计划的 cron trigger 上
（每天一次，远低于免费额度）。

```powershell
cd ops/keepalive/cloudflare-worker
npx wrangler login
npx wrangler secret put SUPABASE_KEY     # 粘贴 config.js 里的 anonKey
npx wrangler deploy
```

部署完会给出 `https://redblack-supabase-keepalive.<你的子域>.workers.dev`：

- 浏览器直接打开 = 立刻探一次，返回 `{"ok":true,"status":200,...}`
- 定时任务：`crons = ["0 19 * * *"]`（UTC 19:00 = 北京 03:00），改时间就改
  `wrangler.toml` 里的 cron 再 `npx wrangler deploy`
- 查日志：`npx wrangler tail`

## 方案 C：本机 Windows 计划任务（仅作兜底）

电脑开机才有用，笔记本合盖 / 关机就断，不能当唯一方案。**本机已经注册好了**：

| 项 | 值 |
| --- | --- |
| 任务名 | `supabase-keepalive-redblack` |
| 触发 | 每天 03:00 + 每次登录后 2 分钟（两个触发器互补） |
| 执行 | `C:\Program Files\nodejs\node.exe "<repo>\ops\keepalive\ping.mjs" --quiet` |
| 设置 | 错过就补跑、电池上照样跑、隐藏窗口、不并发、超时 10 分钟 |

电脑一旦开机（或当天醒着），最迟几分钟内就会重置一次计时器。验证 / 卸载：

```powershell
Get-ScheduledTaskInfo -TaskName supabase-keepalive-redblack   # LastTaskResult = 0 即成功
Start-ScheduledTask -TaskName supabase-keepalive-redblack     # 立刻手动跑一次
Unregister-ScheduledTask -TaskName supabase-keepalive-redblack  # 不想要了就删掉
```

换机器 / 重装后的注册命令：

```powershell
$action  = New-ScheduledTaskAction -Execute "C:\Program Files\nodejs\node.exe" `
  -Argument '"C:\Users\镜花水月\Documents\deepseek-harness\default-workspace\embodied-redblack\ops\keepalive\ping.mjs" --quiet'
$trigger = New-ScheduledTaskTrigger -Daily -At 03:00
Register-ScheduledTask -TaskName "supabase-keepalive-redblack" -Action $action -Trigger $trigger -Description "重置 Supabase 免费项目 7 天不活跃计时器"
```

## 怎么确认它真的在生效

任选其一：

- Supabase Dashboard → Project Settings → **Logs** / API 请求量，每天应该出现 1-2 条
  `GET /rest/v1/reviews`
- 定时服务那边看历史运行记录（cron-job.org 有 `History`，Worker 有 `wrangler tail`）
- 一周后跑一次 `node ops/keepalive/ping.mjs`，退出码 0 且项目没收到暂停邮件

## 已知坑

| 现象 | 原因 / 处理 |
| --- | --- |
| 只 ping 站点首页，项目还是被暂停 | 落地页是 GitHub Pages 静态文件，根本不经过 Supabase；必须打到 `*.supabase.co` |
| `HTTP 540` / `project is paused` | 已经暂停了，去 Dashboard 点 `Restore project`，恢复后再由探针接手 |
| 定时任务突然不跑了 | cron-job.org 需要定期确认 job；GitHub Actions 的 cron 在公开仓库 60 天无提交后会被禁用，所以没用它 |
| 想彻底不用保活 | 升级 Supabase Pro（$25/月）不会暂停；或者把提交入口改成 GitHub Issues（`scripts/auto-publish.mjs` 已有那条链路），代价是必须登录 GitHub，匿名提交没了 |

## 本机 git 推送的两个坑（已修好，换机器要重做）

这台机器只能经代理出网，而 git 既不读系统代理、`manager` 这个 helper 别名在 git 里又解析不出
密码，表现就是 `could not read Username for 'https://github.com'`。本仓库的本地配置已经改成：

```powershell
git config http.proxy http://127.0.0.1:12450
git config credential.helper "!'/c/Program Files/Git/mingw64/bin/git-credential-manager.exe'"
```

`http.proxy` 只在代理开着时有效，端口变了要跟着改（`git config --unset http.proxy` 可撤掉）；
`credential.helper` 用单引号包住带空格的路径，GCM 才能正常返回 token。
