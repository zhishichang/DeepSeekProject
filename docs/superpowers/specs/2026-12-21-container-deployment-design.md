# 容器化部署设计文档

日期：2026-12-21
状态：已与用户确认方向，待确认成稿
前置规格：`docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md`（6.6 上线与运维）

## 1. 意图与目标

把现有的 DeepSeek 聊天助手（FastAPI 后端 + Vue 3 前端 + MySQL 8）做成**单台云服务器上一条 `docker compose up -d` 即可上线**的部署形态。用户以服务器 IP 直接访问，不配置域名、不做 HTTPS。

为什么这样做：
- 部署目标是「本机或服务器上 `docker compose up` 就能跑」，不引入 K8s、托管平台或镜像仓库流程。
- 设计规格 6.6 已定调 Nginx 同域托管静态文件并反代 `/api/`；容器化只是把这三层（Nginx/前端、后端、MySQL）打包成可重复的部署单元。
- 现有本地开发流程（`docker compose up -d mysql` + 本地 `uv run uvicorn` + `pnpm dev`）不能被破坏。

## 2. 已确认的决策（用户选定）

| 决策 | 选择 |
|------|------|
| 部署拓扑 | 单台服务器、单个 `docker-compose.yml` 拉起全部服务（Nginx + 前端、后端、MySQL） |
| 访问方式 | 仅 IP 访问，无域名、无 HTTPS；`COOKIE_SECURE=false` |
| 数据库 | MySQL 8 运行在 compose 内，具名数据卷持久化 |
| 限流 | Nginx `limit_req` 承担（规格 6.6 允许），不引入 Redis |
| compose 文件 | 改造根目录现有 `docker-compose.yml` 为全栈 compose，同时保留本地开发「只起 mysql」的用法 |

## 3. 目标 / 非目标 / 反目标

**目标**
- 全新服务器上：`cp .env.example .env` → 填密钥 → `docker compose up -d --build` → 浏览器访问 `http://<服务器IP>` 即可使用。
- 数据库迁移在容器启动流程中自动完成，不依赖人工登录容器执行。
- 只有 Nginx 的 80 端口对外暴露；后端与 MySQL 仅 compose 内网可达。
- SSE 流式输出经 Nginx 不被缓冲，长生成不被代理超时切断。
- 规格 6.6 要求的基础限流由 Nginx 落实。
- 本地开发（`docker compose up -d mysql`、迁移到宿主 3307 端口）继续可用。

**非目标（本期不做）**
- 域名、DNS、HTTPS/证书（Let's Encrypt、Caddy 自动证书）。
- 多机部署、水平扩容、负载均衡；跨进程并发锁（Redis/MySQL 行锁）。
- 镜像仓库、CI/CD 自动构建推送、K8s、托管数据库（RDS）。
- 监控/告警栈、自动定时备份、日志收集系统。
- 应用代码改动（除必要的最小调整外不改业务逻辑；不改 API、SSE 事件、错误码）。

**反目标**
- 后端开多个 uvicorn worker 或多副本（会破坏「每用户同时仅 1 条生成中」的进程内锁约束）。
- 把 `APP_MASTER_KEY`、数据库密码写进镜像或提交进仓库。
- 把 MySQL 3306 暴露到公网；把后端 8000 端口发布到宿主机。
- 在应用 lifespan 里自动建表/改表（迁移仍由 Alembic 显式执行）。

## 4. 约束

- 现有本地开发命令（`README.md`）：`docker compose up -d mysql` 映射宿主 `3307:3306`，`MYSQL_ROOT_PASSWORD=root`，库名 `deepseek_chat`；`backend/.env` 默认 `DATABASE_URL=mysql+aiomysql://root:root@127.0.0.1:3307/deepseek_chat`。
- 后端启动命令：`uvicorn app.main:app`；健康检查 `GET /api/health` 返回 `{"status":"ok"}`。
- 后端并发锁为进程内 `asyncio.Lock`（`backend/app/chat/service.py:21`）→ **后端固定单 worker、单副本**。
- 前端使用 `createWebHistory()`（`frontend/src/router.ts`），存在 `/c/:id` 路由 → Nginx 必须做 SPA fallback。
- 前端所有请求同源 `/api`（`frontend/src/api/http.ts`、`sse.ts`），无需 CORS。
- 后端 SSE 响应已带 `Cache-Control: no-cache`、`X-Accel-Buffering: no`（`backend/app/routers/messages.py:27`）。
- 配置全部经环境变量（`backend/app/config.py`）：`DATABASE_URL`、`APP_MASTER_KEY`、`DEEPSEEK_BASE_URL`、`COOKIE_SECURE`、`APP_TIMEZONE`、`SESSION_TTL_DAYS`、`MAX_CONVERSATIONS`、`USER_MESSAGE_LIMIT`。
- Alembic `env.py` 读取 `Settings().database_url` 并把 `+aiomysql` 替换为 `+pymysql` 做迁移；`alembic`、`pymysql` 均在主依赖中。
- 包管理：后端 `uv`（有 `uv.lock`），前端 `pnpm`（有 `pnpm-lock.yaml`，lockfileVersion 9.0）。
- 工具链：`uv` 0.11.x、Node 22/24（容器内用 Node 22 LTS）、pnpm 12.x。

## 5. 候选做法与取舍

- **A（选定）单机 Docker Compose 全栈**
  - 4 个常驻服务 + 1 个一次性迁移服务：`web`（Nginx 同时托管前端静态文件与反代 `/api/`）、`backend`、`migrate`、`mysql`。
  - 优点：一条命令上线，贴合单台服务器 + IP 访问 + 无域名的约束；与规格 6.6 的 Nginx 架构一致；无需额外基础设施。
  - 代价：单点；不能横向扩容（与现有进程内锁约束一致）；备份需手动或另加脚本。
- **B（否决）K8s / 托管容器平台**
  - 对单台服务器、IP 访问、无域名而言过重；需要镜像仓库、Ingress、TLS 终止等额外组件；超出本期范围。
- **C（否决）前后端分容器 + 独立 Nginx 容器**
  - 即 `frontend` 静态文件容器 + `nginx` 反代容器 + `backend` + `mysql`，共 5 个常驻容器。
  - 相比 A 只多一个容器与一次跨容器转发，收益仅是前端可单独更新，对单人单机部署无实际意义。
- **D（否决）前后端分开域名 / 托管平台**
  - 设计规格第 5 节已否决；且用户明确无域名。

## 6. 架构

```
浏览器（http://<服务器IP>）
   │  唯一对外端口：80
   ▼
web 容器（nginx:alpine，镜像内固化前端 dist + nginx.conf）
   ├─ /          → /usr/share/nginx/html 静态文件（SPA fallback → /index.html）
   └─ /api/      → http://backend:8000（compose 内网）
                     │  限流：limit_req_zone（按客户端 IP）
                     │  SSE 路由：proxy_buffering off，proxy_read_timeout 长超时
                     ▼
backend 容器（python:3.12-slim，uvicorn 单 worker，8000 仅内网 expose）
   ├─ DeepSeek API（https://api.deepseek.com）
   ▼
mysql 容器（mysql:8.0，具名卷 mysql_data；宿主仅 127.0.0.1:3307 绑定）
   ▲
migrate 容器（与 backend 同镜像，一次性执行 alembic upgrade head 后退出）
```

## 7. 各组件设计

### 7.1 目录与文件（新增 / 修改）

| 文件 | 说明 |
|------|------|
| `docker-compose.yml` | 改造为全栈 compose：`mysql`、`migrate`、`backend`、`web` |
| `.env.example`（根目录，新增） | compose 变量模板：`MYSQL_ROOT_PASSWORD`、`MYSQL_USER`、`MYSQL_PASSWORD`、`MYSQL_DATABASE`、`APP_MASTER_KEY`、`COOKIE_SECURE`、`DEEPSEEK_BASE_URL`、`APP_TIMEZONE`、`HTTP_PORT` |
| `backend/Dockerfile`（新增） | 后端与 migrate 共用镜像 |
| `backend/docker-entrypoint.sh`（新增） | 启动前等待 MySQL 就绪（重试 60s），再 exec uvicorn |
| `backend/.dockerignore`（新增） | 排除 `.venv`、`.env`、`__pycache__`、`.pytest_cache`、`tests` |
| `frontend/Dockerfile`（新增） | 多阶段：Node 构建 `dist` → 拷进 Nginx 镜像 |
| `frontend/.dockerignore`（新增） | 排除 `node_modules`、`dist`、测试产物 |
| `frontend/nginx.conf`（新增） | 托管静态文件 + SPA fallback + `/api/` 反代 + SSE 配置 + 限流 |
| `README.md`（修改） | 增加「容器化部署（服务器）」一节：首次部署、更新、备份 |
| `.gitignore`（检查） | 确认根目录 `.env` 已被忽略（当前规则 `.env` 已覆盖） |

### 7.2 根目录 `.env.example` 与配置注入

```dotenv
# MySQL
MYSQL_ROOT_PASSWORD=<change-me>
MYSQL_DATABASE=deepseek_chat
MYSQL_USER=deepseek
MYSQL_PASSWORD=<change-me>

# 后端
APP_MASTER_KEY=<base64 32 字节>
COOKIE_SECURE=false
DEEPSEEK_BASE_URL=https://api.deepseek.com
APP_TIMEZONE=Asia/Shanghai

# 对外端口（默认 80）
HTTP_PORT=80
```

- compose 中 `DATABASE_URL` 由变量拼装：`mysql+aiomysql://${MYSQL_USER}:${MYSQL_PASSWORD}@mysql:3306/${MYSQL_DATABASE}`，不要求用户手填。
- 关键变量用 `${VAR:?提示}` 语法，缺失时 compose 直接报错退出。
- 根目录 `.env` 不提交（已被 `.gitignore` 的 `.env` 规则忽略）；`.env.example` 只含占位符。
- `COOKIE_SECURE` 默认 `false`：无 HTTPS 时 cookie 才能在 HTTP 下发送。

### 7.3 MySQL 服务

- 镜像 `mysql:8.0`；command 保留现有参数：`--default-authentication-plugin=mysql_native_password --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci`。
- 环境变量：`MYSQL_ROOT_PASSWORD`、`MYSQL_DATABASE`、`MYSQL_USER`、`MYSQL_PASSWORD`；应用用非 root 用户连接。
- healthcheck：`mysqladmin ping -h 127.0.0.1 -u root -p$$MYSQL_ROOT_PASSWORD`（interval 5s，timeout 5s，retries 20，start_period 20s）。
- 卷：`mysql_data:/var/lib/mysql`。与旧 compose 的匿名卷不共用：首次启动会初始化全新库并创建 `MYSQL_USER`（MySQL 只在首次初始化时建用户）；本地开发旧容器中的数据不迁移（`docker compose down` 不带 `-v` 即可，旧匿名卷成为孤儿卷可另行清理）。实现阶段在 README 写明这一点。
- 端口绑定：`127.0.0.1:${MYSQL_HOST_PORT:-3307}:3306` —— 仅监听宿主回环地址，服务器上公网不可达；本地开发 `docker compose up -d mysql` 后仍可用 `127.0.0.1:3307` 连接，与 `backend/.env` 默认值兼容。
- 不发布 3306 到 `0.0.0.0`。
- 本地开发兼容：本地开发时在根目录 `.env` 中将 `MYSQL_ROOT_PASSWORD` 设为 `root`（与 `backend/.env` 默认 `DATABASE_URL` 一致），或同步修改 `backend/.env`；`.env.example` 中注明。

### 7.4 后端镜像（`backend/Dockerfile`）

- 构建阶段/单阶段：基础 `python:3.12-slim`；从 `ghcr.io/astral-sh/uv:<与 uv.lock 兼容的版本>` 复制 `uv`/`uvx`。
- 先复制 `pyproject.toml`、`uv.lock`，执行 `uv sync --frozen --no-dev`（`UV_COMPILE_BYTECODE=1`、`UV_LINK_MODE=copy`），再复制 `app/`、`alembic/`、`alembic.ini`。
- 非 root 用户运行（如 uid 10001）。
- 不复制 `backend/.env`；配置全部来自 compose 注入的环境变量。
- 入口脚本 `backend/docker-entrypoint.sh`：先用 Python 读取 `DATABASE_URL` 尝试建立 MySQL 连接，失败则每 2 秒重试、最多等待 60 秒（覆盖宿主机重启后 backend 与 MySQL 同时被 Docker 拉起、compose 不再按 `depends_on` 排序的窗口），连接成功后再 `exec` uvicorn；超时仍失败则以非 0 退出，交由 `restart: unless-stopped` 重试。
  - 等待只在启动阶段进行，不执行迁移（迁移仍由 `migrate` 服务负责）；不放在 FastAPI lifespan 里。
- 启动命令：`uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1 --proxy-headers --forwarded-allow-ips=*`。
  - `--workers 1` 是硬约束（进程内并发锁）。
  - `--forwarded-allow-ips=*` 使后端从 Nginx 的 `X-Forwarded-For` 还原真实客户端 IP；backend 端口不发布到宿主机，只有 compose 内网的 web 能到达。
- healthcheck：用 Python 标准库请求 `http://127.0.0.1:8000/api/health`（slim 镜像无 curl）。
- 仅 `expose: ["8000"]`，不写 `ports`。

### 7.5 migrate 服务

- 与 backend 同一镜像，`command: ["alembic", "upgrade", "head"]`。
- `depends_on: mysql: {condition: service_healthy}`；`restart: "no"`。
- 注入与 backend 相同的环境变量（`DATABASE_URL`、`APP_MASTER_KEY` 等，或只用 `DATABASE_URL`）。
- `backend` 通过 `depends_on: migrate: {condition: service_completed_successfully}` 确保迁移成功后才启动。
- 不在启动时重跑 `alembic upgrade head` 之外的动作；重复执行幂等。

### 7.6 web 服务（前端构建 + Nginx）

- 前端镜像多阶段构建：
  1. `node:22-alpine`：启用 `pnpm`（corepack 或固定版本安装），`pnpm install --frozen-lockfile`，`pnpm build` 产出 `dist/`。
  2. `nginx:1.28-alpine`（具体小版本由实现者选定并固定）：复制 `dist/` 到 `/usr/share/nginx/html`，复制 `frontend/nginx.conf` 到 `/etc/nginx/conf.d/default.conf`。
- compose 服务 `web`：
  - `ports: ["${HTTP_PORT:-80}:80"]`；`depends_on: backend: {condition: service_healthy}`。
  - healthcheck：`wget -qO- http://127.0.0.1/api/health`（同时验证 nginx 与后端反代链路；后端重启期间 web 随之 unhealthy，由 restart 策略恢复，不阻塞其它服务）。
  - `restart: unless-stopped`。
- `frontend/nginx.conf` 要点：
  - `client_max_body_size` 保持默认或 1m（消息上限 32768 字符，足够）。
  - 静态托管：`root /usr/share/nginx/html; index index.html; try_files $uri $uri/ /index.html;`。
  - 缓存：`/assets/`（Vite 带 hash）`expires 1y; add_header Cache-Control "public, immutable";`；`index.html` 设 `Cache-Control: no-cache`。
  - 反代 `/api/` → `http://backend:8000`：`proxy_http_version 1.1`、`proxy_set_header Host $host`、`X-Real-IP $remote_addr`、`X-Forwarded-For $proxy_add_x_forwarded_for`、`X-Forwarded-Proto $scheme`。
  - SSE 专用 location：`location ~ ^/api/conversations/[^/]+/messages$` → `proxy_buffering off; proxy_cache off; proxy_read_timeout 600s; proxy_send_timeout 600s;`（其余头同上）。**该 location 内需重复写 `limit_req zone=api burst=40 nodelay;`**（Nginx 的 `limit_req` 按 location 生效，不会从前缀 location 继承）。
  - 限流：
    - `limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s;`
    - `limit_req_zone $binary_remote_addr zone=login:10m rate=2r/s;`，但通过 `map $request_method $login_key { POST $binary_remote_addr; default ""; }` 使 login zone 只对 `POST /api/session` 计数（`GET/DELETE /api/session` 不限额，避免页面刷新/登出误触发登录限流）。
    - `/api/` 应用 `limit_req zone=api burst=40 nodelay;`；`location = /api/session` 应用 `limit_req zone=login burst=5 nodelay;`（因空 key 不计数，实际只约束 POST）。
    - `limit_req_status 429;`（默认 503，明确设为 429）。
  - 说明：SSE 长连接只在建立请求时计一次；`burst=40` 足以覆盖页面初始化并发请求与一次生成。

### 7.7 服务编排与生命周期

| 服务 | 镜像 | 重启策略 | 端口 | 依赖 |
|------|------|----------|------|------|
| `mysql` | `mysql:8.0` | `unless-stopped` | `127.0.0.1:${MYSQL_HOST_PORT:-3307}:3306` | — |
| `migrate` | `backend` 镜像 | `"no"` | 无 | mysql healthy |
| `backend` | `backend` 镜像 | `unless-stopped` | `expose 8000` | migrate completed |
| `web` | 前端镜像 | `unless-stopped` | `${HTTP_PORT:-80}:80` | backend healthy |

- 共享网络：compose 默认网络；服务名 `mysql`、`backend` 即内部 DNS。
- 数据库密码、应用密钥等通过 compose 环境变量注入，不写镜像。
- 日志：可给各服务加 json-file 日志轮转（`max-size: 10m`, `max-file: 3`）防止磁盘写满；作为实现者可选配置。

### 7.8 部署与运维流程（写入 README）

首次部署：

```bash
git clone <repo> && cd DeepSeekProject
cp .env.example .env
# 编辑 .env：设置 MYSQL_ROOT_PASSWORD、MYSQL_PASSWORD，并生成 APP_MASTER_KEY：
python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"
docker compose up -d --build
curl http://127.0.0.1/api/health   # {"status":"ok"}
```

浏览器访问 `http://<服务器IP>`。

更新：

```bash
git pull
docker compose up -d --build      # migrate 自动执行新迁移
```

备份与恢复：
- 数据：`docker compose exec -T mysql mysqldump -u root -p"$MYSQL_ROOT_PASSWORD" --databases "$MYSQL_DATABASE" > backup.sql`（或 `docker compose exec mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --databases "$MYSQL_DATABASE"'`）。
- **`APP_MASTER_KEY` 必须单独妥善备份**：丢失后库中已存的用户 API Key 无法解密，所有用户需重新输入 Key。主密钥轮换本期不做（规格第 7 节）。
- 服务器防火墙：仅放行 80（或 `HTTP_PORT`）；3307 只绑定回环，无需放行。

回滚：
- 回退到上一个提交/标签后 `docker compose up -d --build`。
- 迁移只做向前（`alembic upgrade head`），本设计不提供自动降级；涉及不可逆迁移时需先备份再升级。

本地开发兼容：
- `docker compose up -d mysql` 仍然只启动 MySQL 并监听 `127.0.0.1:3307`；`backend/.env` 与 `README` 本地开发步骤不变（`uv run uvicorn --reload`、`pnpm dev`）。
- 本地开发若想用 `.env` 中的 `MYSQL_ROOT_PASSWORD` 非 `root`，需同步 `backend/.env`；默认示例保持 `root` 兼容或注明。

## 8. 验证与验收（实现阶段）

1. `docker compose config` 通过，缺失必需变量时报错清晰。
2. `docker compose up -d --build` 后：`docker compose ps` 显示 mysql/backend/web 健康、migrate 已退出且退出码 0。
3. `curl http://127.0.0.1/api/health` → `{"status":"ok"}`。
4. 浏览器访问 `http://<IP>/`：SPA 加载；直接刷新 `/c/<任意id>` 返回 `index.html`（SPA fallback）。
5. 登录并发送消息：经 Nginx 的 SSE 逐字输出，不被缓冲；生成中同一用户再次发送返回 409。
6. 限流：连续快速请求 `/api/` 超过阈值返回 429；`POST /api/session` 超过阈值返回 429。
7. 仅 `web` 对宿主暴露 80；`curl http://<宿主机IP>:8000/api/health` 连接失败；MySQL 不监听 `0.0.0.0`。
8. 镜像与仓库中无真实 `APP_MASTER_KEY`、数据库密码；`backend/.env` 不在后端镜像内。
9. 重启容器（`docker compose restart web backend`）后数据仍在（卷持久化）；`docker compose down`（不带 `-v`）后重新 `up` 数据仍在。
10. 模拟宿主机重启：`docker stop backend mysql` 后只 `docker start backend`（MySQL 稍后启动）也能在 MySQL 就绪后自动恢复提供服务（entrypoint 等待逻辑生效）。
11. 本地开发 `docker compose up -d mysql` 仍可用；服务端 `.env` 与本地开发 `.env` 的作用写明在 README。

## 9. 风险与已知限制

- **明文 HTTP**：以 IP 访问且无 HTTPS，用户提交的 DeepSeek API Key 与 `uid` cookie 在公网链路上明文传输，可被中间人截获。这是「无域名、纯 IP」部署的固有限制；方案按用户要求执行，并在 README 中注明风险，建议后续有域名时加 HTTPS（届时设 `COOKIE_SECURE=true`）。
- **后端单副本单 worker**：不可水平扩容；后端容器重启期间服务短暂不可用（`restart: unless-stopped` 自动拉起）。符合当前进程内锁约束。
- **Nginx 限流按 IP**：多人共用出口 IP（NAT）会共享配额；无域名时无法按用户区分。阈值可按需调整。
- **单机单点**：MySQL 与数据卷在同一台机器；无自动备机/自动备份，需人工备份卷或 mysqldump。
- **主密钥丢失不可恢复**：`APP_MASTER_KEY` 与 `.env` 需异地备份。
- **前端 chunk 体积警告**：既有构建提示（>500 kB），与容器化无关。

## 10. 留给实现者决定

- 基础镜像的具体小版本/标签（`python:3.12-slim`、`nginx:1.28-alpine`、`node:22-alpine`、`uv` 镜像版本）与是否用 digest 锁定。
- 是否把 `nginx.conf` 以 `conf.d/default.conf` 还是完整 `nginx.conf` 形式挂入。
- healthcheck 的具体间隔、超时与重试次数（文中给的是建议值）。
- `backend/.dockerignore` / `frontend/.dockerignore` 的具体排除清单。
- compose 是否加 json-file 日志轮转以及具体参数。
- 是否在后端构建中运行测试（默认不跑，生产镜像不含 dev 依赖与 tests）。
- `README.md` 中部署章节的文案组织。
- 是否在 `frontend/package.json` 加 `packageManager` 字段以固定 pnpm 版本（或 Dockerfile 内固定）。
