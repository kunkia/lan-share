// 家庭码（Home Code）：同出口 IP 且同家庭码的设备才进入同一个房间（解决 CGNAT 共享出口 IP 互见问题）。
// 原始家庭码只保存在本机 localStorage，连接信令服务器时只发送其 SHA-256 哈希（home_hash，64 位 hex）。
// 邀请链接使用 hash 片段：#home=CODE（不进入服务器日志、不随 Referer 外泄），兼容 ?home=CODE。

class HomeCode {
    static STORAGE_KEY = 'home_code';
    static INVITE_SEEN_KEY = 'home_invite_seen';

    // 去除易混淆字符 0/O/1/I/L 后的 31 字符字母表：8 位 ≈ 39.6 bit 熵
    static ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    static LENGTH = 8;

    static _code = null;
    static _hash = null;
    static _cameFromInvite = false;
    static _hashFallbackUsed = false;

    static generate() {
        let code = '';
        const buffer = new Uint8Array(HomeCode.LENGTH * 2);
        // 拒绝采样避免取模偏差：256 / 31 = 8 余 8 → 只接受 < 248 的字节
        const max = Math.floor(256 / HomeCode.ALPHABET.length) * HomeCode.ALPHABET.length;
        while (code.length < HomeCode.LENGTH) {
            crypto.getRandomValues(buffer);
            for (let i = 0; i < buffer.length && code.length < HomeCode.LENGTH; i++) {
                if (buffer[i] < max) {
                    code += HomeCode.ALPHABET[buffer[i] % HomeCode.ALPHABET.length];
                }
            }
        }
        return code;
    }

    static normalize(input) {
        if (typeof input !== 'string') return null;
        const code = input.toUpperCase().replace(/[\s-]/g, '');
        if (code.length !== HomeCode.LENGTH) return null;
        for (const ch of code) {
            if (!HomeCode.ALPHABET.includes(ch)) return null;
        }
        return code;
    }

    static get() {
        if (HomeCode._code) return HomeCode._code;
        const stored = HomeCode.normalize(localStorage.getItem(HomeCode.STORAGE_KEY));
        if (stored) return stored;
        const fresh = HomeCode.generate();
        localStorage.setItem(HomeCode.STORAGE_KEY, fresh);
        return fresh;
    }

    static _parseInviteFromUrl() {
        const hash = window.location.hash.replace(/^#/, '');
        if (hash) {
            const hashParams = new URLSearchParams(hash);
            const fromHash = HomeCode.normalize(hashParams.get('home') || '');
            if (fromHash) return fromHash;
        }
        const urlParams = new URLSearchParams(window.location.search);
        return HomeCode.normalize(urlParams.get('home') || '');
    }

    // 非安全上下文（如用局域网 IP 的 http 访问）中 crypto.subtle 不存在：
    // 用纯 JS 实现 SHA-256 兜底，保证页面不会在 HomeCode.init() 处静默中断。
    static hasSubtleCrypto() {
        return typeof crypto !== 'undefined'
            && !!crypto.subtle
            && typeof crypto.subtle.digest === 'function';
    }

    static isSecureContext() {
        return !!(window.isSecureContext && HomeCode.hasSubtleCrypto());
    }

    static usedFallbackHash() {
        return !!HomeCode._hashFallbackUsed;
    }

    static getSecurityInfo() {
        return {
            secureContext: !!window.isSecureContext,
            subtleCrypto: HomeCode.hasSubtleCrypto(),
            hashAlgorithm: HomeCode._hashFallbackUsed ? 'js-sha256-fallback' : 'crypto.subtle',
            codeLength: HomeCode.LENGTH
        };
    }

    static _rotr(x, n) {
        return (x >>> n) | (x << (32 - n));
    }

    // 标准 FIPS 180-4 SHA-256，输入 Uint8Array，输出 32 字节摘要
    static _sha256Bytes(bytes) {
        const K = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
            0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
            0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
            0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
            0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
            0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
            0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
        ];
        const H = [
            0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
        ];
        const length = bytes.length;
        const paddedLength = ((length + 9 + 63) >> 6) << 6;
        const padded = new Uint8Array(paddedLength);
        padded.set(bytes);
        padded[length] = 0x80;
        const view = new DataView(padded.buffer);
        // 消息位数（64 位大端）。长度以字节计，高 32 位 = floor(len*8 / 2^32)
        const bitLenHi = Math.floor((length * 8) / 0x100000000);
        const bitLenLo = (length * 8) >>> 0;
        view.setUint32(paddedLength - 8, bitLenHi, false);
        view.setUint32(paddedLength - 4, bitLenLo, false);

        const w = new Uint32Array(64);
        for (let offset = 0; offset < paddedLength; offset += 64) {
            for (let i = 0; i < 16; i++) {
                w[i] = view.getUint32(offset + i * 4, false);
            }
            for (let i = 16; i < 64; i++) {
                const s0 = (HomeCode._rotr(w[i - 15], 7) ^ HomeCode._rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
                const s1 = (HomeCode._rotr(w[i - 2], 17) ^ HomeCode._rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
            }
            let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
            for (let i = 0; i < 64; i++) {
                const S1 = (HomeCode._rotr(e, 6) ^ HomeCode._rotr(e, 11) ^ HomeCode._rotr(e, 25)) >>> 0;
                const ch = ((e & f) ^ (~e & g)) >>> 0;
                const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
                const S0 = (HomeCode._rotr(a, 2) ^ HomeCode._rotr(a, 13) ^ HomeCode._rotr(a, 22)) >>> 0;
                const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
                const temp2 = (S0 + maj) >>> 0;
                h = g;
                g = f;
                f = e;
                e = (d + temp1) >>> 0;
                d = c;
                c = b;
                b = a;
                a = (temp1 + temp2) >>> 0;
            }
            H[0] = (H[0] + a) >>> 0;
            H[1] = (H[1] + b) >>> 0;
            H[2] = (H[2] + c) >>> 0;
            H[3] = (H[3] + d) >>> 0;
            H[4] = (H[4] + e) >>> 0;
            H[5] = (H[5] + f) >>> 0;
            H[6] = (H[6] + g) >>> 0;
            H[7] = (H[7] + h) >>> 0;
        }
        const out = new Uint8Array(32);
        const outView = new DataView(out.buffer);
        for (let i = 0; i < 8; i++) {
            outView.setUint32(i * 4, H[i], false);
        }
        return out;
    }

    static _bytesToHex(bytes) {
        return Array.from(bytes)
            .map(b => b.toString(16).padStart(2, '0'))
            .join('');
    }

    static async _computeHash(code) {
        const bytes = new TextEncoder().encode(code);
        if (HomeCode.hasSubtleCrypto()) {
            try {
                const digest = await crypto.subtle.digest('SHA-256', bytes);
                HomeCode._hashFallbackUsed = false;
                return HomeCode._bytesToHex(new Uint8Array(digest));
            } catch (e) {
                console.warn('HomeCode: crypto.subtle.digest failed, using pure JS SHA-256 fallback:', e);
            }
        }
        HomeCode._hashFallbackUsed = true;
        return HomeCode._bytesToHex(HomeCode._sha256Bytes(bytes));
    }

    // 必须在创建 ServerConnection 之前 await 一次；之后 cachedHash() 同步可用
    static async init() {
        const invited = HomeCode._parseInviteFromUrl();
        let code;
        if (invited) {
            code = invited;
            localStorage.setItem(HomeCode.STORAGE_KEY, code);
            HomeCode._cameFromInvite = true;
            // 被邀请进入的设备不再弹首访引导
            localStorage.setItem(HomeCode.INVITE_SEEN_KEY, '1');
        } else {
            code = HomeCode.get();
        }
        await HomeCode._apply(code);
    }

    static async _apply(code) {
        const hash = await HomeCode._computeHash(code);
        HomeCode._code = code;
        HomeCode._hash = hash;
    }

    static current() {
        return HomeCode._code;
    }

    static cachedHash() {
        return HomeCode._hash;
    }

    static cameFromInvite() {
        return HomeCode._cameFromInvite;
    }

    // 换码：写入 localStorage、重算哈希并通知（network.js 监听后重连）；返回是否为合法码
    static async set(input) {
        const code = HomeCode.normalize(input);
        if (!code) return false;
        const changed = code !== HomeCode._code;
        localStorage.setItem(HomeCode.STORAGE_KEY, code);
        await HomeCode._apply(code);
        if (changed) {
            Events.fire('home-code-changed', code);
        }
        return true;
    }

    // 换码：生成并应用一个与原码不同的新随机码（会触发 home-code-changed）
    static async regenerate() {
        let fresh = HomeCode.generate();
        let guard = 0;
        while (fresh === HomeCode._code && guard++ < 10) {
            fresh = HomeCode.generate();
        }
        await HomeCode.set(fresh);
        return fresh;
    }

    // 首访引导只弹一次
    static shouldShowFirstVisitInvite() {
        if (localStorage.getItem(HomeCode.INVITE_SEEN_KEY)) return false;
        localStorage.setItem(HomeCode.INVITE_SEEN_KEY, '1');
        return true;
    }

    static format(code) {
        if (!code) return '';
        return `${code.substring(0, 4)} ${code.substring(4)}`;
    }

    static getInviteUrl(code = HomeCode._code) {
        const url = new URL(window.location.href);
        url.search = '';
        url.hash = '';
        url.hash = `home=${code}`;
        return url.href;
    }
}