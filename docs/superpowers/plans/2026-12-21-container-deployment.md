# 容器化部署 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把现有 DeepSeek 聊天助手（FastAPI 后端 + Vue 3 前端 + MySQL 8）打包成单台服务器、单条 `docker compose up -d --build` 即可上线的全栈部署（Nginx 托管前端并反代 `/api/`，后端单 worker 单副本，MySQL 带具名数据卷，迁移自动执行）。

**Architecture:** 单个 `docker-compose.yml` 编排 4 个服务：`mysql`（mysql:8.0，具名卷 `mysql_data`，仅 127.0.0.1:3307 绑定）、`migrate`（与 backend 同镜像，一次性 `alembic upgrade head`）、`backend`（python:3.12-slim + uv 生产依赖，uvicorn 单 worker，仅内网 expose 8000，启动前等待 MySQL）、`web`（Node 构建 `dist` 拷入 nginx:alpine，唯一对外端口 `${HTTP_PORT:-80}`；`/` 静态 + SPA fallback，`/api/` 反代，SSE location 关闭缓冲并延长超时，`limit_req` 限流）。配置全部来自根目录 `.env`。

**Tech Stack:** Docker / Docker Compose v2、Nginx（`limit_req`、`proxy_buffering off`）、MySQL 8.0、Python 3.12 + uv + uvicorn + Alembic、Node 22 + pnpm + Vite、nginx:alpine。

**Spec:** `docs/superpowers/specs/2026-12-21-container-deployment-design.md`（执行前先读）

## Global Constraints

- 后端固定 **单 worker 单副本**（`--workers 1`，compose 不要加 `deploy.replicas`/scale）：每用户并发 1 条生成用的锁是进程内 `asyncio.Lock`（`backend/app/chat/service.py:21`）。
- 只有 `web` 发布宿主端口（`${HTTP_PORT:-80}:80`）；`backend` 仅 `expose: ["8000"]`；`mysql` 仅绑定 `127.0.0.1:${MYSQL_HOST_PORT:-3307}:3306`，不得发布到 `0.0.0.0`。
- 无域名、无 HTTPS、仅 IP 访问 → `COOKIE_SECURE=false`（默认），不做 HTTPS 跳转。
- `APP_MASTER_KEY`、MySQL 密码只经根目录 `.env` 注入，不得写入 Dockerfile、镜像、`docker-compose.yml` 字面值或提交进仓库；后端镜像不得包含 `backend/.env`。
- 不改应用业务代码：不改 API 路径、请求/响应结构、SSE 事件、错误码；不在 FastAPI lifespan 里跑迁移；迁移只由 `migrate` 服务执行 `alembic upgrade head`。
- 健康检查路径 `GET /api/health` → `{"status":"ok"}`（前端用 `createWebHistory()`，有 `/c/:id` 路由，Nginx 必须 SPA fallback）。
- 限流：`limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s`、`zone=login:10m rate=2r/s`；`/api/` 与 SSE location 用 `limit_req zone=api burst=40 nodelay`，`location = /api/session` 用 `limit_req zone=login burst=5 nodelay`；`limit_req_status 429`。Nginx 的 `limit_req` 不从前缀 location 继承，SSE location 内必须重复写。
- 后端 uvicorn 用 `--proxy-headers --forwarded-allow-ips=*`；Nginx 反代传 `Host`、`X-Real-IP`、`X-Forwarded-For`、`X-Forwarded-Proto`。
- 本地开发兼容：`docker compose up -d mysql` 仍只起 MySQL，宿主 `127.0.0.1:3307` 可连；根目录 `.env` 中 `MYSQL_ROOT_PASSWORD=root` 时与 `backend/.env` 默认 `DATABASE_URL` 一致。
- 提交要求（CLAUDE.md 第 4 节）：每个 Step 完成后在 `feature/deploy_容器化部署` 分支提交一次，提交信息结尾加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；复选框 `[x]` 随 Step 提交。计划步骤中的 `git commit` 文案均为 Conventional Commits，执行时补该行尾。
- 本计划只有一个 Task（Task D1），完成后按 CLAUDE.md 第 2 节停下等待用户确认，再做三方一致性核对。仓库根：`/Users/zsc/Desktop/2601B/DeepSeekProject`。

## Review Focus

1. **公网明文 HTTP 传输 API Key 与 `uid` cookie**：这是纯 IP 无域名的固有限制；本计划不实现 HTTPS，但 README 必须显式写明风险与后续加 HTTPS 的切换点（`COOKIE_SECURE=true`），且 `COOKIE_SECURE` 默认必须是 `false`，否则浏览器在 HTTP 下不会回传 cookie、登录失效。
2. **SSE 经 Nginx 被缓冲或被超时切断**：`/api/conversations/<id>/messages` 的 POST 流式响应必须走关闭 `proxy_buffering` / `proxy_cache`、`proxy_read_timeout 600s` 的 location，且该 location 仍要有限流；验证时需实际观察到逐 chunk 输出而非一次性返回。
3. **宿主机重启后 backend 先于 MySQL 就绪**：Docker 重启策略不遵守 `depends_on`；`docker-entrypoint.sh` 必须重试连接 MySQL（最长 60s）再 exec uvicorn，而不是立即崩溃循环。
4. **Nginx 限流按 IP 且不作用于静态文件**：静态资源（`/assets/`、`/`）不得被 `/api/` 限流误伤；`/api/` 超阈值返回 429 而非 503；`POST /api/session` 有更严的 `login` zone。
5. **`.env` 缺失必填变量或含特殊字符**：`${VAR:?}` 要让 `docker compose config` 立即报错并给出中文提示；`APP_MASTER_KEY` 为 base64（含 `+/=`）时 `DATABASE_URL` 拼装不能因特殊字符出错（密码建议 URL 安全字符，或在 `.env.example` 注释说明）；compose 配置不得把 `.env` 打进镜像。

---

## 文件结构

| 文件 | 责任 |
|------|------|
| `backend/Dockerfile`（新建） | backend 与 migrate 共用生产镜像：python:3.12-slim + uv 安装 `uv sync --frozen --no-dev`，非 root，含 app/alembic/alembic.ini 与入口脚本 |
| `backend/docker-entrypoint.sh`（新建） | 启动前以 Python 轮询 MySQL 连接（2s 间隔，最长 60s），就绪后 `exec` 传入命令 |
| `backend/.dockerignore`（新建） | 排除 `.venv`、`.env`、`__pycache__`、`.pytest_cache`、`tests`、`*.pyc` |
| `frontend/Dockerfile`（新建） | 多阶段：`node:22-alpine` 中 `pnpm install --frozen-lockfile && pnpm build` → `nginx:1.28-alpine` 拷入 `dist/` 与 `nginx.conf` |
| `frontend/nginx.conf`（新建） | `limit_req_zone`（http 级需放在主配置，见 7.6 注意）、静态托管 + SPA fallback、`/api/` 反代、SSE location、`/api/session` 登录限流 |
| `frontend/.dockerignore`（新建） | 排除 `node_modules`、`dist`、`*.spec.ts` 等非构建必需项（按实际需要） |
| `docker-compose.yml`（修改） | 全栈编排：`mysql`、`migrate`、`backend`、`web` + 具名卷 `mysql_data` |
| `.env.example`（根目录，新建） | compose 变量模板（含中文说明与生成 `APP_MASTER_KEY` 命令） |
| `README.md`（修改） | 新增「容器化部署（服务器）」章节：首次部署、验证、更新、备份、回滚、本地开发兼容 |
| `docs/superpowers/specs/2026-12-21-container-deployment-design.md` | 设计文档（已提交） |

> 注意：`limit_req_zone` 在 Nginx 中只能写在 `http` 上下文，不能写在 `server` 或 `location` 里。若 `nginx.conf` 以 `conf.d/default.conf` 形式被 `include`，需改为挂载为完整主配置（`/etc/nginx/nginx.conf`）或在 `http {}` 中 include。**实现决定**：把 `frontend/nginx.conf` 写成完整主配置（`user nginx; worker_processes auto; events{} http { limit_req_zone ...; include /etc/nginx/conf.d/*.conf; }` 风格，把站点配置直接写在 `http {}` 内），并以 `/etc/nginx/nginx.conf` 挂入镜像，避免依赖发行版默认 `nginx.conf` 的 include 结构。

---

### Task D1: 全栈容器化部署（Dockerfile + compose + Nginx + 文档）

**Files:**
- Create: `backend/Dockerfile`, `backend/docker-entrypoint.sh`, `backend/.dockerignore`
- Create: `frontend/Dockerfile`, `frontend/nginx.conf`, `frontend/.dockerignore`
- Create: `.env.example`（仓库根目录）
- Modify: `docker-compose.yml`（仓库根目录，整体重写为全栈）
- Modify: `README.md`（新增部署章节）

**Interfaces:**
- Consumes: `backend/app/main.py`（`app.main:app`、`GET /api/health`）、`backend/alembic.ini` + `backend/alembic/env.py`（读 `Settings().database_url`）、`backend/app/config.py` 环境变量名：`DATABASE_URL`、`APP_MASTER_KEY`、`DEEPSEEK_BASE_URL`、`COOKIE_SECURE`、`APP_TIMEZONE`、`SESSION_TTL_DAYS`、`MAX_CONVERSATIONS`、`USER_MESSAGE_LIMIT`；前端 `pnpm build` 产出 `frontend/dist`。
- Produces: compose 服务名 `mysql`、`migrate`、`backend`、`web`；具名卷 `mysql_data`；根目录 `.env` 变量 `MYSQL_ROOT_PASSWORD`、`MYSQL_DATABASE`、`MYSQL_USER`、`MYSQL_PASSWORD`、`MYSQL_HOST_PORT`(默认 3307)、`APP_MASTER_KEY`、`COOKIE_SECURE`(默认 false)、`DEEPSEEK_BASE_URL`、`APP_TIMEZONE`、`HTTP_PORT`(默认 80)。后端镜像内 `alembic` 可执行（migrate 服务 `command: ["alembic", "upgrade", "head"]`）。

---

- [ ] **Step 1: 写后端 `.dockerignore`**

```dockerignore
.venv
.env
__pycache__
*.pyc
.pytest_cache
.coverage
tests
```

- [ ] **Step 2: 写 `backend/docker-entrypoint.sh`（等待 MySQL 后 exec）**

行为：`set -eu`；从 `DATABASE_URL` 解析 `host:port`（`urllib.parse.urlsplit`，兼容 `mysql+aiomysql://user:pass@mysql:3306/db`；非 `mysql` 开头则直接跳过），用 `socket.create_connection((host, port), timeout=2)` 每 2 秒重试，最长 60 秒；成功或超时后 `exec "$@"`（超时以非 0 退出，由 `restart` 策略重试）。等待逻辑写成 heredoc 的内联 Python（`python - <<'PY' ... PY`），不新增依赖库。脚本需 `chmod +x` 并在 Dockerfile 中 `COPY` 为 `/usr/local/bin/docker-entrypoint.sh`。
> 实现决定：只等 TCP 端口就绪（MySQL 容器已用 `mysqladmin ping` healthcheck 保证 service_healthy；此处只覆盖宿主机重启后 compose 不按 `depends_on` 排序的窗口），不做认证级探测以避免依赖额外库。

- [ ] **Step 3: 写 `backend/Dockerfile`**

- 基础镜像 `python:3.12-slim`，从 `ghcr.io/astral-sh/uv:0.11`（与本地 `uv 0.11.x` 兼容；执行时按锁文件能否 `--frozen` 安装为准，必要时改为具体版本标签）复制 `uv`/`uvx`。
- `WORKDIR /app`；设置 `UV_COMPILE_BYTECODE=1`、`UV_LINK_MODE=copy`、`PYTHONUNBUFFERED=1`。
- 先 `COPY pyproject.toml uv.lock ./`，执行 `uv sync --frozen --no-dev`。
- 再 `COPY app ./app`、`COPY alembic ./alembic`、`COPY alembic.ini ./`、`COPY docker-entrypoint.sh /usr/local/bin/`；`chmod +x /usr/local/bin/docker-entrypoint.sh`。
- 创建非 root 用户（如 `useradd --system --uid 10001 app`）并 `USER app`；确保 `/app` 下 `.venv` 可读可执行。
- `EXPOSE 8000`；`ENTRYPOINT ["docker-entrypoint.sh"]`；`CMD ["uv", "run", "--no-sync", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--proxy-headers", "--forwarded-allow-ips", "*"]`。
  - 注意：`uv run` 在容器内需能找到项目/虚拟环境；如 `uv run --no-sync` 因离线或权限失败，可直接用 `/app/.venv/bin/uvicorn ...`（实现时以 `docker build` 后 `docker run --rm <image> uvicorn --version` 验证）。
- `HEALTHCHECK` 用 Python 标准库请求 `http://127.0.0.1:8000/api/health`（`urllib.request.urlopen(..., timeout=2)`，非 200 则 `sys.exit(1)`）。

- [ ] **Step 4: 写 `frontend/.dockerignore`**

```dockerignore
node_modules
dist
.pytest_cache
*.spec.ts
```

> 注：`tsconfig.app.json` 的 include 为 `src/**/*.ts`（含 `src/__tests__/*.spec.ts`），`pnpm build` 的 `vue-tsc -b` 会类型检查测试文件；而 `--frozen-lockfile` 默认安装 devDependencies（含 vitest 类型），所以排除 `*.spec.ts` 是安全的——实现时以 `pnpm build` 成功为准。

- [ ] **Step 5: 写 `frontend/nginx.conf`（完整主配置）**

要求（可自行在合理范围内调整格式，但以下指令值必须一致）：

```nginx
user nginx;
worker_processes auto;
error_log /var/log/nginx/error.log notice;
pid /var/run/nginx.pid;

events { worker_connections 1024; }

http {
    include /etc/nginx/mime.types;
    default_type application/octet-stream;
    sendfile on;
    keepalive_timeout 65;
    server_tokens off;

    # 限流（按客户端 IP）
    limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s;
    limit_req_zone $binary_remote_addr zone=login:10m rate=2r/s;
    limit_req_status 429;

    upstream backend_up {
        server backend:8000;
        keepalive 16;
    }

    server {
        listen 80;
        server_name _;

        root /usr/share/nginx/html;
        index index.html;

        # SPA 静态资源与路由
        location / {
            try_files $uri $uri/ /index.html;
        }
        location = /index.html {
            add_header Cache-Control "no-cache";
        }
        location /assets/ {
            expires 1y;
            add_header Cache-Control "public, immutable";
        }

        # 通用 /api/ 反代 + 限流
        location /api/ {
            limit_req zone=api burst=40 nodelay;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_set_header Connection "";
            proxy_pass http://backend_up;
        }

        # 登录接口更严限流（POST /api/session）
        location = /api/session {
            limit_req zone=login burst=5 nodelay;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_set_header Connection "";
            proxy_pass http://backend_up;
        }

        # SSE：/api/conversations/<id>/messages （POST 流式）
        location ~ ^/api/conversations/[^/]+/messages$ {
            limit_req zone=api burst=40 nodelay;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_set_header Connection "";
            proxy_buffering off;
            proxy_cache off;
            proxy_read_timeout 600s;
            proxy_send_timeout 600s;
            proxy_pass http://backend_up;
        }
    }
}
```

> 说明：`location = /api/session` 精确匹配优先于 `/api/` 前缀；SSE 正则 location 必须重复 `limit_req`（不继承）。`proxy_pass http://backend_up;` 不带 URI 以保留原始 `$request_uri`。验证：`docker run --rm -v $PWD/frontend/nginx.conf:/etc/nginx/nginx.conf:ro nginx:1.28-alpine nginx -t`（或构建后 `docker compose run --rm web nginx -t`）应输出语法 OK；`nginx:alpine` 用户与 pid 路径若与 `user nginx;` 不符时按实际镜像调整（`nginx -V` 或镜像默认 `nginx.conf` 为准）。

- [ ] **Step 6: 写 `frontend/Dockerfile`（多阶段）**

- 构建阶段：`FROM node:22-alpine AS build`；`WORKDIR /app`；启用 pnpm（`corepack enable` 或 `npm i -g pnpm@<与本地 pnpm 12.x 相容的版本>`；lockfile 为 9.0，pnpm 9/10 均可 `--frozen-lockfile`，执行时以实际安装成功为准）；`COPY package.json pnpm-lock.yaml ./`；`RUN pnpm install --frozen-lockfile`；`COPY . .`；`RUN pnpm build`。
- 运行阶段：`FROM nginx:1.28-alpine`；`COPY --from=build /app/dist /usr/share/nginx/html`；`COPY nginx.conf /etc/nginx/nginx.conf`；`EXPOSE 80`。可按需 `RUN rm -f /etc/nginx/conf.d/default.conf`（完整主配置已不 include conf.d，可省）。
- 不在镜像里放 `node_modules` 或源码。

- [ ] **Step 7: 写根目录 `.env.example`**

```dotenv
# ===== MySQL =====
# 服务器部署请改为强密码；本地开发若要与 backend/.env 默认值兼容，保持 root
MYSQL_ROOT_PASSWORD=root
MYSQL_DATABASE=deepseek_chat
MYSQL_USER=deepseek
MYSQL_PASSWORD=change-me
# 只绑定到宿主机回环地址；本地开发用 127.0.0.1:3307
MYSQL_HOST_PORT=3307

# ===== 后端 =====
# 生成：python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"
APP_MASTER_KEY=
COOKIE_SECURE=false
DEEPSEEK_BASE_URL=https://api.deepseek.com
APP_TIMEZONE=Asia/Shanghai

# ===== 对外端口（默认 80，http://<服务器IP> 访问）=====
HTTP_PORT=80
```

> 注：`MYSQL_PASSWORD` 不要用 `#`、`$`、`@`、`/`、`:` 等会在 URL 或 compose 中出问题的字符（`.env` 注释写明推荐仅字母数字）。

- [ ] **Step 8: 重写 `docker-compose.yml` 为全栈**

```yaml
services:
  mysql:
    image: mysql:8.0
    restart: unless-stopped
    environment:
      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD:?请在 .env 中设置 MYSQL_ROOT_PASSWORD}
      MYSQL_DATABASE: ${MYSQL_DATABASE:-deepseek_chat}
      MYSQL_USER: ${MYSQL_USER:-deepseek}
      MYSQL_PASSWORD: ${MYSQL_PASSWORD:?请在 .env 中设置 MYSQL_PASSWORD}
    command:
      - --default-authentication-plugin=mysql_native_password
      - --character-set-server=utf8mb4
      - --collation-server=utf8mb4_unicode_ci
    ports:
      - "127.0.0.1:${MYSQL_HOST_PORT:-3307}:3306"
    volumes:
      - mysql_data:/var/lib/mysql
    healthcheck:
      test: ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 -uroot -p\"$$MYSQL_ROOT_PASSWORD\" --silent"]
      interval: 5s
      timeout: 5s
      retries: 20
      start_period: 20s
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

  migrate:
    build:
      context: ./backend
    image: deepseek-chat-backend:local
    restart: "no"
    command: ["alembic", "upgrade", "head"]
    environment: &backend_env
      DATABASE_URL: mysql+aiomysql://${MYSQL_USER:-deepseek}:${MYSQL_PASSWORD}@mysql:3306/${MYSQL_DATABASE:-deepseek_chat}
      APP_MASTER_KEY: ${APP_MASTER_KEY:?请在 .env 中设置 APP_MASTER_KEY}
      DEEPSEEK_BASE_URL: ${DEEPSEEK_BASE_URL:-https://api.deepseek.com}
      COOKIE_SECURE: ${COOKIE_SECURE:-false}
      APP_TIMEZONE: ${APP_TIMEZONE:-Asia/Shanghai}
    depends_on:
      mysql:
        condition: service_healthy
    logging: &logging
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

  backend:
    build:
      context: ./backend
    image: deepseek-chat-backend:local
    restart: unless-stopped
    expose:
      - "8000"
    environment: *backend_env
    depends_on:
      migrate:
        condition: service_completed_successfully
    healthcheck:
      test:
        - CMD
        - python
        - -c
        - "import sys,urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2).status == 200 else 1)"
      interval: 10s
      timeout: 5s
      retries: 6
      start_period: 15s
    logging: *logging

  web:
    build:
      context: ./frontend
    image: deepseek-chat-web:local
    restart: unless-stopped
    ports:
      - "${HTTP_PORT:-80}:80"
    depends_on:
      backend:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1/api/health >/dev/null || exit 1"]
      interval: 15s
      timeout: 5s
      retries: 5
      start_period: 10s
    logging: *logging

volumes:
  mysql_data:
```

> 注 1：`migrate` 与 `backend` 使用同一镜像：两处都写 `build: ./backend` + 相同 `image: deepseek-chat-backend:local`，compose 构建一次并复用。`migrate` 保留镜像默认 `ENTRYPOINT`（等待脚本），因此即使 `depends_on: mysql healthy` 在重启场景失效也能等待。
> 注 1b：`migrate` 只在 `docker compose up` 时按配置哈希决定是否重建；新增迁移文件后 `docker compose up -d --build` 应重建 `migrate` 并因 `service_completed_successfully` 级联重建 `backend`、`web`（验证见 Step 14 之后可追加：`docker compose run --rm migrate` 手动执行一次确认）。
> 注 2：`&backend_env` anchor 的 `DATABASE_URL` 若要用于 `migrate` 的 `alembic`（同步 `pymysql`），`alembic/env.py` 已自动替换 `+aiomysql` → `+pymysql`，无需单独配置。
> 注 3：`healthcheck` 用 `CMD python -c ...` 列表形式避免 shell 引号问题；`$$MYSQL_ROOT_PASSWORD` 在 compose 中双 `$` 转义为容器内环境变量。
> 注 4：根目录 `.env` 被 compose 自动读取；不要提交 `.env`。

- [ ] **Step 9: 校验 compose 配置（无需启动）**

Run:
```bash
cp -n .env.example .env   # 仅在不存在时复制；若已有 .env 则手动补齐变量
docker compose config -q && echo CONFIG_OK
```
Expected: `CONFIG_OK`（无输出即通过）。再验证缺变量报错：`docker compose --env-file /dev/null config -q` 应因 `${...:?}` 报错并给出中文提示。

- [ ] **Step 10: 构建并启动全栈**

Run（首次构建需拉取镜像，可能数分钟）：
```bash
docker compose up -d --build
```
Expected: `docker compose ps -a` 显示 `mysql` healthy、`migrate` Exited (0)、`backend` healthy、`web` healthy/Up。

- [ ] **Step 11: 验证 API 与静态站点**

Run:
```bash
curl -s http://127.0.0.1/api/health            # 经 Nginx 反代到后端
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1/
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1/c/abc  # SPA fallback
```
Expected: 第一行 `{"status":"ok"}`；第二、三行 `200`。

- [ ] **Step 12: 验证端口暴露与限流**

Run:
```bash
docker compose port backend 8000 2>&1 || true       # 应无输出（未发布）
docker compose port mysql 3306                       # 应显示 127.0.0.1:3307
for i in $(seq 1 60); do curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1/api/health; done | sort | uniq -c
```
Expected: `backend` 无宿主端口；`mysql` 为 `127.0.0.1:3307`；限流循环中出现 `429`（且其余为 `200`），而不是 503。

- [ ] **Step 13: 验证重启后自愈（entrypoint 等待）**

Run:
```bash
docker compose stop mysql backend
docker compose start backend     # 仅启动 backend（mysql 仍停止）
sleep 5
docker compose logs --tail=5 backend   # 应看到等待/重试，不崩溃
docker compose start mysql
sleep 15
docker compose ps                # backend 应为 healthy，web 恢复 healthy
curl -s http://127.0.0.1/api/health
```
Expected: 最终 `{"status":"ok"}`，`backend` 与 `web` healthy。

- [ ] **Step 14: 验证持久化与数据卷**

Run:
```bash
docker compose exec -T mysql mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "SHOW DATABASES; SHOW TABLES FROM ${MYSQL_DATABASE:-deepseek_chat};"
docker compose down            # 不带 -v
docker compose up -d
sleep 15
docker compose exec -T mysql mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "SHOW TABLES FROM ${MYSQL_DATABASE:-deepseek_chat};"
```
Expected: 两次都能看到 `alembic_version`、`users`、`browser_sessions`、`conversations`、`messages` 表（`migrate` 已执行且 volume 持久化）。

- [ ] **Step 15: 更新 `README.md`（容器化部署章节）**

新增章节「容器化部署（服务器，单机 Docker Compose）」：
- 拓扑：4 服务 + 具名卷 `mysql_data` + 一次性 `migrate`；只有 `web` 的 80 端口对外；MySQL 仅 `127.0.0.1:3307`。
- 首次部署命令（`git clone` → `cp .env.example .env` → 改密码 + 生成 `APP_MASTER_KEY` → `docker compose up -d --build` → `curl http://127.0.0.1/api/health` → 访问 `http://<服务器IP>`）。
- **风险提示**：无 HTTPS 时 API Key 与 cookie 明文传输；后续有域名加 HTTPS 时把 `COOKIE_SECURE=true`。
- 更新：`git pull && docker compose up -d --build`（`migrate` 自动执行迁移）。
- 备份：`docker compose exec -T mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --databases "$MYSQL_DATABASE"' > backup.sql`；**`APP_MASTER_KEY` 必须异地备份**，丢失后已存 Key 无法解密。
- 回滚：回退提交后重新 `up -d --build`；迁移不自动降级，涉及不可逆迁移先备份。
- 本地开发兼容：`docker compose up -d mysql` 仍可用；若之前起过旧版 mysql 容器，先 `docker compose down`（不带 `-v`）再 `up`；根目录 `.env` 的 `MYSQL_ROOT_PASSWORD=root` 与 `backend/.env` 默认 `DATABASE_URL` 一致。
- 故障排查：`docker compose logs -f backend web mysql`、`docker compose ps`、`nginx -t`。

- [ ] **Step 16: 自检提交前确认无密钥入库与无多余文件**

Run:
```bash
git status --short
grep -rn "APP_MASTER_KEY=" --include="Dockerfile" --include="*.yml" . | grep -v "\${" || true   # 不应出现字面密钥
git ls-files --others --exclude-standard | grep -E "(^|/)\.env$" || true   # .env 不应被跟踪
```
Expected: 只有计划内新增/修改文件；`.env` 未出现在待提交列表（`.gitignore` 已忽略）。

- [ ] **Step 17: 提交**

```bash
git add backend/Dockerfile backend/docker-entrypoint.sh backend/.dockerignore \
        frontend/Dockerfile frontend/nginx.conf frontend/.dockerignore \
        docker-compose.yml .env.example README.md \
        docs/superpowers/plans/2026-12-21-container-deployment.md
git commit -m "feat(deploy): containerize full stack with docker compose

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 验证清单（Task 结束后）

- `docker compose config -q` 通过；缺必填变量时报错。
- `docker compose up -d --build` 后 `mysql` healthy、`migrate` exit 0、`backend` healthy、`web` healthy。
- `curl http://127.0.0.1/api/health` → `{"status":"ok"}`；`/` 与 `/c/xxx` 返回 200。
- 仅 `web:80` 对外；`mysql` 仅 `127.0.0.1:3307`；`backend` 无宿主端口。
- 限流返回 429；`/api/session` 使用更严的 login zone。
- 重启窗口：仅启动 backend 再启动 mysql，服务自动恢复。
- `docker compose down`（无 `-v`）后数据仍在。
- 仓库无真实密钥、`.env` 未跟踪；`backend/.env` 不在镜像内（可用 `docker run --rm deepseek-chat-backend:local ls -a` 确认）。
