class PeersUI {

    constructor() {
        this.$xPeers = $$('x-peers');
        this.$xNoPeers = $$('x-no-peers');
        this.$xInstructions = $$('x-instructions');
        this.$wsFallbackWarning = $('websocket-fallback');

        this.$sharePanel = $$('.shr-panel');
        this.$shareModeImageThumb = $$('.shr-panel .image-thumb');
        this.$shareModeTextThumb = $$('.shr-panel .text-thumb');
        this.$shareModeFileThumb = $$('.shr-panel .file-thumb');
        this.$shareModeDescriptor = $$('.shr-panel .share-descriptor');
        this.$shareModeDescriptorItem = $$('.shr-panel .descriptor-item');
        this.$shareModeDescriptorOther = $$('.shr-panel .descriptor-other');
        this.$shareModeCancelBtn = $$('.shr-panel .cancel-btn');
        this.$shareModeEditBtn = $$('.shr-panel .edit-btn');

        this.peers = {};

        this.shareMode = {
            active: false,
            descriptor: "",
            files: [],
            text: ""
        }

        Events.on('peer-joined', e => this._onPeerJoined(e.detail));
        Events.on('peer-added', _ => this._evaluateOverflowingPeers());
        Events.on('peer-connected', e => this._onPeerConnected(e.detail.peerId, e.detail.connectionHash));
        Events.on('peer-disconnected', e => this._onPeerDisconnected(e.detail));
        Events.on('peers', e => this._onPeers(e.detail));
        Events.on('set-progress', e => this._onSetProgress(e.detail));

        Events.on('drop', e => this._onDrop(e));
        Events.on('keydown', e => this._onKeyDown(e));
        Events.on('dragover', e => this._onDragOver(e));
        Events.on('dragleave', _ => this._onDragEnd());
        Events.on('dragend', _ => this._onDragEnd());
        Events.on('resize', _ => this._evaluateOverflowingPeers());
        Events.on('header-changed', _ => this._evaluateOverflowingPeers());

        Events.on('paste', e => this._onPaste(e));
        Events.on('activate-share-mode', e => this._activateShareMode(e.detail.files, e.detail.text));
        Events.on('translation-loaded', _ => this._reloadShareMode());
        Events.on('room-type-removed', e => this._onRoomTypeRemoved(e.detail.peerId, e.detail.roomType));


        this.$shareModeCancelBtn.addEventListener('click', _ => this._deactivateShareMode());

        Events.on('peer-display-name-changed', e => this._onPeerDisplayNameChanged(e));

        Events.on('ws-config', e => this._evaluateRtcSupport(e.detail));

        // 连接状态登记（供设备行 + 诊断使用）
        this.connectionStates = {};
        Events.on('peer-connection-state', e => this._onPeerConnectionState(e.detail));
        Events.on('peer-connection-stats', e => this._onPeerConnectionStats(e.detail));
        Events.on('peer-connection-failed', e => this._onPeerConnectionFailed(e.detail));
        Events.on('peer-connection-error', e => this._onPeerConnectionError(e.detail));
        Events.on('retry-peer-connection', e => this._onRetryPeerConnection(e.detail.peerId));
    }

    // 用户点击某台设备的“重试”：立刻把状态回到 connecting（失败原因清空），再通知网络层重建连接
    _onRetryPeerConnection(peerId) {
        if (!this.peers[peerId]) return;
        const st = this._getPeerState(peerId);
        st.state = 'connecting';
        st.reason = null;
        st.lastError = null;
        st.localAddressHidden = false;
        st.updatedAt = Date.now();
        this._emitPeerStateChanged(peerId);
    }

    _getPeerDisplayName(peerId) {
        const peer = this.peers[peerId];
        if (peer && peer.name) {
            return peer.name.displayName || peer.name.deviceName || peerId;
        }
        const node = $(peerId);
        const nameNode = node ? node.querySelector('.name') : null;
        return (nameNode && nameNode.textContent) || peerId;
    }

    _getPeerState(peerId) {
        if (!this.connectionStates[peerId]) {
            this.connectionStates[peerId] = {
                state: 'connecting',
                isCaller: null,
                candidateTypes: null,
                selectedPair: null,
                reason: null,
                lastError: null,
                localAddressHidden: false,
                updatedAt: Date.now()
            };
        }
        return this.connectionStates[peerId];
    }

    _emitPeerStateChanged(peerId) {
        Events.fire('peer-state-updated', {
            peerId: peerId,
            ...this.connectionStates[peerId]
        });
    }

    _onPeerConnectionState(detail) {
        const st = this._getPeerState(detail.peerId);
        st.state = detail.state;
        st.isCaller = detail.isCaller;
        if (detail.candidateTypes) st.candidateTypes = detail.candidateTypes;
        if (detail.selectedPair) st.selectedPair = detail.selectedPair;
        if (detail.reason) st.reason = detail.reason;
        if (detail.localAddressHidden !== undefined) st.localAddressHidden = !!detail.localAddressHidden;
        if (detail.state === 'connected') {
            st.reason = null;
            st.lastError = null;
            st.localAddressHidden = false;
        }
        st.updatedAt = Date.now();
        this._emitPeerStateChanged(detail.peerId);
    }

    _onPeerConnectionStats(detail) {
        const st = this._getPeerState(detail.peerId);
        if (detail.candidateTypes) st.candidateTypes = detail.candidateTypes;
        if (detail.selectedPair) st.selectedPair = detail.selectedPair;
        st.updatedAt = Date.now();
        this._emitPeerStateChanged(detail.peerId);
    }

    // 直连失败不再弹顶部横幅：设备行置灰，并在行内显示失败原因 + 重试按钮（PeerUI 消费 peer-state-updated）。
    // 事件本身已被 Diagnostics 记录（TRACKED_EVENTS），诊断面板仍可查到。
    _onPeerConnectionFailed(detail) {
        const st = this._getPeerState(detail.peerId);
        st.state = 'failed';
        st.isCaller = detail.isCaller;
        st.reason = detail.reason;
        st.localAddressHidden = !!detail.localAddressHidden;
        st.updatedAt = Date.now();
        this._emitPeerStateChanged(detail.peerId);
    }

    // 底层连接错误同样只进设备行与诊断日志，不上横幅
    _onPeerConnectionError(detail) {
        const st = this._getPeerState(detail.peerId);
        st.lastError = detail.error;
        st.updatedAt = Date.now();
        this._emitPeerStateChanged(detail.peerId);
    }

    _evaluateRtcSupport(wsConfig) {
        if (wsConfig.wsFallback) {
            this.$wsFallbackWarning.hidden = false;
        }
        else {
            this.$wsFallbackWarning.hidden = true;
            if (!window.isRtcSupported) {
                alert(Localization.getTranslation("instructions.webrtc-requirement"));
            }
        }
    }

    _changePeerDisplayName(peerId, displayName) {
        if (!this.peers[peerId]) return;
        this.peers[peerId].name.displayName = displayName;
        const peerIdNode = $(peerId);
        if (peerIdNode && peerIdNode.ui && displayName) peerIdNode.ui.updateName();
        this._redrawPeerRoomTypes(peerId);
    }

    _onPeerDisplayNameChanged(e) {
        if (!e.detail.displayName) return;
        this._changePeerDisplayName(e.detail.peerId, e.detail.displayName);
    }

    async _onKeyDown(e) {
        if (!this.shareMode.active || Dialog.anyDialogShown()) return;

        if (e.key === "Escape") {
            await this._deactivateShareMode();
        }

    }

    _onPeerJoined(msg) {
        this._joinPeer(msg.peer, msg.roomType, msg.roomId);
    }

    _joinPeer(peer, roomType, roomId) {
        const existingPeer = this.peers[peer.id];
        if (existingPeer) {
            // peer already exists. Abort but add roomType to GUI
            existingPeer._roomIds[roomType] = roomId;
            this._redrawPeerRoomTypes(peer.id);
            return;
        }

        peer._isSameBrowser = () => BrowserTabsConnector.peerIsSameBrowser(peer.id);
        peer._roomIds = {};

        peer._roomIds[roomType] = roomId;
        this.peers[peer.id] = peer;
        this._getPeerState(peer.id);
        // 聊天式设备列表：只要信令层告知该设备在房间里就立刻渲染一行（未连通时灰显）
        new PeerUI(peer, {
            active: this.shareMode.active,
            descriptor: this.shareMode.descriptor,
        });
        this._emitPeerStateChanged(peer.id);
    }

    _onPeerConnected(peerId, connectionHash) {
        const st = this._getPeerState(peerId);
        st.state = 'connected';
        st.reason = null;
        st.lastError = null;
        st.updatedAt = Date.now();
        this._emitPeerStateChanged(peerId);
    }

    _redrawPeerRoomTypes(peerId) {
        const peer = this.peers[peerId];
        const peerNode = $(peerId);

        if (!peer || !peerNode) return;

        peerNode.classList.remove('type-ip', 'type-secret', 'type-public-id', 'type-same-browser');

        if (peer._isSameBrowser()) {
            peerNode.classList.add(`type-same-browser`);
        }

        Object.keys(peer._roomIds).forEach(roomType => peerNode.classList.add(`type-${roomType}`));
    }

    _evaluateOverflowingPeers() {
        if (this.$xPeers.clientHeight < this.$xPeers.scrollHeight) {
            this.$xPeers.classList.add('overflowing');
        }
        else {
            this.$xPeers.classList.remove('overflowing');
        }
    }

    _onPeers(msg) {
        // 信令层的房间成员是权威列表：重连/换码后，不在列表里的本地设备条目必须清掉
        const present = new Set(msg.peers.map(peer => peer.id));
        for (const peerId of Object.keys(this.peers)) {
            if (present.has(peerId)) continue;
            delete this.peers[peerId];
            delete this.connectionStates[peerId];
            this._onPeerDisconnected(peerId);
            Events.fire('peer-state-updated', {peerId: peerId, state: 'removed'});
        }
        msg.peers.forEach(peer => this._joinPeer(peer, msg.roomType, msg.roomId));
    }

    _onPeerDisconnected(peerId) {
        delete this.peers[peerId];
        delete this.connectionStates[peerId];
        // Remove peer from UI
        const $peer = $(peerId);
        if (!$peer) return;
        if ($peer.ui && typeof $peer.ui.destroy === 'function') $peer.ui.destroy();
        $peer.remove();
        this._evaluateOverflowingPeers();

        // If no peer is shown -> start background animation again
        if ($$('x-peers:empty')) {
            Events.fire('background-animation', {animate: true});
        }

    }

    _onRoomTypeRemoved(peerId, roomType) {
        const peer = this.peers[peerId];

        if (!peer) return;

        delete peer._roomIds[roomType];

        this._redrawPeerRoomTypes(peerId)
    }

    _onSetProgress(progress) {
        const $peer = $(progress.peerId);
        if (!$peer) return;
        $peer.ui.setProgress(progress.progress, progress.status)
    }

    _onDrop(e) {
        if (this.shareMode.active || Dialog.anyDialogShown()) return;

        e.preventDefault();

        this._onDragEnd();

        if ($$('x-peer') && $$('x-peer').contains(e.target)) return; // dropped on peer

        let files = e.dataTransfer.files;
        let text = e.dataTransfer.getData("text");

        // convert FileList to Array
        files = [...files];

        if (files.length > 0) {
            Events.fire('activate-share-mode', {
                files: files
            });
        }
        else if(text.length > 0) {
            Events.fire('activate-share-mode', {
                text: text
            });
        }
    }

    _onDragOver(e) {
        if (this.shareMode.active || Dialog.anyDialogShown()) return;

        e.preventDefault();

        this.$xInstructions.setAttribute('drop-bg', true);
        this.$xNoPeers.setAttribute('drop-bg', true);
    }

    _onDragEnd() {
        this.$xInstructions.removeAttribute('drop-bg');
        this.$xNoPeers.removeAttribute('drop-bg');
    }

    _onPaste(e) {
        // prevent send on paste when dialog is open
        if (this.shareMode.active || Dialog.anyDialogShown()) return;

        e.preventDefault()
        let files = e.clipboardData.files;
        let text = e.clipboardData.getData("Text");

        // convert FileList to Array
        files = [...files];

        if (files.length > 0) {
            Events.fire('activate-share-mode', {files: files});
        } else if (text.length > 0) {
            if (ShareTextDialog.isApproveShareTextSet()) {
                Events.fire('share-text-dialog', text);
            } else {
                Events.fire('activate-share-mode', {text: text});
            }
        }
    }

    async _activateShareMode(files = [], text = "") {
        if (this.shareMode.active || (files.length === 0 && text.length === 0)) return;

        this._activateCallback = e => this._sendShareData(e);
        this._editShareTextCallback = _ => {
            this._deactivateShareMode();
            Events.fire('share-text-dialog', text);
        };

        Events.on('share-mode-pointerdown', this._activateCallback);

        const sharedText = Localization.getTranslation("instructions.activate-share-mode-shared-text");
        const andOtherFilesPlural = Localization.getTranslation("instructions.activate-share-mode-and-other-files-plural", null, {count: files.length-1});
        const andOtherFiles = Localization.getTranslation("instructions.activate-share-mode-and-other-file");

        let descriptorComplete, descriptorItem, descriptorOther, descriptorInstructions;

        if (files.length > 2) {
            // files shared
            descriptorItem = files[0].name;
            descriptorOther = andOtherFilesPlural;
            descriptorComplete = `${descriptorItem} ${descriptorOther}`;
        }
        else if (files.length === 2) {
            descriptorItem = files[0].name;
            descriptorOther = andOtherFiles;
            descriptorComplete = `${descriptorItem} ${descriptorOther}`;
        } else if (files.length === 1) {
            descriptorItem = files[0].name;
            descriptorComplete = descriptorItem;
        }
        else {
            // text shared
            descriptorItem = text.replace(/\s/g," ");
            descriptorComplete = sharedText;
        }

        if (files.length > 0) {
            if (descriptorOther) {
                this.$shareModeDescriptorOther.innerText = descriptorOther;
                this.$shareModeDescriptorOther.removeAttribute('hidden');
            }
            if (files.length > 1) {
                descriptorInstructions = Localization.getTranslation("instructions.activate-share-mode-shared-files-plural", null, {count: files.length});
            }
            else {
                descriptorInstructions = Localization.getTranslation("instructions.activate-share-mode-shared-file");
            }

            if (files[0].type.split('/')[0] === 'image') {
                try {
                    let imageUrl = await getThumbnailAsDataUrl(files[0], 80, null, 0.9);

                    this.$shareModeImageThumb.style.backgroundImage = `url(${imageUrl})`;

                    this.$shareModeImageThumb.removeAttribute('hidden');
                } catch (e) {
                    console.error(e);
                    this.$shareModeFileThumb.removeAttribute('hidden');
                }
            } else {
                this.$shareModeFileThumb.removeAttribute('hidden');
            }
        }
        else {
            this.$shareModeTextThumb.removeAttribute('hidden');

            this.$shareModeEditBtn.addEventListener('click', this._editShareTextCallback);
            this.$shareModeEditBtn.removeAttribute('hidden');

            descriptorInstructions = Localization.getTranslation("instructions.activate-share-mode-shared-text");
        }

        const desktop = Localization.getTranslation("instructions.x-instructions-share-mode_desktop", null, {descriptor: descriptorInstructions});
        const mobile = Localization.getTranslation("instructions.x-instructions-share-mode_mobile", null, {descriptor: descriptorInstructions});

        this.$xInstructions.setAttribute('desktop', desktop);
        this.$xInstructions.setAttribute('mobile', mobile);

        this.$sharePanel.removeAttribute('hidden');

        this.$shareModeDescriptor.removeAttribute('hidden');
        this.$shareModeDescriptorItem.innerText = descriptorItem;

        this.shareMode.active = true;
        this.shareMode.descriptor = descriptorComplete;
        this.shareMode.files = files;
        this.shareMode.text = text;

        console.log('Share mode activated.');

        Events.fire('share-mode-changed', {
            active: true,
            descriptor: descriptorComplete
        });
    }

    async _reloadShareMode() {
        // If shareMode is active only
        if (!this.shareMode.active) return;

        let files = this.shareMode.files;
        let text = this.shareMode.text;

        await this._deactivateShareMode();
        await this._activateShareMode(files, text);
    }

    async _deactivateShareMode() {
        if (!this.shareMode.active) return;

        this.shareMode.active = false;
        this.shareMode.descriptor = "";
        this.shareMode.files = [];
        this.shareMode.text = "";

        Events.off('share-mode-pointerdown', this._activateCallback);

        const desktop = Localization.getTranslation("instructions.x-instructions_desktop");
        const mobile = Localization.getTranslation("instructions.x-instructions_mobile");

        this.$xInstructions.setAttribute('desktop', desktop);
        this.$xInstructions.setAttribute('mobile', mobile);

        this.$sharePanel.setAttribute('hidden', true);

        this.$shareModeImageThumb.setAttribute('hidden', true);
        this.$shareModeFileThumb.setAttribute('hidden', true);
        this.$shareModeTextThumb.setAttribute('hidden', true);

        this.$shareModeDescriptorItem.innerHTML = "";
        this.$shareModeDescriptorItem.classList.remove('cursive');
        this.$shareModeDescriptorOther.innerHTML = "";
        this.$shareModeDescriptorOther.setAttribute('hidden', true);
        this.$shareModeEditBtn.removeEventListener('click', this._editShareTextCallback);
        this.$shareModeEditBtn.setAttribute('hidden', true);

        console.log('Share mode deactivated.')
        Events.fire('share-mode-changed', { active: false });
    }

    _sendShareData(e) {
        // send the shared file/text content
        const peerId = e.detail.peerId;
        const files = this.shareMode.files;
        const text = this.shareMode.text;

        if (files.length > 0) {
            Events.fire('files-selected', {
                files: files,
                to: peerId
            });
        }
        else if (text.length > 0) {
            Events.fire('send-text', {
                text: text,
                to: peerId
            });
        }
    }
}

// 聊天软件式设备行：每台在房间名册里的设备一行（信令驱动，不必等直连建立）。
// 头像 = 显示名首字母（底色由设备 id 稳定哈希得到）+ 右下角机型小图标；未连通时头像灰显。
// 行内元素：显示名 / 机型 / 状态文字（连接中、已直连、直连失败原因、重连提示）/ 传输进度条 / 操作按钮。
class PeerUI {

    constructor(peer, shareMode) {
        this.$xInstructions = $$('x-instructions');
        this.$xPeers = $$('x-peers');

        this._peer = peer;
        this._shareMode = shareMode;

        this._connState = null;       // PeersUI.connectionStates[peerId] 的快照（由 peer-state-updated 推送）
        this._sendingWaiting = false; // 已排队等待直连后发送
        this._status = null;          // 进行中的传输状态：prepare / transfer / process / wait
        this._progress = 0;
        this._listeners = [];

        this._initDom();

        this.$xPeers.appendChild(this.$el);
        Events.fire('peer-added');

        // Stop background animation
        Events.fire('background-animation', {animate: false});

        this._bindEvents();
    }

    static _hueFor(seed) {
        let hash = 0;
        const str = String(seed || '');
        for (let i = 0; i < str.length; i++) {
            hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
        }
        return hash % 360;
    }

    _on(type, callback) {
        Events.on(type, callback);
        this._listeners.push([type, callback]);
    }

    destroy() {
        this._listeners.forEach(([type, callback]) => Events.off(type, callback));
        this._listeners = [];
    }

    _bindEvents() {
        this._on('peer-state-updated', e => {
            if (!e.detail || e.detail.peerId !== this._peer.id) return;
            this._connState = e.detail;
            if (e.detail.state === 'connected') this._sendingWaiting = false;
            this._render();
        });
        this._on('peer-send-waiting', e => {
            if (!e.detail || e.detail.peerId !== this._peer.id) return;
            this._sendingWaiting = true;
            this._renderStatus();
        });
        this._on('peer-send-timeout', e => {
            if (!e.detail || e.detail.peerId !== this._peer.id) return;
            this._sendingWaiting = false;
            this._renderStatus();
        });
        this._on('share-mode-changed', e => this._onShareModeChanged(e.detail.active, e.detail.descriptor));
        this._on('ws-connected', _ => this._render());
        this._on('ws-disconnected', _ => this._render());
        this._on('online', _ => this._render());
        this._on('offline', _ => this._render());
        this._on('translation-loaded', _ => this._render());
        // 有本机传输历史后，设备行副行显示“最近传输 HH:MM”
        this._on('transfer-history-updated', _ => this._renderLastTransfer());
    }

    html() {
        this.$el.innerHTML = `
            <input type="file" multiple class="peer-file-input" tabindex="-1" aria-hidden="true"/>
            <div class="peer-avatar" aria-hidden="true">
                <span class="peer-avatar-initial"></span>
                <span class="peer-avatar-device"><svg class="icon"><use xlink:href="#desktop-mac"></use></svg></span>
            </div>
            <div class="peer-body">
                <div class="peer-head">
                    <span class="name font-subheading"></span>
                    <span class="device-name font-body2"></span>
                    <span class="last-transfer font-body2" hidden></span>
                </div>
                <div class="peer-status-line font-body2">
                    <span class="status"></span>
                </div>
                <div class="peer-grant-hint font-body2" hidden></div>
                <div class="peer-progress" hidden><div class="peer-progress-bar"></div></div>
            </div>
            <div class="peer-actions">
                <button type="button" class="btn btn-small btn-rounded btn-grey peer-send-file"></button>
                <button type="button" class="btn btn-small btn-rounded btn-grey peer-send-text"></button>
                <button type="button" class="btn btn-small btn-rounded peer-grant-local" hidden></button>
                <button type="button" class="btn btn-small btn-rounded btn-grey peer-retry" hidden></button>
            </div>`;

        this.$avatar = this.$el.querySelector('.peer-avatar');
        this.$avatarInitial = this.$el.querySelector('.peer-avatar-initial');
        this.$avatarIconUse = this.$el.querySelector('.peer-avatar-device use');
        this.$name = this.$el.querySelector('.name');
        this.$deviceName = this.$el.querySelector('.device-name');
        this.$lastTransfer = this.$el.querySelector('.last-transfer');
        this.$status = this.$el.querySelector('.status');
        this.$grantHint = this.$el.querySelector('.peer-grant-hint');
        this.$progress = this.$el.querySelector('.peer-progress');
        this.$progressBar = this.$el.querySelector('.peer-progress-bar');
        this.$sendFile = this.$el.querySelector('.peer-send-file');
        this.$sendText = this.$el.querySelector('.peer-send-text');
        this.$retry = this.$el.querySelector('.peer-retry');
        this.$grantLocal = this.$el.querySelector('.peer-grant-local');
        this.$input = this.$el.querySelector('.peer-file-input');

        // 稳定头像底色（按设备 id 哈希色相）
        this.$avatar.style.setProperty('--avatar-hue', String(PeerUI._hueFor(this._peer.id)));
    }

    addTypesToClassList() {
        if (this._peer._isSameBrowser()) {
            this.$el.classList.add(`type-same-browser`);
        }

        Object.keys(this._peer._roomIds).forEach(roomType => this.$el.classList.add(`type-${roomType}`));

        if (!this._peer.rtcSupported || !window.isRtcSupported) this.$el.classList.add('ws-peer');
    }

    _initDom() {
        this.$el = document.createElement('x-peer');
        this.$el.id = this._peer.id;
        this.$el.ui = this;
        this.$el.dataset.state = 'connecting';

        this.addTypesToClassList();

        this.html();
        this._createCallbacks();
        this._bindDomListeners();
        this._evaluateShareMode();
        this._render();
    }

    _createCallbacks() {
        this._callbackInput = e => this._onFilesSelected(e);
        this._callbackRowClick = e => this._onRowClick(e);
        this._callbackSendFile = e => { e.stopPropagation(); this._pickFiles(); };
        this._callbackSendText = e => { e.stopPropagation(); this._requestSendText(); };
        this._callbackRetry = e => { e.stopPropagation(); this._retry(); };
        this._callbackGrantLocal = e => { e.stopPropagation(); this._requestLocalNetworkAccess(); };
        this._callbackDrop = e => this._onDrop(e);
        this._callbackDragEnd = e => this._onDragEnd(e);
        this._callbackDragLeave = e => this._onDragEnd(e);
        this._callbackDragOver = e => this._onDragOver(e);
        this._callbackContextMenu = e => this._onRightClick(e);
        this._callbackTouchStart = e => this._onTouchStart(e);
        this._callbackTouchEnd = e => this._onTouchEnd(e);
    }

    _bindDomListeners() {
        this.$input.addEventListener('change', this._callbackInput);
        this.$el.addEventListener('click', this._callbackRowClick);
        this.$el.addEventListener('contextmenu', this._callbackContextMenu);
        this.$el.addEventListener('drop', this._callbackDrop);
        this.$el.addEventListener('dragend', this._callbackDragEnd);
        this.$el.addEventListener('dragleave', this._callbackDragLeave);
        this.$el.addEventListener('dragover', this._callbackDragOver);
        this.$el.addEventListener('touchstart', this._callbackTouchStart, {passive: true});
        this.$el.addEventListener('touchend', this._callbackTouchEnd);
        this.$sendFile.addEventListener('click', this._callbackSendFile);
        this.$sendText.addEventListener('click', this._callbackSendText);
        this.$retry.addEventListener('click', this._callbackRetry);
        this.$grantLocal.addEventListener('click', this._callbackGrantLocal);
    }

    _displayName() {
        return (this._peer.name && this._peer.name.displayName) || this._peer.id;
    }

    _deviceName() {
        return (this._peer.name && this._peer.name.deviceName) || '';
    }

    _badgeClassName() {
        const roomTypes = Object.keys(this._peer._roomIds);
        return roomTypes.includes('secret')
            ? 'badge-room-secret'
            : roomTypes.includes('ip')
                ? 'badge-room-ip'
                : 'badge-room-public-id';
    }

    _icon() {
        const device = (this._peer.name && (this._peer.name.device || this._peer.name)) || {};
        if (device.type === 'mobile') {
            return '#phone-iphone';
        }
        if (device.type === 'tablet') {
            return '#tablet-mac';
        }
        return '#desktop-mac';
    }

    // 综合本地连接状态 + 信令/网络状态得到展示状态（离线或信令断开时视为 suspended）
    _displayState() {
        const st = this._connState || {state: 'connecting'};
        let state = st.state || 'connecting';
        const pd = getLanShare();
        const wsConnected = pd && pd.server && pd.server._isConnected();
        if (!navigator.onLine) {
            state = 'suspended';
        }
        else if (!wsConnected && state !== 'connected' && state !== 'failed') {
            state = 'suspended';
        }
        return {
            state: state,
            reason: st.reason || null,
            lastError: st.lastError || null,
            localAddressHidden: !!st.localAddressHidden
        };
    }

    _isConnected() {
        return this._displayState().state === 'connected';
    }

    _onShareModeChanged(active = false, descriptor = "") {
        // This is needed if the ShareMode is started AFTER the PeerUI is drawn.
        this._shareMode.active = active;
        this._shareMode.descriptor = descriptor;

        this.$el.classList.toggle('share-active', !!active);
        this._evaluateShareMode();
        this._render();
    }

    _evaluateShareMode() {
        let title;
        if (!this._shareMode.active) {
            title = Localization.getTranslation("peer-ui.click-to-send");
        }
        else {
            title = Localization.getTranslation("peer-ui.click-to-send-share-mode", null, {descriptor: this._shareMode.descriptor});
        }
        this.$el.setAttribute('title', title);
    }

    updateName() {
        this._render();
    }

    // 设备行副行：本机有与该设备的传输记录时显示“最近传输 HH:MM”，否则显示机型文字
    _renderLastTransfer() {
        if (!this.$deviceName || !this.$lastTransfer) return;
        const entry = TransferHistory.getLastForPeer(this._peer.id);
        if (entry && entry.ts) {
            this.$lastTransfer.textContent = Localization.getTranslation('room.last-transfer', null, {time: TransferHistory.formatTime(entry.ts)});
            this.$lastTransfer.hidden = false;
            this.$deviceName.hidden = true;
        }
        else {
            this.$lastTransfer.hidden = true;
            this.$deviceName.hidden = !this._deviceName();
        }
    }

    _render() {
        if (!this.$el || !this.$name) return;

        const displayName = this._displayName();
        const deviceName = this._deviceName();

        this.$name.textContent = displayName;
        this.$name.title = deviceName ? `${displayName} · ${deviceName}` : displayName;
        this.$deviceName.textContent = deviceName;
        // 注意：这里不直接设置 hidden，由 _renderLastTransfer 统一决定显示机型还是“最近传输”
        this._renderLastTransfer();

        const initial = Array.from(displayName.trim())[0] || '?';
        this.$avatarInitial.textContent = initial.toUpperCase();

        const icon = this._icon();
        if (this.$avatarIconUse.getAttribute('xlink:href') !== icon) {
            this.$avatarIconUse.setAttribute('xlink:href', icon);
        }

        const {state, localAddressHidden} = this._displayState();
        this.$el.dataset.state = state;
        this.$el.classList.toggle('connected', state === 'connected');

        // 只有直连已建立才允许发送；失败/等待时只给“重试”（若检测到浏览器隐藏了局域网地址，额外给出授权按钮）
        const retryable = ['failed', 'disconnected', 'channel-closed'].includes(state);
        this.$retry.hidden = !retryable;
        this.$retry.textContent = Localization.getTranslation('room.retry');
        const showGrantLocal = state === 'failed' && localAddressHidden;
        this.$grantLocal.hidden = !showGrantLocal;
        this.$grantLocal.textContent = Localization.getTranslation('room.grant-local-retry');
        this.$grantHint.hidden = !showGrantLocal;
        this.$grantHint.textContent = showGrantLocal ? Localization.getTranslation('room.grant-local-hint') : '';
        this.$sendFile.disabled = state !== 'connected';
        this.$sendText.disabled = state !== 'connected';
        this.$sendFile.textContent = Localization.getTranslation('room.send-file');
        this.$sendText.textContent = Localization.getTranslation('room.send-text');

        this._renderStatus();
    }

    // 行内状态文字：传输中 > 已直连 > 直连失败（原因 + 检查提示）> 底层错误 > 等待直连 > 其它连接状态
    _renderStatus() {
        if (!this.$status) return;
        const {state, reason, lastError} = this._displayState();
        let text;
        let tone = state;
        let tooltip = '';

        if (state === 'failed') {
            // 连接失败优先于传输状态：设备行置灰 + 行内显示失败原因和检查提示
            if (reason === 'public-path-blocked') {
                text = Localization.getTranslation('room.inline-lan-blocked');
            }
            else {
                text = Localization.getTranslation('room.inline-failed', null, {reason: reason || 'timeout'});
            }
            tooltip = lastError || '';
        }
        else if (this._status) {
            const statusKey = {
                prepare: 'peer-ui.preparing',
                transfer: 'peer-ui.transferring',
                process: 'peer-ui.processing',
                wait: 'peer-ui.waiting'
            }[this._status] || 'peer-ui.waiting';
            text = Localization.getTranslation(statusKey);
            if (this._status === 'transfer') {
                text += ` ${Math.round(this._progress * 100)}%`;
            }
            tone = 'transfer';
        }
        else if (state === 'connected') {
            text = Localization.getTranslation('room.status-connected');
        }
        else if (lastError && state !== 'connecting') {
            text = Localization.getTranslation('room.inline-error', null, {error: lastError});
            tone = 'failed';
            tooltip = lastError;
        }
        else if (this._sendingWaiting) {
            text = Localization.getTranslation('room.status-send-waiting');
            tone = 'connecting';
        }
        else {
            switch (state) {
                case 'verifying':
                    text = Localization.getTranslation('room.status-verifying');
                    break;
                case 'disconnected':
                    text = Localization.getTranslation('room.status-disconnected');
                    break;
                case 'suspended':
                    text = Localization.getTranslation('room.status-suspended');
                    break;
                case 'channel-closed':
                    text = Localization.getTranslation('room.status-channel-closed');
                    break;
                default:
                    text = Localization.getTranslation('room.status-connecting');
            }
        }

        this.$status.textContent = text;
        this.$status.dataset.tone = tone;
        if (tooltip) this.$status.title = tooltip;
        else this.$status.removeAttribute('title');
        // 连接失败时不显示传输进度条（失败原因优先呈现）
        if (this.$progress) this.$progress.hidden = !this._status || state === 'failed';
    }

    _pickFiles() {
        if (this._shareMode.active || this._status) return;
        if (!this._isConnected()) return;
        NoSleepUI.enable();
        this.$input.value = '';
        this.$input.click();
    }

    _requestSendText() {
        Events.fire('text-recipient', {
            peerId: this._peer.id,
            deviceName: this._displayName()
        });
    }

    _retry() {
        Events.fire('retry-peer-connection', {peerId: this._peer.id});
    }

    _requestLocalNetworkAccess() {
        Events.fire('request-local-network-access', {peerId: this._peer.id});
    }

    _onRowClick(e) {
        if (e.target.closest('button') || e.target.closest('input')) return;

        if (this._shareMode.active) {
            if (this._status || !this._isConnected()) return;
            // Prevents triggering of event twice on touch devices
            e.stopPropagation();
            e.preventDefault();
            Events.fire('share-mode-pointerdown', {
                peerId: this._peer.id
            });
            return;
        }

        this._pickFiles();
    }

    _onFilesSelected(e) {
        const $input = e.target;
        const files = $input.files;

        if (files.length === 0) return;

        Events.fire('files-selected', {
            files: files,
            to: this._peer.id
        });
        $input.value = ''; // reset input
    }

    setProgress(progress, status) {
        if (!this.$progress) return;

        if (!(progress < 1)) {
            this._status = null;
            this._progress = 0;
            this.$el.removeAttribute('status');
            this.$progress.hidden = true;
            this.$progressBar.style.width = '0%';
            this._renderStatus();
            return;
        }

        this._status = status;
        this._progress = progress;
        // status 属性供 NoSleepUI.disable 判断是否有进行中的传输
        this.$el.setAttribute('status', status);
        this.$progress.hidden = false;
        this.$progressBar.style.width = `${Math.max(0, Math.min(100, Math.round(progress * 100)))}%`;
        this._renderStatus();
    }

    _onDrop(e) {
        if (this._shareMode.active || Dialog.anyDialogShown()) return;

        e.preventDefault();

        this._onDragEnd();

        const peerId = this._peer.id;
        const files = e.dataTransfer.files;
        const text = e.dataTransfer.getData("text");

        if (files.length > 0) {
            Events.fire('files-selected', {
                files: files,
                to: peerId
            });
        }
        else if (text.length > 0) {
            Events.fire('send-text', {
                text: text,
                to: peerId
            });
        }
    }

    _onDragOver() {
        this.$el.setAttribute('drop', true);
        this.$xInstructions.setAttribute('drop-peer', true);
    }

    _onDragEnd() {
        this.$el.removeAttribute('drop');
        this.$xInstructions.removeAttribute('drop-peer');
    }

    _onRightClick(e) {
        e.preventDefault();
        Events.fire('text-recipient', {
            peerId: this._peer.id,
            deviceName: this._displayName()
        });
    }

    _onTouchStart(e) {
        this._touchStart = Date.now();
        this._touchTimer = setTimeout(() => this._onTouchEnd(e), 610);
    }

    _onTouchEnd(e) {
        if (Date.now() - this._touchStart < 500) {
            clearTimeout(this._touchTimer);
        }
        else if (this._touchTimer) { // this was a long tap
            e.preventDefault();
            Events.fire('text-recipient', {
                peerId: this._peer.id,
                deviceName: this._displayName()
            });
        }
        this._touchTimer = null;
    }
}

class Dialog {
    constructor(id) {
        this.$el = $(id);
        this.$autoFocus = this.$el.querySelector('[autofocus]');
        this.$xBackground = this.$el.querySelector('x-background');
        this.$closeBtns = this.$el.querySelectorAll('[close]');

        this.$closeBtns.forEach(el => {
            el.addEventListener('click', _ => this.hide())
        });

        // 弹窗常驻关闭入口：右上角 × 按钮 + 点击遮罩空白处关闭。
        // 接收确认弹窗例外：关闭等同于忽略请求，必须由用户明确点“接受/拒绝”。
        const isDialogElement = this.$el && this.$el.tagName.toLowerCase() === 'x-dialog';
        this._allowBackdropClose = isDialogElement && id !== 'receive-request-dialog';
        this.$closeX = null;
        if (isDialogElement && id !== 'receive-request-dialog') {
            this.$closeX = document.createElement('button');
            this.$closeX.type = 'button';
            this.$closeX.className = 'dialog-close-x';
            this.$closeX.textContent = '×';
            this.$closeX.setAttribute('data-i18n-key', 'dialogs.close');
            this.$closeX.setAttribute('data-i18n-attrs', 'aria-label');
            this.$closeX.setAttribute('aria-label', Localization.getTranslation('dialogs.close'));
            this.$closeX.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                this.hide();
            });
            this.$el.appendChild(this.$closeX);
        }
        if (this._allowBackdropClose && this.$xBackground) {
            this.$xBackground.addEventListener('click', e => {
                if (e.target === this.$xBackground) this.hide();
            });
        }

        Events.on('peer-disconnected', e => this._onPeerDisconnected(e.detail));
    }

    static anyDialogShown() {
        return document.querySelectorAll('x-dialog[show]').length > 0;
    }

    show() {
        if (this.$xBackground) {
            this.$xBackground.scrollTop = 0;
        }

        this.$el.setAttribute('show', true);

        if (!window.isMobile && this.$autoFocus) {
            this.$autoFocus.focus();
        }
    }

    isShown() {
        return !!this.$el.attributes["show"];
    }

    hide() {
        this.$el.removeAttribute('show');
        if (!window.isMobile) {
            document.activeElement.blur();
            window.blur();
        }
        document.title = APP_TITLE;
        changeFavicon("images/favicon-96x96.png");
        this.correspondingPeerId = undefined;
    }

    _onPeerDisconnected(peerId) {
        if (this.isShown() && this.correspondingPeerId === peerId) {
            this.hide();
            Events.fire('notify-user', Localization.getTranslation("notifications.selected-peer-left"));
        }
    }

    _evaluateOverflowing(element) {
        if (element.clientHeight < element.scrollHeight) {
            element.classList.add('overflowing');
        }
        else {
            element.classList.remove('overflowing');
        }
    }
}

class LanguageSelectDialog extends Dialog {

    constructor() {
        super('language-select-dialog');

        this.$languageSelectBtn = $('language-selector');
        this.$languageSelectBtn.addEventListener('click', _ => this.show());
        // 移动端底部操作栏的“语言”入口
        const $mobileLanguageBtn = $('mb-language');
        if ($mobileLanguageBtn) $mobileLanguageBtn.addEventListener('click', _ => this.show());

        this.$languageButtons = this.$el.querySelectorAll(".language-buttons .btn");
        this.$languageButtons.forEach($btn => {
            $btn.addEventListener("click", e => this.selectLanguage(e));
        })
        Events.on('keydown', e => this._onKeyDown(e));
    }

    _onKeyDown(e) {
        if (!this.isShown()) return;

        if (e.code === "Escape") {
            this.hide();
        }
    }

    show() {
        let locale = Localization.getLocale();
        this.currentLanguageBtn = Localization.isSystemLocale()
            ? this.$languageButtons[0]
            : this.$el.querySelector(`.btn[value="${locale}"]`);

        this.currentLanguageBtn.classList.add("current");

        super.show();
    }

    hide() {
        this.currentLanguageBtn.classList.remove("current");

        super.hide();
    }

    selectLanguage(e) {
        e.preventDefault()
        let languageCode = e.target.value;

        if (languageCode) {
            localStorage.setItem('language_code', languageCode);
        }
        else {
            localStorage.removeItem('language_code');
        }

        Localization.setTranslation(languageCode)
            .then(_ => this.hide());
    }
}

class ReceiveDialog extends Dialog {
    constructor(id) {
        super(id);
        this.$fileDescription = this.$el.querySelector('.file-description');
        this.$displayName = this.$el.querySelector('.display-name');
        this.$fileStem = this.$el.querySelector('.file-stem');
        this.$fileExtension = this.$el.querySelector('.file-extension');
        this.$fileOther = this.$el.querySelector('.file-other');
        this.$fileSize = this.$el.querySelector('.file-size');
        this.$previewBox = this.$el.querySelector('.file-preview');
        this.$receiveTitle = this.$el.querySelector('h2:first-of-type');
    }

    _formatFileSize(bytes) {
        // 1 GB = 1024 MB = 1024^2 KB = 1024^3 B
        // 1024^2 = 104876; 1024^3 = 1073741824
        if (bytes >= 1073741824) {
            return Math.round(10 * bytes / 1073741824) / 10 + ' GB';
        }
        else if (bytes >= 1048576) {
            return Math.round(bytes / 1048576) + ' MB';
        }
        else if (bytes > 1024) {
            return Math.round(bytes / 1024) + ' KB';
        }
        else {
            return bytes + ' Bytes';
        }
    }

    _parseFileData(displayName, connectionHash, files, imagesOnly, totalSize, badgeClassName) {
        let fileOther = "";

        if (files.length === 2) {
            fileOther = imagesOnly
                ? Localization.getTranslation("dialogs.file-other-description-image")
                : Localization.getTranslation("dialogs.file-other-description-file");
        }
        else if (files.length >= 2) {
            fileOther = imagesOnly
                ? Localization.getTranslation("dialogs.file-other-description-image-plural", null, {count: files.length - 1})
                : Localization.getTranslation("dialogs.file-other-description-file-plural", null, {count: files.length - 1});
        }

        this.$fileOther.innerText = fileOther;

        const fileName = files[0].name;
        const fileNameSplit = fileName.split('.');
        const fileExtension = fileNameSplit.length > 1
            ? '.' + fileNameSplit[fileNameSplit.length - 1]
            : '';
        this.$fileStem.innerText = fileName.substring(0, fileName.length - fileExtension.length);
        this.$fileExtension.innerText = fileExtension;
        this.$fileSize.innerText = this._formatFileSize(totalSize);
        this.$displayName.innerText = displayName;
        this.$displayName.title = connectionHash;
        this.$displayName.classList.remove("badge-room-ip", "badge-room-secret", "badge-room-public-id");
        this.$displayName.classList.add(badgeClassName)
    }
}

class ReceiveFileDialog extends ReceiveDialog {

    constructor() {
        super('receive-file-dialog');

        this.$downloadBtn = this.$el.querySelector('#download-btn');
        this.$shareBtn = this.$el.querySelector('#share-btn');

        Events.on('files-received', e => this._onFilesReceived(e.detail.peerId, e.detail.files, e.detail.imagesOnly, e.detail.totalSize));
        this._filesQueue = [];
    }

    async _onFilesReceived(peerId, files, imagesOnly, totalSize) {
        const displayName = $(peerId).ui._displayName();
        const connectionHash = $(peerId).ui._connectionHash;
        const badgeClassName = $(peerId).ui._badgeClassName();

        this._filesQueue.push({
            peerId: peerId,
            displayName: displayName,
            connectionHash: connectionHash,
            files: files,
            imagesOnly: imagesOnly,
            totalSize: totalSize,
            badgeClassName: badgeClassName
        });

        window.blop.play();

        await this._nextFiles();
    }

    async _nextFiles() {
        if (this._busy || !this._filesQueue.length) return;
        this._busy = true;
        const {peerId, displayName, connectionHash, files, imagesOnly, totalSize, badgeClassName} = this._filesQueue.shift();
        await this._displayFiles(peerId, displayName, connectionHash, files, imagesOnly, totalSize, badgeClassName);
    }

    createPreviewElement(file) {
        return new Promise((resolve, reject) => {
            try {
                let mime = file.type.split('/')[0]
                let previewElement = {
                    image: 'img',
                    audio: 'audio',
                    video: 'video'
                }

                if (Object.keys(previewElement).indexOf(mime) === -1) {
                    resolve(false);
                }
                else {
                    let element = document.createElement(previewElement[mime]);
                    element.controls = true;
                    element.onload = _ => {
                        this.$previewBox.appendChild(element);
                        resolve(true);
                    };
                    element.onloadeddata = _ => {
                        this.$previewBox.appendChild(element);
                        resolve(true);
                    };
                    element.onerror = _ => {
                        reject(`${mime} preview could not be loaded from type ${file.type}`);
                    };
                    element.src = URL.createObjectURL(file);
                }
            } catch (e) {
                reject(`preview could not be loaded from type ${file.type}`);
            }
        });
    }

    async _displayFiles(peerId, displayName, connectionHash, files, imagesOnly, totalSize, badgeClassName) {
        this._parseFileData(displayName, connectionHash, files, imagesOnly, totalSize, badgeClassName);

        let descriptor, url, filenameDownload;
        if (files.length === 1) {
            descriptor = imagesOnly
                ? Localization.getTranslation("dialogs.title-image")
                : Localization.getTranslation("dialogs.title-file");
        }
        else {
            descriptor = imagesOnly
                ? Localization.getTranslation("dialogs.title-image-plural")
                : Localization.getTranslation("dialogs.title-file-plural");
        }
        this.$receiveTitle.innerText = Localization.getTranslation("dialogs.receive-title", null, {descriptor: descriptor});

        const canShare = (window.iOS || window.android) && !!navigator.share && navigator.canShare({files});
        if (canShare) {
            this.$shareBtn.removeAttribute('hidden');
            this.$shareBtn.onclick = _ => {
                navigator.share({files: files})
                    .catch(err => {
                        console.error(err);
                    });
            }
        }

        let downloadZipped = false;
        if (files.length > 1) {
            downloadZipped = true;
            try {
                let bytesCompleted = 0;
                zipper.createNewZipWriter();
                for (let i=0; i<files.length; i++) {
                    await zipper.addFile(files[i], {
                        onprogress: (progress) => {
                            Events.fire('set-progress', {
                                peerId: peerId,
                                progress: (bytesCompleted + progress) / totalSize,
                                status: 'process'
                            })
                        }
                    });
                    bytesCompleted += files[i].size;
                }
                url = await zipper.getBlobURL();

                let now = new Date(Date.now());
                let year = now.getFullYear().toString();
                let month = (now.getMonth()+1).toString();
                month = month.length < 2 ? "0" + month : month;
                let date = now.getDate().toString();
                date = date.length < 2 ? "0" + date : date;
                let hours = now.getHours().toString();
                hours = hours.length < 2 ? "0" + hours : hours;
                let minutes = now.getMinutes().toString();
                minutes = minutes.length < 2 ? "0" + minutes : minutes;
                filenameDownload = `files_${year+month+date}_${hours+minutes}.zip`;
            } catch (e) {
                console.error(e);
                downloadZipped = false;
            }
        }

        this.$downloadBtn.removeAttribute('disabled');
        this.$downloadBtn.innerText = Localization.getTranslation("dialogs.download");
        this.$downloadBtn.onclick = _ => {
            if (downloadZipped) {
                let tmpZipBtn = document.createElement("a");
                tmpZipBtn.download = filenameDownload;
                tmpZipBtn.href = url;
                tmpZipBtn.click();
            }
            else {
                this._downloadFilesIndividually(files);
            }

            if (!canShare) {
                this.$downloadBtn.innerText = Localization.getTranslation("dialogs.download-again");
            }
            Events.fire('notify-user', Localization.getTranslation("notifications.download-successful", null, {descriptor: descriptor}));

            // Prevent clicking the button multiple times
            this.$downloadBtn.style.pointerEvents = "none";
            setTimeout(() => this.$downloadBtn.style.pointerEvents = "unset", 2000);
        };

        document.title = files.length === 1
            ? `${ Localization.getTranslation("document-titles.file-received") } - ${APP_TITLE}`
            : `${ Localization.getTranslation("document-titles.file-received-plural", null, {count: files.length}) } - ${APP_TITLE}`;
        changeFavicon("images/favicon-96x96-notification.png");

        Events.fire('set-progress', {peerId: peerId, progress: 1, status: 'process'})
        this.show();

        setTimeout(() => {
            // wait for the dialog to be shown
            if (canShare) {
                this.$shareBtn.click();
            }
            else {
                this.$downloadBtn.click();
            }
        }, 500);

        this.createPreviewElement(files[0])
            .then(canPreview => {
                if (canPreview) {
                    console.log('the file is able to preview');
                }
                else {
                    console.log('the file is not able to preview');
                }
            })
            .catch(r => console.error(r));
    }

    _downloadFilesIndividually(files) {
        let tmpBtn = document.createElement("a");
        for (let i=0; i<files.length; i++) {
            tmpBtn.download = files[i].name;
            tmpBtn.href = URL.createObjectURL(files[i]);
            tmpBtn.click();
        }
    }

    hide() {
        super.hide();
        setTimeout(async () => {
            this.$shareBtn.setAttribute('hidden', true);
            this.$downloadBtn.setAttribute('disabled', true);
            this.$previewBox.innerHTML = '';
            this._busy = false;
            await this._nextFiles();
        }, 300);
    }
}

class ReceiveRequestDialog extends ReceiveDialog {

    constructor() {
        super('receive-request-dialog');

        this.$acceptRequestBtn = this.$el.querySelector('#accept-request');
        this.$declineRequestBtn = this.$el.querySelector('#decline-request');
        this.$acceptRequestBtn.addEventListener('click', _ => this._respondToFileTransferRequest(true));
        this.$declineRequestBtn.addEventListener('click', _ => this._respondToFileTransferRequest(false));

        Events.on('files-transfer-request', e => this._onRequestFileTransfer(e.detail.request, e.detail.peerId))
        Events.on('keydown', e => this._onKeyDown(e));
        this._filesTransferRequestQueue = [];
    }

    _onKeyDown(e) {
        if (!this.isShown()) return;

        if (e.code === "Escape") {
            this._respondToFileTransferRequest(false);
        }
    }

    _onRequestFileTransfer(request, peerId) {
        this._filesTransferRequestQueue.push({request: request, peerId: peerId});
        if (this.isShown()) return;
        this._dequeueRequests();
    }

    _dequeueRequests() {
        if (!this._filesTransferRequestQueue.length) return;
        let {request, peerId} = this._filesTransferRequestQueue.shift();
        this._showRequestDialog(request, peerId)
    }

    _showRequestDialog(request, peerId) {
        this.correspondingPeerId = peerId;

        const displayName = $(peerId).ui._displayName();
        const connectionHash = $(peerId).ui._connectionHash;

        const badgeClassName = $(peerId).ui._badgeClassName();

        this._parseFileData(displayName, connectionHash, request.header, request.imagesOnly, request.totalSize, badgeClassName);

        if (request.thumbnailDataUrl && request.thumbnailDataUrl.substring(0, 22) === "data:image/jpeg;base64") {
            let element = document.createElement('img');
            element.src = request.thumbnailDataUrl;
            this.$previewBox.appendChild(element)
        }

        const transferRequestTitle= request.imagesOnly
            ? Localization.getTranslation('document-titles.image-transfer-requested')
            : Localization.getTranslation('document-titles.file-transfer-requested');

        this.$receiveTitle.innerText = transferRequestTitle;

        document.title =  `${transferRequestTitle} - ${APP_TITLE}`;
        changeFavicon("images/favicon-96x96-notification.png");

        this.$acceptRequestBtn.removeAttribute('disabled');
        this.show();
    }

    _respondToFileTransferRequest(accepted) {
        Events.fire('respond-to-files-transfer-request', {
            to: this.correspondingPeerId,
            accepted: accepted
        })
        if (accepted) {
            Events.fire('set-progress', {peerId: this.correspondingPeerId, progress: 0, status: 'wait'});
            NoSleepUI.enable();
        }
        this.hide();
    }

    hide() {
        // clear previewBox after dialog is closed
        setTimeout(() => {
            this.$previewBox.innerHTML = '';
            this.$acceptRequestBtn.setAttribute('disabled', true);
        }, 300);

        super.hide();

        // show next request
        setTimeout(() => this._dequeueRequests(), 300);
    }
}

class InputKeyContainer {
    constructor(inputKeyContainer, evaluationRegex, onAllCharsFilled, onNoAllCharsFilled, onLastCharFilled) {

        this.$inputKeyContainer = inputKeyContainer;
        this.$inputKeyChars = inputKeyContainer.querySelectorAll('input');

        this.$inputKeyChars.forEach(char => char.addEventListener('input', e => this._onCharsInput(e)));
        this.$inputKeyChars.forEach(char => char.addEventListener('keydown', e => this._onCharsKeyDown(e)));
        this.$inputKeyChars.forEach(char => char.addEventListener('keyup', e => this._onCharsKeyUp(e)));
        this.$inputKeyChars.forEach(char => char.addEventListener('focus', e => e.target.select()));
        this.$inputKeyChars.forEach(char => char.addEventListener('click', e => e.target.select()));

        this.evalRgx = evaluationRegex

        this._onAllCharsFilled = onAllCharsFilled;
        this._onNotAllCharsFilled = onNoAllCharsFilled;
        this._onLastCharFilled = onLastCharFilled;
    }

    _enableChars() {
        this.$inputKeyChars.forEach(char => char.removeAttribute('disabled'));
    }

    _disableChars() {
        this.$inputKeyChars.forEach(char => char.setAttribute('disabled', true));
    }

    _clearChars() {
        this.$inputKeyChars.forEach(char => char.value = '');
    }

    _cleanUp() {
        this._clearChars();
        this._disableChars();
    }

    _onCharsInput(e) {
        if (!e.target.value.match(this.evalRgx)) {
            e.target.value = '';
            return;
        }
        this._evaluateKeyChars();

        let nextSibling = e.target.nextElementSibling;
        if (nextSibling) {
            e.preventDefault();
            nextSibling.focus();
        }
    }

    _onCharsKeyDown(e) {
        let previousSibling = e.target.previousElementSibling;
        let nextSibling = e.target.nextElementSibling;
        if (e.key === "Backspace" && previousSibling && !e.target.value) {
            previousSibling.value = '';
            previousSibling.focus();
        }
        else if (e.key === "ArrowRight" && nextSibling) {
            e.preventDefault();
            nextSibling.focus();
        }
        else if (e.key === "ArrowLeft" && previousSibling) {
            e.preventDefault();
            previousSibling.focus();
        }
    }

    _onCharsKeyUp(e) {
        // deactivate submit btn when e.g. using backspace to clear element
        if (!e.target.value) {
            this._evaluateKeyChars();
        }
    }

    _getInputKey() {
        let key = "";
        this.$inputKeyChars.forEach(char => {
            key += char.value;
        })
        return key;
    }

    _onPaste(pastedKey) {
        let rgx = new RegExp("(?!" + this.evalRgx.source + ").", "g");
        pastedKey = pastedKey.replace(rgx,'').substring(0, this.$inputKeyChars.length)
        for (let i = 0; i < pastedKey.length; i++) {
            document.activeElement.value = pastedKey.charAt(i);
            let nextSibling = document.activeElement.nextElementSibling;
            if (!nextSibling) break;
            nextSibling.focus();
        }
        this._evaluateKeyChars();
    }

    _evaluateKeyChars() {
        if (this.$inputKeyContainer.querySelectorAll('input:placeholder-shown').length > 0) {
            this._onNotAllCharsFilled();
        }
        else {
            this._onAllCharsFilled();

            const lastCharFocused = document.activeElement === this.$inputKeyChars[this.$inputKeyChars.length - 1];
            if (lastCharFocused) {
                this._onLastCharFilled();
            }
        }
    }

    focusLastChar() {
        let lastChar = this.$inputKeyChars[this.$inputKeyChars.length-1];
        lastChar.focus();
    }
}

class PairDeviceDialog extends Dialog {
    constructor() {
        super('pair-device-dialog');
        this.$pairDeviceHeaderBtn = $('pair-device');
        this.$editPairedDevicesHeaderBtn = $('edit-paired-devices');
        this.$footerInstructionsPairedDevices = $$('.discovery-wrapper .badge-room-secret');

        this.$key = this.$el.querySelector('.key');
        this.$qrCode = this.$el.querySelector('.key-qr-code');
        this.$form = this.$el.querySelector('form');
        this.$closeBtn = this.$el.querySelector('[close]')
        this.$pairSubmitBtn = this.$el.querySelector('button[type="submit"]');

        this.inputKeyContainer = new InputKeyContainer(
            this.$el.querySelector('.input-key-container'),
            /\d/,
            () => this.$pairSubmitBtn.removeAttribute('disabled'),
            () => this.$pairSubmitBtn.setAttribute('disabled', true),
            () => this._submit()
        );

        this.$pairDeviceHeaderBtn.addEventListener('click', _ => this._pairDeviceInitiate());
        this.$form.addEventListener('submit', e => this._onSubmit(e));
        this.$closeBtn.addEventListener('click', _ => this._close());

        Events.on('keydown', e => this._onKeyDown(e));
        Events.on('ws-disconnected', _ => this.hide());
        Events.on('pair-device-initiated', e => this._onPairDeviceInitiated(e.detail));
        Events.on('pair-device-joined', e => this._onPairDeviceJoined(e.detail.peerId, e.detail.roomSecret));
        Events.on('peers', e => this._onPeers(e.detail));
        Events.on('peer-joined', e => this._onPeerJoined(e.detail));
        Events.on('pair-device-join-key-invalid', _ => this._onPublicRoomJoinKeyInvalid());
        Events.on('pair-device-canceled', e => this._onPairDeviceCanceled(e.detail));
        Events.on('evaluate-number-room-secrets', _ => this._evaluateNumberRoomSecrets())
        Events.on('secret-room-deleted', e => this._onSecretRoomDeleted(e.detail));
        this.$el.addEventListener('paste', e => this._onPaste(e));
        this.$qrCode.addEventListener('click', _ => this._copyPairUrl());

        this.pairPeer = {};
    }

    _onKeyDown(e) {
        if (!this.isShown()) return;

        if (e.code === "Escape") {
            // Timeout to prevent share mode from getting cancelled simultaneously
            setTimeout(() => this._close(), 50);
        }
    }

    _onPaste(e) {
        e.preventDefault();
        let pastedKey = e.clipboardData
            .getData("Text")
            .replace(/\D/g,'')
            .substring(0, 6);
        this.inputKeyContainer._onPaste(pastedKey);
    }

    _pairDeviceInitiate() {
        Events.fire('pair-device-initiate');
    }

    _onPairDeviceInitiated(msg) {
        this.pairKey = msg.pairKey;
        this.roomSecret = msg.roomSecret;
        this._setKeyAndQRCode();
        this.inputKeyContainer._enableChars();
        this.show();
    }

    _setKeyAndQRCode() {
        this.$key.innerText = `${this.pairKey.substring(0,3)} ${this.pairKey.substring(3,6)}`

        // Display the QR code for the url
        const qr = new QRCode({
            content: this._getPairUrl(),
            width: 130,
            height: 130,
            padding: 1,
            background: 'white',
            color: 'rgb(18, 18, 18)',
            ecl: "L",
            join: true
        });
        this.$qrCode.innerHTML = qr.svg();
    }

    _getPairUrl() {
        let url = new URL(location.href);
        url.searchParams.append('pair_key', this.pairKey)
        return url.href;
    }

    _copyPairUrl() {
        navigator.clipboard.writeText(this._getPairUrl())
            .then(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.pair-url-copied-to-clipboard"));
            })
            .catch(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.copied-to-clipboard-error"));
            })
    }

    _onSubmit(e) {
        e.preventDefault();
        this._submit();
    }

    _submit() {
        let inputKey = this.inputKeyContainer._getInputKey();
        this._pairDeviceJoin(inputKey);
    }

    _pairDeviceJoin(pairKey) {
        if (/^\d{6}$/g.test(pairKey)) {
            Events.fire('pair-device-join', pairKey);
            this.inputKeyContainer.focusLastChar();
        }
    }

    _onPairDeviceJoined(peerId, roomSecret) {
        // abort if peer is another tab on the same browser and remove room-type from gui
        if (BrowserTabsConnector.peerIsSameBrowser(peerId)) {
            this._cleanUp();
            this.hide();

            Events.fire('room-secrets-deleted', [roomSecret]);

            Events.fire('notify-user', Localization.getTranslation("notifications.pairing-tabs-error"));
            return;
        }

        // save pairPeer and wait for it to connect to ensure both devices have gotten the roomSecret
        this.pairPeer = {
            "peerId": peerId,
            "roomSecret": roomSecret
        };
    }

    _onPeers(message) {
        message.peers.forEach(messagePeer => {
            this._evaluateJoinedPeer(messagePeer.id, message.roomType, message.roomId);
        });
    }

    _onPeerJoined(message) {
        this._evaluateJoinedPeer(message.peer.id, message.roomType, message.roomId);
    }

    _evaluateJoinedPeer(peerId, roomType, roomId) {
        const noPairPeerSaved = !Object.keys(this.pairPeer);

        if (!peerId || !roomType || !roomId || noPairPeerSaved) return;

        const samePeerId = peerId === this.pairPeer.peerId;
        const sameRoomSecret = roomId === this.pairPeer.roomSecret;
        const typeIsSecret = roomType === "secret";

        if (!samePeerId || !sameRoomSecret || !typeIsSecret) return;

        this._onPairPeerJoined(peerId, roomId);
        this.pairPeer = {};
    }

    _onPairPeerJoined(peerId, roomSecret) {
        // if devices are paired that are already connected we must save the names at this point
        const $peer = $(peerId);
        let displayName, deviceName;
        if ($peer) {
            displayName = $peer.ui._peer.name.displayName;
            deviceName = $peer.ui._peer.name.deviceName;
        }

        PersistentStorage
            .addRoomSecret(roomSecret, displayName, deviceName)
            .then(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.pairing-success"));
                this._evaluateNumberRoomSecrets();
            })
            .finally(() => {
                this._cleanUp();
                this.hide();
            })
            .catch(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.pairing-not-persistent"));
                PersistentStorage.logBrowserNotCapable();
            });
    }

    _onPublicRoomJoinKeyInvalid() {
        Events.fire('notify-user', Localization.getTranslation("notifications.pairing-key-invalid"));
    }

    _close() {
        this._pairDeviceCancel();
    }

    _pairDeviceCancel() {
        this.hide();
        this._cleanUp();
        Events.fire('pair-device-cancel');
    }

    _onPairDeviceCanceled(pairKey) {
        Events.fire('notify-user', Localization.getTranslation("notifications.pairing-key-invalidated", null, {key: pairKey}));
    }

    _cleanUp() {
        this.roomSecret = null;
        this.pairKey = null;
        this.inputKeyContainer._cleanUp();
        this.pairPeer = {};
    }

    _onSecretRoomDeleted(roomSecret) {
        PersistentStorage
            .deleteRoomSecret(roomSecret)
            .then(_ => {
                this._evaluateNumberRoomSecrets();
            });
    }

    _evaluateNumberRoomSecrets() {
        PersistentStorage
            .getAllRoomSecrets()
            .then(roomSecrets => {
                if (roomSecrets.length > 0) {
                    this.$editPairedDevicesHeaderBtn.removeAttribute('hidden');
                    this.$footerInstructionsPairedDevices.removeAttribute('hidden');
                }
                else {
                    this.$editPairedDevicesHeaderBtn.setAttribute('hidden', true);
                    this.$footerInstructionsPairedDevices.setAttribute('hidden', true);
                }
                Events.fire('evaluate-footer-badges');
            });
    }
}

class EditPairedDevicesDialog extends Dialog {
    constructor() {
        super('edit-paired-devices-dialog');
        this.$pairedDevicesWrapper = this.$el.querySelector('.paired-devices-wrapper');
        this.$footerBadgePairedDevices = $$('.discovery-wrapper .badge-room-secret');

        $('edit-paired-devices').addEventListener('click', _ => this._onEditPairedDevices());
        this.$footerBadgePairedDevices.addEventListener('click', _ => this._onEditPairedDevices());

        Events.on('peer-display-name-changed', e => this._onPeerDisplayNameChanged(e));
        Events.on('keydown', e => this._onKeyDown(e));
    }

    _onKeyDown(e) {
        if (!this.isShown()) return;

        if (e.code === "Escape") {
            this.hide();
        }
    }

    async _initDOM() {
        const pairedDeviceRemovedString = Localization.getTranslation("dialogs.paired-device-removed");
        const unpairString = Localization.getTranslation("dialogs.unpair").toUpperCase();
        const autoAcceptString = Localization.getTranslation("dialogs.auto-accept").toLowerCase();
        const roomSecretsEntries = await PersistentStorage.getAllRoomSecretEntries();

        roomSecretsEntries
            .forEach(roomSecretsEntry => {
                let $pairedDevice = document.createElement('div');
                $pairedDevice.classList.add("paired-device");
                $pairedDevice.setAttribute('placeholder', pairedDeviceRemovedString);

                $pairedDevice.innerHTML = `
                    <div class="display-name">
                        <span class="fw">
                            ${roomSecretsEntry.display_name}
                        </span>
                    </div>
                    <div class="device-name">
                        <span class="fw">
                            ${roomSecretsEntry.device_name}
                        </span>
                    </div>
                    <div class="button-wrapper row fw center wrap">
                        <div class="center grow">
                            <span class="center wrap">
                                ${autoAcceptString}
                            </span>
                            <label class="auto-accept switch pointer m-1">
                                <input type="checkbox" ${roomSecretsEntry.auto_accept ? "checked" : ""}>
                                <div class="slider round"></div>
                            </label>
                        </div>
                        <button class="btn grow" type="button">${unpairString}</button>
                    </div>`

                $pairedDevice
                    .querySelector('input[type="checkbox"]')
                    .addEventListener('click', e => {
                        PersistentStorage
                            .updateRoomSecretAutoAccept(roomSecretsEntry.secret, e.target.checked)
                            .then(roomSecretsEntry => {
                                Events.fire('auto-accept-updated', {
                                    'roomSecret': roomSecretsEntry.entry.secret,
                                    'autoAccept': e.target.checked
                                });
                            });
                    });

                $pairedDevice
                    .querySelector('button')
                    .addEventListener('click', e => {
                        PersistentStorage
                            .deleteRoomSecret(roomSecretsEntry.secret)
                            .then(roomSecret => {
                                Events.fire('room-secrets-deleted', [roomSecret]);
                                Events.fire('evaluate-number-room-secrets');
                                $pairedDevice.innerText = "";
                            });
                    })

                this.$pairedDevicesWrapper.appendChild($pairedDevice)
            })
    }

    hide() {
        super.hide();
        setTimeout(() => {
            this.$pairedDevicesWrapper.innerHTML = ""
        }, 300);
    }

    _onEditPairedDevices() {
        this._initDOM()
            .then(_ => {
                this._evaluateOverflowing(this.$pairedDevicesWrapper);
                this.show();
            });
    }

    _clearRoomSecrets() {
        PersistentStorage
            .getAllRoomSecrets()
            .then(roomSecrets => {
                PersistentStorage
                    .clearRoomSecrets()
                    .finally(() => {
                        Events.fire('room-secrets-deleted', roomSecrets);
                        Events.fire('evaluate-number-room-secrets');
                        Events.fire('notify-user', Localization.getTranslation("notifications.pairing-cleared"));
                        this.hide();
                    })
            });
    }

    _onPeerDisplayNameChanged(e) {
        const peerId = e.detail.peerId;
        const peerNode = $(peerId);

        if (!peerNode) return;

        const peer = peerNode.ui._peer;

        if (!peer || !peer._roomIds["secret"]) return;

        PersistentStorage
            .updateRoomSecretNames(peer._roomIds["secret"], peer.name.displayName, peer.name.deviceName)
            .then(roomSecretEntry => {
                console.log(`Successfully updated DisplayName and DeviceName for roomSecretEntry ${roomSecretEntry.key}`);
            })
    }
}

class PublicRoomDialog extends Dialog {
    constructor() {
        super('public-room-dialog');

        this.$key = this.$el.querySelector('.key');
        this.$qrCode = this.$el.querySelector('.key-qr-code');
        this.$form = this.$el.querySelector('form');
        this.$closeBtn = this.$el.querySelector('[close]');
        this.$leaveBtn = this.$el.querySelector('.leave-room');
        this.$joinSubmitBtn = this.$el.querySelector('button[type="submit"]');
        this.$headerBtnJoinPublicRoom = $('join-public-room');
        this.$footerBadgePublicRoomDevices = $$('.discovery-wrapper .badge-room-public-id');


        this.$form.addEventListener('submit', e => this._onSubmit(e));
        this.$closeBtn.addEventListener('click', _ => this.hide());
        this.$leaveBtn.addEventListener('click', _ => this._leavePublicRoom())

        this.$headerBtnJoinPublicRoom.addEventListener('click', _ => this._onHeaderBtnClick());
        this.$footerBadgePublicRoomDevices.addEventListener('click', _ => this._onHeaderBtnClick());

        this.inputKeyContainer = new InputKeyContainer(
            this.$el.querySelector('.input-key-container'),
            /[a-z|A-Z]/,
            () => this.$joinSubmitBtn.removeAttribute('disabled'),
            () => this.$joinSubmitBtn.setAttribute('disabled', true),
            () => this._submit()
        );

        Events.on('keydown', e => this._onKeyDown(e));
        Events.on('public-room-created', e => this._onPublicRoomCreated(e.detail));
        Events.on('peers', e => this._onPeers(e.detail));
        Events.on('peer-joined', e => this._onPeerJoined(e.detail));
        Events.on('public-room-id-invalid', e => this._onPublicRoomIdInvalid(e.detail));
        Events.on('public-room-left', _ => this._onPublicRoomLeft());
        this.$el.addEventListener('paste', e => this._onPaste(e));
        this.$qrCode.addEventListener('click', _ => this._copyShareRoomUrl());

        Events.on('ws-connected', _ => this._onWsConnected());
        Events.on('translation-loaded', _ => this.setFooterBadge());
    }

    _onKeyDown(e) {
        if (!this.isShown()) return;

        if (e.code === "Escape") {
            this.hide();
        }
    }

    _onPaste(e) {
        e.preventDefault();
        let pastedKey = e.clipboardData.getData("Text");
        this.inputKeyContainer._onPaste(pastedKey);
    }

    _onHeaderBtnClick() {
        if (this.roomId) {
            this.show();
        }
        else {
            this._createPublicRoom();
        }
    }

    _createPublicRoom() {
        Events.fire('create-public-room');
    }

    _onPublicRoomCreated(roomId) {
        this.roomId = roomId;

        this._setKeyAndQrCode();

        this.show();

        sessionStorage.setItem('public_room_id', roomId);
    }

    _setKeyAndQrCode() {
        if (!this.roomId) return;

        this.$key.innerText = this.roomId.toUpperCase();

        // Display the QR code for the url
        const qr = new QRCode({
            content: this._getShareRoomUrl(),
            width: 130,
            height: 130,
            padding: 1,
            background: 'white',
            color: 'rgb(18, 18, 18)',
            ecl: "L",
            join: true
        });
        this.$qrCode.innerHTML = qr.svg();

        this.setFooterBadge();
    }

    setFooterBadge() {
        if (!this.roomId) return;

        this.$footerBadgePublicRoomDevices.innerText = Localization.getTranslation("footer.public-room-devices", null, {
            roomId: this.roomId.toUpperCase()
        });
        this.$footerBadgePublicRoomDevices.removeAttribute('hidden');

        Events.fire('evaluate-footer-badges');
    }

    _getShareRoomUrl() {
        let url = new URL(location.href);
        url.searchParams.append('room_id', this.roomId)
        return url.href;
    }

    _copyShareRoomUrl() {
        navigator.clipboard.writeText(this._getShareRoomUrl())
            .then(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.room-url-copied-to-clipboard"));
            })
            .catch(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.copied-to-clipboard-error"));
            })
    }

    _onWsConnected() {
        let roomId = sessionStorage.getItem('public_room_id');

        if (!roomId) return;

        this.roomId = roomId;
        this._setKeyAndQrCode();

        this._joinPublicRoom(roomId, true);
    }

    _onSubmit(e) {
        e.preventDefault();
        this._submit();
    }

    _submit() {
        let inputKey = this.inputKeyContainer._getInputKey();
        this._joinPublicRoom(inputKey);
    }

    _joinPublicRoom(roomId, createIfInvalid = false) {
        roomId = roomId.toLowerCase();
        if (/^[a-z]{5}$/g.test(roomId)) {
            this.roomIdJoin = roomId;

            this.inputKeyContainer.focusLastChar();

            Events.fire('join-public-room', {
                roomId: roomId,
                createIfInvalid: createIfInvalid
            });
        }
    }

    _onPeers(message) {
        message.peers.forEach(messagePeer => {
            this._evaluateJoinedPeer(messagePeer.id, message.roomId);
        });
    }

    _onPeerJoined(message) {
        this._evaluateJoinedPeer(message.peer.id, message.roomId);
    }

    _evaluateJoinedPeer(peerId, roomId) {
        const isInitiatedRoomId = roomId === this.roomId;
        const isJoinedRoomId = roomId === this.roomIdJoin;

        if (!peerId || !roomId || !(isInitiatedRoomId || isJoinedRoomId)) return;

        this.hide();

        sessionStorage.setItem('public_room_id', roomId);

        if (isJoinedRoomId) {
            this.roomId = roomId;
            this.roomIdJoin = false;
            this._setKeyAndQrCode();
        }
    }

    _onPublicRoomIdInvalid(roomId) {
        Events.fire('notify-user', Localization.getTranslation("notifications.public-room-id-invalid"));
        if (roomId === sessionStorage.getItem('public_room_id')) {
            sessionStorage.removeItem('public_room_id');
        }
    }

    _leavePublicRoom() {
        Events.fire('leave-public-room', this.roomId);
    }

    _onPublicRoomLeft() {
        let publicRoomId = this.roomId.toUpperCase();
        this.hide();
        this._cleanUp();
        Events.fire('notify-user', Localization.getTranslation("notifications.public-room-left", null, {publicRoomId: publicRoomId}));
    }

    show() {
        this.inputKeyContainer._enableChars();
        super.show();
    }

    hide() {
        this.inputKeyContainer._cleanUp();
        super.hide();
    }

    _cleanUp() {
        this.roomId = null;
        this.inputKeyContainer._cleanUp();
        sessionStorage.removeItem('public_room_id');
        this.$footerBadgePublicRoomDevices.setAttribute('hidden', true);
        Events.fire('evaluate-footer-badges');
    }
}

// 房间面板（由原 InviteDialog 扩展）：当前房间码/二维码/复制/分享/换码/加入他人码/设备列表/诊断
class RoomDialog extends Dialog {
    constructor() {
        super('room-dialog');

        this.$headerBtn = $('invite-device');
        this.$key = this.$el.querySelector('.key.invite-code');
        this.$qrCode = this.$el.querySelector('.room-qr-code');
        this.$form = this.$el.querySelector('form');
        this.$copyBtn = this.$el.querySelector('.room-copy-url');
        this.$shareBtn = this.$el.querySelector('.room-share-url');
        this.$changeBtn = this.$el.querySelector('.room-change-code');
        this.$submitBtn = this.$el.querySelector('button[type="submit"]');
        this.$diagnostics = this.$el.querySelector('.room-diagnostics');
        this.$diagnosticsOutput = this.$el.querySelector('.room-diagnostics .diagnostics-output');
        this.$diagnosticsCopy = this.$el.querySelector('.room-diagnostics-copy');
        this.$diagnosticsRefresh = this.$el.querySelector('.room-diagnostics-refresh');
        // 关于页已移除：版本号显示在诊断折叠区底部
        this.$diagnosticsVersion = this.$el.querySelector('.room-diagnostics-version');
        if (this.$diagnosticsVersion) this.$diagnosticsVersion.textContent = `v${APP_VERSION}`;

        this.$localAuthBtn = this.$el.querySelector('.room-local-auth');
        if (this.$localAuthBtn) {
            this.$localAuthBtn.addEventListener('click', _ => Events.fire('request-local-network-access', {}));
        }

        // 传输网络模式：仅局域网直连（默认）/ 允许公网打洞
        this.$networkRadios = this.$el.querySelectorAll('input[name="room-network-mode"]');
        this.$networkRadios.forEach(radio => {
            radio.addEventListener('change', () => {
                if (radio.checked) this._onNetworkModeChange(radio.value);
            });
        });
        this._syncNetworkModeUI();

        // 主界面顶部房间条（房间码 + 设备数 + 信令状态 + 邀请按钮）
        this.$roomBar = $('room-bar');
        this.$roomBarInvite = $('room-bar-invite');
        this.$roomStatusDot = this.$roomBar ? this.$roomBar.querySelector('.room-status-dot') : null;
        this.$roomBarState = this.$roomBar ? this.$roomBar.querySelector('.room-bar-state') : null;
        this.$roomBarCode = this.$roomBar ? this.$roomBar.querySelector('.room-bar-code') : null;
        this.$roomBarDevices = this.$roomBar ? this.$roomBar.querySelector('.room-bar-devices') : null;
        this.$noPeersInvite = $('no-peers-invite');

        this._changeConfirmPending = false;
        this._changeConfirmTimer = null;

        this.inputKeyContainer = new InputKeyContainer(
            this.$el.querySelector('.room-code-input'),
            /[ABCDEFGHJKMNPQRSTUVWXYZ2-9]/i,
            () => this.$submitBtn.removeAttribute('disabled'),
            () => this.$submitBtn.setAttribute('disabled', true),
            () => this._submit()
        );

        this.$headerBtn.addEventListener('click', _ => this._onHeaderBtnClick());
        // 移动端底部操作栏的“房间”入口
        const $mobileRoomBtn = $('mb-room');
        if ($mobileRoomBtn) $mobileRoomBtn.addEventListener('click', _ => this._onHeaderBtnClick());
        if (this.$roomBar) {
            this.$roomBar.addEventListener('click', e => {
                if (e.target.closest('#room-bar-invite')) return;
                this.show();
            });
            this.$roomBar.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    this.show();
                }
            });
        }
        if (this.$roomBarInvite) {
            this.$roomBarInvite.addEventListener('click', e => {
                e.stopPropagation();
                this.show();
            });
        }
        // 点房间码直接复制邀请链接（不打开房间面板）
        if (this.$roomBarCode) {
            this.$roomBarCode.addEventListener('click', e => {
                e.stopPropagation();
                this._copyLink();
            });
            this.$roomBarCode.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    this._copyLink();
                }
            });
        }
        if (this.$noPeersInvite) {
            this.$noPeersInvite.addEventListener('click', _ => this.show());
        }
        this.$form.addEventListener('submit', e => this._onSubmit(e));
        this.$qrCode.addEventListener('click', _ => this._copyLink());
        this.$copyBtn.addEventListener('click', _ => this._copyLink());
        this.$shareBtn.addEventListener('click', _ => this._shareLink());
        this.$changeBtn.addEventListener('click', _ => this._onChangeCodeClick());
        this.$el.addEventListener('paste', e => this._onPaste(e));
        this.$diagnostics.addEventListener('toggle', _ => {
            if (this.$diagnostics.open) this._renderDiagnostics();
        });
        this.$diagnosticsCopy.addEventListener('click', _ => this._copyDiagnostics());
        this.$diagnosticsRefresh.addEventListener('click', _ => this._renderDiagnostics());

        if (navigator.share) {
            this.$shareBtn.removeAttribute('hidden');
        }

        Events.on('keydown', e => this._onKeyDown(e));
        Events.on('home-code-changed', _ => {
            this._refresh();
            this._renderRoomBar();
        });
        Events.on('peer-joined', _ => this._renderRoomBar());
        Events.on('peers', _ => this._renderRoomBar());
        Events.on('peer-disconnected', _ => this._renderRoomBar());
        Events.on('peer-state-updated', _ => this._renderRoomBar());
        Events.on('peer-display-name-changed', _ => this._renderRoomBar());
        Events.on('peer-added', _ => this._renderRoomBar());
        Events.on('ws-connected', _ => this._renderRoomBar());
        Events.on('ws-disconnected', _ => this._renderRoomBar());
        Events.on('online', _ => this._renderRoomBar());
        Events.on('offline', _ => this._renderRoomBar());
        Events.on('translation-loaded', _ => this._renderRoomBar());
        Events.on('network-mode-changed', _ => this._syncNetworkModeUI());

        // 初始渲染（之后随信令/连接事件更新）
        this._refresh();
        this._renderRoomBar();
    }

    _onHeaderBtnClick() {
        if (this.isShown()) this.hide();
        else this.show();
    }

    _onKeyDown(e) {
        if (!this.isShown()) return;

        if (e.code === "Escape") {
            this.hide();
        }
    }

    _onPaste(e) {
        e.preventDefault();
        const pasted = e.clipboardData.getData("Text");
        // 支持直接粘贴完整邀请链接（.../#home=CODE）或裸短码
        const match = pasted.match(/home=([A-Za-z0-9]{8})/);
        const raw = (match ? match[1] : pasted.replace(/[^A-Za-z0-9]/g, '')).toUpperCase();
        this.inputKeyContainer._onPaste(raw.substring(0, 8));
    }

    show() {
        this._refresh();
        this._resetChangeCodeBtn();
        this._renderRoomBar();
        this._syncNetworkModeUI();
        if (this.$diagnostics.open) this._renderDiagnostics();
        this.inputKeyContainer._enableChars();
        super.show();
    }

    hide() {
        this._resetChangeCodeBtn();
        this.inputKeyContainer._cleanUp();
        super.hide();
    }

    _refresh() {
        const code = HomeCode.current();
        if (!code) return;
        this.$key.innerText = HomeCode.format(code);

        try {
            const qr = new QRCode({
                content: HomeCode.getInviteUrl(code),
                width: 130,
                height: 130,
                padding: 1,
                background: 'white',
                color: 'rgb(18, 18, 18)',
                ecl: "L",
                join: true
            });
            this.$qrCode.innerHTML = qr.svg();
        } catch (e) {
            console.error('RoomDialog: QR render failed', e);
        }
    }

    _copyLink() {
        navigator.clipboard.writeText(HomeCode.getInviteUrl())
            .then(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.invite-url-copied"));
            })
            .catch(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.copied-to-clipboard-error"));
            });
    }

    _shareLink() {
        if (!navigator.share) return;
        navigator.share({url: HomeCode.getInviteUrl()})
            .then(_ => {
                // 系统分享面板已接管
            })
            .catch(_ => {
                // 用户取消分享不提示
            });
    }

    // 换码需二次点击确认，避免误触把自己踢出当前房间
    async _onChangeCodeClick() {
        if (!this._changeConfirmPending) {
            this._changeConfirmPending = true;
            this.$changeBtn.textContent = Localization.getTranslation('dialogs.room-change-code-confirm');
            this.$changeBtn.dataset.confirm = '1';
            clearTimeout(this._changeConfirmTimer);
            this._changeConfirmTimer = setTimeout(() => this._resetChangeCodeBtn(), 4000);
            return;
        }
        this._resetChangeCodeBtn();
        await HomeCode.regenerate();
        Events.fire('notify-user', Localization.getTranslation("notifications.invite-code-changed"));
        this._refresh();
    }

    _resetChangeCodeBtn() {
        clearTimeout(this._changeConfirmTimer);
        this._changeConfirmPending = false;
        if (this.$changeBtn) {
            delete this.$changeBtn.dataset.confirm;
            this.$changeBtn.textContent = Localization.getTranslation('dialogs.room-change-code');
        }
    }

    _onSubmit(e) {
        e.preventDefault();
        this._submit();
    }

    _submit() {
        this._applyCode(this.inputKeyContainer._getInputKey());
    }

    async _applyCode(input) {
        const code = HomeCode.normalize(input);
        if (!code) {
            Events.fire('notify-user', Localization.getTranslation("notifications.invite-code-invalid"));
            return;
        }
        if (code === HomeCode.current()) {
            Events.fire('notify-user', Localization.getTranslation("notifications.invite-code-same"));
            this.hide();
            return;
        }
        await HomeCode.set(code);
        // network.js 监听 home-code-changed 后会用新的 home_hash 重连
        Events.fire('notify-user', Localization.getTranslation("notifications.invite-code-changed"));
        this.hide();
    }

    // 顶部房间条：信令状态点 + 房间码 + 设备数/直连数（设备行本身在 x-peers 聊天式列表里）
    _renderRoomBar() {
        if (!this.$roomBar) return;
        const code = HomeCode.current();
        if (this.$roomBarCode) this.$roomBarCode.textContent = code ? HomeCode.format(code) : '—';

        const pd = getLanShare();
        const wsConnected = pd && pd.server && pd.server._isConnected();
        const online = navigator.onLine;
        let dotState;
        if (!online) dotState = 'offline';
        else if (wsConnected) dotState = 'connected';
        else dotState = 'reconnecting';
        if (this.$roomStatusDot) {
            this.$roomStatusDot.dataset.state = dotState;
            this.$roomStatusDot.title = Localization.getTranslation(`room.ws-${dotState}`);
        }
        // 断线（重连中 / 离线）时整条房间条变色并显示醒目的状态文字
        this.$roomBar.dataset.state = dotState;
        if (this.$roomBarState) {
            if (dotState === 'connected') {
                this.$roomBarState.hidden = true;
                this.$roomBarState.textContent = '';
            }
            else {
                this.$roomBarState.hidden = false;
                this.$roomBarState.textContent = Localization.getTranslation(`room.ws-${dotState}`);
            }
        }

        const roster = pd && pd.peersUI ? Object.keys(pd.peersUI.peers) : [];
        const states = pd && pd.peersUI ? pd.peersUI.connectionStates : {};
        const connectedCount = roster.filter(id => states[id] && states[id].state === 'connected').length;
        if (this.$roomBarDevices) {
            if (roster.length === 0) {
                this.$roomBarDevices.textContent = Localization.getTranslation('room.no-devices');
            } else {
                // addDataToTranslation 要求 data 里的占位符在文案中都存在：单数文案只有 {{connected}}
                this.$roomBarDevices.textContent = roster.length === 1
                    ? Localization.getTranslation('room.devices-count-one', null, {connected: connectedCount})
                    : Localization.getTranslation('room.devices-count', null, {count: roster.length, connected: connectedCount});
            }
        }
    }

    _renderDiagnostics() {
        if (!this.$diagnosticsOutput) return;
        this.$diagnosticsOutput.textContent = Diagnostics.getReportText();
    }

    // 传输网络模式设置 -------------------------------------------------------

    _syncNetworkModeUI() {
        if (!this.$networkRadios || typeof NetworkMode === 'undefined') return;
        const mode = NetworkMode.get();
        this.$networkRadios.forEach(radio => {
            radio.checked = radio.value === mode;
        });
    }

    // 是否有传输正在进行（含已发起请求等待应答 / 接收箱待确认）：进行中禁止切换模式
    _isTransferInProgress() {
        const pd = getLanShare();
        if (!pd) return false;
        const peers = (pd.peers && pd.peers.peers) || {};
        for (const peerId in peers) {
            const peer = peers[peerId];
            if (!peer) continue;
            if (peer._busy || peer._requestPending || peer._requestedFilesMeta) return true;
            if (peer._filesQueue && peer._filesQueue.length > 0) return true;
            if (peer._filesRequested && peer._filesRequested.length > 0) return true;
            const $peer = $(peerId);
            if ($peer && $peer.hasAttribute('status')) return true;
        }
        return false;
    }

    _onNetworkModeChange(mode) {
        if (typeof NetworkMode === 'undefined') return;
        mode = mode === NetworkMode.ANY ? NetworkMode.ANY : NetworkMode.LAN;
        if (mode === NetworkMode.get()) {
            this._syncNetworkModeUI();
            return;
        }
        if (this._isTransferInProgress()) {
            this._syncNetworkModeUI();
            Events.fire('notify-user', Localization.getTranslation('notifications.network-mode-busy'));
            return;
        }
        NetworkMode.set(mode);
        this._syncNetworkModeUI();
        Events.fire('notify-user', Localization.getTranslation(
            mode === NetworkMode.ANY
                ? 'notifications.network-mode-any-on'
                : 'notifications.network-mode-lan-on'
        ));
    }

    async _copyDiagnostics() {
        try {
            await Diagnostics.copyToClipboard();
            Events.fire('notify-user', Localization.getTranslation('notifications.diagnostics-copied'));
        } catch (e) {
            Events.fire('notify-user', Localization.getTranslation('notifications.copied-to-clipboard-error'));
        }
    }
}

class SendTextDialog extends Dialog {
    constructor() {
        super('send-text-dialog');

        this.$text = this.$el.querySelector('.textarea');
        this.$peerDisplayName = this.$el.querySelector('.display-name');
        this.$form = this.$el.querySelector('form');
        this.$submit = this.$el.querySelector('button[type="submit"]');
        this.$form.addEventListener('submit', e => this._onSubmit(e));
        this.$text.addEventListener('input', _ => this._onInput());
        this.$text.addEventListener('paste', e => this._onPaste(e));
        this.$text.addEventListener('drop', e => this._onDrop(e));

        Events.on('text-recipient', e => this._onRecipient(e.detail.peerId, e.detail.deviceName));
        Events.on('keydown', e => this._onKeyDown(e));
    }

    _onKeyDown(e) {
        if (!this.isShown()) return;

        if (e.code === "Escape") {
            this.hide();
        }
        else if (e.code === "Enter" && (e.ctrlKey || e.metaKey)) {
            if (this._textEmpty()) return;

            this._send();
        }
    }

    async _onDrop(e) {
        e.preventDefault()

        const text = e.dataTransfer.getData("text");
        const selection = window.getSelection();

        if (selection.rangeCount) {
            selection.deleteFromDocument();
            selection.getRangeAt(0).insertNode(document.createTextNode(text));
        }

        this._onInput();
    }

    async _onPaste(e) {
        e.preventDefault()

        const text = (e.clipboardData || window.clipboardData).getData('text');
        const selection = window.getSelection();

        if (selection.rangeCount) {
            selection.deleteFromDocument();
            const textNode = document.createTextNode(text);
            const range = document.createRange();
            range.setStart(textNode, textNode.length);
            range.collapse(true);
            selection.getRangeAt(0).insertNode(textNode);
            selection.removeAllRanges();
            selection.addRange(range);
        }

        this._onInput();
    }

    _textEmpty() {
        return !this.$text.innerText || this.$text.innerText === "\n";
    }

    _onInput() {
        if (this._textEmpty()) {
            this.$submit.setAttribute('disabled', true);
            // remove remaining whitespace on Firefox on text deletion
            this.$text.innerText = "";
        }
        else {
            this.$submit.removeAttribute('disabled');
        }
        this._evaluateOverflowing(this.$text);
    }

    _onRecipient(peerId, deviceName) {
        this.correspondingPeerId = peerId;
        this.$peerDisplayName.innerText = deviceName;
        this.$peerDisplayName.classList.remove("badge-room-ip", "badge-room-secret", "badge-room-public-id");
        // 从房间面板设备列表发起时，对端可能尚未直连、大图标节点还不存在
        const $peerNode = $(peerId);
        this.$peerDisplayName.classList.add($peerNode && $peerNode.ui ? $peerNode.ui._badgeClassName() : 'badge-room-ip');

        this.show();

        const range = document.createRange();
        const sel = window.getSelection();

        range.selectNodeContents(this.$text);
        sel.removeAllRanges();
        sel.addRange(range);
    }

    _onSubmit(e) {
        e.preventDefault();
        this._send();
    }

    _send() {
        Events.fire('send-text', {
            to: this.correspondingPeerId,
            text: this.$text.innerText
        });
        this.hide();
        setTimeout(() => this.$text.innerText = "", 300);
    }
}

class ReceiveTextDialog extends Dialog {
    constructor() {
        super('receive-text-dialog');
        Events.on('text-received', e => this._onText(e.detail.text, e.detail.peerId));
        this.$text = this.$el.querySelector('#text');
        this.$copy = this.$el.querySelector('#copy');
        this.$close = this.$el.querySelector('#close');

        this.$copy.addEventListener('click', _ => this._onCopy());
        this.$close.addEventListener('click', _ => this.hide());

        Events.on('keydown', e => this._onKeyDown(e));

        this.$displayName = this.$el.querySelector('.display-name');
        this._receiveTextQueue = [];
        this._hideTimeout = null;
    }

    selectionEmpty() {
        return !window.getSelection().toString()
    }

    async _onKeyDown(e) {
        if (!this.isShown()) return

        if (e.code === "KeyC" && (e.ctrlKey || e.metaKey) && this.selectionEmpty()) {
            await this._onCopy()
        }
        else if (e.code === "Escape") {
            this.hide();
        }
    }

    _onText(text, peerId) {
        window.blop.play();
        this._receiveTextQueue.push({text: text, peerId: peerId});
        this._setDocumentTitleMessages();
        changeFavicon("images/favicon-96x96-notification.png");

        if (this.isShown() || this._hideTimeout) return;

        this._dequeueRequests();
    }

    _dequeueRequests() {
        this._setDocumentTitleMessages();
        changeFavicon("images/favicon-96x96-notification.png");

        let {text, peerId} = this._receiveTextQueue.shift();
        this._showReceiveTextDialog(text, peerId);
    }

    _showReceiveTextDialog(text, peerId) {
        this.$displayName.innerText = $(peerId).ui._displayName();
        this.$displayName.classList.remove("badge-room-ip", "badge-room-secret", "badge-room-public-id");
        this.$displayName.classList.add($(peerId).ui._badgeClassName());

        this.$text.innerText = text;

        // Beautify text if text is not too long
        if (this.$text.innerText.length <= 300000) {
            // Hacky workaround to replace URLs with link nodes in all cases
            // 1. Use text variable, find all valid URLs via regex and replace URLs with placeholder
            // 2. Use html variable, find placeholders with regex and replace them with link nodes

            let $textShadow = document.createElement('div');
            $textShadow.innerText = text;

            let linkNodes = {};
            let searchHTML = $textShadow.innerHTML;
            const p = "@";
            const pRgx = new RegExp(`${p}\\d+`, 'g');
            let occP = searchHTML.match(pRgx) || [];

            let m = 0;

            const chrs = `a-zA-Z0-9áàäčçđéèêŋńñóòôöšŧüžæøåëìíîïðùúýþćěłřśţźǎǐǒǔǥǧǩǯəʒâûœÿãõāēīōūăąĉċďĕėęĝğġģĥħĩĭįıĵķĸĺļľņňŏőŕŗŝşťũŭůűųŵŷżאבגדהוזחטיךכלםמןנסעףפץצקרשתװױײ`; // allowed chars in domain names
            const rgxWhitespace = `(^|\\n|\\s)`;
            const rgxScheme = `(https?:\\/\\/)`
            const rgxSchemeMail = `(mailto:)`
            const rgxUserinfo = `(?:(?:[${chrs}.%]*(?::[${chrs}.%]*)?)@)`;
            const rgxHost = `(?:(?:[${chrs}](?:[${chrs}-]{0,61}[${chrs}])?\\.)+[${chrs}][${chrs}-]{0,61}[${chrs}])`;
            const rgxPort = `(:\\d*)`;
            const rgxPath = `(?:(?:\\/[${chrs}\\-\\._~!$&'\\(\\)\\*\\+,;=:@%]*)*)`;
            const rgxQueryAndFragment = `(\\?[${chrs}\\-_~:\\/#\\[\\]@!$&'\\(\\)*+,;=%.]*)`;
            const rgxUrl = `(${rgxScheme}?${rgxHost}${rgxPort}?${rgxPath}${rgxQueryAndFragment}?)`;
            const rgxMail = `(${rgxSchemeMail}${rgxUserinfo}${rgxHost})`;
            const rgxUrlAll = new RegExp(`${rgxWhitespace}${rgxUrl}`, 'g');
            const rgxMailAll = new RegExp(`${rgxWhitespace}${rgxMail}`, 'g');

            const replaceMatchWithPlaceholder = function(match, whitespace, url, scheme) {
                let link = url;

                // prefix www.example.com with http scheme to prevent it from being a relative link
                if (!scheme && link.startsWith('www')) {
                    link = "http://" + link
                }

                if (!isUrlValid(link)) {
                    // link is not valid -> do not replace
                    return match;
                }

                // link is valid -> replace with link node placeholder
                // find linkNodePlaceholder that is not yet present in text node
                m++;
                while (occP.includes(`${p}${m}`)) {
                    m++;
                }
                let linkNodePlaceholder = `${p}${m}`;

                // add linkNodePlaceholder to text node and save a reference to linkNodes object
                linkNodes[linkNodePlaceholder] = `<a href="${link}" target="_blank" rel="noreferrer">${url}</a>`;
                return `${whitespace}${linkNodePlaceholder}`;
            }

            text = text.replace(rgxUrlAll, replaceMatchWithPlaceholder);
            $textShadow.innerText = text.replace(rgxMailAll, replaceMatchWithPlaceholder);


            this.$text.innerHTML = $textShadow.innerHTML.replace(pRgx,
                (m) => {
                    let urlNode = linkNodes[m];
                    return urlNode ? urlNode : m;
                });
        }

        this._evaluateOverflowing(this.$text);
        this.show();
    }

    _setDocumentTitleMessages() {
        document.title = this._receiveTextQueue.length <= 1
            ? `${ Localization.getTranslation("document-titles.message-received") } - ${APP_TITLE}`
            : `${ Localization.getTranslation("document-titles.message-received-plural", null, {count: this._receiveTextQueue.length + 1}) } - ${APP_TITLE}`;
    }

    async _onCopy() {
        const sanitizedText = this.$text.innerText.replace(/\u00A0/gm, ' ');
        navigator.clipboard
            .writeText(sanitizedText)
            .then(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.copied-to-clipboard"));
                this.hide();
            })
            .catch(_ => {
                Events.fire('notify-user', Localization.getTranslation("notifications.copied-to-clipboard-error"));
            });
    }

    hide() {
        super.hide();

        // If queue is empty -> clear text field | else -> open next message
        this._hideTimeout = setTimeout(() => {
            if (!this._receiveTextQueue.length) {
                this.$text.innerHTML = "";
            }
            else {
                this._dequeueRequests();
            }
            this._hideTimeout = null;
        }, 500);
    }
}

class ShareTextDialog extends Dialog {
    constructor() {
        super('share-text-dialog');

        this.$text = this.$el.querySelector('.textarea');
        this.$approveMsgBtn = this.$el.querySelector('button[type="submit"]');
        this.$checkbox = this.$el.querySelector('input[type="checkbox"]')

        this.$approveMsgBtn.addEventListener('click', _ => this._approveShareText());

        // Only show this per default if user sets checkmark
        this.$checkbox.checked = localStorage.getItem('approve-share-text')
            ? ShareTextDialog.isApproveShareTextSet()
            : false;

        this._setCheckboxValueToLocalStorage();

        this.$checkbox.addEventListener('change', _ => this._setCheckboxValueToLocalStorage());
        Events.on('share-text-dialog', e => this._onShareText(e.detail));
        Events.on('keydown', e => this._onKeyDown(e));
        this.$text.addEventListener('input', _ => this._evaluateEmptyText());
    }

    static isApproveShareTextSet() {
        return localStorage.getItem('approve-share-text') === "true";
    }

    _setCheckboxValueToLocalStorage() {
        localStorage.setItem('approve-share-text', this.$checkbox.checked ? "true" : "false");
    }

    _onKeyDown(e) {
        if (!this.isShown()) return;

        if (e.code === "Escape") {
            this._approveShareText();
        }
        else if (e.code === "Enter" && (e.ctrlKey || e.metaKey)) {
            if (this._textEmpty()) return;

            this._approveShareText();
        }
    }

    _textEmpty() {
        return !this.$text.innerText || this.$text.innerText === "\n";
    }

    _evaluateEmptyText() {
        if (this._textEmpty()) {
            this.$approveMsgBtn.setAttribute('disabled', true);
            // remove remaining whitespace on Firefox on text deletion
            this.$text.innerText = "";
        }
        else {
            this.$approveMsgBtn.removeAttribute('disabled');
        }
        this._evaluateOverflowing(this.$text);
    }

    _onShareText(text) {
        this.$text.innerText = text;
        this._evaluateEmptyText();
        this.show();
    }

    _approveShareText() {
        Events.fire('activate-share-mode', {text: this.$text.innerText});
        this.hide();
    }

    hide() {
        super.hide();
        setTimeout(() => this.$text.innerText = "", 500);
    }
}

class Base64Dialog extends Dialog {

    constructor() {
        super('base64-paste-dialog');

        this.$title = this.$el.querySelector('.dialog-title');
        this.$pasteBtn = this.$el.querySelector('#base64-paste-btn');
        this.$fallbackTextarea = this.$el.querySelector('.textarea');
    }

    async evaluateBase64Text(base64Text, hash) {
        this.$title.innerText = Localization.getTranslation('dialogs.base64-title-text');

        if (base64Text === 'paste') {
            // ?base64text=paste
            // base64 encoded string is ready to be pasted from clipboard
            this.preparePasting('text');
            this.show();
        }
        else if (base64Text === 'hash') {
            // ?base64text=hash#BASE64ENCODED
            // base64 encoded text is url hash which cannot be seen by the server and is faster (recommended)
            this.show();
            await this.processBase64Text(hash);
        }
        else {
            // ?base64text=BASE64ENCODED
            // base64 encoded text is part of the url param. Seen by server and slow (not recommended)
            this.show();
            await this.processBase64Text(base64Text);
        }
    }

    async evaluateBase64Zip(base64Zip, hash) {
        this.$title.innerText = Localization.getTranslation('dialogs.base64-title-files');

        if (base64Zip === 'paste') {
            // ?base64zip=paste || ?base64zip=true
            this.preparePasting('files');
            this.show();
        }
        else if (base64Zip === 'hash') {
            // ?base64zip=hash#BASE64ENCODED
            // base64 encoded zip file is url hash which cannot be seen by the server
            await this.processBase64Zip(hash);
        }
    }

    _setPasteBtnToProcessing() {
        this.$pasteBtn.style.pointerEvents = "none";
        this.$pasteBtn.innerText = Localization.getTranslation("dialogs.base64-processing");
    }

    preparePasting(type) {
        const translateType = type === 'text'
            ? Localization.getTranslation("dialogs.base64-text")
            : Localization.getTranslation("dialogs.base64-files");

        if (navigator.clipboard.readText) {
            this.$pasteBtn.innerText = Localization.getTranslation("dialogs.base64-tap-to-paste", null, {type: translateType});
            this._clickCallback = _ => this.processClipboard(type);
            this.$pasteBtn.addEventListener('click', _ => this._clickCallback());
        }
        else {
            console.log("`navigator.clipboard.readText()` is not available on your browser.\nOn Firefox you can set `dom.events.asyncClipboard.readText` to true under `about:config` for convenience.")
            this.$pasteBtn.setAttribute('hidden', true);
            this.$fallbackTextarea.setAttribute('placeholder', Localization.getTranslation("dialogs.base64-paste-to-send", null, {type: translateType}));
            this.$fallbackTextarea.removeAttribute('hidden');
            this._inputCallback = _ => this.processInput(type);
            this.$fallbackTextarea.addEventListener('input', _ => this._inputCallback());
            this.$fallbackTextarea.focus();
        }
    }

    async processInput(type) {
        const base64 = this.$fallbackTextarea.textContent;
        this.$fallbackTextarea.textContent = '';
        await this.processPastedBase64(type, base64);
    }

    async processClipboard(type) {
        const base64 = await navigator.clipboard.readText();
        await this.processPastedBase64(type, base64);
    }

    async processPastedBase64(type, base64) {
        try {
            if (type === 'text') {
                await this.processBase64Text(base64);
            }
            else {
                await this.processBase64Zip(base64);
            }
        }
        catch(e) {
            Events.fire('notify-user', Localization.getTranslation("notifications.clipboard-content-incorrect"));
            console.log("Clipboard content is incorrect.")
        }
        this.hide();
    }

    async processBase64Text(base64){
        this._setPasteBtnToProcessing();

        try {
            const decodedText = await decodeBase64Text(base64);
            if (ShareTextDialog.isApproveShareTextSet()) {
                Events.fire('share-text-dialog', decodedText);
            }
            else {
                Events.fire('activate-share-mode', {text: decodedText});
            }
        }
        catch (e) {
            Events.fire('notify-user', Localization.getTranslation("notifications.text-content-incorrect"));
            console.log("Text content incorrect.");
        }

        this.hide();
    }

    async processBase64Zip(base64) {
        this._setPasteBtnToProcessing();

        try {
            const decodedFiles = await decodeBase64Files(base64);
            Events.fire('activate-share-mode', {files: decodedFiles});
        }
        catch (e) {
            Events.fire('notify-user', Localization.getTranslation("notifications.file-content-incorrect"));
            console.log("File content incorrect.");
        }

        this.hide();
    }

    hide() {
        this.$pasteBtn.removeEventListener('click', _ => this._clickCallback());
        this.$fallbackTextarea.removeEventListener('input', _ => this._inputCallback());
        this.$fallbackTextarea.setAttribute('disabled', true);
        this.$fallbackTextarea.blur();
        super.hide();
    }
}

// 传输历史：发送/接收的文本与文件记录（仅存本机 IndexedDB，上限 500 条；文件只存元数据不存内容）
// 事件来源（network.js / InboxUI）：
//   files-received / files-sent / text-received / text-sent（完成）
//   files-send-failed（对端拒绝或 iOS 内存限制）/ files-received-declined（本机在接收箱拒绝）
//   send-timeout（等待直连超时或设备已离开）
class TransferHistory {
    static MAX_ENTRIES = 500;
    static _entries = [];      // 内存副本，新的在前
    static _initialized = false;
    static _loadPromise = null;
    static _localSeq = 0;

    static init() {
        if (TransferHistory._initialized) return;
        TransferHistory._initialized = true;

        Events.on('files-received', e => {
            const d = e.detail || {};
            TransferHistory._add({
                ts: Date.now(),
                direction: 'received',
                kind: 'files',
                peerId: d.peerId || null,
                peerName: TransferHistory._resolvePeerName(d.peerId, d.peerName),
                files: TransferHistory._normalizeFiles(d.files),
                totalSize: d.totalSize || 0,
                status: 'completed'
            });
        });
        Events.on('files-sent', e => {
            const d = e.detail || {};
            // 兼容没有 payload 的旧触发（如 Android 桥接）：没有文件信息就不记录
            if (!Array.isArray(d.files) || d.files.length === 0) return;
            TransferHistory._add({
                ts: Date.now(),
                direction: 'sent',
                kind: 'files',
                peerId: d.peerId || null,
                peerName: TransferHistory._resolvePeerName(d.peerId, d.peerName),
                files: TransferHistory._normalizeFiles(d.files),
                totalSize: d.totalSize || 0,
                status: 'completed'
            });
        });
        Events.on('text-received', e => {
            const d = e.detail || {};
            if (typeof d.text !== 'string') return;
            TransferHistory._add({
                ts: Date.now(),
                direction: 'received',
                kind: 'text',
                peerId: d.peerId || null,
                peerName: TransferHistory._resolvePeerName(d.peerId, d.peerName),
                text: d.text,
                status: 'completed'
            });
        });
        Events.on('text-sent', e => {
            const d = e.detail || {};
            if (typeof d.text !== 'string') return;
            TransferHistory._add({
                ts: Date.now(),
                direction: 'sent',
                kind: 'text',
                peerId: d.peerId || null,
                peerName: TransferHistory._resolvePeerName(d.peerId, d.peerName),
                text: d.text,
                status: 'completed'
            });
        });
        Events.on('files-send-failed', e => {
            const d = e.detail || {};
            TransferHistory._add({
                ts: Date.now(),
                direction: 'sent',
                kind: 'files',
                peerId: d.peerId || null,
                peerName: TransferHistory._resolvePeerName(d.peerId, d.peerName),
                files: TransferHistory._normalizeFiles(d.files),
                totalSize: d.totalSize || 0,
                status: 'declined',
                detail: d.reason || 'declined'
            });
        });
        Events.on('files-received-declined', e => {
            const d = e.detail || {};
            TransferHistory._add({
                ts: Date.now(),
                direction: 'received',
                kind: 'files',
                peerId: d.peerId || null,
                peerName: TransferHistory._resolvePeerName(d.peerId, d.peerName),
                files: TransferHistory._normalizeFiles(d.files),
                totalSize: d.totalSize || 0,
                status: 'declined'
            });
        });
        Events.on('send-timeout', e => {
            const d = e.detail || {};
            const record = {
                ts: Date.now(),
                direction: 'sent',
                kind: d.kind === 'text' ? 'text' : 'files',
                peerId: d.peerId || null,
                peerName: TransferHistory._resolvePeerName(d.peerId, d.peerName),
                status: 'timeout',
                detail: d.reason || 'timeout'
            };
            if (record.kind === 'text') {
                record.text = typeof d.text === 'string' ? d.text : '';
            }
            else {
                record.files = TransferHistory._normalizeFiles(d.files);
                record.totalSize = d.totalSize || 0;
            }
            TransferHistory._add(record);
        });

        TransferHistory._loadPromise = TransferHistory._load();
    }

    static _normalizeFiles(files) {
        if (!Array.isArray(files)) return [];
        return files.map(file => ({
            name: file.name || '',
            size: typeof file.size === 'number' ? file.size : 0,
            mime: file.mime || file.type || ''
        }));
    }

    static _resolvePeerName(peerId, fallback) {
        if (fallback) return fallback;
        if (!peerId) return '';
        try {
            const pd = getLanShare();
            const peersUI = pd ? pd.peersUI : null;
            if (peersUI && peersUI.peers && peersUI.peers[peerId] && typeof peersUI._getPeerDisplayName === 'function') {
                return peersUI._getPeerDisplayName(peerId);
            }
        } catch (e) {}
        return '';
    }

    static async _load() {
        try {
            const stored = await PersistentStorage.getTransferHistory();
            // 加载期间可能已有新记录写入内存：按 id 去重后合并
            const pending = TransferHistory._entries.slice();
            const pendingIds = new Set(pending.map(entry => entry.id).filter(id => id !== undefined));
            const merged = stored.filter(entry => !pendingIds.has(entry.id)).concat(pending);
            merged.sort((a, b) => (b.ts || 0) - (a.ts || 0));
            TransferHistory._entries = merged.slice(0, TransferHistory.MAX_ENTRIES);
        } catch (e) {
            console.warn('TransferHistory: failed to load history from IndexedDB', e);
        }
        Events.fire('transfer-history-updated');
    }

    static _whenLoaded() {
        return TransferHistory._loadPromise || Promise.resolve();
    }

    static async _add(record) {
        await TransferHistory._whenLoaded();
        // 先放内存（界面立即可见），再异步落盘
        TransferHistory._entries.unshift(record);
        if (TransferHistory._entries.length > TransferHistory.MAX_ENTRIES) {
            TransferHistory._entries.length = TransferHistory.MAX_ENTRIES;
        }
        Events.fire('transfer-history-updated');
        try {
            const persisted = {...record};
            delete persisted.id;
            const id = await PersistentStorage.addTransferHistory(persisted);
            record.id = id;
        } catch (e) {
            // IndexedDB 不可用：仅保留本次会话的内存记录
            console.warn('TransferHistory: failed to persist history entry', e);
            record.id = `local-${++TransferHistory._localSeq}`;
        }
    }

    static getAll() {
        return TransferHistory._entries.slice();
    }

    static getLastForPeer(peerId) {
        if (!peerId) return null;
        for (const entry of TransferHistory._entries) {
            if (entry.peerId === peerId) return entry;
        }
        return null;
    }

    static async clear() {
        await TransferHistory._whenLoaded();
        TransferHistory._entries = [];
        Events.fire('transfer-history-updated');
        try {
            await PersistentStorage.clearTransferHistory();
        } catch (e) {
            console.warn('TransferHistory: failed to clear persisted history', e);
        }
    }

    static formatSize(bytes) {
        if (!bytes && bytes !== 0) return '';
        if (bytes >= 1073741824) return (Math.round(10 * bytes / 1073741824) / 10) + ' GB';
        if (bytes >= 1048576) return Math.round(bytes / 1048576) + ' MB';
        if (bytes > 1024) return Math.round(bytes / 1024) + ' KB';
        return bytes + ' B';
    }

    // 今天：HH:MM；昨天：昨天 HH:MM；今年：MM-DD HH:MM；更早：YYYY-MM-DD HH:MM
    static formatTime(ts) {
        const d = new Date(ts);
        if (isNaN(d.getTime())) return '';
        const pad = n => String(n).padStart(2, '0');
        const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        const now = new Date();
        if (d.toDateString() === now.toDateString()) return hm;
        const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
        if (d.toDateString() === yesterday.toDateString()) {
            return `${Localization.getTranslation('history.yesterday')} ${hm}`;
        }
        if (d.getFullYear() === now.getFullYear()) {
            return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
        }
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
    }
}

// 传输历史对话框：倒序列表 + 全部/文件/文本筛选 + 文本展开与复制 + 两步确认清空
class HistoryDialog extends Dialog {
    constructor() {
        super('history-dialog');
        this.$filterBtns = this.$el.querySelectorAll('.history-filter');
        this.$list = this.$el.querySelector('.history-list');
        this.$empty = this.$el.querySelector('.history-empty');
        this.$clearBtn = this.$el.querySelector('.history-clear');

        this._filter = 'all';
        this._clearConfirmPending = false;
        this._clearConfirmTimer = null;

        // 入口：桌面顶栏时钟图标 + 移动端底部操作栏“历史”
        this.$headerBtns = [$('history-btn'), $('mb-history')].filter(Boolean);
        this.$headerBtns.forEach($btn => {
            $btn.addEventListener('click', _ => {
                if (this.isShown()) this.hide();
                else this.show();
            });
            $btn.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (this.isShown()) this.hide();
                    else this.show();
                }
            });
        });
        this.$filterBtns.forEach(btn => btn.addEventListener('click', _ => this._setFilter(btn.dataset.filter)));
        this.$clearBtn.addEventListener('click', _ => this._onClearClick());
        Events.on('keydown', e => {
            if (this.isShown() && e.code === 'Escape') this.hide();
        });
        Events.on('translation-loaded', _ => this._render());
        Events.on('transfer-history-updated', _ => {
            if (this.isShown()) this._render();
        });
    }

    show() {
        this._resetClearBtn();
        this._render();
        super.show();
    }

    hide() {
        this._resetClearBtn();
        super.hide();
    }

    _setFilter(filter) {
        if (!['all', 'files', 'text'].includes(filter)) return;
        this._filter = filter;
        this.$filterBtns.forEach(btn => btn.classList.toggle('active', btn.dataset.filter === filter));
        this._render();
    }

    _filteredEntries() {
        const entries = TransferHistory.getAll();
        if (this._filter === 'files') return entries.filter(entry => entry.kind === 'files');
        if (this._filter === 'text') return entries.filter(entry => entry.kind === 'text');
        return entries;
    }

    _render() {
        if (!this.$list) return;
        const entries = this._filteredEntries();
        this.$list.textContent = '';
        entries.forEach(entry => this.$list.appendChild(this._createRow(entry)));
        const empty = entries.length === 0;
        this.$empty.hidden = !empty;
        this.$list.hidden = empty;
        this.$clearBtn.disabled = TransferHistory.getAll().length === 0;
    }

    _createRow(entry) {
        const row = document.createElement('div');
        row.className = 'history-item';
        row.dataset.direction = entry.direction;
        row.dataset.kind = entry.kind;
        row.dataset.status = entry.status;

        const dirEl = document.createElement('div');
        dirEl.className = 'history-dir';
        dirEl.textContent = entry.direction === 'sent' ? '↑' : '↓';
        dirEl.title = Localization.getTranslation(entry.direction === 'sent' ? 'history.direction-sent' : 'history.direction-received');

        const main = document.createElement('div');
        main.className = 'history-main';

        const head = document.createElement('div');
        head.className = 'history-head';

        const title = document.createElement('span');
        title.className = 'history-title';
        const peerName = entry.peerName || Localization.getTranslation('history.unknown-device');
        title.textContent = Localization.getTranslation(entry.direction === 'sent' ? 'history.sent-to' : 'history.received-from', null, {name: peerName});
        title.title = title.textContent;

        const status = document.createElement('span');
        status.className = 'history-status';
        status.dataset.status = entry.status;
        status.textContent = this._statusText(entry);
        const statusTip = this._statusTip(entry);
        if (statusTip) status.title = statusTip;

        const time = document.createElement('span');
        time.className = 'history-time';
        time.textContent = TransferHistory.formatTime(entry.ts);
        if (entry.ts) time.title = new Date(entry.ts).toLocaleString();

        head.appendChild(title);
        head.appendChild(status);
        head.appendChild(time);
        main.appendChild(head);

        if (entry.kind === 'text') {
            const text = entry.text || '';
            const textEl = document.createElement('div');
            textEl.className = 'history-text';
            textEl.dir = 'auto';
            textEl.textContent = text;
            const collapsible = text.length > 140 || text.split('\n').length > 3;
            if (collapsible) textEl.classList.add('collapsed');

            const textActions = document.createElement('div');
            textActions.className = 'history-text-actions';

            if (collapsible) {
                const toggleBtn = document.createElement('button');
                toggleBtn.type = 'button';
                toggleBtn.className = 'history-toggle';
                toggleBtn.textContent = Localization.getTranslation('history.expand');
                toggleBtn.addEventListener('click', _ => {
                    const collapsed = textEl.classList.toggle('collapsed');
                    toggleBtn.textContent = Localization.getTranslation(collapsed ? 'history.expand' : 'history.collapse');
                });
                textActions.appendChild(toggleBtn);
            }

            if (text) {
                const copyBtn = document.createElement('button');
                copyBtn.type = 'button';
                copyBtn.className = 'btn btn-small btn-rounded btn-grey history-copy';
                copyBtn.textContent = Localization.getTranslation('dialogs.copy');
                copyBtn.addEventListener('click', _ => this._copyText(text));
                textActions.appendChild(copyBtn);
            }

            main.appendChild(textEl);
            if (textActions.children.length) main.appendChild(textActions);
        }
        else {
            const filesEl = document.createElement('div');
            filesEl.className = 'history-files font-body2';
            filesEl.textContent = this._formatFiles(entry);
            filesEl.title = (entry.files || []).map(file => file.name).join('\n');
            main.appendChild(filesEl);
        }

        row.appendChild(dirEl);
        row.appendChild(main);
        return row;
    }

    _statusText(entry) {
        if (entry.status === 'declined') return Localization.getTranslation('history.status-declined');
        if (entry.status === 'timeout') return Localization.getTranslation('history.status-timeout');
        return Localization.getTranslation('history.status-completed');
    }

    _statusTip(entry) {
        if (entry.status === 'timeout') {
            if (entry.detail === 'peer-unavailable') return Localization.getTranslation('history.reason-peer-unavailable');
            return Localization.getTranslation('history.reason-timeout');
        }
        if (entry.status === 'declined') {
            if (entry.detail === 'ios-memory-limit') return Localization.getTranslation('notifications.ios-memory-limit');
            return Localization.getTranslation('history.status-declined');
        }
        return '';
    }

    _formatFiles(entry) {
        const files = entry.files || [];
        if (files.length === 0) return '';
        const first = files[0].name || '';
        const extra = files.length - 1;
        const total = entry.totalSize || files.reduce((sum, file) => sum + (file.size || 0), 0);
        const sizeText = TransferHistory.formatSize(total);
        return `${first}${extra > 0 ? ` +${extra}` : ''}${sizeText ? ` · ${sizeText}` : ''}`;
    }

    async _copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
            Events.fire('notify-user', Localization.getTranslation('notifications.copied-text'));
        } catch (e) {
            Events.fire('notify-user', Localization.getTranslation('notifications.copied-text-error'));
        }
    }

    async _onClearClick() {
        if (!this._clearConfirmPending) {
            this._clearConfirmPending = true;
            this.$clearBtn.textContent = Localization.getTranslation('dialogs.history-clear-confirm');
            this.$clearBtn.dataset.confirm = '1';
            clearTimeout(this._clearConfirmTimer);
            this._clearConfirmTimer = setTimeout(_ => this._resetClearBtn(), 4000);
            return;
        }
        this._resetClearBtn();
        await TransferHistory.clear();
        Events.fire('notify-user', Localization.getTranslation('notifications.history-cleared'));
        this._render();
    }

    _resetClearBtn() {
        clearTimeout(this._clearConfirmTimer);
        this._clearConfirmPending = false;
        if (this.$clearBtn) {
            delete this.$clearBtn.dataset.confirm;
            this.$clearBtn.textContent = Localization.getTranslation('dialogs.history-clear');
            this.$clearBtn.disabled = TransferHistory.getAll().length === 0;
        }
    }
}
// 统一接收箱：待确认的文件请求列表 + 角标 + 全部/单条 接收·拒绝 + 自动接收开关（默认关）
class InboxUI extends Dialog {
    static STORAGE_KEY = 'auto_receive_files';

    static isAutoReceiveEnabled() {
        try {
            return localStorage.getItem(InboxUI.STORAGE_KEY) === '1';
        } catch (e) {
            return false;
        }
    }

    static setAutoReceive(enabled) {
        try {
            if (enabled) localStorage.setItem(InboxUI.STORAGE_KEY, '1');
            else localStorage.removeItem(InboxUI.STORAGE_KEY);
        } catch (e) {
            console.error('InboxUI: failed to persist auto-receive setting', e);
        }
        Events.fire('auto-receive-updated', {enabled: !!enabled});
        Events.fire('notify-user', Localization.getTranslation(
            enabled ? 'notifications.auto-receive-on' : 'notifications.auto-receive-off'
        ));
    }

    constructor() {
        super('inbox-dialog');

        this.$headerBtn = $('inbox');
        // 未处理数量角标：桌面顶栏图标 + 移动端底部操作栏“接收箱”同步显示
        this.$badges = [$('inbox').querySelector('.badge'), $('mb-inbox-badge')].filter(Boolean);
        this.$list = this.$el.querySelector('.inbox-list');
        this.$empty = this.$el.querySelector('.inbox-empty');
        this.$acceptAll = this.$el.querySelector('.inbox-accept-all');
        this.$declineAll = this.$el.querySelector('.inbox-decline-all');
        this.$autoToggle = this.$el.querySelector('#auto-receive-toggle');

        this.items = [];

        const toggleInbox = () => {
            if (this.isShown()) this.hide();
            else this.show();
        };
        this.$headerBtn.addEventListener('click', toggleInbox);
        const $mobileInboxBtn = $('mb-inbox');
        if ($mobileInboxBtn) $mobileInboxBtn.addEventListener('click', toggleInbox);
        this.$acceptAll.addEventListener('click', () => this._respondAll(true));
        this.$declineAll.addEventListener('click', () => this._respondAll(false));
        this.$autoToggle.checked = InboxUI.isAutoReceiveEnabled();
        this.$autoToggle.addEventListener('change', () => {
            InboxUI.setAutoReceive(this.$autoToggle.checked);
        });

        Events.on('files-transfer-request', e => this._onRequest(e.detail.request, e.detail.peerId));
        Events.on('peer-disconnected', e => this._removeByPeer(e.detail));
        Events.on('auto-receive-updated', e => {
            this.$autoToggle.checked = !!(e.detail && e.detail.enabled);
        });
        Events.on('keydown', e => {
            if (this.isShown() && e.code === 'Escape') this.hide();
        });
        Events.on('translation-loaded', () => this._render());

        this._updateBadge();
    }

    show() {
        this.$autoToggle.checked = InboxUI.isAutoReceiveEnabled();
        this._render();
        super.show();
    }

    _formatFileSize(bytes) {
        if (!bytes && bytes !== 0) return '';
        if (bytes >= 1073741824) return (Math.round(10 * bytes / 1073741824) / 10) + ' GB';
        if (bytes >= 1048576) return Math.round(bytes / 1048576) + ' MB';
        if (bytes > 1024) return Math.round(bytes / 1024) + ' KB';
        return bytes + ' B';
    }

    _onRequest(request, peerId) {
        if (!request || !Array.isArray(request.header) || request.header.length === 0) return;

        // 同一设备只保留最新一条待确认请求（协议上每设备同时只允许一个挂起请求）
        this.items = this.items.filter(item => item.peerId !== peerId);

        const pd = getLanShare();
        const peersUI = pd ? pd.peersUI : null;
        const displayName = peersUI ? peersUI._getPeerDisplayName(peerId) : peerId;

        this.items.push({
            peerId: peerId,
            displayName: displayName,
            request: request,
            receivedAt: Date.now()
        });
        this._render();

        try {
            if (window.blop && window.blop.play) window.blop.play().catch(_ => {});
        } catch (e) {}

        Events.fire('notify-user', Localization.getTranslation('notifications.transfer-request-in-inbox', null, {
            name: displayName
        }));
    }

    _createItemRow(item) {
        const row = document.createElement('div');
        row.className = 'inbox-item';
        row.dataset.peerId = item.peerId;

        const info = document.createElement('div');
        info.className = 'inbox-item-info';

        const sender = document.createElement('div');
        sender.className = 'inbox-item-sender';
        sender.textContent = item.displayName;

        const files = document.createElement('div');
        files.className = 'inbox-item-files font-body2';
        const header = item.request.header || [];
        const first = header[0] && header[0].name ? header[0].name : '';
        const extra = header.length - 1;
        const sizeText = this._formatFileSize(item.request.totalSize);
        files.textContent = `${first}${extra > 0 ? ` +${extra}` : ''}${sizeText ? ` · ${sizeText}` : ''}`;

        info.appendChild(sender);
        info.appendChild(files);

        const actions = document.createElement('div');
        actions.className = 'inbox-item-actions';

        const acceptBtn = document.createElement('button');
        acceptBtn.type = 'button';
        acceptBtn.className = 'btn btn-small btn-rounded btn-grey inbox-accept';
        acceptBtn.textContent = Localization.getTranslation('dialogs.accept');
        acceptBtn.addEventListener('click', () => this._respond(item, true));

        const declineBtn = document.createElement('button');
        declineBtn.type = 'button';
        declineBtn.className = 'btn btn-small btn-rounded btn-grey inbox-decline';
        declineBtn.textContent = Localization.getTranslation('dialogs.decline');
        declineBtn.addEventListener('click', () => this._respond(item, false));

        actions.appendChild(acceptBtn);
        actions.appendChild(declineBtn);

        row.appendChild(info);
        row.appendChild(actions);
        return row;
    }

    _render() {
        if (!this.$list) return;
        this.$list.textContent = '';
        for (const item of this.items) {
            this.$list.appendChild(this._createItemRow(item));
        }
        const empty = this.items.length === 0;
        this.$empty.hidden = !empty;
        this.$list.hidden = empty;
        this.$acceptAll.disabled = empty;
        this.$declineAll.disabled = empty;
        this._updateBadge();
    }

    _updateBadge() {
        const count = this.items.length;
        const text = count > 99 ? '99+' : String(count);
        this.$badges.forEach($badge => {
            $badge.hidden = count === 0;
            $badge.textContent = text;
        });
    }

    _fireResponse(item, accepted) {
        const pd = getLanShare();
        const peer = pd && pd.peers ? pd.peers.peers[item.peerId] : null;
        if (!peer) {
            if (accepted) {
                Events.fire('notify-user', Localization.getTranslation('notifications.peer-not-available'));
            }
            return;
        }
        Events.fire('respond-to-files-transfer-request', {
            to: item.peerId,
            accepted: accepted
        });
        if (accepted) {
            Events.fire('set-progress', {peerId: item.peerId, progress: 0, status: 'wait'});
            NoSleepUI.enable();
        }
        else {
            // 接收侧传输历史：本机在接收箱拒绝了对方的文件请求
            Events.fire('files-received-declined', {
                peerId: item.peerId,
                peerName: item.displayName,
                files: (item.request && item.request.header) || [],
                totalSize: (item.request && item.request.totalSize) || 0
            });
        }
    }

    _respond(item, accepted) {
        this.items = this.items.filter(it => it !== item);
        this._fireResponse(item, accepted);
        this._render();
    }

    _respondAll(accepted) {
        const entries = [...this.items];
        this.items = [];
        for (const entry of entries) {
            this._fireResponse(entry, accepted);
        }
        this._render();
    }

    _removeByPeer(peerId) {
        const before = this.items.length;
        this.items = this.items.filter(item => item.peerId !== peerId);
        if (before !== this.items.length) this._render();
    }
}

// 诊断详情对话框：完整诊断 JSON + 复制按钮（剪贴板不可用时用户可手动全选复制）
class DiagnosticsDialog extends Dialog {
    constructor() {
        super('diagnostics-dialog');

        this.$output = this.$el.querySelector('.diagnostics-output');
        this.$copyBtn = this.$el.querySelector('.diagnostics-copy');
        this.$refreshBtn = this.$el.querySelector('.diagnostics-refresh');

        this.$copyBtn.addEventListener('click', _ => this._copy());
        this.$refreshBtn.addEventListener('click', _ => this._render());

        Events.on('keydown', e => this._onKeyDown(e));
        Events.on('show-diagnostics-dialog', _ => this.show());
    }

    _onKeyDown(e) {
        if (this.isShown() && e.code === 'Escape') this.hide();
    }

    _render() {
        this.$output.textContent = Diagnostics.getReportText();
    }

    show() {
        this._render();
        super.show();
    }

    async _copy() {
        try {
            await Diagnostics.copyToClipboard();
            Events.fire('notify-user', Localization.getTranslation('notifications.diagnostics-copied'));
        } catch (e) {
            Events.fire('notify-user', Localization.getTranslation('notifications.copied-to-clipboard-error'));
            // 兜底：选中文本方便用户 Ctrl+C
            const range = document.createRange();
            range.selectNodeContents(this.$output);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        }
    }
}

class Toast extends Dialog {
    constructor() {
        super('toast');
        this.$closeBtn = this.$el.querySelector('.icon-button');
        this.$text = this.$el.querySelector('span');

        this.$closeBtn.addEventListener('click', _ => this.hide());
        Events.on('notify-user', e => this._onNotify(e.detail));
        Events.on('share-mode-changed', _ => this.hide());
    }

    _onNotify(message) {
        if (this.hideTimeout) clearTimeout(this.hideTimeout);
        this.$text.innerText = typeof message === "object" ? message.message : message;
        this.show();

        if (typeof message === "object" && message.persistent) return;

        this.hideTimeout = setTimeout(() => this.hide(), 5000);
    }

    hide() {
        if (this.hideTimeout) clearTimeout(this.hideTimeout);
        super.hide();
    }
}

class Notifications {

    constructor() {
        // Check if the browser supports notifications
        if (!('Notification' in window)) return;

        this.$headerNotificationButton = $('notification');
        this.$downloadBtn = $('download-btn');

        // PWA 已移除：顶栏不再有“开启通知”按钮（按钮可能不存在）
        if (this.$headerNotificationButton) {
            this.$headerNotificationButton.addEventListener('click', _ => this._requestPermission());
        }

        Events.on('text-received', e => this._messageNotification(e.detail.text, e.detail.peerId));
        Events.on('files-received', e => this._downloadNotification(e.detail.files));
        Events.on('files-transfer-request', e => this._requestNotification(e.detail.request, e.detail.peerId));
    }

    async _requestPermission() {
        await Notification.
            requestPermission(permission => {
                if (permission !== 'granted') {
                    Events.fire('notify-user', Localization.getTranslation("notifications.notifications-permissions-error"));
                    return;
                }
                Events.fire('notify-user', Localization.getTranslation("notifications.notifications-enabled"));
                if (this.$headerNotificationButton) this.$headerNotificationButton.setAttribute('hidden', true);
            });
    }

    _notify(title, body) {
        const config = {
            body: body,
            icon: '/images/logo_transparent_128x128.png',
        }
        // PWA 已移除：不再有 Service Worker，通知只走页面级 Notification API
        // （桌面浏览器正常；无 SW 时 Android 无法弹系统通知，页内 toast 与接收箱角标不受影响）
        if (!('Notification' in window) || Notification.permission !== 'granted') return null;
        let notification;
        try {
            notification = new Notification(title, config);
        } catch (e) {
            console.warn('Notifications: failed to show notification', e);
            return null;
        }

        // Notification is persistent on Android. We have to close it manually
        const visibilitychangeHandler = () => {
            if (document.visibilityState === 'visible') {
                notification.close();
                Events.off('visibilitychange', visibilitychangeHandler);
            }
        };
        Events.on('visibilitychange', visibilitychangeHandler);

        return notification;
    }

    _messageNotification(message, peerId) {
        if (document.visibilityState !== 'visible') {
            const peerEl = $(peerId);
            const peerDisplayName = peerEl && peerEl.ui ? peerEl.ui._displayName() : peerId;
            if (/^((https?:\/\/|www)[abcdefghijklmnopqrstuvwxyz0123456789\-._~:\/?#\[\]@!$&'()*+,;=]+)$/.test(message.toLowerCase())) {
                const notification = this._notify(Localization.getTranslation("notifications.link-received", null, {name: peerDisplayName}), message);
                this._bind(notification, _ => window.open(message, '_blank', "noreferrer"));
            }
            else {
                const notification = this._notify(Localization.getTranslation("notifications.message-received", null, {name: peerDisplayName}), message);
                this._bind(notification, _ => this._copyText(message, notification));
            }
        }
    }

    _downloadNotification(files) {
        if (document.visibilityState !== 'visible') {
            let imagesOnly = files.every(file => file.type.split('/')[0] === 'image');
            let title;

            if (files.length === 1) {
                title = `${files[0].name}`;
            }
            else {
                let fileOther;
                if (files.length === 2) {
                    fileOther = imagesOnly
                        ? Localization.getTranslation("dialogs.file-other-description-image")
                        : Localization.getTranslation("dialogs.file-other-description-file");
                }
                else {
                    fileOther = imagesOnly
                        ? Localization.getTranslation("dialogs.file-other-description-image-plural", null, {count: files.length - 1})
                        : Localization.getTranslation("dialogs.file-other-description-file-plural", null, {count: files.length - 1});
                }
                title = `${files[0].name} ${fileOther}`
            }
            const notification = this._notify(title, Localization.getTranslation("notifications.click-to-download"));
            this._bind(notification, _ => this._download(notification));
        }
    }

    _requestNotification(request, peerId) {
        if (document.visibilityState !== 'visible') {
            let imagesOnly = request.header.every(header => header.mime.split('/')[0] === 'image');
            const peerEl = $(peerId);
            let displayName = (peerEl && peerEl.querySelector('.name') && peerEl.querySelector('.name').textContent) || peerId;

            let descriptor;
            if (request.header.length === 1) {
                descriptor = imagesOnly
                    ? Localization.getTranslation("dialogs.title-image")
                    : Localization.getTranslation("dialogs.title-file");
            }
            else {
                descriptor = imagesOnly
                    ? Localization.getTranslation("dialogs.title-image-plural")
                    : Localization.getTranslation("dialogs.title-file-plural");
            }

            let title = Localization
                .getTranslation("notifications.request-title", null, {
                    name: displayName,
                    count: request.header.length,
                    descriptor: descriptor.toLowerCase()
                });

            const notification = this._notify(title, Localization.getTranslation("notifications.click-to-show"));
        }
    }

    _download(notification) {
        this.$downloadBtn.click();
        notification.close();
    }

    async _copyText(message, notification) {
        if (await navigator.clipboard.writeText(message)) {
            notification.close();
            this._notify(Localization.getTranslation("notifications.copied-text"));
        }
        else {
            this._notify(Localization.getTranslation("notifications.copied-text-error"));
        }
    }

    _bind(notification, handler) {
        if (!notification) return;
        notification.onclick = handler;
    }
}

class NetworkStatusUI {

    constructor() {
        Events.on('offline', _ => this._showOfflineMessage());
        Events.on('online', _ => this._showOnlineMessage());
        if (!navigator.onLine) this._showOfflineMessage();
    }

    _showOfflineMessage() {
        Events.fire('notify-user', {
            message: Localization.getTranslation("notifications.offline"),
            persistent: true
        });
    }

    _showOnlineMessage() {
        Events.fire('notify-user', Localization.getTranslation("notifications.online"));
    }
}

// PWA 已移除：本类依赖 manifest 的 share_target 才能被系统分享唤起，现保留类定义但不再实例化
class WebShareTargetUI {

    async evaluateShareTarget(shareTargetType, title, text, url) {
        if (shareTargetType === "text") {
            let shareTargetText;
            if (url) {
                shareTargetText = url; // we share only the link - no text.
            }
            else if (title && text) {
                shareTargetText = title + '\r\n' + text;
            }
            else {
                shareTargetText = title + text;
            }

            if (ShareTextDialog.isApproveShareTextSet()) {
                Events.fire('share-text-dialog', shareTargetText);
            }
            else {
                Events.fire('activate-share-mode', {text: shareTargetText});
            }
        }
        else if (shareTargetType === "files") {
            let openRequest = window.indexedDB.open('lan-share_store')
            openRequest.onsuccess = e => {
                const db = e.target.result;
                const tx = db.transaction('share_target_files', 'readwrite');
                const store = tx.objectStore('share_target_files');
                const request = store.getAll();
                request.onsuccess = _ => {
                    const fileObjects = request.result;

                    let filesReceived = [];
                    for (let i = 0; i < fileObjects.length; i++) {
                        filesReceived.push(new File([fileObjects[i].buffer], fileObjects[i].name));
                    }

                    const clearRequest = store.clear()
                    clearRequest.onsuccess = _ => db.close();

                    Events.fire('activate-share-mode', {files: filesReceived})
                }
            }
        }
    }
}

// Keep for legacy reasons even though this is removed from new PWA installations
// PWA 已移除：file_handlers 随 manifest 一起删除，本类不再实例化
class WebFileHandlersUI {
    async evaluateLaunchQueue() {
        if (!"launchQueue" in window) return;

        launchQueue.setConsumer(async launchParams => {
            console.log("Launched with: ", launchParams);

            if (!launchParams.files.length) return;

            let files = [];

            for (let i = 0; i < launchParams.files.length; i++) {
                if (i !== 0 && await launchParams.files[i].isSameEntry(launchParams.files[i-1])) continue;

                const file = await launchParams.files[i].getFile();
                files.push(file);
            }

            Events.fire('activate-share-mode', {files: files})
        });
    }
}

class NoSleepUI {
    constructor() {
        NoSleepUI._nosleep = new NoSleep();
    }

    static enable() {
        if (!this._interval) {
            // 屏幕常亮只是锦上添花：无焦点/无头环境/被拒绝时不应抛成未处理拒绝
            try {
                const promise = NoSleepUI._nosleep.enable();
                if (promise && typeof promise.catch === 'function') {
                    promise.catch(e => console.log('NoSleep not available:', (e && e.message) || e));
                }
            } catch (e) {
                console.log('NoSleep not available:', (e && e.message) || e);
            }
            NoSleepUI._interval = setInterval(() => NoSleepUI.disable(), 10000);
        }
    }

    static disable() {
        if ($$('x-peer[status]') === null) {
            clearInterval(NoSleepUI._interval);
            NoSleepUI._nosleep.disable();
        }
    }
}

// 同一浏览器多标签页待命提示：只有主标签页（TabLeader）连接信令并作为“本机设备”，
// 其余待命标签页不加入房间、不进入任何设备列表，这里只显示提示和“在此标签页使用”按钮。
class StandbyNoticeUI {
    constructor() {
        this.$el = $('tab-standby');
        this.$claim = $('tab-standby-claim');
        this._rendered = false;
        if (!this.$el) return;

        if (this.$claim) {
            this.$claim.addEventListener('click', _ => TabLeader.shared.claim());
        }
        Events.on('tab-leader-changed', e => this._render(!!(e.detail && e.detail.isLeader)));
        // 首次拿锁是异步的：稍等再判定，避免主标签页刚打开时闪现待命提示
        setTimeout(() => {
            if (!this._rendered) this._render(TabLeader.shared.isLeader);
        }, 200);
    }

    _render(isLeader) {
        this._rendered = true;
        const standby = !isLeader;
        document.body.classList.toggle('tab-standby', standby);
        this.$el.hidden = !standby;
    }
}
