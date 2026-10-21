# SFTP Mock 设计

- 日期：2026-10-21
- 状态：已实现（2026-10-21）
- 前置：在现有 HTTP/SOAP/TCP/UDP/Syslog mock 之上，新增 `sftp` 端口类型，提供**可读写的虚拟文件系统**，并同步暴露到 MCP。

---

## 1. 需求边界（澄清结论）

| 议题 | 结论 |
|---|---|
| 核心场景 | **读写都要**：客户端能登录、列目录、下载预置文件、上传文件（上传后可回读），支持 mkdir/rename/remove |
| 文件落地 | **真实目录**：每个 SFTP 端口一个虚拟根目录（`<storage>/sftp/...`），预置文件与上传文件都是磁盘文件，重启保留 |
| 认证 | **仅固定账号密码**：与端口配置一致才放行，错误凭据被拒（可测认证失败分支） |
| MCP 范围 | **端口 + 文件 + 日志**：建端口/改凭据、四个文件工具、`get_logs` 支持 `protocol: sftp` |
| 日志粒度 | **只记关键操作**：登录成功/失败、上传、下载、mkdir/rmdir/rename/remove；`list/stat/readdir/open` 不落日志 |
| 技术路线 | **`ssh2` + 自研 SFTP 处理器**，接入现有 `MockEngine` 端口类型派发 |

**非目标（YAGNI 明确排除）**：

- 公钥认证、多用户、按用户区分根目录
- 符号链接/硬链接创建、`posix-rename@openssh.com` 扩展、完整的 chmod/chown 语义
- SSH shell、exec、端口转发（只开放 sftp subsystem）
- 断点续传、带宽限速、总磁盘配额、会话空闲超时
- 多个端口共享同一根目录、只读/只写模式、按路径的规则匹配
- 日志持久化（仍为 500 条环形缓冲 + SSE）

## 2. 架构决策

候选路线：

- **A. `ssh2` + 自研 SFTP 处理器 + 端口类型派发（选定）**：新增运行时依赖 `ssh2`；`src/sftp.js` 处理 SSH 握手、密码认证、SFTP 操作分派与日志；`src/sftp-fs.js` 提供与协议无关的受困文件系统；`MockEngine._doStart` 增加 `type === 'sftp'` 分支。
- B. 第三方 SFTP server 封装（如 `ssh2-sftp-server`）：协议代码更少，但多一个维护活跃度/API 不确定的依赖，日志与路径安全钩子点少，错误码受制于人。
- C. 每端口 spawn 系统 `sshd`/`sftp-server` + chroot：行为最接近真实服务器，但强依赖系统 OpenSSH（Windows 不可用）、chroot 需要 root、与单文件产物/端口生命周期冲突，直接淘汰。

选定 A 的理由：唯一能同时满足「跨平台单文件产物 + 精确日志 + 路径安全 + 现有生命周期」的路线；协议复杂度集中在两个新模块内，可独立测试；与 WS（2026-08-15）、TCP/UDP（2026-08-22）、Syslog（2026-08-22）的扩展先例同构。

## 3. 数据模型

`data.json` **版本仍为 3，无需迁移**（`ports[].type` 本就是自由字符串存储）。

```jsonc
{
  "ports": [
    { "port": 8080, "enabled": true, "type": "http" },          // 不变
    { "port": 2222, "enabled": true, "type": "sftp", "name": "SFTP-1",
      "sftp": {
        "username": "mock",
        "password": "mock",
        "rootDir": "port-2222"                                  // 相对 <storage>/sftp/
      }
    }
  ]
  // endpoints / services 与 sftp 端口无关
}
```

**约束与语义**：

- `type` 枚举扩为 `http | ws | tcp | udp | syslog | sftp`，创建后不可改（沿用 `FIELD_IMMUTABLE`）。
- 端口号全局唯一**维持不变**：同一端口号不能同时是 tcp 与 sftp。
- `sftp` 字段仅 sftp 端口存在；`rootDir` 创建时分配并写入实体，之后**不随端口改号迁移**。
  - 分配规则：优先 `port-<端口号>`；若目录已存在（上次删除目录失败），依次尝试 `port-<端口号>-2`、`-3`……避免新端口继承旧文件。
  - 删除端口时连同该目录删除（见 §7）。
- 凭据**明文存 data.json**：本地 mock 工具，用户需要能查看/修改；默认 bindHost 为 `127.0.0.1`。以 `MOCK_HOST=0.0.0.0` 暴露时，文件与凭据会同时暴露，spec 与 UI 均需提示。
- 默认凭据 `mock` / `mock`，创建时可改。
  - 用户名：trim 后 1–64 字符，不含控制字符。
  - 密码：1–128 字符（不 trim，允许空格）。
- 端口默认名前缀 `SFTP`（`src/port-name.js`），如 `SFTP-1`。

## 4. 运行时架构

### 4.1 模块划分

| 模块 | 职责 |
|---|---|
| `src/sftp.js` | `ssh2.Server` 握手、密码认证、仅接受 sftp subsystem；SFTP 操作分派、会话跟踪、限额、关键操作日志。导出 `createSftpServer({ port, rootDir, auth, logBuffer, maxFileBytes })` → `{ server, sessions, close }` |
| `src/sftp-fs.js` | 纯文件系统层：虚拟路径归一化 + 路径监狱 + list/stat/read/write/mkdir/remove/rename；不含协议知识 |
| `src/api-sftp.js` | REST 文件管理路由（`/api/sftp/:port/...`） |
| `public/views/sftp-detail.js` | 端口详情页（文件浏览器 + 传输日志） |

改动点：

- `src/mock-engine.js`：新增 `type === 'sftp'` 派发分支；`_doStop` 增加 sftp 记录处理。
- `src/api-ports.js`：类型枚举、凭据校验、删除端口级联删目录。
- `src/api.js`：注册 `registerSftpRoutes`。
- `src/port-name.js`：前缀映射加 `sftp`。
- `src/mcp-tools.js`：新增/扩展工具（§8）。
- `public/{app,router}.js`、`public/views/port-cards.js`、`public/styles.css`、`public/index.html`（如弹窗结构需要）。
- `embed-assets/`：同步 `public/` 副本。

### 4.2 引擎接线与生命周期

- `MockEngine._doStart` 新增分支：

  ```js
  if (type === 'sftp') {
    const rec = createSftpServer({
      port,
      rootDir: path.join(configStore.storagePath, 'sftp', portEntity.sftp.rootDir),
      auth: portEntity.sftp,
      logBuffer: this.logBuffer,
    });
    record = { kind: 'sftp', ...rec };
    await listenOrFail(record.server, port, this.bindHost);
  }
  ```

- `listenOrFail` 复用现有实现（`ssh2.Server` 同样发 `listening`/`error`）。
- bind 失败 → `statuses` 记 `{ state: 'failed', reason }`，端口隔离与现有类型完全一致；仍需在 catch 分支关闭已创建的 sftp 记录（仿 tcp/udp）。
- **主机密钥**：首次使用生成 ed25519，持久化到 `<storage>/sftp/host_key`（权限 0600）；后续启动直接复用。密钥文件损坏时重新生成并落 warn 日志（不阻止启动）。
- **认证**：仅 `password` 方法。用户名为字符串精确匹配、密码用 `crypto.timingSafeEqual` 比较 SHA-256 摘要。失败 `reject(['password'])`，日志只记用户名与 remote，**绝不记录密码**。
- **仅 SFTP**：接受 `session.on('sftp')`；`shell` / `exec` / 端口转发一律 reject。
- **会话限额**：每端口最多 50 个并发 SSH 连接；超出后立即 `client.end()` 并落一条 warn 日志（`source: 'sftp'`）。
- **停止**：`server.close()` 停止接受新连接 → 逐个 `client.end()` 现有会话 → 等 close 回调 → 清理 sessions。实现仿照 TCP 抓包对活动 socket 的显式关闭，避免 `close()` 回调被活动会话卡住。
- **配置变更**：任何端口/凭据变更都会走现有 `syncMockEngine` 全量重建，**现有 SFTP 会话会断开并需重连**（与当前所有端口类型一致，作为已知语义）。

## 5. 虚拟文件系统语义

### 5.1 路径与路径监狱

- 客户端看到的是 POSIX 风格绝对路径，`/` 即该端口的虚拟根；**REALPATH 返回虚拟路径，不泄露宿主真实路径**。
- 归一化规则：
  - `\` 统一视为 `/`（兼容 Windows 客户端）。
  - 拒绝空字节、控制字符、长度超过 1024 的路径。
  - 使用 `path.posix.normalize` 后按 `/` 拆段；任何段为 `..` 导致越出虚拟根 → `PERMISSION_DENIED`。
- 磁盘解析：
  - 目标存在：`fs.realpath` 后校验 `resolved === root || resolved.startsWith(root + path.sep)`。
  - 目标不存在（创建场景）：对父目录 `fs.realpath` 后同样校验。
  - 虚拟根内由外部创建的软链：指向根内则允许，指向根外则拒绝（不创建软链，但防逃逸）。
- 根目录在首次使用时 `fs.mkdir(root, { recursive: true })`。

### 5.2 操作矩阵（SFTP v3）

| 操作 | 行为 |
|---|---|
| `REALPATH` | 归一化 + 监狱校验，返回虚拟绝对路径 |
| `STAT` / `LSTAT` / `FSTAT` | 返回 size、mode、mtime、uid/gid=0；软链按自身属性返回 |
| `OPENDIR` / `READDIR` | 分批返回（每批 ≤100 条，附 longname）；不返回 `.` / `..`；读尽后返回 `EOF` |
| `OPEN` | 支持 READ / WRITE / CREAT / TRUNC / EXCL / APPEND 组合；读不存在的文件 → `NO_SUCH_FILE`；写默认创建，mode `0o644` |
| `READ` | 按 offset 读；读到文件尾返回 `EOF` |
| `WRITE` | 按 offset 写；累计超过单文件上限 → `FAILURE`，已写部分保留，该 handle 只落一条 warn |
| `CLOSE` | 关闭 handle；文件传输在此落日志 |
| `MKDIR` | 单层创建，mode `0o755`；父目录不存在 → `NO_SUCH_FILE`；已存在 → `FAILURE` |
| `RMDIR` | 只删空目录；非空 → `FAILURE` |
| `REMOVE` | 只删文件；目标是目录 → `FAILURE` |
| `RENAME` | POSIX 覆盖语义（目标存在则覆盖）；Windows 下替换已存在目录可能失败 → `FAILURE`（已知限制） |
| `SETSTAT` / `FSETSTAT` | 只应用 size（截断）与 mode/times；owner/group 宽松忽略 |
| `EXTENDED` | 仅支持 `statvfs@openssh.com`（返回固定的合成容量：total 1 TiB、free 512 GiB）；其余 → `OP_UNSUPPORTED` |
| `SYMLINK` / `READLINK` | `OP_UNSUPPORTED` |

> 真实客户端语义与「便利语义」分离：SFTP 侧 `MKDIR` 是单层的、写不存在的父目录会失败；REST/MCP 的 `put_file` 自动补建父目录（工具用途优先）。

### 5.3 限额与并发

- 单文件上限 `MAX_SFTP_FILE_BYTES = 64 MiB`（代码常量，不新增设置项；`createSftpServer` 支持注入便于测试）。
- 上传中途断连：已写内容保留（真实 SFTP 行为），日志记 `status:'error'`、`code:'CONNECTION_LOST'` 与已写字节数；不自动删除半截文件。
- 并发写同一文件：各自 fd 独立写，关闭顺序决定最终内容（POSIX 语义），不额外加锁。
- 不设总磁盘配额、目录条目上限（YAGNI）。

## 6. 日志模型

沿用 `LogBuffer` 条目形状，新增 `protocol: 'sftp'` 条目；现有五类端口条目字段不变：

```jsonc
{
  "id": "uuid", "timestamp": 123, "level": "info",        // 失败/认证失败为 warn
  "protocol": "sftp",
  "port": 2222,
  "remote": "127.0.0.1:52344",
  "username": "mock",
  "event": "auth" | "auth_failed" | "download" | "upload" | "mkdir" | "rmdir" | "remove" | "rename",
  "path": "/inbox/a.txt",          // rename 时为源路径
  "toPath": "/inbox/b.txt",        // 仅 rename
  "bytes": 1234,                   // 传输字节数；非传输操作省略
  "durationMs": 12,                // 传输为 open→close；其他为单次操作耗时
  "status": "ok" | "error",
  "code": "NO_SUCH_FILE"           // status=error 时的 SFTP 状态名
}
```

- **一个逻辑操作一条**：上传/下载在 CLOSE 时落；绝不对 READ/WRITE 分片逐条记录。
- 方向判定：handle 带写标志 → `upload`，否则 → `download`；同时带读写标志时按 `upload` 记录。`OPEN` 阶段失败也按该 handle 的意图方向记一条 `status:'error'`。
- 认证成功记一条 `event:'auth'` 作为会话锚点；认证失败记 `auth_failed`（只记用户名，不记密码）。
- `list` / `stat` / `readdir` / `open` 不落日志。
- 端口级异常（bind 失败、会话超限、host key 重建）沿用现有 `source: 'engine' | 'sftp'` 的 warn 系统日志。

## 7. REST API

### 7.1 端口

| 路由 | 变更 |
|---|---|
| `POST /api/ports` | `type` 枚举加 `sftp`；sftp 端口接受 `sftp: { username, password }`（缺省 `mock`/`mock`）；校验后落库 |
| `PUT /api/ports/:port` | 允许 `sftp: { username?, password? }` 部分更新；`type` 仍不可改；`rootDir` 不允许通过 API 修改 |
| `DELETE /api/ports/:port` | 现有端点/服务级联之外，尽力删除 `<storage>/sftp/<rootDir>`；失败落 warn，端口删除仍成功。`rootDir` 必须匹配 `^[A-Za-z0-9._-]+$` 且不含路径分隔符才执行删除 |
| `GET /api/ports` | 形状不变；sftp 端口多一个 `sftp` 字段（含明文密码） |

### 7.2 文件

新增 `src/api-sftp.js`；均要求端口存在且 `type === 'sftp'`，否则 404 `NOT_FOUND` / 400 `PORT_TYPE_MISMATCH`。

| 路由 | 语义 |
|---|---|
| `GET /api/sftp/:port/files?path=/` | 单层目录列表：`{ path, entries: [{ name, type: 'file'\|'dir', size, mtimeMs, mode }] }`；目录优先，再按名称排序 |
| `GET /api/sftp/:port/file?path=&encoding=utf8\|base64` | `{ path, size, encoding, binary, content }`；`encoding=utf8` 且检测为二进制（前 8 KiB 含 `0x00`）时 `binary:true`、`content:null`；base64 始终返回内容 |
| `PUT /api/sftp/:port/file` | body `{ path, content, encoding }`；**自动补建父目录**；解码后超 64 MiB → 413 `FILE_TOO_LARGE` |
| `DELETE /api/sftp/:port/file?path=&recursive=` | 删文件或目录；非空目录且未传 `recursive=true` → 400 `DIR_NOT_EMPTY` |
| `POST /api/sftp/:port/mkdir` | `{ path }`，单层创建；已存在 → 400 `ALREADY_EXISTS` |
| `POST /api/sftp/:port/rename` | `{ from, to }`；**目标已存在则 409 `ALREADY_EXISTS`**（UI 安全语义，与 SFTP 协议层的覆盖语义不同） |
| `GET /api/sftp/:port/meta` | `{ port, username, rootPath }`（详情页展示虚拟目录绝对路径用；不含密码） |

- 文件路由不依赖引擎运行状态（直接操作磁盘），引擎停止时仍可管理文件。
- 路径校验与 `sftp-fs.js` 共用同一套归一化/监狱函数。
- API 错误信封沿用 `AppError` + `toErrorResponse`，错误消息只含虚拟路径，不含宿主绝对路径。

## 8. MCP

`src/mcp-tools.js` 工具数 17 → 21；仍遵循「与 REST 1:1 映射、校验唯一事实源在 REST」的既有原则。

| 工具 | 参数 | 映射 |
|---|---|---|
| `create_port`（扩展） | 新增 `sftp: { username?, password? }` | `POST /api/ports` |
| `update_port`（扩展） | 新增 `sftp` 部分更新 | `PUT /api/ports/:port` |
| `list_sftp_files` | `{ port, path?='/' }` | `GET /api/sftp/:port/files` |
| `get_sftp_file` | `{ port, path, encoding?='utf8' }` | `GET /api/sftp/:port/file` |
| `put_sftp_file` | `{ port, path, content, encoding?='utf8' }` | `PUT /api/sftp/:port/file` |
| `delete_sftp_file` | `{ port, path, recursive?=false }` | `DELETE /api/sftp/:port/file` |
| `get_logs`（扩展） | `protocol` 枚举加 `sftp` | 已有过滤逻辑 |

- `put_sftp_file` 自动补建父目录；MCP 不提供「创建空目录」工具（空目录用 UI 创建）。
- 工具描述中写明：`encoding` 为 `base64` 时可传二进制内容；单文件上限 64 MiB。

## 9. UI

- **端口卡片**：新增 `SFTP` 徽标；预览行展示最近一条 sftp 日志（如 `UPLOAD · /inbox/a.txt · 1.2 KB`）。
- **新建端口弹窗**：类型加 `SFTP`；选中后显示「用户名 / 密码」字段（默认 `mock`/`mock`，前端必填 + 长度校验，与后端同口径）；端口号默认 2222，被占用时沿用 `nextFreePort` 取下一个空闲端口。
- **端口详情页**（`#/port/:port`，按 type 分派到新 `sftp-detail.js`）：
  - 页头：端口号/名称/启用开关/删除/凭据编辑（密码遮罩 + 显示切换）；虚拟目录绝对路径只读展示。
  - 文件浏览器：面包屑 + 列表（名称/大小/修改时间）+ 新建文件/文件夹、上传、下载、重命名、删除。
  - 文本文件点击打开 textarea 编辑（UTF-8）；二进制文件提示并只提供下载。
  - 上传用 `<input type=file>` 读为 base64 走 `PUT /file`；**UI 单次上限 8 MiB**（避免浏览器内存压力），SFTP 客户端不受此限（仍 64 MiB）。
  - 传输日志：复用全局日志流按 `port` 过滤（SSE 实时），列时间/事件/用户/路径/字节/耗时/状态；点击复用现有日志详情弹窗。
  - 引擎停止时文件管理仍可用；运行状态徽标沿用 `/api/runtime/status`。
- **日志页**：协议过滤与徽标加 `SFTP`；详情弹窗新增 sftp 字段渲染（事件中文标签、用户名、路径/目标路径、字节、耗时、状态与错误码）。
- 视觉沿用 Cinematic Dark Glass；改 `public/` 后同步 `embed-assets/` 并 diff 验证零漂移。

## 10. 错误处理

| 场景 | 行为 |
|---|---|
| 端口 bind 失败（EADDRINUSE 等） | `failed + reason`，端口隔离不变；warn 日志 |
| 认证失败 | `reject(['password'])`，warn 日志（只记用户名） |
| 路径越界 / 软链逃逸 / 非法字符 | SFTP `PERMISSION_DENIED`；API 400 `INVALID_PATH` |
| 文件不存在 | SFTP `NO_SUCH_FILE`；API 404 `NOT_FOUND` |
| 文件/目录类型不匹配 | SFTP `FAILURE`；API 400 `TYPE_MISMATCH` |
| 写超 64 MiB | SFTP `FAILURE`；API 413 `FILE_TOO_LARGE`；每个 handle 只记一次 warn |
| 磁盘错误（ENOSPC/EACCES） | SFTP `FAILURE`；API 500，错误消息只含虚拟路径 |
| 会话数超限 | 断开新连接 + warn |
| 不支持的操作 | `OP_UNSUPPORTED` |
| 任何 handler 异常 | 兜底 try/catch，不杀进程，记 warn（沿用 capture 铁律） |
| 删除端口时目录删除失败 | warn 日志，端口删除仍成功 |
| 凭据/端口配置变更 | 引擎全量重建，现有会话断开（已知语义） |

**安全注意**：

- 密码比较使用恒定时间比较；日志与错误消息绝不包含密码。
- 路径监狱是硬约束：所有文件系统入口（SFTP 与 REST）都必须经过同一套解析函数。
- 默认仅监听 `127.0.0.1`；以 `MOCK_HOST=0.0.0.0` 运行时，端口详情页展示一条「凭据与文件将对局域网可见」的提示。

## 11. 测试计划

**单元**

- `test/unit/sftp-fs.test.js`：路径监狱（`..`、反斜杠、控制字符、超长路径）、list/stat/read/write/mkdir/rename/remove、软链逃逸拒绝、单文件上限（上限可注入，避免测试造 64 MiB 数据）。
- `test/unit/sftp.test.js`：主机密钥生成与复用、认证成功/失败/方法错误、会话上限、日志条目形状（关键操作有、list/stat 无）、`stop()` 关闭活动会话。

**集成**

- `test/integration/api-sftp.test.js`：全部文件路由、路径校验、类型不匹配、大小上限、删除目录语义。
- `test/integration/api-ports.test.js` 扩充：创建 sftp 端口（带/不带凭据）、凭据部分更新、删除端口级联删目录。
- `test/unit/sftp.test.js` + `test/unit/mock-engine-sftp.test.js`：真实 ssh2 客户端与真实引擎实测——错误密码被拒；正确登录后 realpath/readdir/下载/上传/mkdir/rename/remove/stat；日志条目正确；越狱尝试被拒；停引擎后连接关闭。
- MCP：工具清单包含 4 个新工具；`create_port` sftp 透传凭据；文件工具读写与 `get_logs` protocol 过滤。

**浏览器功能验证（ego-browser）**

- 用 ego-browser 打开真实 WebUI：建 SFTP 端口 → 启动引擎 → 文件浏览器新建/编辑/上传/下载/重命名/删除 → 日志流出现对应 sftp 条目并可按协议过滤。
- 项目已移除全部 Playwright E2E 脚本（`test/e2e/`、`playwright.config.js`、`test:e2e`），后续功能验证统一走 ego-browser。

**回归**

- 改完跑全量 `pnpm test`（集成测试对端口实体使用全对象 `toEqual`，新增字段可能连锁失败）；浏览器功能用 ego-browser 验证。

## 12. 依赖与打包风险

- 新增依赖 **`ssh2`**（含可选原生依赖 `cpu-features`/`nan`）。Bun 单文件打包可能把它当外部/原生模块处理失败，这是本设计最大的技术风险。
- 实施第一步先做冒烟验证：
  1. `pnpm add ssh2` 后 Node 模式起服务 + `ssh2` 客户端连通；
  2. `bun build.mjs` 产物运行同一冒烟；
  3. `pnpm sidecar:prepare` 后桌面 sidecar 再跑一次。
- 若打包失败：优先在 `build.mjs` 配置 external 或锁定版本；若确认无法打包，**停下来上报决策**（降级方案不在本设计默认范围内）。
- 产物体积预计增加数 MB，可接受。

## 13. 已知限制（一期接受）

- 配置变更会断开现有 SFTP 会话，客户端需重连。
- Windows 下 `RENAME` 替换已存在目录可能失败（文件替换正常）。
- 删除端口时目录删除是尽力而为；若失败，重新创建同号端口会分配新的 `rootDir`（不会继承旧文件）。
- 单文件 64 MiB；浏览器上传单次 8 MiB。
- 凭据明文存储，控制平面 API 会返回明文密码（本地 mock 工具定位）。
- `list/stat` 不落日志；需要逐操作审计时用调试日志。

## 14. 文档影响

- `CLAUDE.md`：架构模块表新增 `src/sftp.js` / `src/sftp-fs.js` / `src/api-sftp.js`；不变量 #9 端口类型加 `sftp`；MCP 工具数 17 → 21。
- `README.md`：功能列表、默认凭据、虚拟目录位置（`<storage>/sftp/port-<端口号>`）。
- 本 spec 落盘并提交。
