class BrowserTabsConnector {
    constructor() {
        if (!('BroadcastChannel' in window)) return;

        this.bc = new BroadcastChannel('lan-share');
        this.bc.addEventListener('message', e => this._onMessage(e));
        Events.on('broadcast-send', e => this._broadcastSend(e.detail));
    }

    _broadcastSend(message) {
        this.bc.postMessage(message);
    }

    _onMessage(e) {
        console.log('Broadcast:', e.data)
        switch (e.data.type) {
            case 'self-display-name-changed':
                Events.fire('self-display-name-changed', e.data.detail);
                break;
        }
    }

    static peerIsSameBrowser(peerId) {
        let peerIdsBrowser = JSON.parse(localStorage.getItem('peer_ids_browser'));
        return peerIdsBrowser
            ? peerIdsBrowser.indexOf(peerId) !== -1
            : false;
    }

    static async addPeerIdToLocalStorage() {
        const peerId = sessionStorage.getItem('peer_id');
        if (!peerId) return false;

        let peerIdsBrowser = [];
        let peerIdsBrowserOld = JSON.parse(localStorage.getItem('peer_ids_browser'));

        if (peerIdsBrowserOld) peerIdsBrowser.push(...peerIdsBrowserOld);
        peerIdsBrowser.push(peerId);
        peerIdsBrowser = peerIdsBrowser.filter(onlyUnique);
        localStorage.setItem('peer_ids_browser', JSON.stringify(peerIdsBrowser));

        return peerIdsBrowser;
    }

    static async removePeerIdFromLocalStorage(peerId) {
        if (!peerId) return false;
        let peerIdsBrowser = JSON.parse(localStorage.getItem('peer_ids_browser') || '[]');
        if (!Array.isArray(peerIdsBrowser)) return false;
        const index = peerIdsBrowser.indexOf(peerId);
        if (index === -1) return false;
        peerIdsBrowser.splice(index, 1);
        localStorage.setItem('peer_ids_browser', JSON.stringify(peerIdsBrowser));
        return peerId;
    }


    static async removeOtherPeerIdsFromLocalStorage() {
        const peerId = sessionStorage.getItem('peer_id');
        if (!peerId) return false;

        let peerIdsBrowser = [peerId];
        localStorage.setItem('peer_ids_browser', JSON.stringify(peerIdsBrowser));
        return peerIdsBrowser;
    }

    // ------------------------------------------------------------------
    // 浏览器级身份：同一浏览器（同一 localStorage）的所有标签页共享同一个 browserId。
    // peerId 仍是每个标签页一份（sessionStorage，服务端签发），但“设备”的粒度是浏览器：
    //  - browserId 随握手带给服务端，只用来决定设备显示名（主标签页切换后远端看到的名字不变）；
    //  - 同浏览器只允许一个主标签页连接信令服务器（见下方 TabLeader），
    //    因此本机其他标签页和远端设备都只会看到一台设备。
    // ------------------------------------------------------------------

    static getBrowserId() {
        if (BrowserTabsConnector._browserId) return BrowserTabsConnector._browserId;

        let id = BrowserTabsConnector._readLocalStorage(BrowserTabsConnector.BROWSER_ID_KEY);
        if (!id || !BrowserTabsConnector._UUID_RE.test(id)) {
            id = BrowserTabsConnector.randomUuid();
            BrowserTabsConnector._writeLocalStorage(BrowserTabsConnector.BROWSER_ID_KEY, id);
        }
        BrowserTabsConnector._browserId = id;
        return id;
    }

    // 生成 UUID v4：crypto.randomUUID 仅在安全上下文可用，非安全上下文（如局域网 http）用 getRandomValues 兜底
    static randomUuid() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            try {
                return window.crypto.randomUUID();
            } catch (e) {
                // fall through
            }
        }
        const bytes = new Uint8Array(16);
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
            window.crypto.getRandomValues(bytes);
        } else {
            for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
        bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
        const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }

    static _readLocalStorage(key) {
        try {
            return localStorage.getItem(key);
        } catch (e) {
            return null;
        }
    }

    static _writeLocalStorage(key, value) {
        try {
            localStorage.setItem(key, value);
        } catch (e) {
            // 隐私模式等 localStorage 不可用时仅本页内存内保持一致（_browserId 缓存）
        }
    }
}
BrowserTabsConnector.BROWSER_ID_KEY = 'browser_id';
BrowserTabsConnector._UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
BrowserTabsConnector._browserId = null;


// 同一浏览器多标签页的“主标签页”选举：
//  - 只有主标签页连接信令服务器并加入房间，其余标签页待命（不连接、不加入房间、不显示为设备）；
//  - 主标签页关闭时由同浏览器的下一个标签页自动接管（Web Locks 由浏览器释放锁；租约模式等待租约过期）；
//  - 当前可见/获得焦点的标签页优先：待命标签页变为可见或被聚焦时，会在短暂延迟后向主标签页请求接管
//    （主标签页主动让出并重新排队），所以用户正在看的标签页就是“本机设备”；
//  - 优先使用 Web Locks（标签页关闭/崩溃由浏览器自动释放锁，等待者按排队顺序获得）；
//    非安全上下文（局域网 http 部署等）没有 Web Locks 时退回 localStorage 心跳租约。
class TabLeader {
    static get shared() {
        if (!TabLeader._shared) TabLeader._shared = new TabLeader();
        return TabLeader._shared;
    }

    constructor() {
        this._started = false;
        this._isLeader = false;
        this._mode = null;
        this._wantLeader = true;
        this._tabId = BrowserTabsConnector.randomUuid();
        this._releaseLock = null;
        this._leaseInterval = null;
        this._claimDebounce = null;
        this._claimingLease = false;

        this._bc = ('BroadcastChannel' in window) ? new BroadcastChannel('lan-share-tab-leader') : null;
        if (this._bc) this._bc.addEventListener('message', e => this._onBroadcast(e.data));

        if (window.visibilityChangeEvent) {
            document.addEventListener(window.visibilityChangeEvent, () => this._onVisibleSignal());
        }
        window.addEventListener('focus', () => this._onVisibleSignal());
        window.addEventListener('pagehide', () => this._onPageHide());
    }

    get isLeader() {
        return this._isLeader;
    }

    // 幂等：开始参与主标签页选举
    start() {
        if (this._started) return;
        this._started = true;

        if (navigator.locks && typeof navigator.locks.request === 'function') {
            this._mode = 'locks';
            this._requestLock();
        } else {
            this._mode = 'lease';
            this._startLeaseLoop();
        }

        // 前台打开的新标签页：若已有其他标签页是主标签页，稍后自动请求接管（当前可见的标签页即本机设备）
        if (document.visibilityState === 'visible') this._onVisibleSignal();
    }

    // 请求把本标签页切换为主标签页（待命提示里的“在此标签页使用”按钮，以及可见/聚焦时的自动接管）
    claim() {
        this.start();
        if (this._isLeader) return;

        if (this._bc) this._bc.postMessage({type: 'claim', from: this._tabId});

        if (this._mode === 'lease' && !this._claimingLease) {
            // 主标签页收到 claim 后会立即清掉租约；稍等再抢占（主标签页未响应时则等租约自然过期）
            this._claimingLease = true;
            setTimeout(() => {
                this._claimingLease = false;
                this._tryAcquireLease();
            }, 150);
        }
    }

    _setLeader(isLeader) {
        if (this._isLeader === isLeader) return;
        this._isLeader = isLeader;
        console.log('TabLeader: ' + (isLeader ? 'this tab is now the active device tab' : 'this tab is on standby'));
        Events.fire('tab-leader-changed', {isLeader: isLeader});
    }

    // ---- Web Locks 模式 ----

    async _requestLock() {
        try {
            await navigator.locks.request(TabLeader.LOCK_NAME, () => {
                return new Promise(resolve => {
                    this._releaseLock = resolve;
                    this._setLeader(true);
                });
            });
        }
        catch (e) {
            console.warn('TabLeader: Web Locks unavailable, falling back to lease', e);
            this._mode = 'lease';
            this._setLeader(false);
            this._startLeaseLoop();
            return;
        }
        // 锁已释放（主动让出或浏览器回收）：继续排队，等再次轮到本标签页
        this._releaseLock = null;
        this._setLeader(false);
        if (this._wantLeader) this._requestLock();
    }

    _releaseLocksLeadership() {
        this._wantLeader = true; // 让出后仍留在队列里，其他标签页关闭时还能自动接回
        if (this._releaseLock) this._releaseLock();
    }

    // ---- localStorage 心跳租约模式（非安全上下文兜底） ----

    _startLeaseLoop() {
        if (this._leaseInterval) return;
        this._leaseInterval = setInterval(() => this._leaseTick(), TabLeader.LEASE_BEAT_MS);
        this._leaseTick();
    }

    _leaseTick() {
        if (this._isLeader) {
            this._writeLease();
            return;
        }
        const lease = this._readLease();
        if (!lease || (Date.now() - lease.ts) > TabLeader.LEASE_TTL_MS) {
            this._tryAcquireLease();
        }
    }

    _tryAcquireLease() {
        if (this._isLeader) return;
        const lease = this._readLease();
        if (lease && lease.tabId !== this._tabId && (Date.now() - lease.ts) <= TabLeader.LEASE_TTL_MS) return;
        this._writeLease();
        // 写入后再读回确认，避免两个标签页同时抢占
        setTimeout(() => {
            const check = this._readLease();
            if (check && check.tabId === this._tabId) this._setLeader(true);
        }, 80);
    }

    _writeLease() {
        try {
            localStorage.setItem(TabLeader.LEASE_KEY, JSON.stringify({tabId: this._tabId, ts: Date.now()}));
        } catch (e) {
            // localStorage 不可用：退化为每个标签页各自独立（旧行为）
            this._setLeader(true);
        }
    }

    _readLease() {
        try {
            const raw = localStorage.getItem(TabLeader.LEASE_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    _releaseLease() {
        const wasLeader = this._isLeader;
        this._setLeader(false);
        if (!wasLeader) return;
        try {
            const lease = this._readLease();
            if (lease && lease.tabId === this._tabId) localStorage.removeItem(TabLeader.LEASE_KEY);
        } catch (e) {
            // ignore
        }
    }

    // ---- 公共 ----

    _onBroadcast(data) {
        if (!data || data.type !== 'claim' || data.from === this._tabId) return;
        if (!this._isLeader) return;
        if (this._mode === 'locks') {
            this._releaseLocksLeadership();
        } else {
            this._releaseLease();
        }
    }

    _onVisibleSignal() {
        if (!this._started || this._isLeader) return;
        if (document.visibilityState && document.visibilityState !== 'visible') return;
        clearTimeout(this._claimDebounce);
        this._claimDebounce = setTimeout(() => {
            this._claimDebounce = null;
            if (this._isLeader) return;
            if (document.visibilityState && document.visibilityState !== 'visible') return;
            this.claim();
        }, TabLeader.CLAIM_DEBOUNCE_MS);
    }

    _onPageHide() {
        if (this._mode !== 'lease' || !this._isLeader) return;
        // 关闭标签页时主动清掉租约，让同浏览器的其他标签页尽快接管（Web Locks 模式由浏览器自动释放锁）
        try {
            const lease = this._readLease();
            if (lease && lease.tabId === this._tabId) localStorage.removeItem(TabLeader.LEASE_KEY);
        } catch (e) {
            // ignore
        }
    }
}
TabLeader.LOCK_NAME = 'lan-share-tab-leader';
TabLeader.LEASE_KEY = 'lan_share_tab_leader';
TabLeader.LEASE_TTL_MS = 3500;
TabLeader.LEASE_BEAT_MS = 1000;
TabLeader.CLAIM_DEBOUNCE_MS = 300;
TabLeader._shared = null;