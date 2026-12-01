# InstaBox 部署

使用随发布包提供的 deploy/instabox-release.tgz。解压到服务器私有目录后，其中的 compose.yaml、nginx.conf 和 app/ 用于运行旧版紫色 AI Inbox。实例的 HTTPS 公网入口由 InstaBox 提供，Nginx 仅在 /ai-inbox/ 发布网页和 API。

将已有的 INBOX_ORIGIN、INBOX_PASSWORD_HASH 和 INBOX_GAS_SECRET 保存在部署目录的私有 .env 中。INBOX_ORIGIN 只填 HTTPS 域名，Gmail 的 INBOX_ORIGIN 脚本属性则填完整的 HTTPS 域名加 /ai-inbox。INBOX_DATA_DIR 指向服务 UID 62454 可写的 SQLite 数据目录。

默认只绑定回环地址的 13745 端口。先用 docker compose config --quiet 和 docker compose up -d 在私有端口验证。切换公开流量时，为所使用的 InstaBox HTTPS 映射设置 INBOX_EDGE_PORT，并按入口要求配置 INBOX_BIND。用 /ai-inbox/api/healthz 验证通路。已有站点回切后，在 Apps Script 执行 recoverHistory 回补近期邮件，再检查同步状态。

# 华为云部署

项目的 Compose 只在宿主机 127.0.0.1:13742 提供后端服务，由 Nginx 提供 HTTPS。以下步骤适用于独立域名。使用公网 IP 与已有站点共用 443 端口时，参见后面的 IP 路径部署。

## 上线前

1. 选定一个你有权配置的专用域名。将 A 记录指向华为云公网 IPv4，公开 80/443 仍由现有 Nginx 处理。只有服务器 IPv6 和安全组均已验证时才配置 AAAA。
2. 核对该域名未被其他 Nginx 配置使用，127.0.0.1:13742 空闲。上传此项目到新的私有目录。已存在的服务目录、站点和 SSH 配置继续保留。
3. 准备 Docker Engine 和 Compose v2。安装前核对该机防火墙和 Docker 网络配置。若服务器无法拉取 Docker Hub 基础镜像，可在另一台可信的 linux/amd64 Docker 构建机使用锁文件构建，使用 docker save、scp 和 docker load 私下传输 ai-inbox:local。
4. 生成生产专用的访问密码和签名密钥，可使用主 README 的本地生成方法。将生产 .env 保存在新部署目录，Linux 权限设为 600。INBOX_ORIGIN 填 https:// 加专用域名。INBOX_PASSWORD_HASH 和 INBOX_GAS_SECRET 的值使用单引号保存，特别是散列中的美元符号。

## 启动 Node 服务

在新部署目录依次运行：

~~~text
docker compose config --quiet
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:13742/api/healthz
~~~

使用已加载的离线镜像时，将第二条命令替换为 docker compose up -d --no-build --pull never。健康检查只返回服务状态。Docker 命名卷 ai-inbox_inbox-data 保存 SQLite 文件与附件。

## 接入 HTTPS

1. 将 nginx-http.conf.example 和 nginx-https.conf.example 中的 INBOX_HOSTNAME 替换为专用域名，分别保存为新的站点文件。首次只启用 HTTP 文件，先创建 /var/lib/ai-inbox/acme/.well-known/acme-challenge 用于 ACME webroot。
2. 用 nginx -t 验证整个配置通过后 reload Nginx。用 Certbot 为专用域名签发证书，例如 certbot certonly --webroot --webroot-path /var/lib/ai-inbox/acme -d YOUR_HOSTNAME。若证书路径与示例不同，更新新站点里的证书路径。
3. 证书签发成功后启用 HTTPS 文件，再做 nginx -t 和 reload。用 curl 请求 https://YOUR_HOSTNAME/api/healthz 并验证可信证书和 HTTP 200。继续验证网页登录、未登录数据访问返回 401，以及现有服务正常响应。
4. 配置证书自动续签及续签后 reload，并运行 Certbot 的续签演练。在 [GAS 安装说明](../gas/README.md) 的步骤中验证来自 Google 的 signed HTTPS 请求。

Nginx 示例关闭这个新站点的访问日志，代理会覆盖外部提交的转发地址头。Compose 不对公网发布后端端口。不要把 .env、SQLite 或邮件附件放进 Nginx 静态站点目录。

## 备份和维护

可短暂停止该项目容器，在 SQLite 连接关闭后私下备份整个命名卷，再恢复服务。备份应包含卷中的所有文件，并在隔离目录试验恢复。运行 docker compose down 会停止此项目入口。保留 Docker 卷，除非明确决定删除邮件与附件。恢复旧快照后可从 Gmail 执行一次回补。

如果签名密钥需要轮换，更新服务端与 GAS 属性后，重新创建应用容器并运行 checkConnection。为确认备份成功，建议在正式导入以前先用合成待办跑通备份和恢复。

## IP 路径部署

公网 IPv4 证书由原 IP 站点续签。把 nginx-ip-location.conf.example 作为新片段加入该站点的 server 块。新入口为 https://203.0.113.10/ai-inbox/，片段将 /ai-inbox/ 转发给 Node。合并前后分别测试原站点已有路径。

示例 IP 部署的应用根目录为 /opt/ai-inbox。独立 ai-inbox-docker.service 使用专用 Docker 数据目录和套接字。Compose 文件为 release/compose-ip.yaml，使用固定摘要的官方 Node 镜像。容器只绑定回环地址，SQLite 与附件在 /var/lib/ai-inbox-data。私有 .env 位于 /opt/ai-inbox/private。保留该目录的权限及原 IP 证书的既有续签流程。

更新网页时先构建前端，使用锁文件中的 esbuild 将 server/index.mjs 打包为 Node CommonJS 入口 index.cjs。将这两个产物分别放进 release/app/dist 和 release/app/index.cjs，确保 release/app/data 是空目录，用作容器的数据挂载点，然后重建本项目容器。IP 路径模式要求 INBOX_ORIGIN 为只有协议和公网 IP 的浏览器源，INBOX_PATH_PREFIX 为 /ai-inbox。GAS 中的 INBOX_ORIGIN 是完整的同步地址 https://203.0.113.10/ai-inbox，结尾省略斜杠。

