// Room Durable Object：一个 DO 实例 = 一个房间 = hash("lan-share-home:" + home_hash)
// （BIND_ROOM_TO_IP=true 时额外叠加归一化出口 IP，默认关闭）
// 移植自 server/ws-server.js 的核心（IP 房间部分），使用 WebSocket Hibernation API。
//
// 与 Node 版的差异：
//  - 无任何定时器/心跳：连接存活由 Cloudflare 边缘原生 WebSocket ping/pong 维持，
//    原 1 秒 JSON ping 会持续唤醒 DO 烧免费额度，已废弃；客户端仍可能发 {'type':'pong'}，收到后忽略。
//  - iceServers 只含 STUN（用于发现公网候选），绝不含 TURN；wsFallback=false：文件字节永不经过 Worker/DO。
//  - peer 表不保存在裸内存：每次事件从 ctx.getWebSockets() + attachment 重建，DO 休眠唤醒不丢状态。
//  - 配对码 / 公共房间 / roomSecrets / WS 文件中转一律不实现（v1 裁剪）。
//  - 转发给客户端的 roomId 为 DO 实例 ID（不透明），不泄露 home_hash 与邀请码。

import {hashCodeSalted, isValidUuid, parseName, randomString} from "./peer";
import type {PeerInfo, PeerName} from "./peer";

export interface Env {
    ROOM: DurableObjectNamespace;
    ASSETS: Fetcher;
    STUN_URLS?: string;
}

interface Attachment {
    peerId: string;
    name: PeerName;
    rtcSupported: boolean;
    joined: boolean;
}

interface JoinedSocket {
    ws: WebSocket;
    att: Attachment;
}

const ROOM_TYPE = "ip";

/**
 * 解析 STUN_URLS（逗号分隔，可写 host:port 或 stun:host:port）为 WebRTC iceServers。
 * 只下发 stun: / stuns: 条目，显式拒绝 turn:/turns:（文件字节永远不走中转服务器）。
 */
function buildIceServers(raw: string | undefined): Array<{urls: string}> {
    const servers: Array<{urls: string}> = [];
    for (const part of (raw || "").split(",")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const url = trimmed.startsWith("stun:") || trimmed.startsWith("stuns:")
            ? trimmed
            : "stun:" + trimmed;
        if (url.startsWith("turn:") || url.startsWith("turns:")) {
            console.warn("STUN_URLS contains TURN entry, ignored:", trimmed);
            continue;
        }
        servers.push({urls: url});
    }
    return servers;
}

// v1 已裁剪的客户端消息类型：收到只告警，不处理
const CROPPED_MESSAGE_TYPES = new Set([
    "room-secrets",
    "room-secrets-deleted",
    "regenerate-room-secret",
    "pair-device-initiate",
    "pair-device-join",
    "pair-device-cancel",
    "create-public-room",
    "join-public-room",
    "leave-public-room",
    // ws-fallback 文件中转家族
    "request",
    "header",
    "partition",
    "partition-received",
    "progress",
    "files-transfer-response",
    "file-transfer-complete",
    "message-transfer-complete",
    "text",
    "display-name-changed",
    "ws-chunk"
]);

export class Room {
    private ctx: DurableObjectState;
    private env: Env;
    private secret = "";
    // 对外的不透明房间标识（DO 实例 ID），用于消息里的 roomId 字段
    private roomId: string;

    constructor(ctx: DurableObjectState, env: Env) {
        this.ctx = ctx;
        this.env = env;
        this.roomId = ctx.id.toString();

        // peerId 加盐哈希的盐持久化：DO 重建后旧客户端 sessionStorage 里的 peer_id_hash 仍可鉴权
        ctx.blockConcurrencyWhile(async () => {
            let secret = await ctx.storage.get<string>("peerSecret");
            if (!secret) {
                secret = randomString(128);
                await ctx.storage.put("peerSecret", secret);
            }
            this.secret = secret;
        });
    }

    async fetch(request: Request): Promise<Response> {
        const upgrade = request.headers.get("Upgrade");
        if (!upgrade || upgrade.toLowerCase() !== "websocket") {
            return new Response("Expected Upgrade: websocket", {status: 426});
        }

        const url = new URL(request.url);
        const peerId = await this._resolvePeerId(url);
        const rtcSupported = url.searchParams.get("webrtc_supported") === "true";
        // 浏览器级身份（可选，同一浏览器的所有标签页共享）：只用于让该浏览器的设备显示名保持稳定
        const browserIdParam = url.searchParams.get("browser_id") || "";
        const browserId = isValidUuid(browserIdParam) ? browserIdParam : "";
        const name = parseName(request.headers.get("user-agent") || "", peerId, browserId);

        const pair = new WebSocketPair();
        const client = pair[0];
        const server = pair[1];

        this.ctx.acceptWebSocket(server);
        const attachment: Attachment = {peerId, name, rtcSupported, joined: false};
        server.serializeAttachment(attachment);

        this._send(server, {
            type: "ws-config",
            wsConfig: {
                rtcConfig: {
                    sdpSemantics: "unified-plan",
                    // STUN 仅用于发现公网候选地址；强制不含 TURN、wsFallback=false：文件字节永不经过 Worker/DO
                    iceServers: buildIceServers(this.env.STUN_URLS)
                },
                wsFallback: false
            }
        });
        this._send(server, {
            type: "display-name",
            displayName: name.displayName,
            deviceName: name.deviceName,
            peerId: peerId,
            peerIdHash: await hashCodeSalted(this.secret, peerId)
        });

        return new Response(null, {status: 101, webSocket: client});
    }

    async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
        if (typeof message !== "string") return;

        let msg: Record<string, unknown>;
        try {
            const parsed: unknown = JSON.parse(message);
            if (!parsed || typeof parsed !== "object") return;
            msg = parsed as Record<string, unknown>;
        } catch (e) {
            console.warn("WS: Received JSON is malformed");
            return;
        }

        switch (msg.type) {
            case "join-ip-room":
                this._joinRoom(ws);
                break;
            case "signal":
                this._signalAndRelay(ws, msg);
                break;
            case "disconnect":
                this._leaveRoom(ws, true);
                try {
                    ws.close(1000, "bye");
                } catch (e) {
                    // already closed
                }
                break;
            case "pong":
                // 无应用层心跳，收到即忽略
                break;
            default:
                if (typeof msg.type === "string" && CROPPED_MESSAGE_TYPES.has(msg.type)) {
                    console.warn("WS: message type is not supported in DO v1 (cropped):", msg.type);
                } else {
                    console.warn("WS: unknown message type", msg.type);
                }
        }
    }

    async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean): Promise<void> {
        this._leaveRoom(ws, true);
        try {
            ws.close(code === 1005 || code === 1006 ? 1000 : code, "closed");
        } catch (e) {
            // already closed
        }
    }

    async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
        console.warn("WS: socket error", error);
        this._leaveRoom(ws, true);
    }

    // ------------------------------------------------------------------
    // 内部工具
    // ------------------------------------------------------------------

    private async _resolvePeerId(url: URL): Promise<string> {
        const peerId = url.searchParams.get("peer_id");
        const peerIdHash = url.searchParams.get("peer_id_hash");
        if (peerId && peerIdHash && isValidUuid(peerId)) {
            const expected = await hashCodeSalted(this.secret, peerId);
            if (peerIdHash === expected) {
                return peerId;
            }
        }
        return crypto.randomUUID();
    }

    private _send(ws: WebSocket, message: unknown): void {
        try {
            ws.send(JSON.stringify(message));
        } catch (e) {
            console.warn("WS: send failed", e);
        }
    }

    private _attachment(ws: WebSocket): Attachment | null {
        try {
            return (ws.deserializeAttachment() as Attachment | null) || null;
        } catch (e) {
            return null;
        }
    }

    private _setAttachment(ws: WebSocket, att: Attachment): void {
        try {
            ws.serializeAttachment(att);
        } catch (e) {
            console.warn("WS: serializeAttachment failed", e);
        }
    }

    private _joinedSockets(): JoinedSocket[] {
        const out: JoinedSocket[] = [];
        for (const ws of this.ctx.getWebSockets()) {
            const att = this._attachment(ws);
            if (att && att.joined) {
                out.push({ws, att});
            }
        }
        return out;
    }

    private _info(att: Attachment): PeerInfo {
        return {
            id: att.peerId,
            name: att.name,
            rtcSupported: att.rtcSupported
        };
    }

    /**
     * 对应 ws-server.js 的 _joinRoom('ip')：
     * 同 peerId 重连（或多标签页共享 peerId）时旧连接让位：先通知其他人 peer-left，再通知 peer-joined。
     */
    private _joinRoom(ws: WebSocket): void {
        const att = this._attachment(ws);
        if (!att) return;

        const others = this._joinedSockets().filter(p => p.ws !== ws);

        // 同一 peerId 的旧连接移出房间（不关闭，只是不再收消息，与 Node 版行为一致）
        const replaced = others.filter(p => p.att.peerId === att.peerId);
        let remaining = others;
        if (replaced.length > 0) {
            for (const p of replaced) {
                p.att.joined = false;
                this._setAttachment(p.ws, p.att);
            }
            remaining = others.filter(p => p.att.peerId !== att.peerId);
            // 该 peerId 换了一条新连接：旧 P2P 连接已经作废，用 disconnect=true 通知其余设备拆掉旧连接、
            // 随后再发 peer-joined 让它们基于新连接重建（对端据此重置 RTCPeer，避免复用陈旧通道）
            for (const p of remaining) {
                this._send(p.ws, {
                    type: "peer-left",
                    peerId: att.peerId,
                    roomType: ROOM_TYPE,
                    roomId: this.roomId,
                    disconnect: true,
                    reset: true
                });
            }
        }

        // 通知已在房间的其他设备有新设备加入
        for (const p of remaining) {
            this._send(p.ws, {
                type: "peer-joined",
                peer: this._info(att),
                roomType: ROOM_TYPE,
                roomId: this.roomId
            });
        }

        // 告诉加入者当前房间里的其他设备
        this._send(ws, {
            type: "peers",
            peers: remaining.map(p => this._info(p.att)),
            roomType: ROOM_TYPE,
            roomId: this.roomId
        });

        att.joined = true;
        this._setAttachment(ws, att);
    }

    /**
     * 对应 _signalAndRelay：只在本 DO（= 本房间）内按 message.to 定向转发
     * sender 身份由服务端填写，不信任客户端自报。
     */
    private _signalAndRelay(ws: WebSocket, msg: Record<string, unknown>): void {
        const att = this._attachment(ws);
        if (!att || !att.joined) return;

        if (msg.roomType !== ROOM_TYPE) return;

        const to = msg.to;
        if (!isValidUuid(to)) return;

        const recipient = this._joinedSockets().find(p => p.att.peerId === to && p.ws !== ws);
        if (!recipient) return;

        const forward: Record<string, unknown> = {...msg};
        delete forward.to;
        forward.sender = {
            id: att.peerId,
            rtcSupported: att.rtcSupported
        };
        this._send(recipient.ws, forward);
    }

    /**
     * 离开房间并通知其余设备 peer-left（对应 _leaveRoom + _disconnect）。
     * 幂等：未加入（或已离开）的连接不重复广播。
     */
    private _leaveRoom(ws: WebSocket, disconnect: boolean): void {
        const att = this._attachment(ws);
        if (!att || !att.joined) return;

        att.joined = false;
        this._setAttachment(ws, att);

        for (const p of this._joinedSockets()) {
            if (p.ws === ws) continue;
            this._send(p.ws, {
                type: "peer-left",
                peerId: att.peerId,
                roomType: ROOM_TYPE,
                roomId: this.roomId,
                disconnect: disconnect
            });
        }
    }
}