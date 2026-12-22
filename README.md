# lan-share

> 局域网文件互传 —— 同一房间的设备之间直接互传文件与文本，端到端加密，无需注册。

**在线预览：<https://lanshare.luckyheath.com/>**

**项目介绍（功能 / 使用 / 原理 / 常见疑问）：[docs/introduction.md](docs/introduction.md)**

## 这个项目是做什么的

lan-share 是浏览器版的「隔空投送」：不需要装 App、不需要注册账号、也不经过网盘中转。两台设备打开同一个网页，就会在列表里互相看到，点一下即可把文件或文本推到对方设备上。

它解决的问题很具体：

- **跨系统传文件**：Windows、macOS、Linux、iOS、Android 之间互传，不依赖蓝牙、数据线、微信文件助手或 U 盘。
- **不用注册、不用登录**：打开链接就能用，适合家里人之间、临时设备之间传东西。
- **内容不上云**：文件与文本走 WebRTC DataChannel 点对点直传（DTLS 强制加密），服务端只转发建连所需的信令（SDP / ICE 候选、设备名等元数据），看不到传输内容，也不占服务器带宽。
- **按房间分组**：每台设备持有一个房间码，同码的设备互相可见，不同房间互相不可见，避免在公共网络上被陌生人发现。

## 使用方法

1. **打开页面**：电脑或手机浏览器访问 <https://lanshare.luckyheath.com/>（自己部署的话见下文「部署」章节）。
2. **自动进房间**：页面顶部会出现房间条，绿色状态点表示信令已连上，旁边是你的房间码。同一 Wi-Fi 或同一房间码的设备会自动出现在下方设备列表中。
3. **发送内容**：
   - 点设备行上的 **发送文件** 选择文件，或 **发送文本** 粘贴文字；
   - 也可以直接把文件**拖到**对方设备行上。
4. **接收内容**：对端页面右上角「接收箱」出现角标，点开后可逐条**接收**或**拒绝**；接收后文件保存到本机下载目录，文本直接展示。
5. **邀请其他设备**：点房间码或房间条上的邀请按钮，可**复制邀请链接**或展示**二维码**，对方扫码/打开链接即进入同一房间。
6. **其他常用功能**：
   - **换码**：房间面板里可生成新的房间码（两步确认），用于把当前设备移出旧房间；
   - **加入他人房间**：在房间面板输入对方的房间码；
   - **传输历史**：顶栏时钟图标，查看发送/接收记录，可按文件、文本筛选，只存在本机浏览器；
   - **传输网络**：房间面板里可选择「仅局域网直连（默认）」或「允许公网打洞」。默认模式不查询 STUN、只交换局域网地址，建连后再校验实际选中的路径，发现公网路径立即断开且不自动重试；IPv6 家庭宽带两端同 /64 前缀的 GUA 地址按局域网放行（页面中有说明可能仍接触公网的情况）。传输进行中不能切换；
   - **主题与语言**：亮色 / 暗色 / 跟随系统，中英文切换；手机端这些入口在底部操作栏。
7. **同一浏览器多标签页**：只按一台设备计算——只有当前标签页接入房间，本机其他标签页会显示待命提示（可点「在此标签页使用」随时切换；关闭主标签页后由下一个标签页自动接管），远端设备也只会看到你一次。

> 前提：两台设备需要能直连（同一局域网最佳）。本项目**不提供 TURN 中继**，跨网络时若 NAT 打洞失败，会提示连接超时而不是偷偷绕服务器中转；这是「内容不经过服务器」的设计代价。

## 部署到本机

适合家里一台常开的电脑/小主机，让同一 Wi-Fi 下的手机、平板、电视都能用。

```bash
npm install
npm start
```

- 默认监听 `3000` 端口，访问 `http://localhost:3000`；手机访问用本机局域网地址，如 `http://192.168.1.20:3000`。
- 首次在 Windows 上从别的设备访问，需要在防火墙里放行 Node 的入站连接（或放行 3000 端口）。
- 局域网内用 `http` 也能正常工作（页面内置了非安全上下文下的 SHA-256 兜底）；但公网访问、手机跨网络使用**必须配 HTTPS**，否则浏览器的部分能力会被限制。
- 换端口：`PORT=8080 npm start`（PowerShell：`$env:PORT=8080; npm start`）。

### 生产运行

```bash
npm run start:prod
```

等价于 `node server/index.js --rate-limit --auto-restart`：启用每 IP 请求限流，并在未捕获异常退出后自动重启。

其他可用启动参数与环境变量：

| 参数 / 变量 | 作用 |
| --- | --- |
| `PORT` | 监听端口，默认 `3000` |
| `--localhost-only` | 只监听本机回环地址，仅本机可访问 |
| `RATE_LIMIT` | 限流强度（与 `--rate-limit` 二选一） |
| `RTC_CONFIG` | 指定 STUN/TURN 配置文件路径（默认只用 `stun.l.google.com:19302`，国内网络建议换成可达的 STUN） |
| `WS_FALLBACK` | 设为 `true` 时，P2P 打不通会退回 WebSocket 中转（**会经过服务器**，与「内容不上云」相悖，默认关闭） |
| `DEBUG_MODE` | 设为 `true` 输出调试日志，含客户端 IP 等信息，生产环境不要开 |
| `SIGNALING_SERVER` | 只托管前端、把信令指向另一台服务器，格式如 `drop.example.com`（不带协议前缀） |

> 说明：Node 版信令按设备的出口 IP 自动把客户端分到同一房间，所以同一网络下的设备无需任何配置就能互见；界面上的房间码分组由随仓库提供的云端实现负责，Node 版不参与该分组。

## 部署到服务器

### 方式一：Docker（推荐）

仓库自带 `Dockerfile`（基于 Alpine + Node，暴露 3000，含健康检查）：

```bash
docker build -t lan-share .
docker run -d --name lan-share --restart unless-stopped -p 3000:3000 lan-share
```

> 仓库里的 `docker-compose.yml` 引用的是上游 `lscr.io/linuxserver/pairdrop` 镜像；要跑本仓库的代码请用上面的 `docker build`。

### 方式二：Node + Nginx 反向代理

服务器上用 Node 直接跑（建议配合 `pm2`、`systemd` 或 `npm run start:prod` 保活），再用 Nginx 做 HTTPS 与 WebSocket 转发：

```nginx
server {
    listen 443 ssl;
    server_name drop.example.com;

    # ssl_certificate / ssl_certificate_key 略

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;      # WebSocket 升级必需
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;  # 用于按真实 IP 分房
    }
}
```

要点：

- **必须转发 `Upgrade` / `Connection` 头**，否则 WebSocket 握手失败，页面房间条一直是离线状态。
- **必须透传 `X-Forwarded-For`**，Node 服务会用它判断客户端 IP 并据此分房；不透传的话所有访问者都会被当成同一个 IP，落进同一个房间。
- 只做信令转发，没有大流量：文件通过 WebRTC 直连传输，不经过这台服务器。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `public/` | 前端静态资源：`index.html`、`scripts/`、`styles/`、`lang/`、`images/` |
| `server/` | 信令服务器（Node，本地/自托管部署用） |
| `lan-share-cli/` | 命令行与系统集成脚本（发送当前文件/文本） |
| `scripts/` | 仓库自带辅助脚本 |
| `dev/` | 本地开发用 Nginx / OpenSSL 证书配置 |

## 安全与隐私

- **内容加密**：文件与文本通过 WebRTC DataChannel 传输，DTLS-SCTP 强制加密；文本的 Base64 仅是编码而非加密。
- **直连优先**：同局域网的设备通过 host 候选直连，传输流量不经过服务器；不提供 TURN 中继。默认的「仅局域网直连」模式在客户端强制过滤 host 候选并校验实际选中的候选对地址，发现公网路径立即断开；但信令与设备发现仍经过信令服务器，STUN（仅「允许公网打洞」模式）以及 VPN/TUN 虚拟网卡、同 /64 前缀 IPv6 GUA 等情况见页面内说明。
- **服务端可见范围**：服务器仅处理信令连接（房间标识哈希、设备名、SDP/ICE 候选等元数据），看不到传输内容。
- **本地数据**：传输历史存储在当前浏览器的 IndexedDB（库名 `lan-share_store`）中，不会上传。

## 已知限制

- 不做 P2P 打洞失败后的服务器中转，跨网络/路由器开了 AP 隔离时会连接超时。
- 房间码是「知道即可进入」的共享口令，适合家庭内部使用；公开场合请换成自己的房间码。
- 房间码分组仅在云端部署版本生效，Node 版按出口 IP 分组（见上文说明）。

## 命名与数据迁移说明

本仓库由上游 PairDrop 改造并整体重命名为 lan-share。由于本地存储使用了新命名，旧版本浏览器中的 `pairdrop_store` 历史记录不会被自动迁移。

## 许可与致谢

- 本项目基于 [schlagmichdoch/PairDrop](https://github.com/schlagmichdoch/PairDrop) 修改而来，遵循 **GNU General Public License v3.0**（见 [LICENSE](LICENSE)），保留上游版权与许可声明。
- 相对上游的主要改动：家庭码房间与限流、界面重做（聊天式设备列表 / 房间面板 / 传输历史 / 接收箱 / 主题与移动端底栏）、PWA 移除、整体重命名为 lan-share。
