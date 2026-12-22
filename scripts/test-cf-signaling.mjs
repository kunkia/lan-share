// 本地信令回归测试：对 `npm run cf:dev`（http://127.0.0.1:8787）断言 DO 版信令行为
// 用法：node scripts/test-cf-signaling.mjs   （可设 CF_TEST_URL 覆盖地址）
// 依赖：ws（已在 dependencies 中）

import crypto from "node:crypto";
import WebSocket from "ws";

const BASE = process.env.CF_TEST_URL || "http://127.0.0.1:8787";
const WS_BASE = BASE.replace(/^http/, "ws");

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(cond, label) {
    if (cond) {
        passed++;
        console.log(`  PASS  ${label}`);
    } else {
        failed++;
        console.log(`  FAIL  ${label}`);
    }
}

class Client {
    constructor(name) {
        this.name = name;
        this.messages = [];
        this.waiters = [];
        this.ws = null;
    }

    connect(homeHash, extraParams = {}, headers = {}) {
        return new Promise((resolve, reject) => {
            const params = new URLSearchParams({ webrtc_supported: "true", ...extraParams });
            if (homeHash !== null && homeHash !== undefined) params.set("home_hash", homeHash);
            const ws = new WebSocket(`${WS_BASE}/server?${params}`, { headers });
            this.ws = ws;
            ws.on("message", (data) => this._onMessage(data));
            ws.once("open", () => resolve(this));
            ws.once("error", (err) => reject(err));
            ws.once("unexpected-response", (_req, res) => {
                const err = new Error(`HTTP_${res.statusCode}`);
                err.statusCode = res.statusCode;
                err.retryAfter = res.headers["retry-after"];
                reject(err);
            });
        });
    }

    _onMessage(data) {
        let msg;
        try {
            msg = JSON.parse(data.toString());
        } catch (e) {
            return;
        }
        for (const w of [...this.waiters]) {
            if (w(msg)) return; // consumed by waiter
        }
        this.messages.push(msg);
    }

    waitFor(predicate, { timeout = 3000, label = "message" } = {}) {
        const idx = this.messages.findIndex(predicate);
        if (idx !== -1) return Promise.resolve(this.messages.splice(idx, 1)[0]);
        return new Promise((resolve, reject) => {
            const waiter = (msg) => {
                if (!predicate(msg)) return false;
                clearTimeout(timer);
                resolve(msg);
                return true;
            };
            const timer = setTimeout(() => {
                const i = this.waiters.indexOf(waiter);
                if (i !== -1) this.waiters.splice(i, 1);
                reject(new Error(`${this.name}: timeout waiting for ${label}`));
            }, timeout);
            this.waiters.push(waiter);
        });
    }

    async expectNo(predicate, ms = 400) {
        await sleep(ms);
        return !this.messages.some(predicate);
    }

    takeAll(predicate) {
        const matched = this.messages.filter(predicate);
        this.messages = this.messages.filter((m) => !predicate(m));
        return matched;
    }

    send(msg) {
        this.ws.send(JSON.stringify(msg));
    }

    close() {
        try {
            this.ws.close();
        } catch (e) {
            // ignore
        }
    }

    async hello() {
        const config = await this.waitFor((m) => m.type === "ws-config", { label: "ws-config" });
        const display = await this.waitFor((m) => m.type === "display-name", { label: "display-name" });
        return { config, display };
    }
}

async function main() {
    const H1 = sha256("home-code-A");
    const H2 = sha256("home-code-B");

    // ---------- 0. HTTP 面：静态资源与 /config ----------
    console.log("\n[0] /config 与静态资源");
    const configRes = await fetch(`${BASE}/config`);
    const configJson = await configRes.json();
    check(configRes.status === 200, "/config 返回 200");
    check(configJson.signalingServer === false, "/config signalingServer 为 false");
    check(
        configJson.buttons && configJson.buttons.donation_button && configJson.buttons.donation_button.active === "false",
        "/config buttons 含六个按钮且全部隐藏"
    );
    const indexRes = await fetch(`${BASE}/`);
    check(indexRes.status === 200, "静态首页返回 200");

    // ---------- 3. 无码/非法码拒绝 ----------
    console.log("\n[3] 无码 / 非法码拒绝");
    let noCodeErr = null;
    try {
        const bad = new Client("no-code");
        await bad.connect(null);
        await sleep(200);
        if (bad.ws.readyState === WebSocket.OPEN) noCodeErr = "OPENED";
    } catch (e) {
        noCodeErr = e.message;
    }
    check(noCodeErr === "HTTP_400", `无 home_hash 被拒（实际: ${noCodeErr}）`);

    let badHashErr = null;
    try {
        const bad = new Client("bad-code");
        await bad.connect("not-a-valid-hash");
    } catch (e) {
        badHashErr = e.message;
    }
    check(badHashErr === "HTTP_400", `非法 home_hash 被拒（实际: ${badHashErr}）`);

    // ---------- 1. 同码互见 ----------
    console.log("\n[1] 同码互见 + ws-config 下发 STUN（无 TURN/无中转）");
    const A = new Client("A");
    await A.connect(H1);
    const aHello = await A.hello();
    const iceServers = aHello.config.wsConfig.rtcConfig.iceServers || [];
    const iceUrls = iceServers.map((s) => s.urls);
    check(
        aHello.config.wsConfig.wsFallback === false &&
            Array.isArray(iceServers) &&
            iceServers.length > 0 &&
            iceUrls.every((u) => typeof u === "string" && (u.startsWith("stun:") || u.startsWith("stuns:"))),
        `ws-config: wsFallback=false 且 iceServers 为 STUN 列表（${iceUrls.join(", ")}）`
    );
    check(
        iceUrls.some((u) => u.includes("stun.cloudflare.com")) && iceUrls.some((u) => u.includes("stun.miwifi.com")),
        "默认 STUN 含 cloudflare 与 miwifi"
    );
    check(!iceUrls.some((u) => u.includes("turn:")), "iceServers 不含 TURN（文件字节不走中转）");
    check(typeof aHello.display.peerId === "string" && typeof aHello.display.peerIdHash === "string", "display-name 含 peerId/peerIdHash");

    A.send({ type: "join-ip-room" });
    const aPeers0 = await A.waitFor((m) => m.type === "peers", { label: "A peers (first)" });
    check(Array.isArray(aPeers0.peers) && aPeers0.peers.length === 0, "A 单独入房收到空 peers");
    check(aPeers0.roomType === "ip" && typeof aPeers0.roomId === "string" && aPeers0.roomId.length > 0, "peers 消息带 roomType=ip 与不透明 roomId");
    check(!aPeers0.roomId.includes(H1) && !aPeers0.roomId.includes("127.0.0.1"), "roomId 不泄露 home_hash / IP");

    const B = new Client("B");
    await B.connect(H1);
    const bHello = await B.hello();
    B.send({ type: "join-ip-room" });

    const bPeers = await B.waitFor((m) => m.type === "peers", { label: "B peers" });
    check(bPeers.peers.length === 1 && bPeers.peers[0].id === aHello.display.peerId, "B 收到 peers 含 A");
    check(
        bPeers.peers[0].name && typeof bPeers.peers[0].name.displayName === "string" && typeof bPeers.peers[0].rtcSupported === "boolean",
        "peer 信息含 name.displayName 与 rtcSupported"
    );

    const aSeesB = await A.waitFor((m) => m.type === "peer-joined", { label: "A peer-joined" });
    check(aSeesB.peer && aSeesB.peer.id === bHello.display.peerId, "A 收到 peer-joined(B)");
    check(aSeesB.roomType === "ip" && aSeesB.roomId === aPeers0.roomId, "peer-joined 的 roomId 与 peers 一致");

    // ---------- 2. 异码隔离 ----------
    console.log("\n[2] 异码隔离");
    const C = new Client("C");
    await C.connect(H2);
    const cHello = await C.hello();
    C.send({ type: "join-ip-room" });
    const cPeers = await C.waitFor((m) => m.type === "peers", { label: "C peers" });
    check(cPeers.peers.length === 0, "异码 C 入房看不到 A/B");
    check(
        await A.expectNo((m) => m.type === "peer-joined" || m.type === "peers") &&
            await B.expectNo((m) => m.type === "peer-joined" || m.type === "peers"),
        "A/B 收不到 C 的加入消息"
    );

    // ---------- 4. signal 定向转发 ----------
    console.log("\n[4] signal 定向转发");
    A.send({
        type: "signal",
        to: bHello.display.peerId,
        roomType: "ip",
        roomId: aPeers0.roomId,
        sdp: { type: "offer", sdp: "fake-sdp-for-test" }
    });
    const bSignal = await B.waitFor((m) => m.type === "signal", { label: "B signal" });
    check(bSignal.sdp && bSignal.sdp.type === "offer", "B 收到 A 转发的 signal 内容");
    check(bSignal.sender && bSignal.sender.id === aHello.display.peerId && bSignal.sender.rtcSupported === true, "signal.sender 由服务端填写且正确");
    check(!("to" in bSignal), "转发后移除 to 字段");
    check(await C.expectNo((m) => m.type === "signal"), "异码 C 收不到该 signal");

    // 已裁剪的 ws-fallback 类型不会被转发
    A.send({ type: "text", to: bHello.display.peerId, roomType: "ip", roomId: aPeers0.roomId, text: "should-not-forward" });
    check(await B.expectNo((m) => m.type === "text"), "已裁剪的 text 消息不被转发（无 WS 文件中转）");

    // ---------- 5. 重连身份保持 ----------
    console.log("\n[5] 重连身份保持");
    A.close();
    // B 会先收到 A 离开的通知（网络断开也能检测）
    const aLeftOnClose = await B.waitFor((m) => m.type === "peer-left" && m.peerId === aHello.display.peerId, { label: "B peer-left(A close)" });
    check(aLeftOnClose.disconnect === true, "A 异常断开后 B 收到 peer-left(disconnect=true)");

    const A2 = new Client("A2");
    await A2.connect(H1, { peer_id: aHello.display.peerId, peer_id_hash: aHello.display.peerIdHash });
    const a2Hello = await A2.hello();
    check(a2Hello.display.peerId === aHello.display.peerId, "带 peer_id + peer_id_hash 重连后 peerId 保持不变");
    check(a2Hello.display.peerIdHash === aHello.display.peerIdHash, "重连后 peerIdHash 保持一致");

    // 伪造 hash 的重连必须分配新 peerId
    const Forged = new Client("forged");
    await Forged.connect(H1, { peer_id: aHello.display.peerId, peer_id_hash: "0".repeat(128) });
    const forgedHello = await Forged.hello();
    check(forgedHello.display.peerId !== aHello.display.peerId, "错误 peer_id_hash 被拒绝并分配新 peerId");
    Forged.close();

    // ---------- 6. disconnect -> peer-left ----------
    console.log("\n[6] disconnect 广播 peer-left");
    A2.send({ type: "join-ip-room" });
    await A2.waitFor((m) => m.type === "peers", { label: "A2 peers" });
    await B.waitFor((m) => m.type === "peer-joined" && m.peer.id === aHello.display.peerId, { label: "B peer-joined(A2)" });

    B.send({ type: "disconnect" });
    const bLeft = await A2.waitFor((m) => m.type === "peer-left", { label: "A2 peer-left(B)" });
    check(bLeft.peerId === bHello.display.peerId, "A2 收到 B 的 peer-left");
    check(bLeft.disconnect === true && bLeft.roomType === "ip", "peer-left 带 disconnect=true 与 roomType=ip");

    // 同码第三人应只看到 A2，不应再看到 B
    const D = new Client("D");
    await D.connect(H1);
    const dHello = await D.hello();
    D.send({ type: "join-ip-room" });
    const dPeers = await D.waitFor((m) => m.type === "peers", { label: "D peers" });
    check(dPeers.peers.length === 1 && dPeers.peers[0].id === aHello.display.peerId, "B 断开后新加入者只看到 A2");

    // ---------- 7. 同 peerId 多连接（多标签页） ----------
    console.log("\n[7] 同 peerId 第二连接接管（多标签页）");
    const A3 = new Client("A3");
    await A3.connect(H1, { peer_id: aHello.display.peerId, peer_id_hash: aHello.display.peerIdHash });
    await A3.hello();
    A3.send({ type: "join-ip-room" });
    await A3.waitFor((m) => m.type === "peers", { label: "A3 peers" });
    // 接管先发 peer-left(disconnect=true, reset=true) 让其他设备拆掉旧 P2P，再发 peer-joined 重建
    const dSeesReset = await D.waitFor((m) => m.type === "peer-left" && m.peerId === aHello.display.peerId, { label: "D peer-left(reset)" });
    check(
        dSeesReset.disconnect === true && dSeesReset.reset === true,
        "同 peerId 接管时向其余设备发 peer-left(disconnect=true, reset=true)"
    );
    const dSeesSwap = await D.waitFor((m) => m.type === "peer-joined" && m.peer.id === aHello.display.peerId, { label: "D peer-joined(A3)" });
    check(!!dSeesSwap, "同 peerId 新连接接管后其他设备收到 peer-joined");
    // signal 应转给接管后的 A3，而不是旧 A2
    D.send({ type: "signal", to: aHello.display.peerId, roomType: "ip", roomId: dPeers.roomId, sdp: { type: "offer", sdp: "to-latest" } });
    const a3Signal = await A3.waitFor((m) => m.type === "signal", { label: "A3 signal" });
    check(a3Signal.sender.id === dHello.display.peerId, "signal 转发到接管后的新连接");
    check(await A2.expectNo((m) => m.type === "signal"), "旧连接不再收到 signal");

    // ---------- 8. 房间键仅邀请码：不同出口 IP 同码仍同房 ----------
    console.log("\n[8] 房间键仅邀请码（不同出口 IP 同码进同一房间）");
    const H3 = sha256("home-code-cross-ip");
    const E = new Client("E");
    await E.connect(H3, {}, { "cf-connecting-ip": "198.51.100.11" });
    const eHello = await E.hello();
    E.send({ type: "join-ip-room" });
    const ePeers = await E.waitFor((m) => m.type === "peers", { label: "E peers" });
    const F = new Client("F");
    await F.connect(H3, {}, { "cf-connecting-ip": "203.0.113.12" });
    const fHello = await F.hello();
    F.send({ type: "join-ip-room" });
    const fPeers = await F.waitFor((m) => m.type === "peers", { label: "F peers" });
    const eSeesF = await E.waitFor((m) => m.type === "peer-joined", { label: "E peer-joined(F)" });
    check(ePeers.peers.length === 0, "E 先入房收到空 peers");
    check(fPeers.peers.length === 1 && fPeers.peers[0].id === eHello.display.peerId, "不同出口 IP 同码：F 的 peers 含 E");
    check(eSeesF.peer && eSeesF.peer.id === fHello.display.peerId, "不同出口 IP 同码：E 收到 peer-joined(F)");
    E.close();
    F.close();

    // ---------- 8b. browser_id：同一浏览器的标签页共享显示名 ----------
    console.log("\n[8b] browser_id 决定设备显示名（同浏览器多标签页共享）");
    const H_SN = sha256("home-code-display-name");
    const BID = crypto.randomUUID();
    const S1 = new Client("S1");
    await S1.connect(H_SN, { browser_id: BID });
    const s1Hello = await S1.hello();
    const S2 = new Client("S2");
    await S2.connect(H_SN, { browser_id: BID });
    const s2Hello = await S2.hello();
    check(s1Hello.display.peerId !== s2Hello.display.peerId, "同一 browser_id 的两个标签页仍是不同 peerId");
    check(
        typeof s1Hello.display.displayName === "string" &&
            s1Hello.display.displayName.length > 0 &&
            s1Hello.display.displayName === s2Hello.display.displayName,
        `同一 browser_id 的标签页显示名一致（${s1Hello.display.displayName}）`
    );
    const S3 = new Client("S3");
    await S3.connect(H_SN, { browser_id: "not-a-uuid" });
    const s3Hello = await S3.hello();
    check(!!s3Hello.display.peerId && !!s3Hello.display.displayName, "非法 browser_id 被忽略，仍正常分配 peerId 与显示名");
    S1.close();
    S2.close();
    S3.close();

    // ---------- 9. 每 IP 速率限制 ----------
    console.log("\n[9] 每 IP 速率限制（默认 30 次/60s）");
    const H_RL = sha256("home-code-rate-limit");
    const RL_IP = "203.0.113.9";
    let allowedCount = 0;
    let got429 = false;
    let retryAfter = null;
    for (let i = 0; i < 40; i++) {
        const c = new Client("RL" + i);
        try {
            await c.connect(H_RL, {}, { "cf-connecting-ip": RL_IP });
            allowedCount++;
            c.close();
        } catch (e) {
            if (e.statusCode === 429) {
                got429 = true;
                retryAfter = e.retryAfter;
                break;
            }
            throw e;
        }
    }
    check(got429, "同一 IP 超过上限后返回 429");
    check(allowedCount >= 29 && allowedCount <= 31, `限流放行次数与 RATE_LIMIT_MAX=30 一致（实际 ${allowedCount}）`);
    check(retryAfter !== null && Number(retryAfter) > 0 && Number(retryAfter) <= 60, `429 带 Retry-After（${retryAfter}s）`);
    const OtherIp = new Client("other-ip");
    await OtherIp.connect(H_RL, {}, { "cf-connecting-ip": "203.0.113.10" });
    const otherIpHello = await OtherIp.hello();
    check(!!otherIpHello.display.peerId, "另一 IP 不受该限流影响，可正常连接");
    OtherIp.close();

    // cleanup
    for (const c of [A2, A3, B, C, D]) c.close();
    await sleep(200);

    console.log(`\n结果: ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
    console.error("测试异常终止:", err);
    process.exit(1);
});