# HTTPS mock 端口（HTTP 接口 / WebService 启用 TLS）设计

> 2026-12-24 · 状态：已确认（2026-12-24，含六项取舍与设计稿评审补充的三处改动）· 规模：项目（中等）

## 背景与意图

要模拟内网的 HTTPS 调用：调用方（自己的服务、脚本、或 AI 经 MCP 建的端口）按 `https://` 地址调用本机 mock。
现在「HTTP 接口」和「WebService (SOAP)」两种端口都只有明文 `http`，调用方只能把地址改成 `http://` 才能联调，
走不到调用方的 TLS 代码路径（证书信任、域名校验、SSLContext 配置）。

证书不要求被信任——自签即可。原始设计稿（2026-06-08）把 HTTPS 列为非目标，本次转正。

**目标**：新建或编辑端口时可以启用 / 关闭 HTTPS；接口配置、路由、日志与明文端口完全一致，只有传输层加密。
HTTP 接口与 WebService 都要支持，并且证书可以换成自己的。

## 目标 / 非目标 / 反目标

目标

- 「HTTP 接口」「WebService (SOAP)」两类端口新建时或编辑端口时可开启 / 关闭 HTTPS。
- HTTPS 端口上的接口匹配、通配、`{{$path:N}}`、状态码、表达式解析、请求日志与明文端口逐一相同。
- WebService 端口启用 HTTPS 后，`?wsdl` 回写的地址为 `https://`（关键不变量 11 的语义不变）。
- 证书默认自动生成（自签），不要求被信任；同时覆盖本机地址，使「只关掉 CA 校验、仍校验域名」的客户端也能通过。
- 设置面板提供「HTTPS 证书」区块：查看信息、下载证书、替换为自己的证书、恢复自动生成、重新生成。
- MCP 的 `create_port` / `update_port` 支持启用或关闭 HTTPS，AI 也能建、改 HTTPS 端口。
- 老配置升级后行为零变化。
- 从源码运行的 Node 下限提到 ≥20，与新依赖的声明一致。

非目标

- 管理界面（控制平面、`/api/*`、`/mcp`）本身不走 HTTPS。
- 不支持 `.pfx` / `.jks` / `.p12`：只收 PEM 文本（Node 与 Bun 均无内置的 PKCS#12 解析）；转换命令写进文档。
- 不做双向认证（客户端证书）、HTTP/2、指定 TLS 版本或密码套件、按 SNI 分发多张证书。
- 不按端口配置证书：全局一张，所有 HTTPS 端口共用。

反目标（做成这样就算失败）

- 明文端口的行为发生任何变化（没启用 HTTPS 的用户零感知）。
- 证书私钥进入 `data.json` 或随 `GET /api/config` 往返。
- 调用方「关了证书校验仍然连不上」（例如证书里没有本机地址，被域名校验拦下）。
- 证书出问题时静默换证书继续服务，调用方莫名其妙连不上却查不到原因。

## 现状（调研结论）

- `src/api-ports.js:10`：`PORT_TYPES` 六种类型；`:80-111` 建端口；`:113-174` 改端口（`type` 一经出现即 `FIELD_IMMUTABLE`）。
- `src/mock-engine.js:258-265`：http 与 ws 共用一个分支，全项目唯一一处 `http.createServer`；`record.kind` 统一为 `'http'`，停止与回收路径不区分两者。
- `src/mock-engine.js:497`：`?wsdl` 回写地址写死 `http://${host}${service.path}`。
- `src/api.js:65` `assertHttpPort`、`src/api-services.js:69` `ensureWsPortEntity`：端口类型决定能挂什么资源。TLS 不改变类型，这两处不用动。
- `src/port-name.js`：默认名前缀按类型生成（`API-N` / `WS-N`），不用动。
- `src/mcp-tools.js:94-107`：`create_port` 的入参与透传；工具共 21 个。
- `public/index.html:716-723`：新建端口类型下拉；`public/views/port-cards.js:233-311`：新建弹窗逻辑——按类型显隐 SFTP 字段、按类型预填端口（Syslog 514、SFTP 2222）、`userEdited` 标记决定切类型时是否覆写端口号。
- `public/views/port-cards.js:69-72`：卡片类型徽标（`.port-type-badge[data-type]`，配色在 `public/styles.css:2166-2171`）。
- `public/index.html:104-115`：端口详情页页头（返回、`:端口`、名称、启用开关、状态灯）。
- `public/views/port-start-fail.js:5-8, 39-58`：启动失败对话框只认 `EADDRINUSE` 与 `EACCES`，其余原因一律显示「特权端口…」提示。
- `src/sftp.js:66-96` `loadOrCreateHostKeySync`：密钥「读取 → 无效则重建 → `0600` 落盘」的先例；存储位置 `<storage>/sftp/host_key`。
- 设置面板：`public/index.html:633-703`，逻辑在 `public/app.js:1771-1843`；面板里的「复制配置」是不经「保存」按钮的即时动作先例。
- 配置变更联动引擎的既有入口是 `syncMockEngine`（`src/mock-engine.js:73`）：引擎运行中则停掉全部 mock 端口再按当前配置重绑，未运行则跳过。
- 集成测试对实体形状用精确全对象断言：端口实体只在启用时才带新字段，既有断言不受影响。
- `public/views/ws-services.js:7-9` `serviceAddress`：服务卡片的「复制地址」「复制 WSDL 地址」（`:64-65`）与详情页页头的「复制地址」（`public/views/ws-detail.js:284`）共用；协议取自管理界面的 `location.protocol`，而管理界面永远是 http。
- `src/api.js:168-200`：更换存储目录时只迁移 `data.json`（先拷贝到新目录、再写新路径、最后删旧文件）；SFTP 的文件与主机密钥不随迁。
- 运行环境声明：`package.json` 的 `engines.node` 为 `>=18`，`.nvmrc` 为 18。CI 用 `bun install --frozen-lockfile` 构建单文件、用 `pnpm install --frozen-lockfile`（Node 20）打桌面包，不跑测试；`bun.lock` 与 `pnpm-lock.yaml` 都已入库。
- Node 与 Bun 自带的 `crypto` 都只能解析证书、不能生成证书。

### 实测结论（2026-12-24：Node v26.13.0、Bun 1.4.2、curl、OpenJDK 17.0.20.1）

| 结论 | 对设计的影响 |
|---|---|
| `selfsigned@5.5.0` 在 Node、Bun、Bun 编译单文件下都能生成证书并完成握手；编译产物增加约 725 KB（62.2 MB → 63.0 MB）；连带间接依赖约 23 个包 | 作为自动证书的实现 |
| `selfsigned` 默认值：有效期 365 天、签名 `sha1`；一旦传入 `extensions`，默认扩展整体被替换 | 算法、有效期、全部扩展必须显式指定 |
| Bun 的 TLS 客户端拒绝 `keyUsage` 里不含 `keyCertSign` 的自签证书（Node、curl、Java 均接受） | 自动证书的 `keyUsage` 必须含 `keyCertSign` |
| `cert` 传数组在 Node 26 报 `key values mismatch`；多张证书拼接成一段 PEM 文本在两种运行时下都正常（含证书链，客户端只信任根 CA 也能通过） | 只用拼接文本，不用数组 |
| `https.createServer()` 返回的 server 没有 `setKey` / `setCert`（两种运行时） | 换证书后必须重建监听 |
| 明文请求打到 HTTPS 端口：Node 触发 `tlsClientError`，Bun 不触发任何事件 | 握手失败日志只在 Node（开发模式）下有 |
| `createPrivateKey` 能读 PKCS#8 / PKCS#1 / SEC1 明文私钥、拒绝带口令的私钥（两种运行时一致）。证书与私钥是否配对，用「比较证书里的公钥与私钥导出的公钥」判定。注意 `X509Certificate.verify(公钥)` 校验的是证书签名，对 CA 签发的叶子证书不能用 | 自定义证书的校验手段 |
| 证书文本带 BOM 时，Bun 的 `X509Certificate` 会把第二张证书当成第一张（Node 不会）；CRLF 换行、首尾空白两种运行时都容忍；私钥带 BOM 时 Bun 读不出来 | 自定义证书入库前统一去掉 BOM、换行规整为 LF、去首尾空白，落盘与服务都用规整后的文本 |
| 下文的证书配置在 curl、Bun、Java 17（默认 `HttpsURLConnection` + `keytool` 导入信任库）下，按 IP 与按域名访问均返回 200；Java 不导入证书时报 `SunCertPathBuilderException: unable to find valid certification path` | 采用该配置 |
| `selfsigned@5.5.0` 在 Node 18.20.8 上实测能生成证书，但它底层的 `@peculiar/x509@1.14.3` 声明 Node ≥20 | 属于「事实上能用、声明上不支持」：已确认把项目下限提到 ≥20，静态引入 |

## 方案取舍

六项均已于 2026-12-24 与需求方逐项确认（后两项来自设计稿评审）。

| 取舍点 | 方案 | 结论 |
|---|---|---|
| 覆盖范围 | A（选定）HTTP 接口与 WebService 都支持 / B 只做 HTTP 接口 | 两者在引擎里是同一个分支，多出的代码很少；内网 SOAP 服务很多走 HTTPS。B 留下的缺口以后要再补一轮 |
| 入口形式 | A（选定）类型下面的「启用 HTTPS」开关，端口数据多一个 `tls` 字段 / B 新增「HTTPS 接口」「WebService (HTTPS)」两种类型 | A：类型仍是 6 种，两类端口共用一套逻辑，做法与 SFTP 端口出现账号密码输入一致。B 的类型数变 8 种，所有按类型分派的地方都要把新类型当成原类型看待，漏一处就是缺陷，SOAP 加密版的类型名也不好起 |
| 证书来源 | A（选定）自动生成 + 可替换 / B 只自动生成 | A：设置面板多一块证书管理，能模拟过期证书、上级给的测试证书、带指定域名的证书 |
| 生成实现 | A（选定）引入 `selfsigned` / B 手写 X.509 组装 | A 已在三种运行方式下实测；B 零依赖但没有实测，且要自己长期维护 |
| Node 下限 | A（选定）提到 ≥20，静态引入 / B 保持 ≥18，静态引入 / C 保持 ≥18，按需动态加载 | A：与依赖声明一致，代码最简单。B 实测可用但属于「事实上能用、声明上不支持」，旧 Node 上安装有警告，依赖升级后可能启动即失败。C 能保住旧 Node 上的明文端口，代价是多一层动态加载 |
| 证书随存储目录迁移 | A（选定）随迁 / B 不迁，面板提示 | A：已替换的自定义证书不会因为换目录而消失。B 会让调用方静默连不上，正撞反目标 |

## 行为定义

### 端口

- `ports[].tls`：可选布尔，只在 `type` 为 `http` 或 `ws` 时允许；缺省即关闭。只有启用时实体才带这个字段，所以老数据与既有断言的形状不变，不改 schema 版本。
- 新建时可选布尔；编辑端口（`PUT`）同样可选布尔：请求体不含 `tls` 时保持原值；非布尔 → `400 INVALID_VALUE`；当前 `type` 不是 `http` / `ws` → `400 INVALID_VALUE`；为 `true` 时实体写入 `tls: true`，为 `false` 时删除该键（保持只有启用时实体才带该字段的形状）。
- 默认名不变（仍是 `API-N` / `WS-N`）。
- 启用后引擎在该端口建 `https` 监听；接口路由、请求日志、停止与回收路径全部复用现有逻辑。
- WebService 端口启用后，`?wsdl`（含骨架生成场景）回写的 `soap:address location` 为 `https://<访问时的 Host>/<服务路径>`。
- 界面上 WebService 的「复制地址」「复制 WSDL 地址」对启用 HTTPS 的端口输出 `https://`；明文端口不变。

### 证书

全局一张，所有 HTTPS 端口共用，存放在 `<storage>/tls/`，不进 `data.json`。

| 文件 | 用途 |
|---|---|
| `auto-cert.pem`、`auto-key.pem` | 自动生成的一对；首次需要时生成，长期保留 |
| `custom-cert.pem`、`custom-key.pem` | 替换后的一对；存在即优先生效；「恢复自动生成」即删除这对文件 |

- 生效规则：`custom-*` 存在则用它，否则用 `auto-*`，`auto-*` 不存在则生成。
- 自动证书的配置（实测兼容面最广，见上表）：
  - 密钥 RSA 2048，签名 SHA-256，有效期 10 年（生效起点比生成时刻早 1 天，容忍局域网设备的时钟偏慢），主体 `CN=mock-tools, O=mock-tools`。
  - `basicConstraints CA:TRUE`（critical）。
  - `keyUsage = digitalSignature, keyEncipherment, keyCertSign, cRLSign`（critical）。
  - `extendedKeyUsage = serverAuth`。
  - `subjectAltName = DNS:localhost`、`IP:127.0.0.1`、`IP:::1`、本机全部非回环 IPv4（`src/network.js:4` 的 `listLocalIPv4s()`）。
- 写盘：目录 `0700`、私钥 `0600`；先写临时文件再重命名，与 `data.json` 的写法一致。
- 加载失败（文件被手工改坏、权限、磁盘错误）：
  - 自动证书无效 → 记 warn 日志并重新生成覆盖（与 SFTP 主机密钥「无效则重建」同一做法）。
  - 自定义证书无效 → 不静默回退。引擎运行时本次所有 HTTPS 端口启动失败，原因码 `INVALID_CERT`，并记 warn 日志；其他端口不受影响。恢复手段是设置面板的「恢复自动生成」。
  - 正常操作下不会出现：替换接口在落盘前就做同一套校验。
- 随存储目录迁移：在设置里更换存储目录时，`tls/` 整个目录跟着搬到新目录，规则见「数据与接口」。

### 设置面板的四个动作

| 动作 | 行为 |
|---|---|
| 下载证书 | 把当前生效的证书（含链）存成 PEM 文件，供导入客户端信任库 |
| 替换证书 | 提交证书与私钥 → 校验 → 落盘为 `custom-*` → 生效 |
| 恢复自动生成 | 删除 `custom-*` → 回到原有的 `auto-*`（之前导入过自动证书的客户端不用重导）；无自定义证书时不显示 |
| 重新生成 | 重新签发 `auto-*` → 生效；自定义证书生效时不显示（自动证书没在用，重新生成没有意义） |

- **生效方式**：引擎运行中则立即重绑全部 mock 端口；引擎未运行则下次启动时生效。重绑沿用 `syncMockEngine`，与改任何配置的行为相同——已有的 SFTP 会话、TCP 抓包连接会断开重连。实测两种运行时都没有原地换证书的接口，重建监听是唯一途径。
- **替换的校验**（任一不通过即 `400`，不落盘，原有证书不受影响）：
  - 证书：必须是 PEM 文本，至少含一张可解析的证书；可以是多张拼接（叶子在前，后面跟中间证书、根证书）。
  - 私钥：必须是 PEM 明文私钥（PKCS#8 / PKCS#1 / SEC1）；带口令的私钥不支持。
  - 证书与私钥必须配对（以第一张证书为准）。
  - 过期的证书**允许**替换——模拟过期证书是替换的用途之一；信息里标记「已过期」。

### 调用方看到的结果

| 调用方做法 | 结果 |
|---|---|
| 跳过证书校验（`curl -k`、信任所有的 Java 客户端、`verify=False`） | 直接可用 |
| 只关掉 CA 校验、仍校验域名（Java `HttpsURLConnection`、Apache HttpClient 的默认行为） | 按 `localhost`、`127.0.0.1`、`::1`、生成证书时的局域网 IP 访问可通过；其他地址需要替换成带该域名的证书 |
| 导入证书后开着校验（`curl --cacert`、`keytool -importcert`） | 可通过，域名校验同上一行 |
| 明文 HTTP 打到 HTTPS 端口、客户端拒绝证书 | 连接失败；开发模式（Node）下日志区有一条 warn 可查，编译产物（Bun）下没有 |

### 日志

- HTTPS 请求的日志条目与 HTTP 请求同形态，不新增协议过滤项。
- TLS 握手失败（仅 Node 会触发）：记一条 warn，与既有「port N bind failed」条目同一形态。端口号必须写进正文——系统日志行的端口列固定显示「—」（`public/app.js:1081`），只带 `port` 字段在界面上看不到；不记录请求内容。

## 界面

### 新建端口弹窗

类型为「HTTP 接口」或「WebService (SOAP)」时，在类型下方出现开关（与 SFTP 字段同样按类型显隐）：

```text
新建端口
├ 端口号           8080                      ← 勾选 HTTPS 后变为 8443 起的第一个空闲端口
├ 类型             [HTTP 接口 ▾]
│   创建后类型不可更改。…
├ (○) 启用 HTTPS（TLS）                               ← 新增
│   加密传输，接口配置与 HTTP 完全一致。证书默认自动生成，调用方需跳过证书校验；
│   可在「设置 → HTTPS 证书」查看或替换。创建后可在「编辑端口」里开启或关闭。
├ 名称             （可选）
└ …
```

- 切换类型时开关复位为未勾选。
- 勾选开关时：若用户没有手改过端口号，预填改为 8443 起的第一个空闲端口；取消勾选则恢复 8080 起的预填。手改过的不动（沿用 `userEdited` 语义）。

### 编辑端口弹窗

通过端口卡片 ✎ 打开。类型为「HTTP 接口」或「WebService (SOAP)」时显示「启用 HTTPS（TLS）」开关（打开时按端口当前 `tls` 回填），其他类型隐藏该字段。保存时对 http / ws 端口始终附带布尔 `tls`（开启与关闭都发）；其他类型不带 `tls` 键。保存后立即生效；引擎运行中时会重新监听端口。

### 卡片与详情页页头

HTTP 接口端口启用 HTTPS 后只显示一个绿色 `HTTPS` 徽标（与 `HTTP` 徽标互斥，不再同时显示 `HTTP`）；明文 HTTP 端口显示 `HTTP` 徽标。WebService 端口保留 `WS` 徽标，并在旁显示 `HTTPS` 小徽标。详情页页头不变（端口名后的 `HTTPS` 徽标）：

```text
┌──────────────────────────────┐        ← 返回端口列表   :8443  上游接口  [HTTPS]  (●) 启用   ●
│ HTTPS              :8443  ●  │
│ 上游接口                     │
│ 12 个接口        刚刚         │
└──────────────────────────────┘
```

### 设置面板

在「MCP Server」之后追加一块。这块的动作即时生效，不走面板底部的「保存」：

```text
设置
├ …（现有项不变）
└ HTTPS 证书                                              ← 新增
    来源：自动生成        有效期至：2036-12-22
    覆盖地址：DNS:localhost, IP Address:127.0.0.1, IP Address:10.100.2.31
    指纹：4B:F5:F1:2C: …
    [下载证书]  [替换证书…]  [重新生成]
```

- 自定义证书生效时：「来源：自定义」，动作变为 `[下载证书] [替换证书…] [恢复自动生成]`。
- 证书已过期：有效期一栏标「已过期」。
- 加载失败（自定义证书文件损坏）：显示错误原因，只保留 `[恢复自动生成]`。

### 替换证书对话框

点「替换证书…」弹出独立小对话框（复用 `.modal-panel`）：

```text
替换 HTTPS 证书
├ 证书（PEM，可含证书链）   [选择文件]      [清空]
│   ┌──────────────────────────────┐
│   │ -----BEGIN CERTIFICATE-----  │
│   └──────────────────────────────┘
├ 私钥（PEM 明文，不支持带口令）   [选择文件]   [清空]
│   ┌──────────────────────────────┐
│   │ -----BEGIN PRIVATE KEY-----  │
│   └──────────────────────────────┘
├ 两项都必填；私钥只保存在本机数据目录，不会出现在日志里。
└                         [取消]  [替换]
```

- 「选择文件」把文件内容读进文本域；也可以直接粘贴。
- 校验失败的错误显示在对话框内（证书无法解析 / 私钥无法读取 / 证书与私钥不匹配）。
- 「恢复自动生成」「重新生成」会丢弃当前证书，操作前用现有的确认对话框二次确认。

### 端口启动失败对话框

- 新增原因文案：`INVALID_CERT` → 「HTTPS 证书无效」。
- 提示改为：`EACCES` 才显示「特权端口…」；`INVALID_CERT` 显示「请到『设置 → HTTPS 证书』重新生成或恢复自动生成」；其他原因不显示提示。
  顺带修正：现状对 `EACCES` 以外的原因（如 SFTP 配置无效的 `INVALID_CONFIG`）也显示「特权端口…」。

## 数据与接口

### `/api/ports`

- `POST /api/ports`：新增可选 `tls`（布尔）。
  - 非布尔 → `400 INVALID_VALUE`。
  - `type` 不是 `http` / `ws` → `400 INVALID_VALUE`（`tls is only allowed for http and ws ports`）。
  - 为 `true` 时实体写入 `tls: true`；为 `false` 或缺省时不写该字段。
- `PUT /api/ports/:port`：新增可选 `tls`（布尔）。缺省保持原值；非布尔 → `400 INVALID_VALUE`；当前 `type` 不是 `http` / `ws` → `400 INVALID_VALUE`（`tls is only allowed for http and ws ports`）；为 `true` 时实体写入 `tls: true`，为 `false` 时删除该键。`type` 仍不可改。
- `GET /api/ports`、`GET /api/config` 原样带出。

### `/api/tls`（新模块 `src/api-tls.js`）

四个接口返回同一种信息对象；私钥永不出现在响应里。

```text
{ source: 'auto' | 'custom',        // 当前生效的是哪一对
  subject, issuer,                  // 取自第一张证书
  validFrom, validTo, expired,
  san,                              // X509Certificate.subjectAltName 的原文；没有扩展时为 null
  fingerprint256,                   // SHA-256 指纹
  cert }                            // 当前生效证书的 PEM 全文（含链）
```

| 接口 | 行为 |
|---|---|
| `GET /api/tls` | 返回当前信息。自动证书还不存在时顺带生成（幂等；打开设置面板即触发） |
| `PUT /api/tls/cert` | 请求体 `{ cert, key }`。校验通过后写 `custom-*` 并生效。失败码：`INVALID_CERT` / `INVALID_KEY` / `KEY_CERT_MISMATCH` |
| `DELETE /api/tls/cert` | 删除 `custom-*` 并生效；没有自定义证书时按幂等处理，直接返回当前信息 |
| `POST /api/tls/regenerate` | 重新签发 `auto-*` 并生效；自定义证书生效时返回 `400 TLS_CUSTOM_ACTIVE` |

- 「生效」= `await syncMockEngine(...)` 后 `notifyConfigChange()`，再返回信息。
- 加载失败时四个接口都返回 `500` 并带上述失败码之一。

### `PATCH /api/config`（存储目录迁移）

在现有迁移流程里，`data.json` 拷贝到新目录之后增加一步：把 `<旧目录>/tls/` 整个拷到 `<新目录>/tls/`。

- 旧目录没有 `tls/` → 跳过。
- 新目录的 `tls/` 里已有同名文件 → `409 DATA_EXISTS`，与 `data.json` 同一处理，不静默覆盖。
- 拷贝失败 → 删除本次已写入新目录的证书文件，迁移中止；旧证书与 `storagePath` 都不变。
- 成功后删除旧目录的 `tls/`，时机与删除旧 `data.json` 相同。
- SFTP 的文件与主机密钥维持现状，不随迁。

### MCP

- `create_port` 的入参增加 `tls`（布尔，可选），透传给 `POST /api/ports`；描述注明仅 `http` / `ws` 可用。
- `update_port` 的入参增加 `tls`（布尔，可选），透传给 `PUT /api/ports/:port`，可开启或关闭 HTTPS；描述注明仅 `http` / `ws` 可用。工具数量不变，仍是 21 个。

## 改动面

| 文件 | 改动 |
|---|---|
| `package.json` | 新增依赖 `selfsigned`；`engines.node` 由 `>=18` 改为 `>=20` |
| `.nvmrc` | `18` → `20` |
| `bun.lock`、`pnpm-lock.yaml` | 两个锁文件都已入库，CI 以 `--frozen-lockfile` 安装；新增依赖后都要更新 |
| `src/tls-cert.js`（新） | 自动证书的生成；自定义证书的校验；证书信息描述；加载（含自动证书无效重建）、落盘、恢复、重新生成 |
| `src/mock-engine.js` | http/ws 分支按 `tls` 选 `https` server；`createWsHandler` 增加协议参数决定回写地址；握手失败 warn；证书不可用时 HTTPS 端口失败原因 `INVALID_CERT` |
| `src/api-ports.js` | `POST` 校验 `tls`；`PUT` 支持可选 `tls` 开启 / 关闭 |
| `src/api-tls.js`（新） | `/api/tls` 四个接口 |
| `src/api.js` | 挂载 `registerTlsRoutes`（与 `:364` 一带的写法一致）；存储目录迁移时随迁 `tls/` |
| `src/mcp-tools.js` | `create_port` / `update_port` 增加 `tls` |
| `public/index.html` | 新建弹窗与编辑弹窗的开关；页头徽标；设置面板「HTTPS 证书」区块；「替换证书」对话框；局域网说明补一句「启用 HTTPS 的端口用 `https://`」 |
| `public/views/ws-services.js` | `serviceAddress` 按端口实体的 `tls` 输出 `https://`（`public/views/ws-detail.js` 经引用自动生效） |
| `server.js` | 启动提示里局域网地址一行补充「启用 HTTPS 的端口用 `https://`」 |
| `public/views/port-cards.js` | 新建弹窗：开关按类型显隐与复位、8443 预填、提交带 `tls`；编辑弹窗：开关按类型显隐、按当前 `tls` 回填、提交带 `tls`；卡片徽标 |
| `public/app.js` | `createPort` 透传 `tls`；页头徽标；打开设置时加载证书信息；四个动作；`els` 引用（含编辑弹窗的 `tls` 开关） |
| `public/views/port-start-fail.js` | 新增证书类失败文案；提示按原因区分 |
| `public/styles.css` | `HTTPS` 徽标样式（与现有类型徽标同一体系） |
| `CLAUDE.md`、`README.md` | 模块表、关键不变量、MCP 入参、HTTPS 用法小节（含 `.pfx` / `.jks` 转 PEM 的命令、证书文件位置、三类客户端的连接方式）；Node 下限口径（`CLAUDE.md` 技术栈一行） |
| `embed-assets/public/` | 入库文件，由 `build.mjs` 开头整树同步生成；前端改完后跑一次 `bun build.mjs`，把嵌入副本与 `public/` 一起提交 |
| `docs/superpowers/specs/2026-06-08-mock-server-webui-design.md` | 不动：历史文档，非目标以当时为准 |

## 验证

- 单元测试 `test/unit/tls-cert.test.js`（新）：自动证书的内容断言（签名算法、有效期、`CA`、`keyUsage` 含 `keyCertSign`、`subjectAltName` 含回环与局域网地址；IPv6 回环地址在扩展原文里写作 `IP Address:0:0:0:0:0:0:0:1`）；自定义证书校验矩阵（可解析 / 不可解析 / 带口令私钥 / 不配对 / 证书链）；自动证书文件损坏后重建；自定义证书文件损坏时报错且不回退。
- 单元测试 `test/unit/mock-engine.test.js`（或新建 `mock-engine-tls.test.js`）：
  - HTTPS 端口真实握手：带信任库按 IP、按域名请求返回 200，明文请求被拒。
  - WebService 端口启用后 `?wsdl` 回写地址为 `https://`。
  - 证书不可用时：HTTPS 端口 `failed` 且原因 `INVALID_CERT`，同轮的明文端口正常。
  - 明文请求打到 HTTPS 端口后日志里有一条 warn（Node 下）。
  - 替换证书后重绑，新连接拿到的是新证书。
- 集成测试 `test/integration/api-ports.test.js`：`tls` 的合法组合与两类 `400`；`PUT` 可开启 / 关闭 `tls`、缺省不变、非布尔与非 http / ws 类型被拒；未启用时实体不带 `tls` 字段。
- 集成测试 `test/integration/api-tls.test.js`（新）：四个接口的正常路径与失败码；替换后引擎重绑；私钥不出现在任何响应与日志里。
- `test/unit/mcp-tools.test.js`：`create_port` / `update_port` 透传 `tls`。
- 单元测试（参照 `test/unit/theme.test.js` 直接引用 `public/` 模块的做法）：`serviceAddress` 对启用 HTTPS 的端口输出 `https://`，明文端口不变。
- 集成测试 `test/integration/api-config.test.js`：更换存储目录时 `tls/` 随迁；旧目录没有 `tls/` 时跳过；新目录已有同名文件时被拒。
- 全量 `pnpm test`（端口实体形状相关断言需全量确认无连锁失败）。
- 真实浏览器验收（ego-browser）：新建弹窗（开关显隐与复位、8443 预填、手改端口后不被覆写、创建结果）、编辑端口弹窗的 HTTPS 开关（显隐、回填、开启与关闭、徽标随动）、卡片与页头徽标、设置区块的两种来源状态、替换证书对话框的成功与失败路径、下载、恢复与重新生成的确认、启动失败对话框文案、WebService 端口启用 HTTPS 后「复制地址」「复制 WSDL 地址」得到 `https://` 开头的地址；浏览器控制台与网络请求无报错；亮暗两套主题；1920 与 1440 两档宽度。由独立审查者再复查一遍。
- 端到端：`curl -k`、`curl --cacert`、Java 默认客户端导入信任库三类调用方访问 HTTPS 端口；SOAP 端口 `?wsdl` 的地址。
- 编译产物：`bun build.mjs` 后用产物启动，建 HTTPS 端口并用 `curl -k` 验证（本设计阶段已单独验证 `selfsigned` 在编译单文件内可用，仍需在真实产物上复验）。

## 我的取舍（可改）

1. **自动证书的配置**：CA 标记加 `keyCertSign`——依据是 Bun 客户端对不含 `keyCertSign` 的自签证书会拒绝。有效期取 10 年，避免 mock 用着用着证书过期。
2. **创建后不可改加密方式**：追加（2026-12-24）：按用户要求，编辑端口时也可开启 / 关闭 HTTPS，原「创建后不可改」的取舍作废。
3. **换证书后全部端口重绑**：沿用 `syncMockEngine`，不为「只重绑 HTTPS 端口」单写一套引擎逻辑——换证书是低频操作，行为与改任何配置相同。
4. **不随局域网 IP 变化自动重新签发**：自动重签会悄悄换掉用户可能已经导入信任库的证书，反而让原本能通的调用方全部失败。改由面板上的「重新生成」手动处理，覆盖地址一栏能直接看出证书里有哪些地址。
5. **HTTPS 请求日志不与 HTTP 区分**，不新增协议过滤项。
6. **握手失败日志**：Node 下有、Bun 下没有，属于运行时差异，文档如实标注，不为 Bun 另写探测逻辑。
7. **勾选 HTTPS 时预填 8443**：沿用「按类型预填端口」的现有做法。
8. **自定义证书损坏时不回退到自动证书**：宁可端口启动失败并给出原因，也不静默换证书。
9. **`GET /api/tls` 顺带生成自动证书**：面板永远有内容可显示，不需要「尚未生成」这个状态。
10. **`san` 直接返回扩展原文**：本机只有 Node 26 可测，旧版 Node 对相邻 IP 条目的文本格式可能不同，不做解析最稳。
11. **替换证书用独立对话框**，支持选文件与粘贴两种方式；不把两个大文本域塞进设置面板。
12. **「恢复自动生成」「重新生成」前二次确认**。
13. **WebService 的「复制地址」「复制 WSDL 地址」跟随端口的加密方式**：设计稿评审时发现的遗漏，不改的话从界面复制出来的地址是错的。
14. **证书随存储目录迁移**；SFTP 的文件与主机密钥维持现状，不在本次范围。
15. **启动提示与设置面板的局域网说明各补一句**「启用 HTTPS 的端口用 `https://`」。

## 留给实现者

- `src/tls-cert.js` 的函数切分与命名；引擎里加载证书的时机（在停止旧监听之前还是并行，二选一，保证证书失败不影响其他端口即可）。
- 新增元素的 id、CSS 类名与视觉细节（对齐现有徽标、开关、对话框的样式）。
- `createWsHandler` 的参数形式。
- 错误文案与界面提示的措辞（保持与现有设置项说明同一语气）。
- 各测试文件的归属：放进现有文件还是新建，以现有布局为准。
