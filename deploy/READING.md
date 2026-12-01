# ZIP 阅读与 ChatGPT 网关

收到邮件后先保存待办，再为 ZIP 提交附件清单。新脚本按约 1.5 MiB 的原始字节分块签名发送，可从 SQLite 记录过的块继续。每个 ZIP 上限 25 MiB，每封邮件的 ZIP 合计上限 48 MiB。旧待办缺少附件时，脚本在下一次同步自动尝试回补。已有待办的手动改动和原始附件下载仍可通过原页面访问。

页面在详情中显示「解包阅读」。支持 HTML、Markdown、纯文本、CSV、JSON 和 PNG、JPEG、GIF、WebP。HTML 的同包配图按原来的相对引用加载。文档和图片读取需要个人登录。其它条目可通过原始 ZIP 下载。解包按条目、文件大小和总展开量限制执行，并校验数据大小和 CRC。

ChatGPT 通过 DevKit 的本地 SDK 和官方 Responses API工作。模型按邮件正文和提取的文本片段选择原文或阅读版，可以组织资料组、选择先读文档、写阅读说明，以及给通用题补标题。图像由应用在阅读页展示。遇到授权或额度问题，解包阅读继续可用。Web 接口不返回账号令牌。

## 部署顺序

1. 在有权操作的 InstaBox 实例上，使用已构建的阅读版运行包和 deploy/upgrade-instabox-reader.py 更新现有的 /data/ai-inbox/restored 部署。脚本先做 SQLite 在线备份，健康检查失败则回滚前端和服务配置。源代码、数据库和账号文件各自独立。
2. 仅在后端已经支持附件分块后，把 gas/Code.gs 更新到原 Google Apps Script 项目，保留原有五分钟触发器、HTTPS 接收地址和签名密钥。可执行 syncNow 处理旧附件回补。
3. 通过 DevKit 在本人浏览器完成授权。将保护过的会话经已核对主机指纹的 SSH 迁入本人独占的 VM。VM 使用自己的主机 ID 和系统凭据服务加密授权文件，并在之后负责刷新。部署包不包含实际账户或 Gmail 凭据。[OpenAI 自托管授权文档](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)
4. 检查两个 ZIP 的附件清单、文档和配图，再核对有真实套餐权限时的阅读版输出。

## 本地测试

使用 Node 24 和 pnpm 锁文件安装依赖。pnpm test 包含双 ZIP、约 20 MB 大附件的断点续传、HTML 及配图净化、请求鉴权和模拟模型的阅读版。pnpm build 编译 React 前端。DevKit 固定使用 vendor/siwc 记载的上游提交。

