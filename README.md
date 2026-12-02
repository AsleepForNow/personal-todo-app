# AI Inbox

个人 AI 待办收件箱。符合标题规则的 Gmail 邮件由 Google Apps Script 推送到 Node.js API，网页用 React、Tailwind CSS 和 shadcn/ui 组件展示，SQLite 保存待办、附件和同步状态。支持手机阅读及在线主屏幕安装。

## 本地运行

需要 Node.js 24（24.15 或更新的 24.x）与 pnpm 11.25.0。解压后，在项目目录打开 PowerShell。以下命令创建一份本地配置，在提示时输入至少 14 个字符的密码。首次运行时创建 .env。已有 .env 时保留其内容。

~~~powershell
pnpm install --frozen-lockfile
if (-not (Test-Path -LiteralPath '.env')) {
  $inboxPassword = Read-Host '输入 AI Inbox 本地访问密码' -MaskInput
  $inboxHash = $inboxPassword | node server/password.mjs
  Remove-Variable inboxPassword
  if ($LASTEXITCODE -ne 0) { throw '访问密码无法使用' }
  $inboxSecret = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
  @(
    'INBOX_ORIGIN=http://127.0.0.1:4173'
    "INBOX_PASSWORD_HASH='$inboxHash'"
    "INBOX_GAS_SECRET='$inboxSecret'"
  ) | Set-Content -Encoding utf8 -LiteralPath '.env'
  Remove-Variable inboxHash,inboxSecret
}
pnpm test
pnpm build
pnpm start
~~~

在浏览器打开 [本地 AI Inbox](http://127.0.0.1:4173)。使用上述密码登录并新建一条待办。SQLite 默认存放于 data/inbox.sqlite。访问密码的散列和 GAS 签名密钥保存在本机 .env，使用独立的生产配置。开发热更新时，在后端 .env 把 INBOX_ORIGIN 改成 http://127.0.0.1:5173，再在两个窗口分别运行 pnpm start 与 pnpm dev，浏览器访问 5173。

## 邮件与同步

- [邮件协议](MAIL-PROTOCOL.md)包含可直接给 AI 的邮件示例。
- [Google Apps Script 安装](gas/README.md)包含只读授权、连接测试、5 分钟触发器、回补与排查。
- [部署说明](deploy/README.md)包含当前 InstaBox 子目录配置、Docker Compose 和备用部署步骤。
- [测试说明](TESTING.md)包含本地自动化、浏览器测试及上线验收。

网页“请求同步”会排队，由下一次 Google 定时触发器处理。Apps Script 编辑器的 syncNow 可立即执行。首次默认回补 30 天，其后从已保存的 Gmail 历史游标追赶。登录后可以查看同步成功时间、失败的类别和等待状态。

## 继续讨论调查结果

从待办的「调查结果」复制调查 ID。在普通 ChatGPT 对话中选用私有插件「AI Inbox 调查助手」，或将 ID 交给有部署访问权限的 Codex。读取范围包括接续时间线、可读取的附件、模型报告和已同步的讨论。讨论结论和下一步可以写回报告，打开的详情页会自动更新。重新分析沿用同一个 ID，讨论历史继续可查。

私有 ChatGPT 插件通过服务专用的 Bearer 凭据访问调查接口。部署时将该凭据的 SHA-256 十六进制散列存为 SQLite 同目录的 `chat-investigations.sha256`，将凭据本身保存在插件的服务端秘密变量中。接口仅支持按调查 ID 读取和追加讨论。

部署维护者可以在应用主机上，使用有权访问 SQLite 的服务账号运行 `node server/index.mjs investigation read INV-…`。打包部署时将入口替换为 `index.cjs`，并设置 `INBOX_DB_PATH` 指向该实例的数据库。读命令以 JSON 返回 `context`、`report`、`discussion` 和 `version`。用 `investigation sync INV-…` 从标准输入提交 JSON，字段为 `baseVersion`（读取时的 `version`）、`summary`、`conclusion`、`nextSteps`（字符串数组）。遇到 `investigation_changed` 时重新读取合并，再同步。调查 ID 需要配合既有服务器权限使用。

## 数据处理

- Gmail 邮件 ID 在 SQLite 中唯一。重复投递不会覆盖已完成、已归档或已编辑的待办。网页删除待办时保留 ID 用于去重，正文、标题、来源和附件从在线记录移除。
- 附件使用登录保护，按下载方式提供。HTML 正文只允许基本排版和安全链接，移除脚本、嵌入对象、样式、图片和跟踪像素。Markdown 支持代码块、表格、清单。页面及附件接口禁止浏览器缓存私人数据。
- 使用访问密码登录。独立站点使用受保护的会话 Cookie。共享公网 IP 的路径部署使用仅保留在当前标签页内存中的登录令牌，刷新或重新打开页面需再次登录。“退出登录”撤销当前会话。
- iPhone Safari 可在网页分享菜单选择“添加到主屏幕”。Android 与桌面浏览器的安装菜单视浏览器而定。网页需要连网访问，邮件与附件不做离线缓存。
- 生产数据、备份、GAS 脚本属性和云端部署目录应限制为管理员及其服务可读。应用日志和 GAS 执行日志只包含状态、错误类别和计数。

