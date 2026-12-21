// ---------------------------------------------------------------------------
// lan-share 已整体移除 PWA / Service Worker。
//
// 本文件现在是一个“自毁脚本”，只为让曾经安装过旧版 Service Worker
// （v1.11.3-cf3，缓存优先策略）的浏览器安全下线：
//   1. 浏览器在导航时拉取本文件作为 SW 更新 -> skipWaiting 立即激活；
//   2. 激活后删除所有 lan-share-cache-* 缓存；
//   3. 注销自身注册（self.registration.unregister）；
//   4. 刷新仍被它控制的页面，让页面直接从网络加载最新代码。
//
// 旧 SW 被替换后本文件不再有任何 fetch 处理器，不会再拦截请求。
// 待所有老用户完成一次访问后，本文件可以彻底删除。
// ---------------------------------------------------------------------------

self.addEventListener('install', () => {
    // 不等待旧 SW 退出，立即进入 activate
    self.skipWaiting();
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        // 1) 清空旧版本留下的页面缓存（包括旧缓存优先 SW 预缓存的全部静态资源）
        try {
            const keys = await caches.keys();
            await Promise.all(
                keys
                    .filter(key => key.startsWith('lan-share-cache-'))
                    .map(key => caches.delete(key))
            );
        } catch (e) {
            // 缓存 API 不可用时忽略
        }

        // 2) 注销自身，之后不再有 Service Worker 接管本作用域
        try {
            await self.registration.unregister();
        } catch (e) {
            // 忽略
        }

        // 3) 刷新仍受旧 SW 控制的窗口，确保它们运行最新代码（而不是旧缓存里的页面）
        try {
            const windowClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
            for (const client of windowClients) {
                try {
                    await client.navigate(client.url);
                } catch (e) {
                    // 某些浏览器不允许 navigate 时忽略：下次刷新即走网络
                }
            }
        } catch (e) {
            // 忽略
        }
    })());
});