# 单 Profile 客户端 Key（开发版）

基线 `dev@51fd56298fba2e4acf0a0bffd5a5560a09fd8953`，分支 `feat/access-keys`。只在隔离测试 profile 试用。不要安装仓库自带的旧 XPI，也不要运行自动安装脚本。

## 构建与设置

1. 在仓库运行 `node scripts/build-xpi.cjs`，生成 `dist/thunderbird-mcp.xpi`（会覆盖仓库内的上游构建产物，不要提交）。此分支移除了上游更新 URL，避免更新后丢失分权。不要在同一个 profile 混装上游版本。
2. 在独立测试环境的 Thunderbird 加载开发版并重启。测试实例要有独立的临时目录和连接文件，不能与运行中的生产实例共享。仅本机使用时关闭 **Listen on all interfaces**；局域网反代见下文。通过 **Account Access** 保存账号上限；通过 **Tool Access** 允许 `searchMessages` 和 `getMessage`。保存后重新打开设置页。
3. 在 **客户端密钥管理** 点击 **开启分权模式**。开启后旧共享 token 立即失效。关闭将**恢复共享 token 和全局工具权限**，不要用它来撤销密钥。
   分权开启时，仅有效的客户端密钥可认证。原有账号及工具上限继续生效，分权页不再显示第二套权限设置。若旧固定 Token 可能泄露，点 **关闭分权模式** 打开确认区，点 **清除旧固定 Token**，确认成功后点 **取消，保持分权**。清除会重启 MCP 监听，不撤销客户端密钥。
4. 点 **＋ 创建密钥**，输入唯一名称（英文字母、数字、点、下划线、短横线，最多 64 位），勾选一个或多个授权邮箱。默认读取所选邮箱全部邮件、永久有效。可选的 To 限制对所有勾选的邮箱生效。点 **创建并复制密钥**，确认复制成功，保存到客户端密钥库，再点 **已保存，关闭**。不要将明文写进仓库、日志、命令行或聊天。
5. 在已有密钥旁点 **编辑权限**，勾选邮箱和功能，再点 **保存权限**。原密钥不变。**搜索邮件** 只返回邮件头信息，不含正文；**读取正文** 需要邮件 ID 和文件夹。二者可独立选择，至少选一项。旧密钥默认保留两项功能。

旧版 `accountKey` 仍只授权原邮箱。搜索默认合并授权邮箱，统一排序分页；全局禁用某个邮箱不影响其他已授权邮箱。

### 示例模板（全部是假数据）

| 名称 | 界面选择的内部账号 | To |
|---|---|---|
| client-a | account1 | 留空 |
| client-b | account2 | 留空 |
| orders-client | account1、account2 | orders@example.test |

界面生成 32 字节随机 key；`extensions.thunderbird-mcp.accessKeys` 只存以下结构，**不是明文 key**。示例不可直接粘贴使用。撤销会删除对应记录；空数组不会关闭分权。全局禁用的账号或工具不能经 key 恢复。

```json
[{"id":"orders-client","accountKeys":["account1","account2"],"tools":["searchMessages","getMessage"],"tokenSha256":"<SHA-256 of the 64-character token>","toAllowlist":["orders@example.test"],"expiresAt":"2030-01-01T00:00:00.000Z"}]
```

## Pi 接入与轮换

1. 保留现有 MCP adapter 和 system prompt。每个客户端启动独立 stdio 进程：命令 `node`，唯一参数为本分支 `mcp-bridge.cjs` 的绝对路径。不要使用上游 npm 包。
2. 仅向该进程注入 `THUNDERBIRD_MCP_API_KEY`（密钥库提供的 64 位小写 hex）和 `THUNDERBIRD_MCP_CONNECTION_FILE`（本实例 `<TmpD>/thunderbird-mcp/connection.json` 绝对路径，当前用户所有、权限 0600）。本机连接不设置 `THUNDERBIRD_MCP_HOST`、`THUNDERBIRD_MCP_HTTPS` 或 `THUNDERBIRD_MCP_SAVE_ROOT`。不要把所有 key 放进共享的 Pi 环境。连接文件只用于定位端口，不替换客户端 key。
3. 重启对应 bridge，检查 `tools/list` 至多两项。用 `searchMessages({"query":"","offset":0})`，将返回的 `id` 和 `folderPath` 原样作为 `getMessage` 的 `messageId` 和 `folderPath`。若出现其他工具，停止使用并检查分权开关和 XPI。
4. 轮换：创建同范围新名称 → 更新一个客户端的密钥并重启 → 验证新 key → 对旧名称点 **撤销**。泄露时先撤销。旧 key 再发请求应失败；共享 token 仍应为 403。

## Nginx HTTPS 反代（0.20.1 起）

1. Nginx 与 Thunderbird 同机时，优先代理到 `127.0.0.1`，无需开启全接口监听。异机时可开启 **Listen on all interfaces** 并保存，再启用 **Enable key mode**。分权模式只允许本机回环和 `192.168.0.0/16` 的实际 TCP 对端，不信任转发头。此限制不适用于旧共享模式。
2. Nginx 在 `/` 转发 POST 和原始 Authorization 到 Thunderbird 当前 HTTP 端口，禁用缓存、敏感请求头日志。限制 Nginx 客户端来源；Thunderbird 只看到代理 IP。后端仍是明文 HTTP，请用防火墙仅放行 Nginx，端口变化后更新反代。
3. 远程 bridge 设置 `THUNDERBIRD_MCP_HOST` 为证书匹配的代理主机名（不含协议和端口），`THUNDERBIRD_MCP_HTTPS=1`，并注入客户端自己的 `THUNDERBIRD_MCP_API_KEY`。`THUNDERBIRD_MCP_CONNECTION_FILE` 指向客户端自己的 0600 文件，写入代理端口和无效占位 token，例如 `{"port":443,"token":"0000000000000000000000000000000000000000000000000000000000000000"}`。不要复制真实共享 token。直接 HTTP MCP 客户端可使用 `https://proxy.example.test/` 和自己的 Bearer key，无需 bridge。

## 边界与验证

- 仅搜索本地已同步的邮件头，空查询匹配全部；多词按 AND 搜索主题、发件人、To、Cc。只对授权结果排序分页（默认 25，最多 100），不同真实文件夹的副本分别返回。只读指定真实文件夹内唯一匹配的 ID，正文只返回文本。无全局正文搜索、计数、线程、批量、附件、原始 MIME 或写操作。扫描超时、同文件夹重复 ID、加密或无法核实消息边界时可能无法读取。
- To 用 Thunderbird 地址解析器；只忽略域名大小写，支持普通点分本地部分，不折叠 `+tag` 或点。仅 Cc、Bcc、投递头或正文出现不算。任一 To 命中即允许整封邮件，其他收件人也可见。**To 可伪造，不证明实际投递**；需要投递认证时请停用 C。
- 分权仅约束 MCP。能以同一系统用户执行 shell、读取 profile、环境或凭证的客户端需要独立 OS 权限或沙箱。不要把多个权限级别的 bridge 暴露给同一不可信 Agent。
- 自动测试：`TMPDIR=$(mktemp -d) npm test`，`npm run lint`。`test/access-keys.test.cjs` 通过生产 HTTP handler、合成账号、Thunderbird 地址解析器和实际 bridge 子进程验证；邮件存储和平台服务使用替身。
- 实机冒烟：macOS 15.6.1、Thunderbird 162.0，临时离线 profile、Local Folders 两封合成邮件。临时测试副本重定向连接文件到临时 profile，并注入测试邮件和设置页操作。已验证创建/撤销、旧 token 403、两工具列表、To 过滤、读取后未读。未验证真实 IMAP、生产邮箱、Pi 端到端、其他系统或版本。
