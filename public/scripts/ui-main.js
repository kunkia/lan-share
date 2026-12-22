// Selector shortcuts
const $ = query => document.getElementById(query);
const $$ = query => document.querySelector(query);

// 页面标题（已中文化，不再使用上游品牌名）：与 index.html 的 <title> 保持一致，
// 接收文件/消息时页面标题会临时加上前缀，关闭对话框后恢复为此值。
const APP_TITLE = 'lan-share';
// 应用版本号：index.html 的 <title> 区域不再外露版本，“关于”页移除后改在诊断信息面板展示。
const APP_VERSION = '1.11.3';
// 浏览器地址栏/状态栏配色（与 styles-main.css 的亮/暗页面底色一致），由 ThemeUI 写入 <meta name="theme-color">
const THEME_COLOR_LIGHT = '#f6f7f9';
const THEME_COLOR_DARK = '#0f0f12';

// Event listener shortcuts
class Events {
    static fire(type, detail = {}) {
        window.dispatchEvent(new CustomEvent(type, { detail: detail }));
    }

    static on(type, callback, options) {
        return window.addEventListener(type, callback, options);
    }

    static off(type, callback, options) {
        return window.removeEventListener(type, callback, options);
    }
}

// UIs needed on start
class ThemeUI {

    constructor() {
        this._darkMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
        this.prefersDarkTheme = this._darkMediaQuery.matches;
        this.prefersLightTheme = window.matchMedia('(prefers-color-scheme: light)').matches;

        this.$themeAutoBtn = document.getElementById('theme-auto');
        this.$themeLightBtn = document.getElementById('theme-light');
        this.$themeDarkBtn = document.getElementById('theme-dark');
        // 移动端底部操作栏的主题按钮（≤760px 显示）：单击循环 跟随系统 → 浅色 → 深色
        this.$mobileBtn = document.getElementById('mb-theme');
        this.$mobileIconUse = document.getElementById('mb-theme-icon');
        this.$mobileLabel = document.getElementById('mb-theme-label');

        let currentTheme = this.getCurrentTheme();
        if (currentTheme === 'dark') {
            this.setModeToDark();
        } else if (currentTheme === 'light') {
            this.setModeToLight();
        }
        this._syncThemeColor();
        this._syncMobileBtn();

        this.$themeAutoBtn.addEventListener('click', _ => this.onClickAuto());
        this.$themeLightBtn.addEventListener('click', _ => this.onClickLight());
        this.$themeDarkBtn.addEventListener('click', _ => this.onClickDark());
        if (this.$mobileBtn) {
            this.$mobileBtn.addEventListener('click', _ => this.onClickMobile());
        }
        // 跟随系统模式下，系统切换深浅色时实时同步页面配色与地址栏颜色
        if (typeof this._darkMediaQuery.addEventListener === 'function') {
            this._darkMediaQuery.addEventListener('change', e => {
                this.prefersDarkTheme = e.matches;
                this.prefersLightTheme = !e.matches;
                if (!this.getCurrentTheme()) this.setModeToAuto();
            });
        }
        // 文案加载或切换语言后刷新移动端主题按钮的图标/标签/标题
        Events.on('translation-loaded', _ => this._syncMobileBtn());
    }

    _themeMode() {
        const theme = this.getCurrentTheme();
        return theme === 'light' || theme === 'dark' ? theme : 'auto';
    }

    onClickMobile() {
        const mode = this._themeMode();
        if (mode === 'auto') {
            this.setModeToLight();
        } else if (mode === 'light') {
            this.setModeToDark();
        } else {
            this.setModeToAuto();
        }
    }

    _syncThemeColor() {
        const meta = document.querySelector('meta[name="theme-color"]');
        if (!meta) return;
        const theme = this.getCurrentTheme();
        const isDark = theme ? theme === 'dark' : this._darkMediaQuery.matches;
        meta.setAttribute('content', isDark ? THEME_COLOR_DARK : THEME_COLOR_LIGHT);
    }

    _syncMobileBtn() {
        if (!this.$mobileBtn) return;
        const mode = this._themeMode();
        if (this.$mobileIconUse) {
            const href = `#icon-theme-${mode}`;
            if (this.$mobileIconUse.getAttribute('xlink:href') !== href) {
                this.$mobileIconUse.setAttribute('xlink:href', href);
            }
        }
        // 初始化阶段文案尚未加载：跳过，translation-loaded 后会再次调用
        if (!Localization.translations || !Localization.translations['mobile-bar']) return;
        const label = Localization.getTranslation(`mobile-bar.theme-${mode}`);
        const title = Localization.getTranslation(`mobile-bar.theme-${mode}_title`);
        if (this.$mobileLabel) this.$mobileLabel.textContent = label;
        this.$mobileBtn.setAttribute('title', title);
        this.$mobileBtn.setAttribute('aria-label', title);
    }

    getCurrentTheme() {
        return localStorage.getItem('theme');
    }

    setCurrentTheme(theme) {
        localStorage.setItem('theme', theme);
    }

    onClickAuto() {
        if (this.getCurrentTheme()) {
            this.setModeToAuto();
        } else {
            this.setModeToDark();
        }
    }

    onClickLight() {
        if (this.getCurrentTheme() !== 'light') {
            this.setModeToLight();
        } else {
            this.setModeToAuto();
        }
    }

    onClickDark() {
        if (this.getCurrentTheme() !== 'dark') {
            this.setModeToDark();
        } else {
            this.setModeToLight();
        }
    }

    setModeToDark() {
        document.body.classList.remove('light-theme');
        document.body.classList.add('dark-theme');

        this.setCurrentTheme('dark');

        this.$themeAutoBtn.classList.remove("selected");
        this.$themeLightBtn.classList.remove("selected");
        this.$themeDarkBtn.classList.add("selected");
        this._syncThemeColor();
        this._syncMobileBtn();
    }

    setModeToLight() {
        document.body.classList.remove('dark-theme');
        document.body.classList.add('light-theme');

        this.setCurrentTheme('light');

        this.$themeAutoBtn.classList.remove("selected");
        this.$themeLightBtn.classList.add("selected");
        this.$themeDarkBtn.classList.remove("selected");
        this._syncThemeColor();
        this._syncMobileBtn();
    }

    setModeToAuto() {
        document.body.classList.remove('dark-theme');
        document.body.classList.remove('light-theme');
        if (this.prefersDarkTheme) {
            document.body.classList.add('dark-theme');
        }
        else if (this.prefersLightTheme) {
            document.body.classList.add('light-theme');
        }
        localStorage.removeItem('theme');

        this.$themeAutoBtn.classList.add("selected");
        this.$themeLightBtn.classList.remove("selected");
        this.$themeDarkBtn.classList.remove("selected");
        this._syncThemeColor();
        this._syncMobileBtn();
    }
}

class HeaderUI {

    constructor() {
        this.$header = $$('header');
        this.$expandBtn = $('expand');
        Events.on("resize", _ => this.evaluateOverflowing());
        this.$expandBtn.addEventListener('click', _ => this.onExpandBtnClick());
    }

    async fadeIn() {
        this.$header.classList.remove('opacity-0');
        const $mobileBar = $('mobile-bar');
        if ($mobileBar) $mobileBar.classList.remove('opacity-0');
    }

    async evaluateOverflowing() {
        // remove bracket icon before evaluating
        this.$expandBtn.setAttribute('hidden', true);
        // reset bracket icon rotation and header overflow
        this.$expandBtn.classList.add('flipped');
        this.$header.classList.remove('overflow-expanded');


        const rtlLocale = Localization.currentLocaleIsRtl();
        let icon;
        const $headerIconsShown = document.querySelectorAll('body > header:first-of-type > *:not([hidden])');

        for (let i= 1; i < $headerIconsShown.length; i++) {
            let isFurtherLeftThanLastIcon = $headerIconsShown[i].offsetLeft >= $headerIconsShown[i-1].offsetLeft;
            let isFurtherRightThanLastIcon = $headerIconsShown[i].offsetLeft <= $headerIconsShown[i-1].offsetLeft;
            if ((!rtlLocale && isFurtherLeftThanLastIcon) || (rtlLocale && isFurtherRightThanLastIcon)) {
                // we have found the first icon on second row. Use previous icon.
                icon = $headerIconsShown[i-1];
                break;
            }
        }
        if (icon) {
            // overflowing
            // add overflowing-hidden class
            this.$header.classList.add('overflow-hidden');
            // add expand btn 2 before icon
            this.$expandBtn.removeAttribute('hidden');
            icon.before(this.$expandBtn);
        }
        else {
            // no overflowing
            // remove overflowing-hidden class
            this.$header.classList.remove('overflow-hidden');
        }
    }

    onExpandBtnClick() {
        // toggle overflowing-hidden class and flip expand btn icon
        if (this.$header.classList.contains('overflow-hidden')) {
            this.$header.classList.remove('overflow-hidden');
            this.$header.classList.add('overflow-expanded');
            this.$expandBtn.classList.remove('flipped');
        }
        else {
            this.$header.classList.add('overflow-hidden');
            this.$header.classList.remove('overflow-expanded');
            this.$expandBtn.classList.add('flipped');
        }
        Events.fire('header-changed');
    }
}

class CenterUI {

    constructor() {
        this.$center = $$('#center');
        this.$xNoPeers = $$('x-no-peers');
    }

    async fadeIn() {
        this.$center.classList.remove('opacity-0');

        // Prevent flickering on load
        setTimeout(() => {
            this.$xNoPeers.classList.remove('no-animation-on-load');
        }, 600);
    }
}

class FooterUI {

    constructor() {
        this.$footer = $$('footer');
        this.$displayName = $('display-name');
        this.$discoveryWrapper = $$('footer .discovery-wrapper');

        this.$displayName.addEventListener('keydown', e => this._onKeyDownDisplayName(e));
        this.$displayName.addEventListener('focus', e => this._onFocusDisplayName(e));
        this.$displayName.addEventListener('blur', e => this._onBlurDisplayName(e));

        Events.on('display-name', e => this._onDisplayName(e.detail.displayName));
        Events.on('self-display-name-changed', e => this._insertDisplayName(e.detail));
        Events.on('evaluate-footer-badges', _ => this._evaluateFooterBadges());
    }

    async showLoading() {
        this.$displayName.setAttribute('placeholder', this.$displayName.dataset.placeholder);
    }

    async fadeIn() {
        this.$footer.classList.remove('opacity-0');
    }

    async _evaluateFooterBadges() {
        if (this.$discoveryWrapper.querySelectorAll('div:last-of-type > span[hidden]').length < 2) {
            this.$discoveryWrapper.classList.remove('row');
            this.$discoveryWrapper.classList.add('column');
        }
        else {
            this.$discoveryWrapper.classList.remove('column');
            this.$discoveryWrapper.classList.add('row');
        }
        Events.fire('redraw-canvas');
    }

    async _loadSavedDisplayName() {
        const displayNameSaved = await this._getSavedDisplayName()

        if (!displayNameSaved) return;

        console.log("Retrieved edited display name:", displayNameSaved)
        Events.fire('self-display-name-changed', displayNameSaved);
    }

    async _onDisplayName(displayNameServer){
        // load saved displayname first to prevent flickering
        await this._loadSavedDisplayName();

        // set original display name as placeholder
        this.$displayName.setAttribute('placeholder', displayNameServer);
    }


    _insertDisplayName(displayName) {
        this.$displayName.textContent = displayName;
    }

    _onKeyDownDisplayName(e) {
        if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            e.target.blur();
        }
    }

    _onFocusDisplayName(e) {
        if (!e.target.innerText) {
            // Fix z-position of cursor when div is completely empty (Firefox only)
            e.target.innerText = "\n";

            // On Chromium based browsers the cursor position is lost when adding sth. to the focused node. This adds it back.
            let sel = window.getSelection();
            sel.collapse(e.target.lastChild);
        }
    }

    async _onBlurDisplayName(e) {
        // fix for Firefox inserting a linebreak into div on edit which prevents the placeholder from showing automatically when it is empty
        if (/^(\n|\r|\r\n)$/.test(e.target.innerText)) {
            e.target.innerText = '';
        }

        // Remove selection from text
        window.getSelection().removeAllRanges();

        await this._saveDisplayName(e.target.innerText)
    }

    async _saveDisplayName(newDisplayName) {
        newDisplayName = newDisplayName.replace(/(\n|\r|\r\n)/, '')
        const savedDisplayName = await this._getSavedDisplayName();
        if (newDisplayName === savedDisplayName) return;

        if (newDisplayName) {
            PersistentStorage.set('edited_display_name', newDisplayName)
                .then(_ => {
                    Events.fire('notify-user', Localization.getTranslation("notifications.display-name-changed-permanently"));
                })
                .catch(_ => {
                    console.log("This browser does not support IndexedDB. Use localStorage instead.");
                    localStorage.setItem('edited_display_name', newDisplayName);
                    Events.fire('notify-user', Localization.getTranslation("notifications.display-name-changed-temporarily"));
                })
                .finally(() => {
                    Events.fire('self-display-name-changed', newDisplayName);
                    Events.fire('broadcast-send', {type: 'self-display-name-changed', detail: newDisplayName});
                });
        }
        else {
            PersistentStorage.delete('edited_display_name')
                .catch(_ => {
                    console.log("This browser does not support IndexedDB. Use localStorage instead.")
                    localStorage.removeItem('edited_display_name');
                })
                .finally(() => {
                    Events.fire('notify-user', Localization.getTranslation("notifications.display-name-random-again"));
                    Events.fire('self-display-name-changed', '');
                    Events.fire('broadcast-send', {type: 'self-display-name-changed', detail: ''});
                });
        }
    }

    _getSavedDisplayName() {
        return new Promise((resolve) => {
            PersistentStorage.get('edited_display_name')
                .then(displayName => {
                    if (!displayName) displayName = "";
                    resolve(displayName);
                })
                .catch(_ => {
                    let displayName = localStorage.getItem('edited_display_name');
                    if (!displayName) displayName = "";
                    resolve(displayName);
                })
        });
    }
}

// main.js 顶层是 `const lanShare = ...`（经典脚本的词法全局，不挂在 window 上），
// 因此不能用 window.lanShare 访问，统一走此安全读取。
function getLanShare() {
    try {
        return typeof lanShare !== 'undefined' ? lanShare : null;
    } catch (e) {
        return null;
    }
}

// 诊断信息：事件环形缓冲 + 当前页面状态快照。用于错误横幅“复制诊断信息”和房间面板诊断折叠区。
// 注意：不采集家庭码原文与 home_hash（8 位码熵仅约 40bit，暴露哈希等同于暴露房间口令）。
class Diagnostics {
    static MAX_LOG = 100;
    static TRACKED_EVENTS = [
        'ws-connected', 'ws-disconnected', 'ws-config',
        'home-code-changed', 'app-error',
        'peer-joined', 'peer-left', 'peers',
        'peer-connected', 'peer-disconnected',
        'peer-connection-state', 'peer-connection-failed', 'peer-connection-error',
        'peer-connection-stats', 'peer-relay-detected', 'peer-lan-verified', 'peer-lan-blocked', 'peer-send-dropped',
        'peer-send-waiting', 'peer-send-timeout',
        'files-transfer-request', 'files-received',
        'auto-receive-updated', 'network-mode-changed'
    ];

    static init() {
        if (Diagnostics._initialized) return;
        Diagnostics._initialized = true;
        const startTime = performance.now();
        Diagnostics._startTime = startTime;
        Diagnostics.log = [];
        Diagnostics.TRACKED_EVENTS.forEach(type => {
            Events.on(type, e => Diagnostics.push(type, e.detail));
        });
    }

    static _summarize(detail) {
        if (detail === undefined || detail === null) return null;
        if (typeof detail === 'string' || typeof detail === 'number' || typeof detail === 'boolean') return detail;
        if (detail instanceof Error) return detail.message;
        try {
            const json = JSON.stringify(detail, (key, value) => {
                if (key === 'sdp' || key === 'candidate') return '[omitted]';
                if (key === 'thumbnailDataUrl' || key === 'text' || key === 'files') return '[omitted]';
                return value;
            });
            if (json === undefined) return null;
            return json.length > 400 ? json.slice(0, 400) + '…' : json;
        } catch (e) {
            return String(detail);
        }
    }

    static push(type, detail) {
        if (!Diagnostics.log) Diagnostics.log = [];
        let entry;
        try {
            entry = {
                t: Math.round(performance.now() - (Diagnostics._startTime || 0)),
                type: type,
                data: Diagnostics._summarize(detail)
            };
        } catch (e) {
            entry = {t: 0, type: type, data: '[unserializable]'};
        }
        Diagnostics.log.push(entry);
        if (Diagnostics.log.length > Diagnostics.MAX_LOG) {
            Diagnostics.log.splice(0, Diagnostics.log.length - Diagnostics.MAX_LOG);
        }
    }

    static getLog() {
        return (Diagnostics.log || []).slice();
    }

    // PWA 已移除：Service Worker 只做注销退役，不再用于离线缓存。
    // 正常状态应为 hasController=false / unregistered=true / cachesCleared=true。
    static _getServiceWorkerInfo() {
        try {
            if (!('serviceWorker' in navigator)) return {supported: false, status: 'unsupported'};
            const state = Diagnostics.swState || null;
            const hasController = !!navigator.serviceWorker.controller;
            const controller = navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null;
            let status;
            if (!hasController && state && state.unregistered) status = 'retired';
            else if (hasController) status = 'retiring';
            else status = state ? 'retiring' : 'no-sw';
            return {
                supported: true,
                pwa: 'removed',
                status: status,
                hasController: hasController,
                controllerScript: controller ? controller.split('/').pop() : null,
                unregistered: state ? !!state.unregistered : null,
                unregisteredCount: state && state.unregisteredCount !== undefined ? state.unregisteredCount : null,
                cachesCleared: state ? !!state.cachesCleared : null
            };
        } catch (e) {
            return {supported: false, error: String(e)};
        }
    }

    static getReport() {
        const pd = getLanShare();
        let homeCode = null;
        try {
            if (typeof HomeCode !== 'undefined') {
                homeCode = {
                    set: !!HomeCode.current(),
                    ...HomeCode.getSecurityInfo()
                };
            }
        } catch (e) {
            homeCode = {error: String(e)};
        }
        let ws = null;
        try {
            const socket = pd && pd.server ? pd.server._socket : null;
            ws = {
                readyState: socket ? socket.readyState : 'no-socket',
                source: pd && pd.server && pd.server._config ? 'config' : 'unknown'
            };
        } catch (e) {
            ws = {error: String(e)};
        }
        let peers = null;
        try {
            peers = pd && pd.peers && typeof pd.peers.getPeersDiagnostics === 'function'
                ? pd.peers.getPeersDiagnostics()
                : null;
        } catch (e) {
            peers = {error: String(e)};
        }
        return {
            timestamp: new Date().toISOString(),
            version: APP_VERSION,
            location: location.origin + location.pathname,
            userAgent: navigator.userAgent,
            online: navigator.onLine,
            secureContext: !!window.isSecureContext,
            pageVisible: document.visibilityState,
            homeCode: homeCode,
            peerId: pd && pd.server ? (pd.server._peerId || null) : null,
            ws: ws,
            wsConfig: pd && pd.peers && pd.peers._wsConfig
                ? {rtcConfig: pd.peers._wsConfig.rtcConfig, wsFallback: pd.peers._wsConfig.wsFallback}
                : null,
            peers: peers,
            autoReceive: localStorage.getItem('auto_receive_files') === '1',
            transferNetworkMode: typeof NetworkMode !== 'undefined' ? NetworkMode.get() : null,
            serviceWorker: Diagnostics._getServiceWorkerInfo(),
            recentEvents: Diagnostics.getLog()
        };
    }

    static getReportText() {
        try {
            return JSON.stringify(Diagnostics.getReport(), null, 2);
        } catch (e) {
            return `诊断信息生成失败: ${e}`;
        }
    }

    static async copyToClipboard() {
        const text = Diagnostics.getReportText();
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
        throw new Error('Clipboard API unavailable');
    }
}

// 全局错误横幅：初始化/连接等致命错误在界面可见，并可一键复制诊断信息。
class ErrorBanner {
    constructor() {
        this.$el = $('error-banner');
        this.$text = this.$el ? this.$el.querySelector('.error-banner-text') : null;
        this.$copyBtn = this.$el ? this.$el.querySelector('.error-banner-copy') : null;
        this.$detailsBtn = this.$el ? this.$el.querySelector('.error-banner-details') : null;
        this.$dismissBtn = this.$el ? this.$el.querySelector('.error-banner-dismiss') : null;
        this._count = 0;

        if (this.$copyBtn) this.$copyBtn.addEventListener('click', _ => this._copyDiagnostics());
        if (this.$detailsBtn) this.$detailsBtn.addEventListener('click', _ => {
            Events.fire('show-diagnostics-dialog');
        });
        if (this.$dismissBtn) this.$dismissBtn.addEventListener('click', _ => this.hide());

        Events.on('app-error', e => {
            const detail = e.detail || {};
            this.report(detail.message || 'Unknown error', detail.detail, detail.severity);
        });

        window.addEventListener('error', e => {
            // 资源加载失败（img/script 等）由各自 loader 处理，这里只处理运行时脚本错误
            if (e.target && e.target !== window && e.target.tagName) return;
            const message = e.message || (e.error && e.error.message) || 'Script error';
            this.report(`页面脚本错误：${message}`, `${e.filename || ''}:${e.lineno || 0}:${e.colno || 0}`, 'error');
        });

        window.addEventListener('unhandledrejection', e => {
            const reason = e.reason;
            const name = reason && reason.name;
            const message = (reason && (reason.message || reason.toString())) || 'Unhandled promise rejection';
            // 非致命拒绝（屏幕常亮被拒、媒体自动播放被拦截等）只记录日志，不弹全局错误横幅
            if (name === 'NotAllowedError' || name === 'AbortError' || name === 'NotSupportedError'
                || /Wake Lock|play\(\) (request|failed)|play\(\) request/i.test(message)) {
                Diagnostics.push('app-error', {message: `忽略的非致命异步拒绝：${message}`, severity: 'info'});
                console.log('Ignored benign promise rejection:', message);
                return;
            }
            this.report(`未处理的异步错误：${message}`, reason && reason.stack ? String(reason.stack) : null, 'error');
        });
    }

    show() {
        if (!this.$el) return;
        this.$el.removeAttribute('hidden');
    }

    hide() {
        if (!this.$el) return;
        this.$el.setAttribute('hidden', true);
    }

    report(message, detail = null, severity = 'error') {
        try {
            Diagnostics.push('app-error', {message: message, detail: detail, severity: severity});
            this._count++;
            if (this.$text) {
                const suffix = this._count > 1 ? ` (+${this._count - 1})` : '';
                this.$text.textContent = `${message}${suffix}`;
            }
            if (this.$el) {
                this.$el.dataset.severity = severity || 'error';
                this.show();
            }
        } catch (e) {
            console.error('ErrorBanner failed to render:', e, message, detail);
        }
    }

    async _copyDiagnostics() {
        try {
            await Diagnostics.copyToClipboard();
            Events.fire('notify-user', Localization.getTranslation('notifications.diagnostics-copied'));
        } catch (e) {
            Events.fire('notify-user', Localization.getTranslation('notifications.copied-to-clipboard-error'));
            Events.fire('show-diagnostics-dialog');
        }
    }
}

class BackgroundCanvas {
    constructor() {
        this.$canvas = $$('canvas');
        this.$footer = $$('footer');

        this.initAnimation();
    }

    async fadeIn() {
        this.$canvas.classList.remove('opacity-0');
    }

    initAnimation() {
        this.baseColorNormal = '168 168 168';
        this.baseColorShareMode = '168 168 255';
        this.baseOpacityNormal = 0.3;
        this.baseOpacityShareMode = 0.8;
        this.speed = 0.5;
        this.fps = 60;

        // if browser supports OffscreenCanvas
        //      -> put canvas drawing into serviceworker to unblock main thread
        // otherwise
        //      -> use main thread
        let {init, startAnimation, switchAnimation, onShareModeChange} =
            this.$canvas.transferControlToOffscreen
                ? this.initAnimationOffscreen()
                : this.initAnimationOnscreen();

        init();
        startAnimation();

        // redraw canvas
        Events.on('resize', _ => init());
        Events.on('redraw-canvas', _ => init());
        Events.on('translation-loaded', _ => init());

        // ShareMode
        Events.on('share-mode-changed', e => onShareModeChange(e.detail.active));

        // Start and stop animation
        Events.on('background-animation', e => switchAnimation(e.detail.animate))
        Events.on('offline', _ => switchAnimation(false));
        Events.on('online', _ => switchAnimation(true));
    }

    initAnimationOnscreen() {
        let $canvas = this.$canvas;
        let $footer = this.$footer;

        let baseColorNormal = this.baseColorNormal;
        let baseColorShareMode = this.baseColorShareMode;
        let baseOpacityNormal = this.baseOpacityNormal;
        let baseOpacityShareMode = this.baseOpacityShareMode;
        let speed = this.speed;
        let fps = this.fps;

        let c;
        let cCtx;

        let x0, y0, w, h, dw, offset;

        let startTime;
        let animate = true;
        let currentFrame = 0;
        let lastFrame;
        let baseColor;
        let baseOpacity;

        function createCanvas() {
            c = $canvas;
            cCtx = c.getContext('2d');

            lastFrame = fps / speed - 1;
            baseColor = baseColorNormal;
            baseOpacity = baseOpacityNormal;
        }

        function init() {
            initCanvas($footer.offsetHeight, document.documentElement.clientWidth, document.documentElement.clientHeight);
        }

        function initCanvas(footerOffsetHeight, clientWidth, clientHeight) {
            let oldW = w;
            let oldH = h;
            let oldOffset = offset;
            w = clientWidth;
            h = clientHeight;
            offset = footerOffsetHeight - 28;

            if (oldW === w && oldH === h && oldOffset === offset) return; // nothing has changed

            c.width = w;
            c.height = h;
            x0 = w / 2;
            y0 = h - offset;
            dw = Math.round(Math.min(Math.max(0.6 * w, h)) / 10);

            drawFrame(currentFrame);
        }

        function startAnimation() {
            startTime = Date.now();
            animateBg();
        }

        function switchAnimation(state) {
            if (!animate && state) {
                // animation starts again. Set startTime to specific value to prevent frame jump
                startTime = Date.now() - 1000 * currentFrame / fps;
            }
            animate = state;
            requestAnimationFrame(animateBg);
        }

        function onShareModeChange(active) {
            baseColor = active ? baseColorShareMode : baseColorNormal;
            baseOpacity = active ? baseOpacityShareMode : baseOpacityNormal;
            drawFrame(currentFrame);
        }

        function drawCircle(ctx, radius) {
            ctx.lineWidth = 2;

            let opacity = Math.max(0, baseOpacity * (1 - 1.2 * radius / Math.max(w, h)));
            if (radius > dw * 7) {
                opacity *= (8 * dw - radius) / dw
            }

            if (ctx.setStrokeColor) {
                // older blink/webkit browsers do not understand opacity in strokeStyle. Use deprecated setStrokeColor
                // https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/strokeStyle#webkitblink-specific_note
                ctx.setStrokeColor("grey", opacity);
            }
            else {
                ctx.strokeStyle = `rgb(${baseColor} / ${opacity})`;
            }
            ctx.beginPath();
            ctx.arc(x0, y0, radius, 0, 2 * Math.PI);
            ctx.stroke();
        }

        function drawCircles(ctx, frame) {
            ctx.clearRect(0, 0, w, h);
            for (let i = 7; i >= 0; i--) {
                drawCircle(ctx, dw * i + speed * dw * frame / fps + 33);
            }
        }

        function drawFrame(frame) {
            cCtx.clearRect(0, 0, w, h);
            drawCircles(cCtx, frame);
        }

        function animateBg() {
            let now = Date.now();

            if (!animate && currentFrame === lastFrame) {
                // Animation stopped and cycle finished -> stop drawing frames
                return;
            }

            let timeSinceLastFullCycle = (now - startTime) % (1000 / speed);
            let nextFrame = Math.trunc(fps * timeSinceLastFullCycle / 1000);

            // Only draw frame if it differs from current frame
            if (nextFrame !== currentFrame) {
                drawFrame(nextFrame);
                currentFrame = nextFrame;
            }

            requestAnimationFrame(animateBg);
        }

        createCanvas();

        return {init, startAnimation, switchAnimation, onShareModeChange};
    }

    initAnimationOffscreen() {
        console.log("Use OffscreenCanvas to draw background animation.")

        let baseColorNormal = this.baseColorNormal;
        let baseColorShareMode = this.baseColorShareMode;
        let baseOpacityNormal = this.baseOpacityNormal;
        let baseOpacityShareMode = this.baseOpacityShareMode;
        let speed = this.speed;
        let fps = this.fps;
        let $canvas = this.$canvas;
        let $footer = this.$footer;

        const offscreen = $canvas.transferControlToOffscreen();
        const worker = new Worker("scripts/worker/canvas-worker.js");

        function createCanvas() {
            worker.postMessage({
                type: "createCanvas",
                canvas: offscreen,
                baseColorNormal: baseColorNormal,
                baseColorShareMode: baseColorShareMode,
                baseOpacityNormal: baseOpacityNormal,
                baseOpacityShareMode: baseOpacityShareMode,
                speed: speed,
                fps: fps
            }, [offscreen]);
        }

        function init() {
            worker.postMessage({
                type: "initCanvas",
                footerOffsetHeight: $footer.offsetHeight,
                clientWidth: document.documentElement.clientWidth,
                clientHeight: document.documentElement.clientHeight
            });
        }

        function startAnimation() {
            worker.postMessage({ type: "startAnimation" });
        }

        function onShareModeChange(active) {
            worker.postMessage({ type: "onShareModeChange", active: active });
        }

        function switchAnimation(animate) {
            worker.postMessage({ type: "switchAnimation", animate: animate });
        }

        createCanvas();

        return {init, startAnimation, switchAnimation, onShareModeChange};
    }
}