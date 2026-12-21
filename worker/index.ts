// Cloudflare Worker 入口
//  - GET /config  : 前端配置（与 Node 版 server/server.js 的 /config 同构）
//  - GET /server  : WebSocket 信令升级 -> 按 邀请码哈希 转发到对应 Room DO（可选举绑定出口 IP）
//  - 其余路径由 Static Assets 直接托管（wrangler.toml 的 run_worker_first 只放行前两者）

import {Room} from "./room";
import {RateLimiter} from "./rate-limiter";
import {normalizeClientIp, sha256Hex} from "./peer";

export {Room, RateLimiter};

export interface Env {
    ROOM: DurableObjectNamespace;
    RATE_LIMITER: DurableObjectNamespace;
    ASSETS: Fetcher;
    STUN_URLS?: string;
    BIND_ROOM_TO_IP?: string;
    RATE_LIMIT_MAX?: string;
    RATE_LIMIT_WINDOW_SECONDS?: string;
}

const HOME_HASH_RE = /^[a-f0-9]{64}$/;

// 关闭所有外链按钮（捐赠 / 社交分享 / 隐私政策），全部隐藏
const BUTTONS = {
    donation_button: {active: "false", link: "", title: ""},
    twitter_button: {active: "false", link: "", title: ""},
    mastodon_button: {active: "false", link: "", title: ""},
    bluesky_button: {active: "false", link: "", title: ""},
    custom_button: {active: "false", link: "", title: ""},
    privacypolicy_button: {active: "false", link: "", title: ""}
};

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store"
        }
    });
}

function textResponse(body: string, status: number, extraHeaders: Record<string, string> = {}): Response {
    return new Response(body, {
        status,
        headers: {"content-type": "text/plain; charset=utf-8", ...extraHeaders}
    });
}

async function handleServer(request: Request, env: Env, url: URL): Promise<Response> {
    const upgrade = request.headers.get("Upgrade");
    if (!upgrade || upgrade.toLowerCase() !== "websocket") {
        return textResponse("Expected Upgrade: websocket", 426);
    }

    const homeHash = (url.searchParams.get("home_hash") || "").toLowerCase();
    if (!HOME_HASH_RE.test(homeHash)) {
        return textResponse("Missing or invalid home_hash", 400);
    }

    // 线上由 Cloudflare 边缘写入 cf-connecting-ip 且覆盖客户端自带值；本地 wrangler dev 缺失时回落 127.0.0.1
    const ip = normalizeClientIp(request.headers.get("cf-connecting-ip"));

    // 每 IP 速率限制：在房间转发之前拦下，防止刷邀请码哈希耗尽 Durable Object 免费额度
    const limiterId = env.RATE_LIMITER.idFromName("ip:" + ip);
    const limitRes = await env.RATE_LIMITER.get(limiterId).fetch("https://rate-limiter/check");
    if (!limitRes.ok) {
        let retryAfterSec = 60;
        try {
            const body = (await limitRes.json()) as {retryAfterSec?: number};
            if (typeof body.retryAfterSec === "number" && body.retryAfterSec > 0) {
                retryAfterSec = body.retryAfterSec;
            }
        } catch (e) {
            // 保留默认值
        }
        return textResponse("Too many connection attempts, retry later", 429, {
            "retry-after": String(retryAfterSec)
        });
    }

    // 默认房间键只依赖邀请码哈希：不同网络的设备凭同一邀请码即可进同一房间；
    // 服务端只见哈希，原始邀请码永不到达服务器。BIND_ROOM_TO_IP=true 时才叠加归一化出口 IP。
    const bindIp = (env.BIND_ROOM_TO_IP || "false").trim().toLowerCase() === "true";
    const roomKey = await sha256Hex(
        bindIp ? `lan-share-home:${homeHash}:ip:${ip}` : `lan-share-home:${homeHash}`
    );
    const id = env.ROOM.idFromName(roomKey);
    return env.ROOM.get(id).fetch(request);
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        const url = new URL(request.url);

        if (url.pathname === "/config") {
            return jsonResponse({
                signalingServer: false,
                buttons: BUTTONS
            });
        }

        if (url.pathname === "/server") {
            return handleServer(request, env, url);
        }

        // run_worker_first 未覆盖的路径通常不会到这里，作为兜底仍返回静态资源
        return env.ASSETS.fetch(request);
    }
} satisfies ExportedHandler<Env>;