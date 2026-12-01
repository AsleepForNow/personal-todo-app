# 安装 Gmail 同步脚本

需要可供 Google Apps Script 访问的正式 HTTPS 入口，以及将待办集中到的 Gmail 账号。脚本以触发器创建者的账号运行。

1. 使用收件账号登录 [Google Apps Script](https://script.google.com/)，创建独立项目。将 Code.gs 复制进去。
2. 在“项目设置”打开在编辑器中显示 appsscript.json 的选项，用交付的清单替换该文件。清单已启用 Gmail API 高级服务。如果项目链接到你自己创建的 Google Cloud 项目，还要在对应项目启用 Gmail API。
3. 在“项目设置 → 脚本属性”添加 INBOX_ORIGIN 和 INBOX_GAS_SECRET。前者填正式 HTTPS 地址，无结尾斜杠。独立站点例如 https://inbox.example.org，InstaBox 部署填实例的实际 HTTPS 地址。后者与后端同名配置一致。可选的 INITIAL_LOOKBACK_DAYS 默认为 30。脚本保持私有。
4. 选择 checkConnection，点击“运行”。按提示阅读并授予权限。执行记录显示 signed HTTPS request accepted，表示 Google 已向正式服务器完成带签名的 HTTPS 请求。这一步不读取 Gmail 邮件。
5. 运行 installTrigger。在“触发器”页面核对 scheduledSync 为时间驱动、每 5 分钟。重复安装会保留一个该处理函数的触发器。
6. 给同一个 Gmail 账号发送一封合成测试邮件，用“【待办事项】连接测试”开头。运行 syncNow 或等待触发器，在网页核对标题、来源、时间和同步状态。用同一封邮件再运行两次，仍应只有一条。带小附件时再检查登录下载。

## 权限与日常操作

- Gmail 权限是 gmail.readonly。Google 的授权页可能将只读权限描述为可以查看邮箱。脚本逐封核对标题，仅推送标题中包含「待办事项」的邮件及其附件。不会发送、标记或删除 Gmail 邮件。其余权限分别用于 HTTPS 请求与安装定时触发器。
- 首次核对配置天数内的邮件标题，然后用 Gmail 历史 ID 增量同步。游标过期时，从最后覆盖时间向前两天重新搜索并恢复。失败的页会重试，已保存的邮件会被服务器跳过。手工扩大回补窗口时可修改 INITIAL_LOOKBACK_DAYS 后运行 recoverHistory。
- 网页的“请求同步”由下次 GAS 触发处理。要马上尝试，在编辑器运行 syncNow。时间触发器由 Google 调度，实际执行时间会受配额和调度影响。
- Apps Script “执行记录”显示成功、处理中、错误代码及条数。网页在失联一段时间后显示同步停滞。服务器自动将属主已登录的用户排队请求保留至成功。签名失败时核对正式地址、两端密钥和服务器时间。需要停止自动同步时运行 removeTrigger。
- 在同一份脚本和数据库保存各自的同步状态。若将数据库恢复至更早的快照，确认 INITIAL_LOOKBACK_DAYS 涵盖缺失范围，再运行 recoverHistory 补回邮件。原 Gmail 已永久删除的邮件无法从 Gmail 重传。

Google 官方文档 [高级 Gmail 服务](https://developers.google.com/apps-script/advanced/gmail)、[Gmail 增量同步](https://developers.google.com/workspace/gmail/api/guides/sync)、[时间触发器](https://developers.google.com/apps-script/reference/script/clock-trigger-builder)。
