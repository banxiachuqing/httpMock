# Mock Tools · 本地 专业 MOCK 模拟工具

> 一个带 WebUI 的本地 mock 服务。配置多个接口、启动引擎、实时看请求日志。
> 支持浏览器模式、桌面应用（Tauri 壳 + Bun sidecar）与 MCP（AI 助手直接管理 mock）。

![version](https://img.shields.io/badge/version-2.4.6-7cffaf)

## ✨ 特性

- 🖥️ **桌面应用** —— Windows / macOS 安装包，独立窗口、关窗最小化到托盘、单实例、托盘菜单重启服务
- 🤖 **MCP 接入** —— 内置 MCP Server，Claude Desktop / Cursor / Qoder 等 AI 客户端可直接用自然语言创建/管理 mock 端点、查运行状态与请求日志；支持 stdio（客户端拉起轻代理）与 HTTP（设置页开关启用 `/mcp`）两种接入
- 🌐 **WebUI** —— 浏览器中配置接口、点击启动、看请求日志（浏览器模式同样可用）
- 🎨 **双主题** —— 暗色 / 亮色（浅色玻璃），设置面板三态切换：跟随系统 / 亮色 / 暗色，即时生效
- 📡 **多端口** —— 一个配置可触发多个端口同时监听，端口隔离（单个失败不影响其他）
- 🧩 **多协议端口** —— HTTP / WS(SOAP) / TCP / UDP / Syslog / SFTP 六种类型；WS 端口支持导入 WSDL 生成操作骨架并把地址重写到 mock 自身，TCP/UDP/Syslog 为纯抓包端口；HTTP / WS 端口可启用 HTTPS（自签证书，支持替换为自己的证书）
- 🌐 **局域网访问** —— 设置面板一键开关（默认关，持久化），开启后同一网络中的其他设备可直接访问本机全部 mock 端口，保存即生效；管理界面仍仅限本机，并自动列出本机局域网地址
- 🔒 **HTTPS mock** —— HTTP 接口与 WebService 端口新建时可勾选「启用 HTTPS」，之后在「编辑端口」里也能随时开启或关闭；接口配置与日志与明文完全一致；证书默认自动生成（覆盖 localhost / 127.0.0.1 / ::1 / 本机局域网 IP），可在设置面板查看、下载、替换、恢复；用于模拟内网 HTTPS 调用
- 🔍 **精确路由** —— `(method, path)` 完全匹配，path 支持 `*`（单段）与 `**`（跨段）通配，支持任意 HTTP 状态码
- 🧬 **动态响应** —— 响应 JSON 内嵌 `{{$uuid}}`、`{{$int:1:100}}`、`{{$lorem.paragraph}}` 等生成器表达式，首次请求实时求值（faker 驱动）
- 📝 **JSON 编辑器** —— CodeMirror 6 语法高亮 + 实时校验 + 一键格式化，跟随主题切换
- 📊 **实时日志** —— SSE 推送，500 条环形 buffer，日志详情弹窗（pretty JSON 查看器）
- 📂 **SFTP mock** —— 可读写的虚拟文件系统（下载/上传/mkdir/rename/remove），固定账号密码认证，关键操作实时日志；默认端口 2222，虚拟目录位于 `~/Documents/MockServer/sftp/port-<端口号>/`。MCP 提供 `list/get/put/delete_sftp_file` 四个工具。
- 💾 **跨平台持久化** —— 配置存到 `~/Documents/MockServer/data.json`（macOS / Windows）
- 🔌 **零构建** —— 原生 ESM + import map，无打包步骤

## 🚀 快速开始

**桌面版（推荐）**：到 [Releases](https://github.com/banxiachuqing/httpMock/releases) 下载对应平台安装包，双击安装启动。

| 平台 | 安装包 |
|---|---|
| macOS (Apple Silicon) | `Mock.Tools_2.4.6_aarch64.dmg` |
| macOS (Intel) | `Mock.Tools_2.4.6_x64.dmg` |
| Windows (x64) | `Mock.Tools_2.4.6_x64-setup.exe` |
| Windows (ARM) | `Mock.Tools_2.4.6_arm64-setup.exe` |

> macOS 未签名：首次打开请右键 App →「打开」。

**命令行版**（单文件可执行，无需安装）：

| 平台 | 文件 |
|---|---|
| macOS (Apple Silicon) | `mockserver-mac-arm64` |
| macOS (Intel) | `mockserver-mac-x64` |
| Windows (x64) | `mockserver-win-x64.exe` |
| Windows (ARM) | `mockserver-win-arm64.exe` |

```bash
# macOS
chmod +x mockserver-mac-arm64 && ./mockserver-mac-arm64
# Windows
mockserver-win-x64.exe
```

**从源码运行**：

```bash
pnpm install
pnpm start        # 浏览器模式，自动打开 http://localhost:5050
pnpm dev:desktop  # 桌面模式（Tauri 窗口）
```

配置存到 `~/Documents/MockServer/data.json`（可在设置中修改存储路径与 UI 端口）。

## 📖 使用

1. 点击右上 **⚙** 图标进入设置：存储路径、UI 端口、请求体上限、**主题**（跟随系统 / 亮色 / 暗色）
2. 左侧 **+ 新建** 添加 mock 接口
3. 填方法 / 端口 / 路径 / 状态码 / 响应 JSON；响应中可用 `{{$生成器:参数}}` 表达式实现动态数据（生成器面板可预览、选择）
4. 点击 **▶ 启动**，所有唯一端口的 mock 服务同时拉起
5. 任何地方调这些接口，请求出现在底部日志面板；点击日志行查看详情（pretty JSON）

> 端口冲突时：状态变“启动失败”，失败的端口标红，其他端口继续工作。

**SFTP mock 用法**：新建端口选 **SFTP** 类型（默认端口 2222、账号密码 `mock` / `mock`，可改），启动后用任意 SFTP 客户端连：

```bash
sftp -P 2222 mock@127.0.0.1
```

虚拟目录在 `~/Documents/MockServer/sftp/port-<端口号>/`（文件真实落盘、重启保留），也能在端口详情页的文件浏览器里直接新建 / 上传 / 下载 / 编辑 / 重命名 / 删除。登录、上传、下载等关键操作会进日志面板，可按 SFTP 协议过滤。

服务端使用 RSA 2048 主机密钥，兼容旧客户端的 `ssh-rsa` 与新客户端的 `rsa-sha2-256` / `rsa-sha2-512`。旧版本生成的 ed25519 密钥会在启动 SFTP 端口时自动迁移；如果客户端保存过旧主机指纹，需要更新对应的 `known_hosts` 记录后再连接。

### 局域网访问

让其他设备（服务器、容器、手机、另一台电脑）调用本机的 mock：

1. 设置 → 打开 **允许局域网访问** → 保存。开关持久化，引擎运行中会立即重新监听，无需重启。
2. 开关下方会列出本机局域网地址，其他设备用 `http://<局域网地址>:<端口>` 访问。
3. 管理界面只在本机可用（末尾的 `MOCK_HOST` 方式是例外）；SFTP 端口的凭据与文件在开启期间对局域网可见。
4. macOS / Windows 开启了系统防火墙时，首次开放可能弹出「是否允许接入连接」的系统提示，选择允许即可；选拒绝的话端口在界面上仍显示运行中，但其他设备连不上，需到系统设置里放行（Windows 未实测，待核实）。

命令行下也可用 `MOCK_HOST=0.0.0.0` 启动，但那会连管理界面一起对局域网开放。

### HTTPS 端口

模拟内网的 HTTPS 调用：

1. 新建端口，类型选 **HTTP 接口** 或 **WebService (SOAP)**，勾选 **启用 HTTPS（TLS）**（端口预填 8443 起）。创建后在端口卡片点 ✎ 打开「编辑端口」也能开启或关闭 HTTPS；接口 / 服务的配置方式与明文端口完全相同。
2. 启动后用 `https://` 访问。证书是自签的，调用方按下面任一方式处理：
   - 跳过证书校验：`curl -k https://127.0.0.1:8443/path`、Java 客户端信任所有证书、Python `requests` 的 `verify=False`。
   - 导入证书后开着校验：设置 → **HTTPS 证书** → **下载证书**，然后
     `keytool -importcert -alias mock-tools -file mock-tools-cert.pem -keystore truststore.p12 -storetype PKCS12`，
     启动参数加 `-Djavax.net.ssl.trustStore=truststore.p12 -Djavax.net.ssl.trustStorePassword=<口令>`。
   - 证书覆盖 `localhost`、`127.0.0.1`、`::1` 和生成证书时的本机局域网 IP。换了网络、需要新的 IP 时，在设置里点「重新生成」。
3. WebService 端口启用 HTTPS 后，「复制地址」「?wsdl」给出的都是 `https://` 地址。
4. 要用自己的证书（上级的测试证书、模拟过期证书、带指定域名）：设置 → **HTTPS 证书** → **替换证书…**，填入 PEM 证书（可含证书链，叶子在前）与 PEM 明文私钥。带口令的私钥请先去掉口令；`.pfx` / `.p12` 先转成 PEM：

   ```bash
   # 已有 .pfx / .p12 时跳过第一条，并把下面命令里的 server.p12 换成你的文件名；
   # 源文件是 .jks 时先转成 .p12：
   keytool -importkeystore -srckeystore server.jks -destkeystore server.p12 -srcstoretype JKS -deststoretype PKCS12
   openssl pkcs12 -in server.p12 -clcerts -nokeys -out server-cert.pem
   openssl pkcs12 -in server.p12 -nocerts -nodes -out server-key.pem
   ```
   输出文件开头带 `Bag Attributes` 等说明行（macOS 自带的 LibreSSL 即如此）时也可直接粘贴，已验证能通过校验。

证书文件在 `<存储路径>/tls/`，更换存储目录时会一并迁移。替换、恢复、重新生成在引擎运行中时会重新监听全部 mock 端口。不支持客户端证书（双向认证）。

## 🤖 MCP（AI 助手接入）

内置 MCP Server（协议版本 2025-06-18，零依赖手写 JSON-RPC），提供 21 个工具全量管理 mock，两种接入方式共用同一套工具：

- **端口**：`list_ports` / `create_port` / `update_port` / `delete_port`
- **端点**：`list_endpoints` / `create_endpoint` / `update_endpoint` / `delete_endpoint`
- **SFTP 文件**：`list_sftp_files` / `get_sftp_file` / `put_sftp_file` / `delete_sftp_file`
- **运行时**：`runtime_start` / `runtime_stop` / `runtime_status`
- **日志**：`get_logs` / `clear_logs`
- **WS 服务**：`list_services` / `create_service` / `delete_service` / `update_operation`

### 方式一：设置页开关（HTTP，最简）

WebUI 设置页打开 **MCP Server** 开关（默认关，持久化），AI 客户端配 URL 即可：

```jsonc
{
  "mcpServers": {
    "mock-tools": {
      "url": "http://127.0.0.1:5050/mcp"
    }
  }
}
```

Streamable HTTP 无状态模式；关闭开关后端点下线（伪装 404）。

### 方式二：stdio 轻代理（客户端拉起）

MCP 进程优先连接已运行的 mock server；未运行时自动拉起 headless 实例（detached，AI 会话断开不影响服务）：

```jsonc
// 编译产物（推荐，路径换成本地可执行文件位置）
{
  "mcpServers": {
    "mock-tools": {
      "command": "/path/to/mockserver-mac-arm64",
      "args": ["mcp"]
    }
  }
}

// 从源码运行
{
  "mcpServers": {
    "mock-tools": {
      "command": "node",
      "args": ["/path/to/httpWork/server.js", "mcp"]
    }
  }
}
```

> Claude Desktop：`claude_desktop_config.json`；Cursor / Qoder：`mcp.json`，字段结构相同。
>
> 可选环境变量 `MOCK_MCP_URL`（如 `http://127.0.0.1:5050`）显式指定 server 地址，跳过自动发现（地址不可达时快速报错）。

配置好后在 AI 里直接说“帮我 mock 一个 GET /api/users 返回用户列表，端口 9001”即可；SFTP 文件也能让 AI 管，例如“在 SFTP 端口 2222 的 /inbox 放一个 notice.txt”。

## ⌨️ 快捷键

| 键 | 行为 |
|---|---|
| `Cmd/Ctrl + S` | 保存当前接口 |
| `Cmd/Ctrl + Shift + F` | 格式化 JSON |
| `Tab`（编辑器内） | 插入 2 空格 |
| `Esc`（弹窗内） | 关闭弹窗 |

## 🧪 脚本

| 命令 | 作用 |
|---|---|
| `pnpm start` | 启动服务（自动开浏览器） |
| `pnpm test` | 跑单元 + 集成测试 |
| `pnpm test:watch` | watch 模式 |
| `pnpm format` | Prettier write |
| `pnpm dev:desktop` | 桌面模式调试（Tauri 窗口，自动构建 sidecar） |
| `pnpm build:desktop` | 本机打包桌面安装包（macOS 出 .dmg） |
| `pnpm sidecar:prepare` | 只重建桌面版内嵌的 Bun sidecar |

> 浏览器功能验证使用 **ego-browser** 打开真实 WebUI 操作；项目不再维护 Playwright E2E 脚本。

## 🏗️ 架构

```
httpWork/
├── server.js                # 进程入口（端口回退 + open 浏览器；MOCK_DESKTOP=1 桌面握手；`server.js mcp` 进入 MCP 模式）
├── src/
│   ├── api.js               # Express 路由（CRUD + runtime + logs + SSE + preview）
│   ├── mcp-server.js        # MCP stdio 入口：发现/自动拉起 mock server + REST 轻代理接线
│   ├── mcp-stdio.js         # MCP 协议核心（传输无关 createMcpCore + stdio 传输壳）
│   ├── mcp-http.js          # MCP HTTP 端点 /mcp（Streamable HTTP 无状态，设置开关门控）
│   ├── mcp-tools.js         # MCP 工具集（21 个，与 REST 路由 1:1 映射）
│   ├── api-ports.js         # /api/ports 端口一等实体 CRUD
│   ├── api-sftp.js          # /api/sftp 文件管理 REST（SFTP 端口）
│   ├── tls-cert.js          # HTTPS 证书：自签生成 / 自定义校验 / 加载落盘
│   ├── api-tls.js           # /api/tls 证书查看、替换、恢复、重新生成
│   ├── api-services.js      # /api/services + /api/wsdl（WS 服务与 WSDL 导入）
│   ├── api-preview.js       # 生成器目录 / 采样 / 预览路由
│   ├── config-store.js      # data.json 读写 + 原子写 + 唯一性
│   ├── mock-engine.js       # 每端口 http.Server / https.Server + 调度 + 404 + 动态响应求值
│   ├── sftp.js | sftp-fs.js # SFTP 服务端（SSH 握手/认证/操作日志）| 虚拟文件系统（路径监狱/读写）
│   ├── capture.js | syslog.js | wsdl.js | soap-router.js  # TCP/UDP 抓包 / Syslog 解析 / WSDL / SOAP 路由
│   ├── expression-resolver.js # {{$generator:args}} 表达式解析（引擎与预览共用）
│   ├── generators/          # faker 生成器白名单注册表（uuid / int / lorem / date …）
│   ├── log-buffer.js        # 环形 buffer + 订阅 fan-out
│   ├── sse.js | errors.js | paths.js | version.js
├── public/                  # 零构建前端（原生 ESM + import map）
│   ├── index.html           # 入口（import map + 主题防闪烁引导）
│   ├── app.js               # 状态 + API client + 渲染
│   ├── theme.js             # 主题系统（system/light/dark + Tauri 联动）
│   ├── editor.js            # CodeMirror 6 bootstrap（双主题 Compartment 热切换）
│   ├── views/               # 首页端口卡片 / 详情页交互
│   └── styles.css           # CSS 变量双主题（暗色 + 浅色玻璃）
├── src-tauri/               # Tauri 桌面壳（Rust）
│   ├── src/sidecar.rs       # spawn Bun sidecar + stdout 握手协议 + 状态机
│   ├── src/tray.rs          # 托盘菜单（显示 / 重启服务 / 退出）
│   └── ui/loading.html      # 启动加载页 / 错误覆盖层
└── test/
    ├── unit/                # Vitest 单元
    ├── integration/         # Vitest + supertest 集成
    └── helpers/             # tempDir / test-server 测试脚手架
```

**桌面模式**：Tauri 壳 spawn Bun sidecar（`MOCK_DESKTOP=1`），sidecar listen 成功打印 `MOCK_READY {"host","port"}`，壳解析后 WebView 导航到该地址；关窗隐藏到托盘，托盘菜单负责显示 / 重启 / 退出。

## 🎨 设计方向

**Cinematic Dark Glass**（暗色默认）—— 深色渐变 + 玻璃面板 + 靛蓝主色 + 背景光斑；**浅色玻璃**（亮色）—— 与暗色互为姊妹的亮色变体，设置面板可即时切换、跟随系统外观。桌面版标题栏为标准原生空栏，应用名展示在界面顶栏。

## 📜 License

ISC
