class LanShare {

    constructor() {
        this.$headerEditPairedDevicesBtn = $('edit-paired-devices');
        this.$footerPairedDevicesBadge = $$('.discovery-wrapper .badge-room-secret');

        this.deferredStyles = [
            "styles/styles-deferred.css"
        ];
        this.deferredScripts = [
            "scripts/site-config.js",
            "scripts/browser-tabs-connector.js",
            "scripts/util.js",
            "scripts/home.js",
            "scripts/network.js",
            "scripts/ui.js",
            "scripts/libs/heic2any.min.js",
            "scripts/libs/no-sleep.min.js",
            "scripts/libs/qr-code.min.js",
            "scripts/libs/zip.min.js"
        ];

        Diagnostics.init();
        this.errorBanner = new ErrorBanner();

        // PWA 已整体移除：不再注册 Service Worker，改为主动注销旧 SW 并清理旧缓存
        this.retireServiceWorker();

        this.persistentStorage = new PersistentStorage();
        this.localization = new Localization();
        this.themeUI = new ThemeUI();
        this.backgroundCanvas = new BackgroundCanvas();
        this.headerUI = new HeaderUI();
        this.centerUI = new CenterUI();
        this.footerUI = new FooterUI();

        this.initialize()
            .then(_ => {
                console.log("Initialization completed.");
            })
            .catch(err => {
                console.error("Initialization failed:", err);
                Events.fire('app-error', {
                    message: `初始化失败：${(err && err.message) || err}`,
                    detail: err && err.stack ? String(err.stack) : String(err),
                    severity: 'error'
                });
            });
    }

    async initialize() {
        // Translate page before fading in
        await this.localization.setInitialTranslation()
        console.log("Initial translation successful.");

        // Show "Loading..." until connected to WsServer
        await this.footerUI.showLoading();

        // Evaluate css shifting UI elements and fade in UI elements
        await this.evaluatePermissionsAndRoomSecrets();
        await this.headerUI.evaluateOverflowing();
        await this.headerUI.fadeIn();
        await this.footerUI._evaluateFooterBadges();
        await this.footerUI.fadeIn();
        await this.centerUI.fadeIn();
        await this.backgroundCanvas.fadeIn();

        // Load deferred assets
        console.log("Load deferred assets...");
        await this.loadDeferredAssets();
        console.log("Loading of deferred assets completed.");

        console.log("Hydrate UI...");
        await this.hydrate();
        console.log("UI hydrated.");

        // Evaluate url params as soon as ws is connected
        console.log("Evaluate URL params as soon as websocket connection is established.");
        Events.on('ws-connected', _ => this.evaluateUrlParams(), {once: true});
    }

    // PWA 已移除：注销历史上注册过的 Service Worker，并删除旧版预缓存。
    // 双保险之一（另一个是 service-worker.js 里的自毁脚本，负责把长期卡在旧缓存里的老用户拉回网络）。
    retireServiceWorker() {
        if (!('serviceWorker' in navigator)) return;

        const hadController = !!navigator.serviceWorker.controller;
        const state = {supported: true, unregistered: false, cachesCleared: false, hadController: hadController};
        Diagnostics.swState = state;

        navigator.serviceWorker.getRegistrations()
            .then(registrations => Promise.all(registrations.map(reg => reg.unregister())))
            .then(results => {
                state.unregistered = true;
                state.unregisteredCount = results.filter(Boolean).length;
                if (!(window.caches && caches.keys)) {
                    state.cachesCleared = true;
                    return;
                }
                return caches.keys().then(keys => Promise.all(
                    keys
                        .filter(key => key.startsWith('lan-share-cache-'))
                        .map(key => caches.delete(key))
                )).then(() => {
                    state.cachesCleared = true;
                });
            })
            .then(() => {
                console.log('Service Worker retired:', state);
                // 当前页面仍被旧 SW 控制：注销后刷新一次，让页面直接从网络加载最新代码
                if (hadController && !sessionStorage.getItem('sw_retired_reload')) {
                    sessionStorage.setItem('sw_retired_reload', '1');
                    window.location.reload();
                }
            })
            .catch(err => {
                console.warn('Service Worker retirement failed:', err);
            });
    }

    async evaluatePermissionsAndRoomSecrets() {
        // PWA 已移除：顶栏不再提供“开启通知”按钮（已授权时桌面浏览器通知仍正常工作）
        // v1 已裁剪配对设备功能（roomSecrets），不再显示配对设备入口与徽标
    }

    loadDeferredAssets() {
        const stylePromises = this.deferredStyles.map(url => this.loadAndApplyStylesheet(url));
        const scriptPromises = this.deferredScripts.map(url => this.loadAndApplyScript(url));

        return Promise.all([...stylePromises, ...scriptPromises]);
    }

    loadStyleSheet(url) {
        return new Promise((resolve, reject) => {
            let stylesheet = document.createElement('link');
            stylesheet.rel = 'preload';
            stylesheet.as = 'style';
            stylesheet.href = url;
            stylesheet.onload = _ => {
                stylesheet.onload = null;
                stylesheet.rel = 'stylesheet';
                resolve();
            };
            stylesheet.onerror = reject;

            document.head.appendChild(stylesheet);
        });
    }

    loadAndApplyStylesheet(url) {
        return new Promise( async (resolve) => {
            try {
                await this.loadStyleSheet(url);
                console.log(`Stylesheet loaded successfully: ${url}`);
                resolve();
            } catch (error) {
                console.error('Error loading stylesheet:', error);
                Events.fire('app-error', {
                    message: `样式加载失败：${url}`,
                    detail: String(error),
                    severity: 'warning'
                });
                resolve();
            }
        });
    }

    loadScript(url) {
        return new Promise((resolve, reject) => {
            let script = document.createElement("script");
            script.src = url;
            script.onload = resolve;
            script.onerror = reject;

            document.body.appendChild(script);
        });
    }

    loadAndApplyScript(url) {
        return new Promise( async (resolve) => {
            try {
                await this.loadScript(url);
                console.log(`Script loaded successfully: ${url}`);
                resolve();
            } catch (error) {
                console.error('Error loading script:', error);
                Events.fire('app-error', {
                    message: `脚本加载失败：${url}`,
                    detail: String(error),
                    severity: 'error'
                });
                resolve();
            }
        });
    }

    async hydrate() {
        // 家庭码必须最先就绪：ServerConnection 连接时要用它的 home_hash
        await HomeCode.init();

        // 传输历史：先挂监听并异步加载本机记录，再创建界面（历史对话框/设备行“最近传输”依赖它）
        TransferHistory.init();
        this.diagnosticsDialog = new DiagnosticsDialog();
        this.peersUI = new PeersUI();
        this.languageSelectDialog = new LanguageSelectDialog();
        this.receiveFileDialog = new ReceiveFileDialog();
        // 统一接收：旧的逐条弹窗 ReceiveRequestDialog 保留类定义但不再实例化，改由接收箱 InboxUI 统一处理
        this.inboxUI = new InboxUI();
        this.historyDialog = new HistoryDialog();
        this.sendTextDialog = new SendTextDialog();
        this.receiveTextDialog = new ReceiveTextDialog();
        // v1 裁剪：PairDeviceDialog / EditPairedDevicesDialog / PublicRoomDialog 保留类定义但不实例化
        this.roomDialog = new RoomDialog();
        this.base64Dialog = new Base64Dialog();
        this.shareTextDialog = new ShareTextDialog();
        this.toast = new Toast();
        this.notifications = new Notifications();
        this.networkStatusUI = new NetworkStatusUI();
        // PWA 已移除：WebShareTargetUI / WebFileHandlersUI（系统分享接入、文件关联打开，依赖 manifest）不再实例化
        this.noSleepUI = new NoSleepUI();
        this.standbyNoticeUI = new StandbyNoticeUI();
        this.broadCast = new BrowserTabsConnector();
        this.server = new ServerConnection();
        this.peers = new PeersManager(this.server);
    }

    async evaluateUrlParams() {
        // get url params
        const urlParams = new URLSearchParams(window.location.search);
        const hash = window.location.hash.substring(1);
        let handledAction = false;

        // evaluate url params（pair_key / room_id / init=pair|public_room 随 v1 裁剪一并移除；
        // #home=CODE 已由 HomeCode.init() 在连接前处理）
        if (urlParams.has('base64text')) {
            handledAction = true;
            const base64Text = urlParams.get('base64text');
            await this.base64Dialog.evaluateBase64Text(base64Text, hash);
        }
        else if (urlParams.has('base64zip')) {
            handledAction = true;
            const base64Zip = urlParams.get('base64zip');
            await this.base64Dialog.evaluateBase64Zip(base64Zip, hash);
        }
        else if (urlParams.has("init")) {
            handledAction = true;
        }

        // remove url params from url（同时清掉已被读取的 #home=CODE 片段）
        const urlWithoutParams = getUrlWithoutArguments();
        window.history.replaceState({}, "Rewrite URL", urlWithoutParams);

        // 首访自动弹一次邀请引导（被邀请链接进入的设备、或带其他动作参数的链接不弹）
        if (!handledAction && HomeCode.shouldShowFirstVisitInvite()) {
            this.roomDialog.show();
        }

        console.log("URL params evaluated.");
    }
}

const lanShare = new LanShare();