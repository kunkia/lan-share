// 传输网络模式：lan = 仅局域网直连（默认，硬约束）；any = 允许公网打洞（原有行为）
class NetworkMode {
    static STORAGE_KEY = 'transfer_network_mode';
    static LAN = 'lan';
    static ANY = 'any';

    static get() {
        try {
            return localStorage.getItem(NetworkMode.STORAGE_KEY) === NetworkMode.ANY
                ? NetworkMode.ANY
                : NetworkMode.LAN;
        } catch (e) {
            return NetworkMode.LAN;
        }
    }

    static isLanOnly() {
        return NetworkMode.get() === NetworkMode.LAN;
    }

    static set(mode) {
        mode = mode === NetworkMode.ANY ? NetworkMode.ANY : NetworkMode.LAN;
        try {
            if (mode === NetworkMode.ANY) localStorage.setItem(NetworkMode.STORAGE_KEY, NetworkMode.ANY);
            else localStorage.removeItem(NetworkMode.STORAGE_KEY);
        } catch (e) {
            console.error('NetworkMode: failed to persist setting', e);
        }
        Events.fire('network-mode-changed', { mode: mode });
    }
}

// 本地网络地址授权：Chrome/Edge 默认用 mDNS（随机 xxxx.local）隐藏真实内网 IP，
// Safari 则默认直接过滤掉 host 候选；两者都规定“站点获得麦克风/摄像头授权后暴露真实局域网地址”。
// 这里只借用一次纯音频 getUserMedia 触发授权，拿到结果立即停掉所有轨道，不录音、不保存任何数据。
class LocalAddressPermission {
    static isSupported() {
        return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
    }

    // 返回 {granted: boolean, supported: boolean}
    static async request() {
        if (!LocalAddressPermission.isSupported()) {
            return {granted: false, supported: false};
        }
        let stream = null;
        try {
            stream = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
            return {granted: true, supported: true};
        } catch (e) {
            console.warn('LocalAddressPermission: request denied or failed', e);
            return {granted: false, supported: true};
        } finally {
            if (stream) {
                stream.getTracks().forEach(track => {
                    try { track.stop(); } catch (e) {}
                });
            }
        }
    }
}

// 仅局域网模式下的路径判定：只认 host 候选 + 局域网地址（内网 IPv4 / ULA / link-local / mDNS .local）。
// IPv6 家庭局域网内设备通常直接用公网 GUA 地址互访，因此双方同 /64 前缀时按局域网放行。
class LanPathVerifier {
    static isHostCandidateString(candidate) {
        return typeof candidate === 'string' && /(?:^|\s)typ\s+host(?:\s|$)/.test(candidate);
    }

    // 从 SDP 里剔除非 host 的 a=candidate 行（防止候选内联在 SDP 中绕过过滤）
    static filterSdp(sdp) {
        if (typeof sdp !== 'string' || sdp.indexOf('a=candidate:') === -1) return sdp;
        return sdp.split(/\r?\n/).filter(line => {
            if (!line.startsWith('a=candidate:')) return true;
            return LanPathVerifier.isHostCandidateString(line);
        }).join('\r\n');
    }

    static _strip(addr) {
        if (typeof addr !== 'string') return '';
        let s = addr.trim();
        if (s.startsWith('[')) {
            const end = s.indexOf(']');
            if (end !== -1) s = s.slice(1, end);
        }
        const zone = s.indexOf('%');
        if (zone !== -1) s = s.slice(0, zone);
        return s;
    }

    static _isPrivateOrLoopbackIpv4(ip) {
        const o = ip.split('.').map(n => parseInt(n, 10));
        if (o.length !== 4 || o.some(n => isNaN(n) || n < 0 || n > 255)) return false;
        const a = o[0];
        const b = o[1];
        return a === 127 || a === 10 || a === 0 ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 169 && b === 254);
    }

    static _ipv6Groups(ip) {
        const parts = ip.split('::');
        if (parts.length > 2) return null;
        const left = parts[0] ? parts[0].split(':') : [];
        const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
        if (parts.length === 1 && left.length !== 8) return null;
        const fill = 8 - left.length - right.length;
        if (fill < 0) return null;
        const groups = [...left, ...Array(fill).fill('0'), ...right].map(g => parseInt(g, 16));
        if (groups.length !== 8 || groups.some(g => isNaN(g) || g < 0 || g > 0xffff)) return null;
        return groups;
    }

    // 返回 {kind: 'mdns' | 'private' | 'ipv6-local' | 'ipv6-gua' | 'public' | 'unknown', prefix?}
    static classifyAddress(address) {
        if (typeof address !== 'string' || !address.trim()) return {kind: 'unknown'};
        const raw = address.trim();
        if (/\.local\.?$/i.test(raw)) return {kind: 'mdns'};
        const addr = LanPathVerifier._strip(raw);
        if (!addr) return {kind: 'unknown'};
        if (!addr.includes(':')) {
            return LanPathVerifier._isPrivateOrLoopbackIpv4(addr)
                ? {kind: 'private'}
                : {kind: 'public'};
        }
        const groups = LanPathVerifier._ipv6Groups(addr.toLowerCase());
        if (!groups) return {kind: 'public'};
        const isLoopback = groups.slice(0, 7).every(g => g === 0) && groups[7] === 1;
        const first = groups[0];
        const isUniqueLocal = (first & 0xfe00) === 0xfc00;
        const isLinkLocal = (first & 0xffc0) === 0xfe80;
        if (isLoopback || isUniqueLocal || isLinkLocal) return {kind: 'ipv6-local'};
        return {kind: 'ipv6-gua', prefix: groups.slice(0, 4).join(':')};
    }

    static verifyPair(pair) {
        if (!pair) return {ok: false, reason: 'no-selected-pair'};
        if (pair.localType !== 'host' || pair.remoteType !== 'host') {
            return {ok: false, reason: 'non-host-candidate'};
        }
        const local = LanPathVerifier.classifyAddress(pair.localAddress);
        const remote = LanPathVerifier.classifyAddress(pair.remoteAddress);
        const lanKinds = ['mdns', 'private', 'ipv6-local'];
        if (lanKinds.includes(local.kind) && lanKinds.includes(remote.kind)) {
            return {ok: true, sharedGua64: false, local: local.kind, remote: remote.kind};
        }
        // IPv6 公网 GUA：两端同 /64 前缀视为同一局域网链路放行
        if (local.kind === 'ipv6-gua' && remote.kind === 'ipv6-gua' && local.prefix === remote.prefix) {
            return {ok: true, sharedGua64: true, local: local.kind, remote: remote.kind};
        }
        return {ok: false, reason: 'public-path', local: local.kind, remote: remote.kind};
    }
}

class ServerConnection {

    constructor() {
        Events.on('pagehide', _ => this._disconnect());
        Events.on(window.visibilityChangeEvent, _ => this._onVisibilityChange());

        if (navigator.connection) {
            navigator.connection.addEventListener('change', _ => this._reconnect());
        }

        Events.on('join-ip-room', _ => this.send({ type: 'join-ip-room'}));
        // 家庭码变更（在邀请对话框输入了另一台设备的码）→ 用新的 home_hash 重连
        Events.on('home-code-changed', _ => this._reconnect());

        Events.on('offline', _ => clearTimeout(this._reconnectTimer));
        Events.on('online', _ => this._connect());

        // 同一浏览器只允许一个“主标签页”作为本机设备连接信令服务器（见 TabLeader）：
        // 成为主标签页才连接，让出主标签页身份时断开；待命标签页不加入房间，本机与远端都只看到一台设备。
        this._tabLeader = TabLeader.shared;
        this._tabLeader.start();
        Events.on('tab-leader-changed', e => this._onTabLeaderChanged(!!(e.detail && e.detail.isLeader)));

        this._getConfig().then(() => {
            if (this._tabLeader.isLeader) this._connect();
        });
    }

    _onTabLeaderChanged(isLeader) {
        if (isLeader) {
            if (this._config) this._connect();
        }
        else {
            this._stepDownFromLeader();
        }
    }

    // 让出主标签页身份：立即断开信令并停止收发（不进入自动重连，直到再次成为主标签页）
    _stepDownFromLeader() {
        clearTimeout(this._reconnectTimer);
        this._reconnectAttempts = 0;
        if (!this._socket) {
            this._isReconnect = false;
            return;
        }
        this._disconnect();
        this._isReconnect = false;
    }

    _getConfig() {
        console.log("Loading config...")
        return new Promise((resolve, reject) => {
            let xhr = new XMLHttpRequest();
            xhr.addEventListener("load", () => {
                if (xhr.status === 200) {
                    // Config received
                    let config = JSON.parse(xhr.responseText);
                    console.log("Config loaded:", config)
                    this._config = config;
                    this._configFailures = 0;
                    Events.fire('config', config);
                    resolve()
                } else if (xhr.status < 200 || xhr.status >= 300) {
                    retry(xhr);
                }
            })

            xhr.addEventListener("error", _ => {
                retry(xhr);
            });

            const self = this;
            function retry(request) {
                self._configFailures = (self._configFailures || 0) + 1;
                if (self._configFailures === 3) {
                    Events.fire('app-error', {
                        message: '无法从服务器加载配置（/config），正在重试…',
                        detail: `HTTP status: ${request.status}`,
                        severity: 'warning'
                    });
                }
                setTimeout(function () {
                    openAndSend(request)
                }, 1000)
            }

            function openAndSend() {
                xhr.open('GET', 'config');
                xhr.send();
            }

            openAndSend(xhr);
        })
    }

    _setWsConfig(wsConfig) {
        this._wsConfig = wsConfig;
        Events.fire('ws-config', wsConfig);
    }

    _connect() {
        clearTimeout(this._reconnectTimer);
        // 待命标签页（同一浏览器已有主标签页在连线）不连接信令；等成为主标签页时再连
        if (!this._tabLeader || !this._tabLeader.isLeader) return;
        if (!this._config) return;
        if (this._isConnected() || this._isConnecting() || this._isOffline()) return;
        if (this._isReconnect) {
            Events.fire('notify-user', {
                message: Localization.getTranslation("notifications.connecting"),
                persistent: true
            });
        }
        const ws = new WebSocket(this._endpoint());
        ws.binaryType = 'arraybuffer';
        ws.onopen = _ => this._onOpen();
        ws.onmessage = e => this._onMessage(e.data);
        ws.onclose = _ => this._onDisconnect();
        ws.onerror = e => this._onError(e);
        this._socket = ws;
    }

    _onOpen() {
        console.log('WS: server connected');
        this._reconnectAttempts = 0;
        Events.fire('ws-connected');
        if (this._isReconnect) Events.fire('notify-user', Localization.getTranslation("notifications.connected"));
    }

    _onMessage(msg) {
        msg = JSON.parse(msg);
        if (msg.type !== 'ping') console.log('WS receive:', msg);
        switch (msg.type) {
            case 'ws-config':
                this._setWsConfig(msg.wsConfig);
                break;
            case 'peers':
                this._onPeers(msg);
                break;
            case 'peer-joined':
                Events.fire('peer-joined', msg);
                break;
            case 'peer-left':
                Events.fire('peer-left', msg);
                break;
            case 'signal':
                Events.fire('signal', msg);
                break;
            case 'ping':
                this.send({ type: 'pong' });
                break;
            case 'display-name':
                this._onDisplayName(msg);
                break;
            case 'pair-device-initiated':
                Events.fire('pair-device-initiated', msg);
                break;
            case 'pair-device-joined':
                Events.fire('pair-device-joined', msg);
                break;
            case 'pair-device-join-key-invalid':
                Events.fire('pair-device-join-key-invalid');
                break;
            case 'pair-device-canceled':
                Events.fire('pair-device-canceled', msg.pairKey);
                break;
            case 'join-key-rate-limit':
                Events.fire('notify-user', Localization.getTranslation("notifications.rate-limit-join-key"));
                break;
            case 'secret-room-deleted':
                Events.fire('secret-room-deleted', msg.roomSecret);
                break;
            case 'room-secret-regenerated':
                Events.fire('room-secret-regenerated', msg);
                break;
            case 'public-room-id-invalid':
                Events.fire('public-room-id-invalid', msg.publicRoomId);
                break;
            case 'public-room-created':
                Events.fire('public-room-created', msg.roomId);
                break;
            case 'public-room-left':
                Events.fire('public-room-left');
                break;
            case 'request':
            case 'header':
            case 'partition':
            case 'partition-received':
            case 'progress':
            case 'files-transfer-response':
            case 'file-transfer-complete':
            case 'message-transfer-complete':
            case 'text':
            case 'display-name-changed':
            case 'ws-chunk':
                // ws-fallback
                if (this._wsConfig.wsFallback) {
                    Events.fire('ws-relay', JSON.stringify(msg));
                }
                else {
                    console.log("WS receive: message type is for websocket fallback only but websocket fallback is not activated on this instance.")
                }
                break;
            default:
                console.error('WS receive: unknown message type', msg);
        }
    }

    send(msg) {
        if (!this._isConnected()) return;
        if (msg.type !== 'pong') console.log("WS send:", msg)
        this._socket.send(JSON.stringify(msg));
    }

    _onPeers(msg) {
        Events.fire('peers', msg);
    }

    _onDisplayName(msg) {
        // 本机 peerId：用于确定性角色判定（peerId 字典序小者为 caller），也用于诊断面板
        this._peerId = msg.peerId;

        // Add peerId and peerIdHash to sessionStorage to authenticate as the same device on page reload
        sessionStorage.setItem('peer_id', msg.peerId);
        sessionStorage.setItem('peer_id_hash', msg.peerIdHash);

        // Add peerId to localStorage to mark it for other LanShare tabs on the same browser
        BrowserTabsConnector
            .addPeerIdToLocalStorage()
            .then(peerId => {
                if (!peerId) return;
                console.log("successfully added peerId to localStorage");

                // Only now join rooms
                Events.fire('join-ip-room');
                // v1 已裁剪配对功能（roomSecrets），不再上报/获取配对房间
            });

        Events.fire('display-name', msg);
    }

    _endpoint() {
        const protocol = location.protocol.startsWith('https') ? 'wss' : 'ws';
        // Check whether the instance specifies another signaling server otherwise use the current instance for signaling
        let wsServerDomain = this._config.signalingServer
            ? this._config.signalingServer
            : location.host + location.pathname;

        let wsUrl = new URL(protocol + '://' + wsServerDomain + 'server');

        wsUrl.searchParams.append('webrtc_supported', window.isRtcSupported ? 'true' : 'false');

        // 浏览器级身份（localStorage，同浏览器所有标签页共享）：服务端只用它给同一浏览器的设备固定显示名
        wsUrl.searchParams.append('browser_id', BrowserTabsConnector.getBrowserId());

        // 家庭码只以 SHA-256 哈希形式发送；原始码永不到达服务器
        const homeHash = HomeCode.cachedHash();
        if (homeHash) {
            wsUrl.searchParams.append('home_hash', homeHash);
        }

        const peerId = sessionStorage.getItem('peer_id');
        const peerIdHash = sessionStorage.getItem('peer_id_hash');
        if (peerId && peerIdHash) {
            wsUrl.searchParams.append('peer_id', peerId);
            wsUrl.searchParams.append('peer_id_hash', peerIdHash);
        }

        return wsUrl.toString();
    }

    _disconnect() {
        this.send({ type: 'disconnect' });

        const peerId = sessionStorage.getItem('peer_id');
        if (peerId) {
            BrowserTabsConnector
                .removePeerIdFromLocalStorage(peerId)
                .then(_ => {
                    console.log("successfully removed peerId from localStorage");
                });
        }

        if (!this._socket) return;

        this._socket.onclose = null;
        this._socket.close();
        this._socket = null;
        Events.fire('ws-disconnected');
        this._isReconnect = true;
    }

    _onDisconnect() {
        console.log('WS: server disconnected');
        setTimeout(() => {
            this._isReconnect = true;
            Events.fire('ws-disconnected');
            this._scheduleReconnect();
        }, 100); //delay for 100ms to prevent flickering on page reload
    }

    // 指数退避重连：1s → 2s → 5s → 10s → 15s 封顶；连接成功后 _onOpen 重置
    _scheduleReconnect() {
        if (this._reconnectAttempts === undefined) this._reconnectAttempts = 0;
        const delays = [1000, 2000, 5000, 10000, 15000];
        const delay = delays[Math.min(this._reconnectAttempts, delays.length - 1)];
        this._reconnectAttempts++;
        this._reconnectTimer = setTimeout(() => this._connect(), delay);
    }

    _onVisibilityChange() {
        if (window.hiddenProperty) return;
        this._connect();
    }

    _isConnected() {
        return this._socket && this._socket.readyState === this._socket.OPEN;
    }

    _isConnecting() {
        return this._socket && this._socket.readyState === this._socket.CONNECTING;
    }

    _isOffline() {
        return !navigator.onLine;
    }

    _onError(e) {
        console.error(e);
    }

    _reconnect() {
        // 握手进行中不掐断 socket：否则报 "WebSocket is closed before the connection is established"，
        // 且旧 P2P 连接会原地残留。交给 onopen / onclose 自然收敛（失败时 onclose 会走退避重连）
        if (this._isConnecting()) return;
        if (this._isConnected()) {
            this._disconnect();
        }
        this._connect();
    }
}

class Peer {

    constructor(serverConnection, isCaller, peerId, roomType, roomId) {
        this._server = serverConnection;
        this._isCaller = isCaller;
        this._peerId = peerId;

        this._roomIds = {};
        this._updateRoomIds(roomType, roomId);

        this._filesQueue = [];
        this._busy = false;
        // 传输历史用：已发起请求的文件元信息（发送完成/被拒时上报）与已发出、等待对端确认的文本
        this._requestedFilesMeta = null;
        this._sentTextQueue = [];

        // evaluate auto accept
        this._evaluateAutoAccept();
    }

    sendJSON(message) {
        this._send(JSON.stringify(message));
    }

    // Is overwritten in expanding classes
    _send(message) {}

    sendDisplayName(displayName) {
        this.sendJSON({type: 'display-name-changed', displayName: displayName});
    }

    _isSameBrowser() {
        return BrowserTabsConnector.peerIsSameBrowser(this._peerId);
    }

    _isPaired() {
        return !!this._roomIds['secret'];
    }

    _getPairSecret() {
        return this._roomIds['secret'];
    }

    _regenerationOfPairSecretNeeded() {
        return this._getPairSecret() && this._getPairSecret().length !== 256
    }

    _getRoomTypes() {
        return Object.keys(this._roomIds);
    }

    _updateRoomIds(roomType, roomId) {
        const roomTypeIsSecret = roomType === "secret";
        const roomIdIsNotPairSecret = this._getPairSecret() !== roomId;

        // if peer is another browser tab, peer is not identifiable with roomSecret as browser tabs share all roomSecrets
        // -> do not delete duplicates and do not regenerate room secrets
        if (!this._isSameBrowser()
            && roomTypeIsSecret
            && this._isPaired()
            && roomIdIsNotPairSecret) {
            // multiple roomSecrets with same peer -> delete old roomSecret
            PersistentStorage
                .deleteRoomSecret(this._getPairSecret())
                .then(deletedRoomSecret => {
                    if (deletedRoomSecret) console.log("Successfully deleted duplicate room secret with same peer: ", deletedRoomSecret);
                });
        }

        this._roomIds[roomType] = roomId;

        if (!this._isSameBrowser()
            &&  roomTypeIsSecret
            &&  this._isPaired()
            &&  this._regenerationOfPairSecretNeeded()
            &&  this._isCaller) {
            // increase security by initiating the increase of the roomSecret length
            // from 64 chars (<v1.7.0) to 256 chars (v1.7.0+)
            console.log('RoomSecret is regenerated to increase security')
            Events.fire('regenerate-room-secret', this._getPairSecret());
        }
    }

    _removeRoomType(roomType) {
        delete this._roomIds[roomType];

        Events.fire('room-type-removed', {
            peerId: this._peerId,
            roomType: roomType
        });
    }

    _evaluateAutoAccept() {
        if (!this._isPaired()) {
            this._setAutoAccept(false);
            return;
        }

        PersistentStorage
            .getRoomSecretEntry(this._getPairSecret())
            .then(roomSecretEntry => {
                const autoAccept = roomSecretEntry
                    ? roomSecretEntry.entry.auto_accept
                    : false;
                this._setAutoAccept(autoAccept);
            })
            .catch(_ => {
                this._setAutoAccept(false);
            });
    }

    _setAutoAccept(autoAccept) {
        this._autoAccept = !this._isSameBrowser()
            ? autoAccept
            : false;
    }

    async requestFileTransfer(files) {
        let header = [];
        let totalSize = 0;
        let imagesOnly = true
        for (let i=0; i<files.length; i++) {
            Events.fire('set-progress', {peerId: this._peerId, progress: 0.8*i/files.length, status: 'prepare'})
            header.push({
                name: files[i].name,
                mime: files[i].type,
                size: files[i].size
            });
            totalSize += files[i].size;
            if (files[i].type.split('/')[0] !== 'image') imagesOnly = false;
        }

        Events.fire('set-progress', {peerId: this._peerId, progress: 0.8, status: 'prepare'})

        let dataUrl = '';
        if (files[0].type.split('/')[0] === 'image') {
            try {
                dataUrl = await getThumbnailAsDataUrl(files[0], 400, null, 0.9);
            } catch (e) {
                console.error(e);
            }
        }

        Events.fire('set-progress', {peerId: this._peerId, progress: 1, status: 'prepare'})

        this._filesRequested = files;
        this._requestedFilesMeta = { files: header, totalSize: totalSize };

        this.sendJSON({type: 'request',
            header: header,
            totalSize: totalSize,
            imagesOnly: imagesOnly,
            thumbnailDataUrl: dataUrl
        });
        Events.fire('set-progress', {peerId: this._peerId, progress: 0, status: 'wait'})
    }

    async sendFiles() {
        for (let i=0; i<this._filesRequested.length; i++) {
            this._filesQueue.push(this._filesRequested[i]);
        }
        this._filesRequested = null
        if (this._busy) return;
        this._dequeueFile();
    }

    _dequeueFile() {
        this._busy = true;
        const file = this._filesQueue.shift();
        this._sendFile(file);
    }

    async _sendFile(file) {
        this.sendJSON({
            type: 'header',
            size: file.size,
            name: file.name,
            mime: file.type
        });
        this._chunker = new FileChunker(file,
            chunk => this._send(chunk),
            offset => this._onPartitionEnd(offset));
        this._chunker.nextPartition();
    }

    _onPartitionEnd(offset) {
        this.sendJSON({ type: 'partition', offset: offset });
    }

    _onReceivedPartitionEnd(offset) {
        this.sendJSON({ type: 'partition-received', offset: offset });
    }

    _sendNextPartition() {
        if (!this._chunker || this._chunker.isFileEnd()) return;
        this._chunker.nextPartition();
    }

    _sendProgress(progress) {
        this.sendJSON({ type: 'progress', progress: progress });
    }

    _onMessage(message) {
        if (typeof message !== 'string') {
            this._onChunkReceived(message);
            return;
        }
        const messageJSON = JSON.parse(message);
        switch (messageJSON.type) {
            case 'request':
                this._onFilesTransferRequest(messageJSON);
                break;
            case 'header':
                this._onFileHeader(messageJSON);
                break;
            case 'partition':
                this._onReceivedPartitionEnd(messageJSON);
                break;
            case 'partition-received':
                this._sendNextPartition();
                break;
            case 'progress':
                this._onDownloadProgress(messageJSON.progress);
                break;
            case 'files-transfer-response':
                this._onFileTransferRequestResponded(messageJSON);
                break;
            case 'file-transfer-complete':
                this._onFileTransferCompleted();
                break;
            case 'message-transfer-complete':
                this._onMessageTransferCompleted();
                break;
            case 'text':
                this._onTextReceived(messageJSON);
                break;
            case 'display-name-changed':
                this._onDisplayNameChanged(messageJSON);
                break;
        }
    }

    _onFilesTransferRequest(request) {
        if (NetworkMode.isLanOnly() && this._lanVerified !== true) {
            // 仅局域网模式：连接路径尚未校验通过（或为 WS 中转）时拒绝接收文件
            this.sendJSON({type: 'files-transfer-response', accepted: false, reason: 'lan-not-verified'});
            return;
        }
        if (this._requestPending) {
            // Only accept one request at a time per peer
            this.sendJSON({type: 'files-transfer-response', accepted: false});
            return;
        }
        if (window.iOS && request.totalSize >= 200*1024*1024) {
            // iOS Safari can only put 400MB at once to memory.
            // Request to send them in chunks of 200MB instead:
            this.sendJSON({type: 'files-transfer-response', accepted: false, reason: 'ios-memory-limit'});
            return;
        }

        this._requestPending = request;

        // 统一接收：自动接收开关默认关（localStorage: auto_receive_files）。
        // 配对房间的 auto-accept 保留兼容；开启自动接收后无需逐条确认。
        if (!this._isSameBrowser() && (this._autoAccept || Peer.isAutoReceiveEnabled())) {
            this._respondToFileTransferRequest(true);
            return;
        }

        // default behavior: put request into receive inbox for per-item confirmation
        Events.fire('files-transfer-request', {
            request: request,
            peerId: this._peerId
        });
    }

    static isAutoReceiveEnabled() {
        try {
            return localStorage.getItem('auto_receive_files') === '1';
        } catch (e) {
            return false;
        }
    }

    _respondToFileTransferRequest(accepted) {
        this.sendJSON({type: 'files-transfer-response', accepted: accepted});
        if (accepted) {
            this._requestAccepted = this._requestPending;
            this._totalBytesReceived = 0;
            this._busy = true;
            this._filesReceived = [];
        }
        this._requestPending = null;
    }

    _onFileHeader(header) {
        if (this._requestAccepted && this._requestAccepted.header.length) {
            this._lastProgress = 0;
            this._digester = new FileDigester({size: header.size, name: header.name, mime: header.mime},
                this._requestAccepted.totalSize,
                this._totalBytesReceived,
                fileBlob => this._onFileReceived(fileBlob)
            );
        }
    }

    _abortTransfer() {
        Events.fire('set-progress', {peerId: this._peerId, progress: 1, status: 'wait'});
        Events.fire('notify-user', Localization.getTranslation("notifications.files-incorrect"));
        this._filesReceived = [];
        this._requestAccepted = null;
        this._digester = null;
        throw new Error("Received files differ from requested files. Abort!");
    }

    _onChunkReceived(chunk) {
        if(!this._digester || !(chunk.byteLength || chunk.size)) return;

        this._digester.unchunk(chunk);
        const progress = this._digester.progress;

        if (progress > 1) {
            this._abortTransfer();
        }

        this._onDownloadProgress(progress);

        // occasionally notify sender about our progress
        if (progress - this._lastProgress < 0.005 && progress !== 1) return;
        this._lastProgress = progress;
        this._sendProgress(progress);
    }

    _onDownloadProgress(progress) {
        Events.fire('set-progress', {peerId: this._peerId, progress: progress, status: 'transfer'});
    }

    async _onFileReceived(fileBlob) {
        const acceptedHeader = this._requestAccepted.header.shift();
        this._totalBytesReceived += fileBlob.size;

        this.sendJSON({type: 'file-transfer-complete'});

        const sameSize = fileBlob.size === acceptedHeader.size;
        const sameName = fileBlob.name === acceptedHeader.name
        if (!sameSize || !sameName) {
            this._abortTransfer();
        }

        // include for compatibility with 'Snapdrop & LanShare for Android' app
        Events.fire('file-received', fileBlob);

        this._filesReceived.push(fileBlob);
        if (!this._requestAccepted.header.length) {
            this._busy = false;
            Events.fire('set-progress', {peerId: this._peerId, progress: 0, status: 'process'});
            Events.fire('files-received', {peerId: this._peerId, files: this._filesReceived, imagesOnly: this._requestAccepted.imagesOnly, totalSize: this._requestAccepted.totalSize});
            this._filesReceived = [];
            this._requestAccepted = null;
        }
    }

    _onFileTransferCompleted() {
        this._chunker = null;
        if (!this._filesQueue.length) {
            this._busy = false;
            Events.fire('notify-user', Localization.getTranslation("notifications.file-transfer-completed"));
            // 发送侧文件传输历史：附带对端 id 与文件元信息（仅文件名/大小/类型）
            const meta = this._requestedFilesMeta;
            this._requestedFilesMeta = null;
            Events.fire('files-sent', {
                peerId: this._peerId,
                files: meta ? meta.files : [],
                totalSize: meta ? meta.totalSize : 0
            }); // used by 'Snapdrop & LanShare for Android' app
        }
        else {
            this._dequeueFile();
        }
    }

    _onFileTransferRequestResponded(message) {
        if (!message.accepted) {
            Events.fire('set-progress', {peerId: this._peerId, progress: 1, status: 'wait'});
            this._filesRequested = null;
            // 发送侧文件传输历史：对端拒绝（或 iOS 内存限制）
            const meta = this._requestedFilesMeta;
            this._requestedFilesMeta = null;
            if (meta) {
                Events.fire('files-send-failed', {
                    peerId: this._peerId,
                    files: meta.files,
                    totalSize: meta.totalSize,
                    reason: message.reason || 'declined'
                });
            }
            if (message.reason === 'ios-memory-limit') {
                Events.fire('notify-user', Localization.getTranslation("notifications.ios-memory-limit"));
            }
            return;
        }
        Events.fire('file-transfer-accepted');
        Events.fire('set-progress', {peerId: this._peerId, progress: 0, status: 'transfer'});
        this.sendFiles();
    }

    _onMessageTransferCompleted() {
        Events.fire('notify-user', Localization.getTranslation("notifications.message-transfer-completed"));
        // 发送侧文本传输历史：对端确认收到后记录
        const text = this._sentTextQueue.shift();
        if (text !== undefined) {
            Events.fire('text-sent', {peerId: this._peerId, text: text});
        }
    }

    sendText(text) {
        const unescaped = btoa(unescape(encodeURIComponent(text)));
        this._sentTextQueue.push(text);
        this.sendJSON({ type: 'text', text: unescaped });
    }

    _onTextReceived(message) {
        if (!message.text) return;
        const escaped = decodeURIComponent(escape(atob(message.text)));
        Events.fire('text-received', { text: escaped, peerId: this._peerId });
        this.sendJSON({ type: 'message-transfer-complete' });
    }

    _onDisplayNameChanged(message) {
        const displayNameHasChanged = this._displayName !== message.displayName

        if (message.displayName && displayNameHasChanged) {
            this._displayName = message.displayName;
        }

        Events.fire('peer-display-name-changed', {peerId: this._peerId, displayName: message.displayName});

        if (!displayNameHasChanged) return;
        Events.fire('notify-peer-display-name-changed', this._peerId);
    }
}

class RTCPeer extends Peer {

    constructor(serverConnection, isCaller, peerId, roomType, roomId, rtcConfig) {
        super(serverConnection, isCaller, peerId, roomType, roomId);

        this.rtcSupported = true;
        this.rtcConfig = rtcConfig;
        // 服务端下发的原始 RTC 配置（含 STUN）；仅局域网模式下实际建连时会去掉 iceServers
        this._serverRtcConfig = rtcConfig;

        this._conn = null;
        this._channel = null;
        this._pendingIce = [];
        this._connectTimer = null;
        this._iceRestartTimer = null;
        this._connectAttempt = 0;
        this._lastRestartAt = 0;
        this._remoteDescriptionSet = false;
        this._remoteFingerprint = null;
        this._candidateTypes = {host: 0, srflx: 0, prflx: 0, relay: 0};
        // 本端收集到的 host 候选里：真实 IP（数字地址）与 mDNS 匿名名（.local）各有多少个
        this._numericHostCandidates = 0;
        this._mdnsHostCandidates = 0;
        this._selectedCandidatePair = null;
        this._suspended = false;
        this._destroyed = false;
        // 仅局域网模式：选中候选对校验状态
        this._lanVerified = false;
        this._lanBlocked = false;       // 曾因检测到公网路径被断开：不自动重连，仅用户手动重试可恢复
        this._lanVerifyInProgress = false;
        this._lanVerifyTimer = null;
        this._lanVerifyDeadline = 0;

        Events.on('beforeunload', e => this._onBeforeUnload(e));
        Events.on('pagehide', _ => this._onPageHide());

        if (this._isCaller) {
            this._startAsCaller();
        } else {
            // 被动等待 caller 的 offer；超时未连通会上报直连失败
            this._armConnectTimeout();
        }
    }

    // caller 发起（或重建）一次全新连接：新 RTCPeerConnection + DataChannel + offer
    _startAsCaller() {
        this._suspended = false;
        this._lanBlocked = false;
        this._lanVerified = false;
        this._closeConnection();
        this._openConnection();
        this._openChannel();
        this._armConnectTimeout();
    }

    // 仅局域网模式下不提供 iceServers：浏览器不会向任何 STUN 服务器发请求，只收集 host 候选
    _getRtcConfig() {
        const base = this._serverRtcConfig || this.rtcConfig || {};
        if (!NetworkMode.isLanOnly()) return base;
        return {...base, iceServers: []};
    }

    _openConnection() {
        if (this._conn && this._conn.signalingState !== 'closed') return;
        this._conn = new RTCPeerConnection(this._getRtcConfig());
        this._remoteDescriptionSet = false;
        this._remoteFingerprint = null;
        this._candidateTypes = {host: 0, srflx: 0, prflx: 0, relay: 0};
        this._numericHostCandidates = 0;
        this._mdnsHostCandidates = 0;
        this._selectedCandidatePair = null;
        this._lanVerified = false;

        this._conn.onicecandidate = e => this._onIceCandidate(e);
        this._conn.onicecandidateerror = e => this._onIceCandidateError(e);
        this._conn.onconnectionstatechange = _ => this._onConnectionStateChange();
        this._conn.oniceconnectionstatechange = _ => this._onIceConnectionStateChange();
        this._conn.ondatachannel = e => this._onChannelOpened(e);
    }

    _openChannel() {
        if (!this._conn) return;

        const channel = this._conn.createDataChannel('data-channel', {
            ordered: true
        });
        channel.binaryType = 'arraybuffer';
        channel.onopen = e => this._onChannelOpened(e);
        channel.onclose = _ => this._onChannelClosed();
        channel.onerror = e => this._onError(e);
        this._channel = channel;

        this._conn
            .createOffer()
            .then(d => this._onDescription(d))
            .catch(e => this._onError(e));
    }

    _onDescription(description) {
        if (!this._conn) return;
        this._conn
            .setLocalDescription(description)
            .then(_ => {
                let outgoing = description;
                if (NetworkMode.isLanOnly() && outgoing && typeof outgoing.sdp === 'string') {
                    const sdp = LanPathVerifier.filterSdp(outgoing.sdp);
                    if (sdp !== outgoing.sdp) outgoing = {type: outgoing.type, sdp: sdp};
                }
                this._sendSignal({ sdp: outgoing });
            })
            .catch(e => this._onError(e));
    }

    _onIceCandidate(event) {
        if (!event.candidate) return;  // gathering 结束
        // 统计候选类型（host / srflx / prflx / relay），供诊断面板展示
        const candidateString = event.candidate.candidate || '';
        const match = / typ (\w+)/.exec(candidateString);
        const type = event.candidate.type || (match ? match[1] : 'unknown');
        if (this._candidateTypes[type] !== undefined) this._candidateTypes[type]++;
        if (type === 'host') {
            // mDNS 匿名候选形如 <uuid>.local：浏览器隐藏了真实内网 IP
            if (/\.local(?:\s|$)/.test(candidateString)) this._mdnsHostCandidates++;
            else this._numericHostCandidates++;
        }
        // 仅局域网模式：只外发 host 候选，srflx/prflx/relay 一律丢弃
        if (NetworkMode.isLanOnly() && type !== 'host') {
            console.log('RTC: lan-only mode drops non-host local candidate:', type);
            return;
        }
        this._sendSignal({ ice: event.candidate });
    }

    _onIceCandidateError(error) {
        // 单个 STUN 不可达（如线路超时）属常见情况，只记录不当作致命错误
        console.warn('RTC: ice candidate error', error && (error.errorText || error.errorCode || error));
    }

    onServerMessage(message) {
        if (message.sender && message.sender.id) this._peerId = message.sender.id;

        if (message.restart) {
            // 对端（responder）请求重试：caller 重建并发起
            if (this._isCaller) {
                console.log('RTC: remote requested retry with', this._peerId);
                this._connectAttempt = 0;
                this._startAsCaller();
            }
            return;
        }

        if (message.sdp) {
            this._onRemoteDescription(message.sdp).catch(e => this._onError(e));
        }
        else if (message.ice) {
            this._addIceCandidate(message.ice);
        }
    }

    async _onRemoteDescription(sdp) {
        if (this._destroyed) return;

        if (sdp.type === 'offer') {
            // glare 裁决：确定性角色下 caller 由 peerId 字典序唯一决定，正常不会双方同时 offer；
            // 若仍收到 offer：caller 保留自己的 offer 并忽略对方，responder 回滚本地 offer 后接受对方
            if (this._isCaller && this._conn && this._conn.signalingState === 'have-local-offer') {
                console.warn('RTC: glare detected with', this._peerId, '- caller keeps its own offer');
                return;
            }
            if (this._conn && this._conn.signalingState !== 'stable' && this._conn.signalingState !== 'closed') {
                try {
                    await this._conn.setLocalDescription({ type: 'rollback' });
                } catch (e) {
                    this._closeConnection();
                }
            }
            const incomingFingerprint = this._extractFingerprint(sdp.sdp);
            // 对端重建了新的 RTCPeerConnection（DTLS 指纹变化）→ 本地旧连接无法复用，必须重建
            if (this._conn && this._conn.signalingState !== 'closed' && this._remoteFingerprint
                && incomingFingerprint && incomingFingerprint !== this._remoteFingerprint) {
                console.log('RTC: remote fingerprint changed, rebuilding connection with', this._peerId);
                this._closeConnection();
            }
            if (!this._conn || this._conn.signalingState === 'closed') this._openConnection();
            this._remoteFingerprint = incomingFingerprint;
            this._connectAttempt = 0;
            this._armConnectTimeout();
        }

        if (!this._conn || this._conn.signalingState === 'closed') this._openConnection();

        let remoteDescription = sdp;
        if (NetworkMode.isLanOnly() && sdp && typeof sdp.sdp === 'string') {
            const sdpFiltered = LanPathVerifier.filterSdp(sdp.sdp);
            if (sdpFiltered !== sdp.sdp) remoteDescription = {type: sdp.type, sdp: sdpFiltered};
        }

        try {
            await this._conn.setRemoteDescription(remoteDescription);
        } catch (e) {
            // 例如过期的 answer / offer
            this._onError(e);
            return;
        }
        this._remoteDescriptionSet = true;

        const pending = this._pendingIce;
        this._pendingIce = [];
        for (const candidate of pending) {
            this._conn.addIceCandidate(candidate).catch(e => console.warn('RTC: addIceCandidate failed', e));
        }

        if (sdp.type === 'offer') {
            try {
                const answer = await this._conn.createAnswer();
                await this._conn.setLocalDescription(answer);
                this._sendSignal({ sdp: answer });
            } catch (e) {
                this._onError(e);
            }
        }
    }

    _addIceCandidate(candidateInit) {
        if (!candidateInit) return;
        // 仅局域网模式：远端候选只接受 host，srflx/prflx/relay 一律丢弃
        if (NetworkMode.isLanOnly() && !LanPathVerifier.isHostCandidateString(candidateInit.candidate || '')) {
            console.log('RTC: lan-only mode drops non-host remote candidate');
            return;
        }
        const candidate = new RTCIceCandidate(candidateInit);
        if (!this._conn || !this._remoteDescriptionSet) {
            this._pendingIce.push(candidate);
            return;
        }
        this._conn.addIceCandidate(candidate).catch(e => {
            // 重建 / 重新协商期间旧连接的迟到候选，忽略即可
            console.warn('RTC: addIceCandidate failed', e);
        });
    }

    _onChannelOpened(event) {
        const channel = event.channel || event.target;
        if (this._destroyed) {
            try { channel.close(); } catch (e) {}
            return;
        }
        if (this._channel && channel !== this._channel && this._channel.readyState === 'open') {
            // 已有可用通道，忽略重复打开
            try { channel.close(); } catch (e) {}
            return;
        }
        console.log('RTC: channel opened with', this._peerId);
        channel.binaryType = 'arraybuffer';
        channel.onmessage = e => this._onMessage(e.data);
        channel.onclose = _ => this._onChannelClosed();
        channel.onerror = e => this._onError(e);
        this._channel = channel;
        this._connectAttempt = 0;
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
        clearTimeout(this._iceRestartTimer);
        this._iceRestartTimer = null;

        if (NetworkMode.isLanOnly()) {
            // 仅局域网模式：候选过滤只能保证交换到的地址来自局域网；通道打开后再校验浏览器实际选中的
            // 候选对地址，校验通过前不宣布 connected，也不允许发起/接收传输。
            this._lanVerified = false;
            this._emitState('verifying');
            this._startLanVerification();
            return;
        }

        this._completeConnection();
    }

    _completeConnection() {
        this._connectAttempt = 0;
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
        clearTimeout(this._iceRestartTimer);
        this._iceRestartTimer = null;
        this._emitState('connected');
        this._collectCandidateStats();
        Events.fire('peer-connected', {peerId: this._peerId, connectionHash: this.getConnectionHash()});
    }

    // 仅局域网模式：轮询 getStats 读取当前选中的候选对，直到拿到结果或超时（超时按不安全处理）
    _startLanVerification() {
        if (this._destroyed || this._lanBlocked) return;
        if (this._lanVerifyInProgress) return;
        if (!this._channel || this._channel.readyState !== 'open') return;
        this._lanVerifyInProgress = true;
        this._lanVerifyDeadline = Date.now() + 3000;
        clearTimeout(this._lanVerifyTimer);
        const conn = this._conn;

        const attempt = async () => {
            this._lanVerifyTimer = null;
            if (this._destroyed || this._conn !== conn || this._lanBlocked) {
                this._lanVerifyInProgress = false;
                return;
            }
            if (!this._channel || this._channel.readyState !== 'open') {
                this._lanVerifyInProgress = false;
                return;
            }
            let pair = null;
            try {
                pair = await this._readSelectedPair(conn);
            } catch (e) {
                console.warn('RTC: getStats failed during lan verification', e);
            }
            if (this._destroyed || this._conn !== conn || this._lanBlocked) {
                this._lanVerifyInProgress = false;
                return;
            }
            if (pair) {
                const check = LanPathVerifier.verifyPair(pair);
                if (check.ok) {
                    this._lanVerifyInProgress = false;
                    this._selectedCandidatePair = pair;
                    this._lanVerified = true;
                    Events.fire('peer-lan-verified', {
                        peerId: this._peerId,
                        selectedPair: pair,
                        sharedGua64: !!check.sharedGua64
                    });
                    this._completeConnection();
                    return;
                }
                this._lanVerifyInProgress = false;
                this._onLanBlocked(pair, check.reason);
                return;
            }
            if (Date.now() >= this._lanVerifyDeadline) {
                this._lanVerifyInProgress = false;
                this._onLanBlocked(null, 'no-selected-pair');
                return;
            }
            this._lanVerifyTimer = setTimeout(attempt, 150);
        };
        attempt();
    }

    // 校验不通过：立即断开连接并标记为受阻（不自动重连、不 ICE restart；只有用户手动重试或切换模式才会重建）
    _onLanBlocked(pair, detail) {
        if (this._destroyed) return;
        this._lanVerified = false;
        this._lanBlocked = true;
        this._lanVerifyInProgress = false;
        clearTimeout(this._lanVerifyTimer);
        this._lanVerifyTimer = null;
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
        clearTimeout(this._iceRestartTimer);
        this._iceRestartTimer = null;
        this._selectedCandidatePair = pair;
        console.warn('RTC: lan-only verification blocked connection to', this._peerId, detail, pair);
        this._closeConnection();
        const hidden = this._isLocalAddressHidden();
        this._emitState('failed', {reason: 'public-path-blocked', localAddressHidden: hidden});
        Events.fire('peer-lan-blocked', {peerId: this._peerId, reason: detail, selectedPair: pair});
        Events.fire('peer-connection-failed', {peerId: this._peerId, reason: 'public-path-blocked', isCaller: this._isCaller, localAddressHidden: hidden});
    }

    // 本端是否没有拿到任何真实 IP 的 host 候选（只有 .local 匿名候选，或完全没有 host 候选，如 Safari 未授权）。
    // 这种情况下几乎必然是浏览器隐藏了局域网地址，提示用户可授权本地网络访问后重试。
    _isLocalAddressHidden() {
        return this._numericHostCandidates === 0;
    }

    _onMessage(message) {
        if (typeof message === 'string') {
            console.log('RTC:', JSON.parse(message));
        }
        super._onMessage(message);
    }

    _extractFingerprint(sdp) {
        if (!sdp) return null;
        const match = /^a=fingerprint:(.+)$/m.exec(sdp);
        return match ? match[1].trim() : null;
    }

    getConnectionHash() {
        const localSdp = this._conn && this._conn.localDescription && this._conn.localDescription.sdp;
        const remoteSdp = this._conn && this._conn.remoteDescription && this._conn.remoteDescription.sdp;
        const localFingerprint = this._extractFingerprint(localSdp) || "";
        const remoteFingerprint = this._extractFingerprint(remoteSdp) || "";
        const combinedFingerprints = this._isCaller
            ? localFingerprint + remoteFingerprint
            : remoteFingerprint + localFingerprint;
        let hash = cyrb53(combinedFingerprints).toString();
        while (hash.length < 16) {
            hash = "0" + hash;
        }
        return hash;
    }

    _onBeforeUnload(e) {
        if (this._busy) {
            e.preventDefault();
            return Localization.getTranslation("notifications.unfinished-transfers-warning");
        }
    }

    _onPageHide() {
        if (!this._conn && !this._channel) return;
        this._disconnect();
    }

    // 页面卸载：关闭底层连接并通知 UI
    _disconnect() {
        this._closeConnection();
        Events.fire('peer-disconnected', this._peerId);
    }

    // 对端离开或本地移除该设备：彻底清理，不再重建
    destroy() {
        this._destroyed = true;
        this._closeConnection();
    }

    // 信令断开：关闭旧 P2P 但保留条目（等待信令重连后的 peers / peer-joined 触发 refresh）
    suspend() {
        if (this._destroyed) return;
        this._suspended = true;
        this._closeConnection();
        this._emitState('suspended');
    }

    _closeConnection() {
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
        clearTimeout(this._iceRestartTimer);
        this._iceRestartTimer = null;
        clearTimeout(this._lanVerifyTimer);
        this._lanVerifyTimer = null;
        this._lanVerifyInProgress = false;
        if (this._channel) {
            this._channel.onopen = null;
            this._channel.onclose = null;
            this._channel.onerror = null;
            this._channel.onmessage = null;
            try { this._channel.close(); } catch (e) {}
            this._channel = null;
        }
        if (this._conn) {
            this._conn.onicecandidate = null;
            this._conn.onicecandidateerror = null;
            this._conn.onconnectionstatechange = null;
            this._conn.oniceconnectionstatechange = null;
            this._conn.ondatachannel = null;
            try { this._conn.close(); } catch (e) {}
            this._conn = null;
        }
        this._pendingIce = [];
        this._remoteDescriptionSet = false;
        this._remoteFingerprint = null;
    }

    _onChannelClosed() {
        console.log('RTC: channel closed', this._peerId);
        this._channel = null;
        if (this._destroyed) return;
        if (this._lanBlocked) return; // 局域网校验不通过已主动断开：不自动重连
        this._emitState('channel-closed');
        if (this._isCaller) {
            // caller 主动重建（保留条目与 UI，通道再次打开后会重新触发 peer-connected）
            this._connectAttempt = 0;
            this._startAsCaller();
        } else {
            // responder 等待 caller 重建后的 offer，超时兜底
            this._armConnectTimeout();
        }
    }

    _onConnectionStateChange() {
        if (!this._conn || this._destroyed) return;
        const state = this._conn.connectionState;
        console.log('RTC: state changed:', state);
        if (state === 'connected') {
            if (NetworkMode.isLanOnly() && !this._lanVerified) {
                // 仅局域网模式：等 _onChannelOpened → _startLanVerification 校验通过后再宣布 connected
                this._collectCandidateStats();
                return;
            }
            this._connectAttempt = 0;
            clearTimeout(this._connectTimer);
            this._connectTimer = null;
            clearTimeout(this._iceRestartTimer);
            this._iceRestartTimer = null;
            this._emitState('connected');
            this._collectCandidateStats();
        }
        else if (state === 'disconnected') {
            if (this._lanBlocked) return;
            this._emitState('disconnected');
            if (this._isCaller) this._scheduleIceRestart('disconnected');
        }
        else if (state === 'failed') {
            if (this._lanBlocked) return;
            this._emitState('failed', {localAddressHidden: this._isLocalAddressHidden()});
            this._handleFailure('failed');
        }
    }

    _onIceConnectionStateChange() {
        if (!this._conn || this._destroyed) return;
        const state = this._conn.iceConnectionState;
        switch (state) {
            case 'connected':
            case 'completed':
                this._collectCandidateStats();
                break;
            case 'failed':
                this._handleFailure('ice-failed');
                break;
            default:
                console.log('ICE Gathering', state);
        }
    }

    _armConnectTimeout() {
        clearTimeout(this._connectTimer);
        this._connectTimer = setTimeout(() => {
            this._connectTimer = null;
            if (this._destroyed || this._isConnected()) return;
            console.warn('RTC: connect timeout with', this._peerId);
            this._handleFailure('timeout');
        }, 10000);
    }

    _scheduleIceRestart(reason) {
        clearTimeout(this._iceRestartTimer);
        this._iceRestartTimer = setTimeout(() => {
            this._iceRestartTimer = null;
            if (this._destroyed || this._isConnected()) return;
            this._handleFailure(reason);
        }, 2000);
    }

    _handleFailure(reason) {
        if (this._destroyed || this._lanBlocked) return;
        // connectionState 与 iceConnectionState 可能几乎同时报 failed，去重
        if (Date.now() - this._lastRestartAt < 1000) return;
        this._connectAttempt++;
        if (this._isCaller && this._connectAttempt <= 2) {
            this._lastRestartAt = Date.now();
            console.warn(`RTC: ${reason} with ${this._peerId}, ICE restart attempt ${this._connectAttempt}`);
            this._iceRestart();
            this._armConnectTimeout();
            return;
        }
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
        const hidden = this._isLocalAddressHidden();
        this._emitState('failed', {reason: reason, localAddressHidden: hidden});
        Events.fire('peer-connection-failed', {peerId: this._peerId, reason: reason, isCaller: this._isCaller, localAddressHidden: hidden});
    }

    _iceRestart() {
        if (!this._conn || this._conn.signalingState === 'closed' || !this._remoteDescriptionSet) {
            // 还没完成过首次协商：重建连接从头来（仅 caller 可发起）
            if (this._isCaller) {
                this._closeConnection();
                this._startAsCaller();
            }
            return;
        }
        this._conn
            .createOffer({iceRestart: true})
            .then(d => this._onDescription(d))
            .catch(e => this._onError(e));
    }

    _onError(error) {
        console.error(error);
        Events.fire('peer-connection-error', {peerId: this._peerId, error: String((error && error.message) || error)});
    }

    _emitState(state, extra = {}) {
        Events.fire('peer-connection-state', {
            peerId: this._peerId,
            state: state,
            isCaller: this._isCaller,
            candidateTypes: {...this._candidateTypes},
            selectedPair: this._selectedCandidatePair,
            ...extra
        });
    }

    async _collectCandidateStats() {
        if (!this._conn || this._destroyed) return;
        const conn = this._conn;
        const apply = (selectedPair) => {
            if (this._conn !== conn || this._destroyed) return false;
            this._selectedCandidatePair = selectedPair;
            Events.fire('peer-connection-stats', {
                peerId: this._peerId,
                candidateTypes: {...this._candidateTypes},
                selectedPair: selectedPair
            });
            if (selectedPair && (selectedPair.localType === 'relay' || selectedPair.remoteType === 'relay')) {
                console.warn('RTC: relay candidate selected with', this._peerId, '(not a direct connection)');
                Events.fire('peer-relay-detected', {peerId: this._peerId, selectedPair: selectedPair});
            }
            // 仅局域网模式：已校验通过的连接若路径发生变化（如 ICE restart 后切到公网），重新校验并断开
            if (NetworkMode.isLanOnly() && this._lanVerified && selectedPair) {
                const check = LanPathVerifier.verifyPair(selectedPair);
                if (!check.ok) {
                    this._onLanBlocked(selectedPair, check.reason);
                }
            }
            return true;
        };
        try {
            const pair = await this._readSelectedPair(conn);
            if (pair) {
                apply(pair);
                return;
            }
            // 连接刚建立时 candidate-pair 可能尚未 nominated：稍后补采一次
            setTimeout(async () => {
                if (this._conn !== conn || this._destroyed) return;
                try {
                    const retryPair = await this._readSelectedPair(conn);
                    if (retryPair) apply(retryPair);
                } catch (e) {
                    console.warn('RTC: getStats failed', e);
                }
            }, 800);
        } catch (e) {
            console.warn('RTC: getStats failed', e);
        }
    }

    async _readSelectedPair(conn) {
        const stats = await conn.getStats();
        const candidates = {};
        const pairs = {};
        let selectedId = null;
        let pair = null;
        stats.forEach(report => {
            if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
                candidates[report.id] = report;
            } else if (report.type === 'candidate-pair') {
                pairs[report.id] = report;
            } else if (report.type === 'transport' && report.selectedCandidatePairId) {
                selectedId = report.selectedCandidatePairId;
            }
        });
        stats.forEach(report => {
            if (report.type !== 'candidate-pair') return;
            if (report.selected || (report.nominated && report.state === 'succeeded')) pair = report;
        });
        if (!pair && selectedId) pair = pairs[selectedId];
        if (!pair) return null;
        const local = candidates[pair.localCandidateId];
        const remote = candidates[pair.remoteCandidateId];
        return {
            localType: local ? local.candidateType : null,
            remoteType: remote ? remote.candidateType : null,
            localProtocol: local ? local.protocol : null,
            remoteProtocol: remote ? remote.protocol : null,
            localAddress: local ? (local.address || null) : null,
            remoteAddress: remote ? (remote.address || null) : null,
            localPort: local ? (local.port || null) : null,
            remotePort: remote ? (remote.port || null) : null
        };
    }

    getDiagnostics() {
        return {
            peerId: this._peerId,
            isCaller: this._isCaller,
            connectionState: this._conn ? this._conn.connectionState : 'closed',
            iceConnectionState: this._conn ? this._conn.iceConnectionState : 'closed',
            signalingState: this._conn ? this._conn.signalingState : 'closed',
            candidateTypes: {...this._candidateTypes},
            numericHostCandidates: this._numericHostCandidates,
            mdnsHostCandidates: this._mdnsHostCandidates,
            localAddressHidden: this._isLocalAddressHidden(),
            selectedPair: this._selectedCandidatePair,
            attempts: this._connectAttempt,
            suspended: this._suspended,
            networkMode: NetworkMode.get(),
            lanVerified: this._lanVerified,
            lanBlocked: this._lanBlocked
        };
    }

    _send(message) {
        if (!this._channel || this._channel.readyState !== 'open') {
            console.warn('RTC: data channel to', this._peerId, 'is not open, message dropped');
            Events.fire('peer-send-dropped', {peerId: this._peerId});
            return false;
        }
        try {
            this._channel.send(message);
            return true;
        } catch (e) {
            this._onError(e);
            return false;
        }
    }

    _sendSignal(signal) {
        signal.type = 'signal';
        signal.to = this._peerId;
        signal.roomType = this._getRoomTypes()[0];
        signal.roomId = this._roomIds[this._getRoomTypes()[0]];
        this._server.send(signal);
    }

    // 信令层告知该设备（重新）进入房间，或传输网络模式切换：清理旧连接后重建（caller 立即发起，responder 等待 offer）
    refresh() {
        if (this._destroyed) return;
        this._suspended = false;
        this._connectAttempt = 0;
        this._lanBlocked = false;
        this._lanVerified = false;
        this._closeConnection();
        if (this._isCaller) {
            this._startAsCaller();
        } else {
            this._armConnectTimeout();
        }
    }

    // 用户点击“重试”：caller 直接重建；responder 清理后请 caller 重建
    retry() {
        if (this._destroyed) return;
        console.log('RTC: manual retry with', this._peerId);
        this._connectAttempt = 0;
        if (this._isCaller) {
            this.refresh();
        } else {
            this.refresh();
            this._sendSignal({restart: true});
        }
    }

    _isConnected() {
        const open = !!this._channel && this._channel.readyState === 'open';
        if (!open) return false;
        // 仅局域网模式：路径校验通过前的通道不算“已连接”，发送/接收都会被拦下
        return !NetworkMode.isLanOnly() || this._lanVerified === true;
    }

    _isConnecting() {
        return !!this._channel && this._channel.readyState === 'connecting';
    }

    sendDisplayName(displayName) {
        if (!this._isConnected()) return;
        super.sendDisplayName(displayName);
    }
}

class WSPeer extends Peer {

    constructor(serverConnection, isCaller, peerId, roomType, roomId) {
        super(serverConnection, isCaller, peerId, roomType, roomId);

        this.rtcSupported = false;

        if (!this._isCaller) return; // we will listen for a caller
        this._sendSignal();
    }

    _send(chunk) {
        this.sendJSON({
            type: 'ws-chunk',
            chunk: arrayBufferToBase64(chunk)
        });
    }

    sendJSON(message) {
        message.to = this._peerId;
        message.roomType = this._getRoomTypes()[0];
        message.roomId = this._roomIds[this._getRoomTypes()[0]];
        this._server.send(message);
    }

    _sendSignal(connected = false) {
        this.sendJSON({type: 'signal', connected: connected});
    }

    onServerMessage(message) {
        this._peerId = message.sender.id;
        Events.fire('peer-connected', {peerId: message.sender.id, connectionHash: this.getConnectionHash()})
        if (message.connected) return;
        this._sendSignal(true);
    }

    getConnectionHash() {
        // Todo: implement SubtleCrypto asymmetric encryption and create connectionHash from public keys
        return "";
    }

    // 信令层告知该设备（重新）进入房间：ws-fallback 无 P2P 连接可重建
    refresh() {}

    suspend() {}
}

class PeersManager {

    constructor(serverConnection) {
        this.peers = {};
        this._server = serverConnection;
        Events.on('signal', e => this._onMessage(e.detail));
        Events.on('peers', e => this._onPeers(e.detail));
        Events.on('files-selected', e => this._onFilesSelected(e.detail));
        Events.on('respond-to-files-transfer-request', e => this._onRespondToFileTransferRequest(e.detail))
        Events.on('send-text', e => this._onSendText(e.detail));
        Events.on('peer-left', e => this._onPeerLeft(e.detail));
        Events.on('peer-joined', e => this._onPeerJoined(e.detail));
        Events.on('peer-connected', e => this._onPeerConnected(e.detail.peerId));
        Events.on('peer-disconnected', e => this._onPeerDisconnected(e.detail));

        // this device closes connection
        Events.on('room-secrets-deleted', e => this._onRoomSecretsDeleted(e.detail));
        Events.on('leave-public-room', e => this._onLeavePublicRoom(e.detail));

        // peer closes connection
        Events.on('secret-room-deleted', e => this._onSecretRoomDeleted(e.detail));

        Events.on('room-secret-regenerated', e => this._onRoomSecretRegenerated(e.detail));
        Events.on('display-name', e => this._onDisplayName(e.detail.displayName));
        Events.on('self-display-name-changed', e => this._notifyPeersDisplayNameChanged(e.detail));
        Events.on('notify-peer-display-name-changed', e => this._notifyPeerDisplayNameChanged(e.detail));
        Events.on('auto-accept-updated', e => this._onAutoAcceptUpdated(e.detail.roomSecret, e.detail.autoAccept));
        Events.on('ws-disconnected', _ => this._onWsDisconnected());
        Events.on('ws-relay', e => this._onWsRelay(e.detail));
        Events.on('ws-config', e => this._onWsConfig(e.detail));
        Events.on('network-mode-changed', e => this._onNetworkModeChanged(e.detail && e.detail.mode));
        Events.on('retry-peer-connection', e => this._onRetryPeerConnection(e.detail.peerId));
        Events.on('request-local-network-access', e => this._onRequestLocalNetworkAccess(e.detail && e.detail.peerId));
        Events.on('peer-send-dropped', _ => {
            Events.fire('notify-user', Localization.getTranslation('notifications.peer-send-dropped'));
        });
    }

    _onWsConfig(wsConfig) {
        this._wsConfig = wsConfig;
    }

    // 切换传输网络模式：重建全部 P2P 连接，让新模式的候选过滤 / 路径校验立即生效
    // （调用方 RoomDialog 已保证传输进行中不会触发切换）
    _onNetworkModeChanged(mode) {
        console.log('PeersManager: network mode changed to', mode, '- rebuilding peer connections');
        for (const peerId in this.peers) {
            const peer = this.peers[peerId];
            if (peer && typeof peer.refresh === 'function') {
                peer.refresh();
            }
        }
    }

    // 确定性角色：双方按 peerId 字典序决定，小者为 caller。与加入顺序无关，重连/刷新后保持不变，消除 glare
    _isCallerFor(peerId) {
        const myPeerId = this._server._peerId || sessionStorage.getItem('peer_id');
        return !!myPeerId && myPeerId < peerId;
    }

    _onMessage(message) {
        const peerId = message.sender.id;
        if (!this.peers[peerId]) return;
        this.peers[peerId].onServerMessage(message);
    }

    _onRetryPeerConnection(peerId) {
        const peer = this.peers[peerId];
        if (peer && typeof peer.retry === 'function') peer.retry();
    }

    // 用户点击“授权本地网络并重试”：借用一次纯音频 getUserMedia 让浏览器放开真实局域网 IP 候选，
    // 授权后立即停轨（不录音），并重建所有尚未连通的设备连接。
    async _onRequestLocalNetworkAccess(peerId) {
        const result = await LocalAddressPermission.request();
        if (!result.granted) {
            const key = result.supported ? 'notifications.local-network-denied' : 'notifications.local-network-unsupported';
            Events.fire('notify-user', Localization.getTranslation(key));
            return;
        }
        const targets = [];
        for (const id in this.peers) {
            const peer = this.peers[id];
            if (!peer || typeof peer.retry !== 'function') continue;
            const connected = typeof peer._isConnected === 'function' && peer._isConnected();
            if (!connected) targets.push(id);
        }
        if (peerId && this.peers[peerId] && !targets.includes(peerId)) targets.push(peerId);
        targets.forEach(id => Events.fire('retry-peer-connection', {peerId: id}));
        Events.fire('notify-user', Localization.getTranslation('notifications.local-network-granted'));
    }

    _refreshPeer(peerId, roomType, roomId) {
        if (!this._peerExists(peerId)) return false;

        const peer = this.peers[peerId];
        const roomTypesDiffer = Object.keys(peer._roomIds)[0] !== roomType;
        const roomIdsDiffer = peer._roomIds[roomType] !== roomId;

        // if roomType or roomId for roomType differs peer is already connected
        // -> only update roomSecret and reevaluate auto accept
        if (roomTypesDiffer || roomIdsDiffer) {
            peer._updateRoomIds(roomType, roomId);
            peer._evaluateAutoAccept();
            // 若此前因信令断开被 suspend（连接已关闭），换到新房间后需要重建
            if (peer._suspended && typeof peer.refresh === 'function') peer.refresh();

            return true;
        }

        peer.refresh();

        return true;
    }

    _createOrRefreshPeer(peerId, roomType, roomId, rtcSupported) {
        if (this._peerExists(peerId)) {
            this._refreshPeer(peerId, roomType, roomId);
            return;
        }

        const isCaller = this._isCallerFor(peerId);
        if (window.isRtcSupported && rtcSupported) {
            this.peers[peerId] = new RTCPeer(this._server, isCaller, peerId, roomType, roomId, this._wsConfig.rtcConfig);
        }
        else if (this._wsConfig.wsFallback) {
            this.peers[peerId] = new WSPeer(this._server, isCaller, peerId, roomType, roomId);
        }
        else {
            console.warn("Websocket fallback is not activated on this instance.\n" +
                "Activate WebRTC in this browser or ask the admin of this instance to activate the websocket fallback.")
        }
    }

    _onPeerJoined(message) {
        this._createOrRefreshPeer(message.peer.id, message.roomType, message.roomId, message.peer.rtcSupported);
    }

    _onPeers(message) {
        // 信令层的房间成员是权威列表：不在列表里的本地设备条目应移除（离线期间已离开）
        const present = new Set(message.peers.map(peer => peer.id));
        for (const peerId in this.peers) {
            if (present.has(peerId)) continue;
            const peer = this.peers[peerId];
            if (peer._roomIds && peer._roomIds[message.roomType] !== undefined) {
                this._disconnectOrRemoveRoomTypeByPeerId(peerId, message.roomType);
            }
        }
        message.peers.forEach(peer => {
            this._createOrRefreshPeer(peer.id, message.roomType, message.roomId, peer.rtcSupported);
        });
    }

    _onWsRelay(message) {
        if (!this._wsConfig.wsFallback) return;

        const messageJSON = JSON.parse(message);
        if (messageJSON.type === 'ws-chunk') message = base64ToArrayBuffer(messageJSON.chunk);
        this.peers[messageJSON.sender.id]._onMessage(message);
    }

    _onRespondToFileTransferRequest(detail) {
        this.peers[detail.to]._respondToFileTransferRequest(detail.accepted);
    }

    _onFilesSelected(message) {
        const peerId = message.to;
        let files;
        try {
            files = mime.addMissingMimeTypesToFiles([...message.files]);
        } catch (e) {
            files = [...message.files];
        }
        (async () => {
            const ready = await this._waitForPeerConnected(peerId);
            if (!ready) {
                // 发送侧传输历史：未等到直连，记录一条“未送达”
                Events.fire('send-timeout', {
                    peerId: peerId,
                    kind: 'files',
                    files: files.map(file => ({name: file.name, size: file.size, mime: file.type})),
                    totalSize: files.reduce((sum, file) => sum + (file.size || 0), 0),
                    reason: this.peers[peerId] ? 'timeout' : 'peer-unavailable'
                });
                return;
            }
            const peer = this.peers[peerId];
            if (!peer) return;
            await peer.requestFileTransfer(files);
        })();
    }

    _onSendText(message) {
        const peerId = message.to;
        (async () => {
            const ready = await this._waitForPeerConnected(peerId);
            if (!ready) {
                // 发送侧传输历史：文本未送达
                Events.fire('send-timeout', {
                    peerId: peerId,
                    kind: 'text',
                    text: message.text,
                    reason: this.peers[peerId] ? 'timeout' : 'peer-unavailable'
                });
                return;
            }
            const peer = this.peers[peerId];
            if (!peer) return;
            peer.sendText(message.text);
        })();
    }

    // 等待指定设备 DataChannel 就绪（最多 timeoutMs，默认 20s）。
    // 设备还在房间但尚未直连时，发送动作排队等待而不是直接丢弃。
    _waitForPeerConnected(peerId, timeoutMs = 20000) {
        const peer = this.peers[peerId];
        if (!peer) {
            Events.fire('peer-send-timeout', {peerId: peerId, reason: 'peer-unavailable'});
            Events.fire('notify-user', Localization.getTranslation('notifications.peer-not-available'));
            return Promise.resolve(false);
        }
        if (typeof peer._isConnected === 'function' && peer._isConnected()) {
            return Promise.resolve(true);
        }
        Events.fire('peer-send-waiting', {peerId: peerId});
        Events.fire('notify-user', Localization.getTranslation('notifications.waiting-for-peer-connection'));
        return new Promise(resolve => {
            let settled = false;
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                Events.off('peer-connected', onConnected);
                Events.off('peer-disconnected', onRemoved);
                resolve(ok);
            };
            const onConnected = e => {
                if (e.detail && e.detail.peerId === peerId) finish(true);
            };
            const onRemoved = e => {
                if (e.detail === peerId) finish(false);
            };
            Events.on('peer-connected', onConnected);
            Events.on('peer-disconnected', onRemoved);
            const timer = setTimeout(() => {
                if (settled) return;
                finish(false);
                Events.fire('peer-send-timeout', {peerId: peerId, reason: 'timeout'});
                Events.fire('notify-user', Localization.getTranslation('notifications.peer-connection-timeout'));
            }, timeoutMs);
        });
    }

    _onPeerLeft(message) {
        if (this._peerExists(message.peerId) && this._webRtcSupported(message.peerId)) {
            console.log('WSPeer left:', message.peerId);
        }
        if (message.disconnect === true) {
            // if user actively disconnected from LanShare server, disconnect all peer to peer connections immediately
            this._disconnectOrRemoveRoomTypeByPeerId(message.peerId, message.roomType);

            // If no peers are connected anymore, we can safely assume that no other tab on the same browser is connected:
            // Tidy up peerIds in localStorage
            if (Object.keys(this.peers).length === 0) {
                BrowserTabsConnector
                    .removeOtherPeerIdsFromLocalStorage()
                    .then(peerIds => {
                        if (!peerIds) return;
                        console.log("successfully removed other peerIds from localStorage");
                    });
            }
        }
    }

    _onPeerConnected(peerId) {
        this._notifyPeerDisplayNameChanged(peerId);
    }

    _peerExists(peerId) {
        return !!this.peers[peerId];
    }

    _webRtcSupported(peerId) {
        return this.peers[peerId].rtcSupported
    }

    _onWsDisconnected() {
        for (const peerId in this.peers) {
            if (this._webRtcSupported(peerId)) {
                // 信令断开：关闭旧 P2P 连接但保留条目（UI 保留设备），待信令重连后由 peers / peer-joined 触发 refresh() 重建
                this.peers[peerId].suspend();
            } else {
                Events.fire('peer-disconnected', peerId);
            }
        }
    }

    _onPeerDisconnected(peerId) {
        const peer = this.peers[peerId];
        delete this.peers[peerId];
        if (!peer) return;
        if (typeof peer.destroy === 'function') {
            peer.destroy();
        } else {
            if (peer._channel) peer._channel.onclose = null;
            if (peer._conn) peer._conn.close();
        }
        peer._busy = false;
        peer._roomIds = {};
    }

    _onRoomSecretsDeleted(roomSecrets) {
        for (let i=0; i<roomSecrets.length; i++) {
            this._disconnectOrRemoveRoomTypeByRoomId('secret', roomSecrets[i]);
        }
    }

    _onLeavePublicRoom(publicRoomId) {
        this._disconnectOrRemoveRoomTypeByRoomId('public-id', publicRoomId);
    }

    _onSecretRoomDeleted(roomSecret) {
        this._disconnectOrRemoveRoomTypeByRoomId('secret', roomSecret);
    }

    _disconnectOrRemoveRoomTypeByRoomId(roomType, roomId) {
        const peerIds = this._getPeerIdsFromRoomId(roomId);

        if (!peerIds.length) return;

        for (let i=0; i<peerIds.length; i++) {
            this._disconnectOrRemoveRoomTypeByPeerId(peerIds[i], roomType);
        }
    }

    _disconnectOrRemoveRoomTypeByPeerId(peerId, roomType) {
        const peer = this.peers[peerId];

        if (!peer) return;

        if (peer._getRoomTypes().length > 1) {
            peer._removeRoomType(roomType);
        }
        else {
            Events.fire('peer-disconnected', peerId);
        }
    }

    _onRoomSecretRegenerated(message) {
        PersistentStorage
            .updateRoomSecret(message.oldRoomSecret, message.newRoomSecret)
            .then(_ => {
                console.log("successfully regenerated room secret");
                Events.fire("room-secrets", [message.newRoomSecret]);
            })
    }

    _notifyPeersDisplayNameChanged(newDisplayName) {
        this._displayName = newDisplayName ? newDisplayName : this._originalDisplayName;
        for (const peerId in this.peers) {
            this._notifyPeerDisplayNameChanged(peerId);
        }
    }

    _notifyPeerDisplayNameChanged(peerId) {
        const peer = this.peers[peerId];
        if (!peer) return;
        this.peers[peerId].sendDisplayName(this._displayName);
    }

    _onDisplayName(displayName) {
        this._originalDisplayName = displayName;
        // if the displayName has not been changed (yet) set the displayName to the original displayName
        if (!this._displayName) this._displayName = displayName;
    }

    _onAutoAcceptUpdated(roomSecret, autoAccept) {
        const peerId = this._getPeerIdsFromRoomId(roomSecret)[0];

        if (!peerId) return;

        this.peers[peerId]._setAutoAccept(autoAccept);
    }

    _getPeerIdsFromRoomId(roomId) {
        if (!roomId) return [];

        let peerIds = []
        for (const peerId in this.peers) {
            const peer = this.peers[peerId];

            // peer must have same roomId.
            if (Object.values(peer._roomIds).includes(roomId)) {
                peerIds.push(peer._peerId);
            }
        }
        return peerIds;
    }

    // 供诊断面板使用：每台设备的连接状态、候选类型、选中的候选对
    getPeersDiagnostics() {
        const peers = {};
        for (const peerId in this.peers) {
            const peer = this.peers[peerId];
            peers[peerId] = typeof peer.getDiagnostics === 'function'
                ? peer.getDiagnostics()
                : {peerId: peerId, rtcSupported: peer.rtcSupported};
        }
        return peers;
    }
}

class FileChunker {

    constructor(file, onChunk, onPartitionEnd) {
        this._chunkSize = 64000; // 64 KB
        this._maxPartitionSize = 1e6; // 1 MB
        this._offset = 0;
        this._partitionSize = 0;
        this._file = file;
        this._onChunk = onChunk;
        this._onPartitionEnd = onPartitionEnd;
        this._reader = new FileReader();
        this._reader.addEventListener('load', e => this._onChunkRead(e.target.result));
    }

    nextPartition() {
        this._partitionSize = 0;
        this._readChunk();
    }

    _readChunk() {
        const chunk = this._file.slice(this._offset, this._offset + this._chunkSize);
        this._reader.readAsArrayBuffer(chunk);
    }

    _onChunkRead(chunk) {
        this._offset += chunk.byteLength;
        this._partitionSize += chunk.byteLength;
        this._onChunk(chunk);
        if (this.isFileEnd()) return;
        if (this._isPartitionEnd()) {
            this._onPartitionEnd(this._offset);
            return;
        }
        this._readChunk();
    }

    repeatPartition() {
        this._offset -= this._partitionSize;
        this.nextPartition();
    }

    _isPartitionEnd() {
        return this._partitionSize >= this._maxPartitionSize;
    }

    isFileEnd() {
        return this._offset >= this._file.size;
    }
}

class FileDigester {

    constructor(meta, totalSize, totalBytesReceived, callback) {
        this._buffer = [];
        this._bytesReceived = 0;
        this._size = meta.size;
        this._name = meta.name;
        this._mime = meta.mime;
        this._totalSize = totalSize;
        this._totalBytesReceived = totalBytesReceived;
        this._callback = callback;
    }

    unchunk(chunk) {
        this._buffer.push(chunk);
        this._bytesReceived += chunk.byteLength || chunk.size;
        this.progress = (this._totalBytesReceived + this._bytesReceived) / this._totalSize;
        if (isNaN(this.progress)) this.progress = 1

        if (this._bytesReceived < this._size) return;
        // we are done
        const blob = new Blob(this._buffer)
        this._buffer = null;
        this._callback(new File([blob], this._name, {
            type: this._mime || "application/octet-stream",
            lastModified: new Date().getTime()
        }));
    }
}
