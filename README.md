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
