// RateLimiter Durable Object：按客户端出口 IP 计数的固定窗口限流器
// - 每个 IP 一个 DO 实例（idFromName("ip:" + ip)），彼此独立，避免单点热点
// - SQLite 存储（免费套餐要求），表里只保留当前与上一个窗口桶，无需 alarm 清理
// - 只在 /server 的 WebSocket 升级入口调用：超限返回 {allowed:false, retryAfterSec}

export interface RateLimiterEnv {
    RATE_LIMIT_MAX?: string;
    RATE_LIMIT_WINDOW_SECONDS?: string;
}

function positiveInt(raw: string | undefined, fallback: number): number {
    const n = parseInt(raw || "", 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

export class RateLimiter {
    private ctx: DurableObjectState;
    private env: RateLimiterEnv;

    constructor(ctx: DurableObjectState, env: RateLimiterEnv) {
        this.ctx = ctx;
        this.env = env;
    }

    async fetch(_request: Request): Promise<Response> {
        const nowSec = Math.floor(Date.now() / 1000);
        const windowSec = positiveInt(this.env.RATE_LIMIT_WINDOW_SECONDS, 60);
        const limit = positiveInt(this.env.RATE_LIMIT_MAX, 30);
        const bucket = Math.floor(nowSec / windowSec);

        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS hits (bucket INTEGER PRIMARY KEY, count INTEGER NOT NULL)");
        sql.exec("DELETE FROM hits WHERE bucket < ?", bucket - 1);
        sql.exec(
            "INSERT INTO hits (bucket, count) VALUES (?, 1) ON CONFLICT(bucket) DO UPDATE SET count = count + 1",
            bucket
        );
        const rows = sql.exec<{count: number}>("SELECT count FROM hits WHERE bucket = ?", bucket).toArray();
        const count = rows[0] ? rows[0].count : 0;
        const allowed = count <= limit;
        const retryAfterSec = allowed ? 0 : Math.max(1, (bucket + 1) * windowSec - nowSec);

        return new Response(
            JSON.stringify({allowed, count, limit, windowSec, retryAfterSec}),
            {
                status: allowed ? 200 : 429,
                headers: {
                    "content-type": "application/json; charset=utf-8",
                    "cache-control": "no-store"
                }
            }
        );
    }
}