// 移植自 server/helper.js 与 server/peer.js（Workers 运行时版）
// 与 Node 版的有意差异：
//  1. 加盐哈希使用 WebCrypto SHA-256（Workers 无 SHA3）；哈希对前端是不透明串，两端各自一致即可。
//  2. 随机串使用 64 字符字母表 + 6 bit/字符（无取模偏差）。

import parser from "ua-parser-js";
import {animals, colors, uniqueNamesGenerator} from "unique-names-generator";

const encoder = new TextEncoder();

export interface PeerName {
    model?: string;
    os?: string;
    browser?: string;
    type?: string;
    deviceName: string;
    displayName: string;
}

export interface PeerInfo {
    id: string;
    name: PeerName;
    rtcSupported: boolean;
}

export function bytesToHex(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
}

export async function sha256Hex(input: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
    return bytesToHex(digest);
}

/**
 * 移植自 helper.js hasher.hashCodeSalted：
 * Node 版 = hex(sha3_512(secret + hex(sha3_512(salt))))
 * 此处   = hex(sha256(secret + hex(sha256(salt))))
 */
export async function hashCodeSalted(secret: string, salt: string): Promise<string> {
    const inner = await sha256Hex(salt);
    return sha256Hex(secret + inner);
}

const ALPHABET_ALL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"; // 64 字符
const ALPHABET_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function randomString(length: number, lettersOnly = false): string {
    const alphabet = lettersOnly ? ALPHABET_LETTERS : ALPHABET_ALL;
    const mask = alphabet.length - 1;
    let out = "";
    while (out.length < length) {
        const bytes = new Uint8Array(length * 2);
        crypto.getRandomValues(bytes);
        for (let i = 0; i < bytes.length && out.length < length; i++) {
            if (lettersOnly) {
                // 26 个字母不整除 256，简单取模（仅用于非密钥场景）
                out += alphabet[bytes[i] % alphabet.length];
            } else {
                // 64 = 2^6：低 6 bit 无偏
                out += alphabet[bytes[i] & mask];
            }
        }
    }
    return out;
}

/*
    cyrb53 (c) 2018 bryc (github.com/bryc) — Public domain，原样移植自 helper.js
*/
export function cyrb53(str: string, seed = 0): number {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0, ch; i < str.length; i++) {
        ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const UUID_RE = /^([0-9]|[a-f]){8}-(([0-9]|[a-f]){4}-){3}([0-9]|[a-f]){12}$/;

export function isValidUuid(uuid: unknown): uuid is string {
    return typeof uuid === "string" && UUID_RE.test(uuid);
}

/**
 * 移植自 peer.js _setName：UA -> 设备名。
 * 显示名（随机颜色动物名）种子：同一浏览器所有标签页共享 browserId，所以优先由 browserId 决定
 * （主标签页在标签页间切换后，远端看到的设备名保持不变）；旧客户端/未带 browserId 时退回 peerId。
 */
export function parseName(userAgent: string, peerId: string, browserId?: string): PeerName {
    const ua = parser(userAgent || "");

    let deviceName = "";
    if (ua.os && ua.os.name) {
        deviceName = ua.os.name.replace("Mac OS", "Mac") + " ";
    }
    if (ua.device && ua.device.model) {
        deviceName += ua.device.model;
    } else {
        deviceName += (ua.browser && ua.browser.name) || "";
    }
    if (!deviceName || !deviceName.trim()) {
        deviceName = "Unknown Device";
    }

    const displayName = uniqueNamesGenerator({
        length: 2,
        separator: " ",
        dictionaries: [colors, animals],
        style: "capital",
        seed: cyrb53(browserId || peerId)
    });

    return {
        model: ua.device && ua.device.model,
        os: ua.os && ua.os.name,
        browser: ua.browser && ua.browser.name,
        type: ua.device && ua.device.type,
        deviceName: deviceName.trim(),
        displayName
    };
}

function expandIpv6(ip: string): string[] {
    let addr = ip;
    const zone = addr.indexOf("%");
    if (zone !== -1) addr = addr.slice(0, zone);

    const doubleColon = addr.split("::");
    const left = doubleColon[0] ? doubleColon[0].split(":") : [];
    const right = doubleColon.length > 1 && doubleColon[1] ? doubleColon[1].split(":") : [];

    // 处理内嵌 IPv4 的写法（如 ::ffff:192.0.2.1 或 64:ff9b::192.0.2.1）
    const toGroups = (parts: string[]): string[] => {
        const out: string[] = [];
        for (const part of parts) {
            if (part.includes(".")) {
                const octets = part.split(".").map(o => parseInt(o, 10));
                if (octets.length === 4 && octets.every(o => !isNaN(o) && o >= 0 && o <= 255)) {
                    out.push(((octets[0] << 8) | octets[1]).toString(16));
                    out.push(((octets[2] << 8) | octets[3]).toString(16));
                } else {
                    out.push("0");
                }
            } else {
                out.push(part);
            }
        }
        return out;
    };

    const l = toGroups(left);
    const r = toGroups(right);
    const fill = Math.max(0, 8 - l.length - r.length);
    const groups = [...l, ...Array<string>(fill).fill("0"), ...r];

    return groups.map(g => {
        const n = parseInt(g, 16);
        return isNaN(n) ? "0" : n.toString(16);
    });
}

function isPrivateOrLoopbackIpv4(ip: string): boolean {
    const octets = ip.split(".").map(o => parseInt(o, 10));
    if (octets.length !== 4 || octets.some(o => isNaN(o) || o < 0 || o > 255)) return false;
    const a = octets[0];
    const b = octets[1];
    return (
        a === 127 || a === 10 || a === 0 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254)
    );
}

/**
 * 归一化客户端出口 IP（仅在 BIND_ROOM_TO_IP=true 时用于房间键）：
 *  - 去掉 [] 包裹与 ::ffff: 前缀（IPv4 映射地址）
 *  - 回环地址（127.0.0.0/8、::1）与内网地址（10/8、172.16/12、192.168/16、169.254/16、fc00::/7、fe80::/10）
 *    统一归一为 127.0.0.1：同一局域网 / 本机 wrangler dev 的多台设备共享同一个键
 *  - 公网 IPv6 归一化到 /64 前缀（同一家庭通常共享同一 /64）
 *  - 缺失时回落 127.0.0.1（本地 wrangler dev 会出现；线上由 Cloudflare 边缘写入）
 */
export function normalizeClientIp(raw: string | null | undefined): string {
    let ip = (raw || "").trim();
    if (ip.startsWith("[")) {
        const end = ip.indexOf("]");
        if (end !== -1) ip = ip.slice(1, end);
    }
    if (ip.toLowerCase().startsWith("::ffff:")) {
        ip = ip.slice(7);
    }
    if (!ip) return "127.0.0.1";

    if (ip.includes(":")) {
        const groups = expandIpv6(ip);
        const isLoopback = groups.slice(0, 7).every(g => g === "0") && groups[7] === "1";
        const first = parseInt(groups[0], 16);
        const isUniqueLocal = (first & 0xfe00) === 0xfc00;
        const isLinkLocal = (first & 0xffc0) === 0xfe80;
        if (isLoopback || isUniqueLocal || isLinkLocal) return "127.0.0.1";
        return groups.slice(0, 4).join(":");
    }
    if (isPrivateOrLoopbackIpv4(ip)) return "127.0.0.1";
    return ip;
}