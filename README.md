# DeepSeek 聊天助手网页端

用户自带 DeepSeek API Key 即可使用的类 DeepSeek 聊天助手：多轮对话、SSE 流式输出、深度思考、联网搜索，聊天历史保存在 MySQL。

## 目录

- `backend/` — FastAPI + SQLAlchemy 2 async + Alembic + MySQL 8（uv 管理）
- `frontend/` — Vue 3 + TypeScript + Tailwind CSS v4 + Vite（pnpm 管理）
- `docs/superpowers/` — 设计规格、实现计划与实现步骤

## 本地开发

1. 准备根目录 `.env`（compose 需要 MySQL 变量）：

   ```bash
   cp .env.example .env
   # 本地开发保持 MYSQL_ROOT_PASSWORD=root（与 backend/.env 默认值一致）
   ```

2. 启动 MySQL（只起 mysql 服务，映射到宿主 127.0.0.1:3307，库名 `deepseek_chat`）：

   ```bash
   docker compose up -d mysql
   ```

3. 配置后端环境变量：

   ```bash
   cd backend
   cp .env.example .env
   # 生成主密钥并填入 .env 的 APP_MASTER_KEY
   python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"
   ```

4. 启动后端：

   ```bash
   cd backend
   uv sync
   uv run alembic upgrade head
   uv run uvicorn app.main:app --reload --port 8000
   ```

5. 启动前端：

   ```bash
   cd frontend
   pnpm install
   pnpm dev
   ```

## 容器化部署（服务器，单机 Docker Compose）

拓扑：`mysql`（mysql:8.0，具名卷 `mysql_data`，仅绑定宿主 `127.0.0.1:3307`）→ `migrate`（一次性执行 `alembic upgrade head` 后退出）→ `backend`（uvicorn 单 worker 单副本，仅内网 8000）→ `web`（Nginx 托管前端 `dist` 并反代 `/api/`，唯一对外端口 `${HTTP_PORT:-80}`；SSE 关闭缓冲并延长超时；`limit_req` 限流）。后端固定单副本：每用户“同时 1 条生成中”的锁在进程内。

### 首次部署

```bash
git clone <repo> && cd DeepSeekProject
cp .env.example .env
# 编辑 .env：
#   - MYSQL_ROOT_PASSWORD、MYSQL_PASSWORD 改为强密码（不要含 # $ @ / : 等字符）
#   - 生成 APP_MASTER_KEY 并填入：
python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"
docker compose up -d --build
curl http://127.0.0.1/api/health   # 期望 {"status":"ok"}
```

浏览器访问 `http://<服务器IP>`。服务器防火墙只需放行 80（或 `HTTP_PORT`）；MySQL 只监听回环，无需放行。

> **安全提示**：按当前设计仅 IP 访问、无 HTTPS，用户提交的 DeepSeek API Key 与登录 cookie 在公网链路上以明文传输，可能被中间人截获。后续如有域名，请在前面加 HTTPS（如 Caddy/Nginx + 证书），并把 `.env` 的 `COOKIE_SECURE` 设为 `true`。

### 更新

```bash
git pull
docker compose up -d --build   # 会重建 migrate 并自动执行新迁移，随后重建 backend/web
docker compose logs migrate    # 确认本次迁移是否执行
# 若新增了迁移文件但 migrate 未重建，可手动强制执行一次（幂等）：
docker compose run --rm migrate
```

### 备份

```bash
# 数据（数据库）
docker compose exec -T mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --databases "$MYSQL_DATABASE"' > backup.sql
# 恢复（dump 带 --databases，含 CREATE DATABASE / USE，无需指定库名）
docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD"' < backup.sql
```

- **`APP_MASTER_KEY` 必须单独妥善备份（异地）**：丢失后库中已存的用户 API Key 无法解密，所有用户需重新输入 Key。主密钥轮换本期不做。
- 数据卷 `mysql_data` 持久化在 `docker compose down`（不带 `-v`）后仍保留；不要执行 `docker compose down -v`，除非确认要清空所有数据。

### 回滚

回退到上一个提交后重新 `docker compose up -d --build`。迁移只做向前（`alembic upgrade head`），本部署不提供自动降级；涉及不可逆迁移时先备份再升级。

### 故障排查

```bash
docker compose ps -a               # mysql/backend/web 应 healthy，migrate 应 Exited (0)
docker compose logs -f backend web mysql
docker compose exec web nginx -t
```

### 本地开发兼容说明

- 根目录 `.env` 的 `MYSQL_ROOT_PASSWORD=root` 与 `backend/.env` 默认 `DATABASE_URL`（`root:root@127.0.0.1:3307`）一致；若改了密码需同步改 `backend/.env`。
- 若之前用旧版 compose 起过 MySQL 容器（匿名卷），执行一次 `docker compose down`（不带 `-v`）再 `docker compose up -d mysql`；新 compose 使用具名卷 `mysql_data`，首次启动会初始化全新库并创建 `MYSQL_USER`，旧匿名卷中的数据不迁移。

## CI/CD 自动化部署（GitHub Actions）

工作流 `.github/workflows/ci-cd.yml`：

| 触发 | 运行内容 |
|------|----------|
| PR → `main` | `backend-test`（uv + pytest）、`frontend-test`（pnpm test/type-check/build） |
| push `main` | 上面两个测试 → `build-push`（构建 `linux/amd64` 的 backend / web 镜像，tag 为提交 SHA + `latest`，推阿里云 ACR）→ `deploy`（scp `docker-compose.yml` 与 `deploy/remote-deploy.sh` 到 ECS，SSH 执行部署） |

> 镜像构建显式关闭 `provenance`/`sbom` 证明清单（`provenance: false`、`sbom: false`），因为阿里云 ACR 个人版不接受 buildx 默认生成的 OCI 证明清单（`unknown manifest class for application/vnd.oci.empty.v1+json`）。

`deploy` 在 ECS 部署目录执行 `remote-deploy.sh <SHA>`：从服务器 `.env` 读取 `ACR_REGISTRY`/`ACR_NAMESPACE` → `docker compose pull backend migrate web` → `docker compose up -d --no-build --remove-orphans`（compose 会等待 `migrate` 成功退出）→ 轮询 `http://127.0.0.1/api/health` 最多 120 秒 → 成功写 `.image_tag`；失败时若有上一个成功 tag 会自动用旧镜像重拉并重新部署，但最终仍以失败退出让 Actions 标红。脚本不修改 `.env`、不 `down`、不删数据卷。

### GitHub Secrets / Variables 清单

在仓库 Settings → Secrets and variables → Actions 配置（仓库为 public，所有凭据只能放这里或服务器本地）：

| 名称 | 类型 | 说明 |
|------|------|------|
| `ACR_REGISTRY` | Secret | 如 `registry.cn-hangzhou.aliyuncs.com` |
| `ACR_NAMESPACE` | Secret | ACR 命名空间（需预先创建仓库 `deepseek-chat-backend`、`deepseek-chat-web`） |
| `ACR_USERNAME` | Secret | 阿里云账号或 RAM 用户 |
| `ACR_PASSWORD` | Secret | ACR 固定密码 |
| `ECS_HOST` | Secret | ECS 公网 IP |
| `ECS_USER` | Secret | SSH 部署用户（在 `docker` 组中，不用 sudo） |
| `ECS_SSH_KEY` | Secret | 部署专用 SSH 私钥（ed25519） |
| `ECS_SSH_KNOWN_HOSTS` | Secret | `ssh-keyscan -H <ECS_HOST>` 的输出 |
| `ECS_DEPLOY_DIR` | Secret 或 Variable | 如 `/opt/deepseek-chat` |

### ECS 一次性准备（Ubuntu 22.04）

1. 安装 Docker Engine 与 docker compose v2；把部署用户加入 `docker` 组并重新登录（`docker ps` 无需 sudo）。
2. 创建**非 git 的独立部署目录**（如 `/opt/deepseek-chat`），属主为部署用户、可写（scp 会写入 `docker-compose.yml` 与 `remote-deploy.sh`）。若在旧 git clone 目录里运行过，只需把 `.env` 复制到新目录（数据在具名卷 `mysql_data` 中，与目录无关）。
3. 在部署目录放入 `.env`（参照 `.env.example`，填好 `APP_MASTER_KEY`、MySQL 密码，并增加非敏感项 `ACR_REGISTRY`、`ACR_NAMESPACE`），权限 600。
4. 安全组放行 80 端口；确认服务器有 `curl`。
5. 生成部署专用 SSH 密钥对（建议单独 ed25519），公钥写入部署用户的 `~/.ssh/authorized_keys`；在本地执行 `ssh-keyscan -H <ECS_HOST>` 将输出存入 `ECS_SSH_KNOWN_HOSTS`。
6. 确认仓库 Settings → Actions → General 已启用 Actions。
7. 不需要手动初始化：首次流水线部署时 `migrate` 会自动建表、数据卷 `mysql_data` 会自动创建。只有想先用本地代码跑一遍时才需要在服务器上 checkout 仓库后手动执行 `docker compose up -d --build`（该 `:local` 镜像不会记为回滚用的 `PREV_TAG`）。

### 触发、回滚与排障

- 合并到 `main` 即自动部署；在 GitHub Actions 页面查看 `CI/CD` 工作流的 `build-push` 与 `deploy` 结果。
- **回滚**：部署脚本在健康检查失败时自动切回 `.image_tag` 中记录的上一个 tag。注意回滚只恢复镜像，**不回退数据库迁移**（Alembic 只向前）；若旧镜像与已执行的新迁移不兼容，需人工处理。
- **首次流水线部署**没有旧 tag，失败不会自动回滚，需按 `docker compose logs` 排查后手动处理。
- 排障：`docker compose ps -a`、`docker compose logs -f backend web migrate`、`cat .image_tag`、`docker compose exec web nginx -t`。
- **注意**：部署目录里手动执行 `docker compose pull/up/run` 时，镜像名默认是 `:local`；要操作流水线部署的镜像，请带上当前 tag：
  ```bash
  set -a; . ./.env; set +a
  TAG=$(cat .image_tag)
  export BACKEND_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/deepseek-chat-backend:$TAG"
  export WEB_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/deepseek-chat-web:$TAG"
  docker compose run --rm migrate   # 或 docker compose ps/logs 等
  ```
  或直接重跑 `bash remote-deploy.sh "$TAG"`。
- 首次推送 `main` 时 GitHub 会自动创建 `production` 环境（未配置保护规则，不需要审批）。
- 健康检查按部署目录 `.env` 中的 `HTTP_PORT`（默认 80）访问。
- ACR 密码轮换后需更新 GitHub Secret，并在 ECS 上重新 `docker login`（`~/.docker/config.json` 里的旧凭据会失效）；`~/.docker/config.json` 权限应为 600。
