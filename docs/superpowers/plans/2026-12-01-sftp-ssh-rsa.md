# SFTP ssh-rsa 兼容实施计划

> **执行要求：** 使用 superpowers:subagent-driven-development（推荐用于多任务）或 superpowers:executing-plans 按任务实施。步骤使用复选框跟踪。

**目标：** 让 mock-tools SFTP 使用 RSA 2048 主机密钥并自动迁移存量 ed25519 密钥，使只允许 `ssh-rsa` 的旧客户端无需桩服务即可完成本地联调。

**架构：** 保持 `createSftpServer`、端口启动流程和账号密码认证不变，只调整 `src/sftp.js` 的主机密钥生成与加载逻辑。继续共用 `<storage>/sftp/host_key`；RSA 密钥由 ssh2 同时映射到 `ssh-rsa`、`rsa-sha2-256`、`rsa-sha2-512`，不新增第二把密钥或配置项。

**技术栈：** Node.js 原生 ESM、ssh2 1.17.0、vitest。

**设计：** `docs/superpowers/specs/2026-12-01-sftp-ssh-rsa-design.md`

## 全局约束

- 仅接受 password 认证的现有行为不变；本需求不增加用户公钥认证。
- 不额外开放旧 KEX、加密或 MAC 算法。
- 不修改 REST/MCP API、WebUI、虚拟文件系统及端口配置结构。
- 主机密钥文件继续写入 `<storage>/sftp/host_key`，权限保持 `0600`。
- 已有非 RSA 有效密钥在创建 SFTP 服务时自动替换；已有 RSA 密钥必须复用，不能每次启动轮换。
- 未经用户另行明确要求，不执行 git commit 或 push；已有未跟踪目录 `.ua/` 不属于本次改动，不得触碰。

## 评审重点

- 客户端只接受 `ssh-rsa` 时，必须在密码认证之前完成主机密钥协商；由任务 1 步骤 1 的强制算法测试覆盖。
- 新客户端只接受 `rsa-sha2-256` 或 `rsa-sha2-512` 时仍应可连接；由同一组参数化测试覆盖，避免为兼容旧客户端而破坏新客户端。
- 存量 ed25519 密钥应只迁移一次，重启后 RSA 内容保持不变；由任务 1 步骤 1 的迁移与重启断言覆盖。
- 畸形的新生成密钥不能传给 `Server`，必须重试并在持续失败时明确抛错；由调整后的生成测试覆盖。
- 既有密码认证、会话和文件操作不得回归；由现有 `test/unit/sftp.test.js`、`test/unit/mock-engine-sftp.test.js` 与完整测试套件覆盖。

---

### Task 1: RSA 主机密钥、自动迁移与兼容性回归

**文件：**
- 修改：`src/sftp.js:43-74`
- 测试：`test/unit/sftp.test.js:37-45,57-70,151-168`
- 文档：`README.md:73-79`
- 文档：`CLAUDE.md` 的 `src/sftp.js` 模块职责行

**接口：**
- 使用：现有 `createSftpServer({ port, rootDir, auth, logBuffer, hostKeyPath, ... })`，签名与返回结构不变。
- 保持：`generateValidHostKey(generate = utils.generateKeyPairSync)` 仍返回私钥字符串，继续支持测试注入生成器。
- 新增内部行为：迁移成功时写入 `{ protocol: 'sftp', source: 'sftp', event: 'host_key_migrated', level: 'info', port, message }` 日志，不新增对外 API。

- [x] **步骤 1：先写会失败的兼容性测试**

在 `test/unit/sftp.test.js` 中：

1. 给现有 `connect(port, username, password)` 增加可选第四参 `extra = {}`，展开到 `Client.connect()` 配置末尾；原有三个调用方行为不变。
2. 增加参数化用例 `it.each(['ssh-rsa', 'rsa-sha2-256', 'rsa-sha2-512'])`：启动服务后通过 `connect(port, 'mock', 'mock', { algorithms: { serverHostKey: [algorithm] } })` 连接，断言连接成功、`auth` 日志为 `status: 'ok'`，并关闭连接。
3. 增加“已有 ed25519 host_key 自动迁移且重启复用”用例：先用 `utils.generateKeyPairSync('ed25519').private` 写入 `hostKeyPath`，启动服务后断言文件内容变化、解析后的密钥类型为 `ssh-rsa`、出现 `event: 'host_key_migrated'` 日志；关闭并重建服务后，断言 RSA 文件内容不再变化。
4. 将现有畸形生成密钥测试的业务意图改为 RSA：有效结果解析类型必须为 `ssh-rsa`；持续畸形时错误消息匹配 `/valid RSA/`。

解析测试密钥时兼容 ssh2 对现代 OpenSSH 私钥返回数组的情况：取数组首项再读 `type`。

- [x] **步骤 2：运行测试，确认新意图在旧实现上失败**

运行：

```bash
set -o pipefail; pnpm vitest run test/unit/sftp.test.js 2>&1 | tail -60
```

预期：强制 `ssh-rsa` 的握手用例因没有共同主机密钥算法而失败；迁移用例仍读到 ed25519 且没有迁移日志；RSA 生成断言失败。此步必须记录真实失败，不得先改实现再宣称测试曾经失败。

- [x] **步骤 3：实现 RSA 生成与存量密钥自动迁移**

在 `src/sftp.js` 中：

1. `generateValidHostKey()` 使用 `generate('rsa', { bits: 2048 })`，保留最多 8 次生成后 `utils.parseKey` 校验的结构；最终错误改为 `failed to generate a valid RSA host key`，并更新原先只针对 ed25519 的注释。
2. `loadOrCreateHostKeySync()` 读取并解析现有密钥：`ssh-rsa` 直接返回；其他有效类型标记为待迁移；不存在或损坏沿用现有生成、告警和权限处理。
3. RSA 文件成功写入并收紧权限后，如果本次是有效非 RSA 密钥迁移，补写 `host_key_migrated` 信息日志。不要在写入成功前提前记录“已迁移”。
4. `new Server({ hostKeys: [hostKey] })`、认证和文件操作代码保持不变。

- [x] **步骤 4：运行 SFTP 单元测试确认转绿**

运行：

```bash
set -o pipefail; pnpm vitest run test/unit/sftp.test.js 2>&1 | tail -40
```

预期：该文件全部用例通过；三种强制主机密钥算法均完成认证，迁移测试第二次启动没有再次改写密钥。

- [x] **步骤 5：同步项目事实文档**

- 在 `README.md` 的 SFTP 用法中补充：服务端使用 RSA 2048 主机密钥，支持 `ssh-rsa` / `rsa-sha2-256` / `rsa-sha2-512`；旧版本 ed25519 密钥会在启动 SFTP 端口时自动迁移，保存过旧指纹的客户端需要更新对应 `known_hosts` 记录。
- 将 `CLAUDE.md` 的 `src/sftp.js` 职责说明从单一 `host_key` 持久化描述更新为 RSA 2048、三类算法兼容与旧 ed25519 自动迁移；其他章节不改。
- 不改写历史 SFTP 设计/计划文档。

- [x] **步骤 6：执行定向回归与完整测试**

运行：

```bash
set -o pipefail; pnpm vitest run test/unit/mock-engine-sftp.test.js 2>&1 | tail -30
set -o pipefail; pnpm test 2>&1 | tail -50
```

预期：两条命令均以退出码 0 结束，汇总中无 failed；如出现 skipped，必须逐项报告并确认不是本次静默跳过。若有失败，必须报告真实输出并修复，不能用过滤后的文本代替退出状态判断。

- [x] **步骤 7：检查最终差异，不自动提交**

运行：

```bash
git diff --check
git status --short
git diff -- src/sftp.js test/unit/sftp.test.js README.md CLAUDE.md docs/superpowers/specs/2026-12-01-sftp-ssh-rsa-design.md docs/superpowers/plans/2026-12-01-sftp-ssh-rsa.md
```

预期：无空白错误；差异只包含本设计、计划、实现、测试和文档，`.ua/` 保持原状。向用户报告测试结果、指纹迁移注意事项以及“尚未提交”。
