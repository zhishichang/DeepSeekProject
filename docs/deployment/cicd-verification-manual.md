# CI/CD 流水线真实环境验证手册

日期：2026-12-21
适用分支：`dev`（已包含 `.github/workflows/ci-cd.yml` 与 `deploy/remote-deploy.sh`）
相关文档：
- 设计：`docs/superpowers/specs/2026-12-21-cicd-pipeline-design.md`
- 容器化部署：`docs/superpowers/specs/2026-12-21-container-deployment-design.md`
- 项目 README「容器化部署」「CI/CD 自动化部署」两节

本手册指导你在真实的阿里云 ECS（Ubuntu 22.04）与阿里云 ACR 上，一步一步完成流水线的首次配置与端到端验证，最终结果是：**把 `dev` 合并进 `main` 后，GitHub Actions 自动测试、构建镜像、推 ACR、部署到 ECS，并可通过 `http://<ECS公网IP>` 访问站点**。

> 说明：CI 的本地部分（compose 变量替换、部署脚本桩测试、YAML 语法）已在实现阶段验证通过；本手册覆盖只能在真实环境完成的验证（设计文档 §8 第 5–7 项）。

---

## 流程图

### 图 1：总览（事件 → 工作流 → 环境）

```mermaid
flowchart LR
    subgraph Dev [开发者]
        A["向 dev 分支推送 / 更新 PR 2 dev→main"]
        B["合并 PR 到 main"]
    end

    subgraph GH [GitHub 仓库 public]
        T["事件：pull_request → main"]
        P["事件：push → main<br/>（PR 合并后产生）"]
        W1["CI/CD 工作流 .github/workflows/ci-cd.yml"]
    end

    subgraph Jobs [Jobs]
        J1["backend-test<br/>uv sync --frozen && pytest"]
        J2["frontend-test<br/>pnpm test / type-check / build"]
        J3["build-push<br/>构建 backend + web 镜像<br/>推 ACR：tag=SHA 与 latest"]
        J4["deploy<br/>scp 文件 → SSH docker login<br/>→ bash remote-deploy.sh SHA"]
    end

    subgraph Infra [阿里云]
        ACR[("ACR 镜像仓库<br/>deepseek-chat-backend<br/>deepseek-chat-web")]
        subgraph ECS [ECS /opt/deepseek-chat]
            DC["docker compose pull / up -d"]
            H{"健康检查<br/>/api/health"}
            TAG[".image_tag 记录当前成功 tag"]
            RB["回滚到上一成功 tag<br/>（不回退数据库迁移）"]
        end
        MYSQL[("MySQL 8 容器<br/>卷 mysql_data")]
    end

    A --> T
    B --> P
    T --> W1
    P --> W1
    W1 --> J1
    W1 --> J2
    J1 --> J3
    J2 --> J3
    J3 -->|推送镜像| ACR
    J3 --> J4
    J4 -->|拉取镜像| ACR
    J4 --> DC
    DC --> H
    H -->|成功| TAG
    H -->|失败且有旧 tag| RB
    RB -.->|退出码 1| J4
    DC --> MYSQL
```

> 图 1 中文字符仅作说明；`pull_request` 路径上 `build-push`/`deploy` 被 `if` 条件跳过（见「0. 先回答」与「5. 验证一」）。

### 图 2：事件判定（触发与跳过）

```mermaid
flowchart TD
    E{"触发事件？"}
    E -->|"push 到 dev<br/>（或其它非 main 分支）"| N1["不触发任何工作流"]
    E -->|"PR 指向 main<br/>（pull_request）"| PRJ["backend-test + frontend-test"]
    E -->|"push 到 main<br/>（PR 合并后）"| MAIN["backend-test + frontend-test"]

    PRJ --> OK1{"测试都通过？"}
    OK1 -->|否| RED1["Actions 标红<br/>build-push / deploy 未运行"]
    OK1 -->|是| SKIP["build-push 跳过<br/>deploy 跳过<br/>（if: event_name==push && ref==main 不成立）<br/>不推镜像、不连 ECS"]

    MAIN --> OK2{"测试都通过？"}
    OK2 -->|否| RED2["Actions 标红<br/>不构建、不部署"]
    OK2 -->|是| BP["build-push"]
    BP -->|推送成功| DP["deploy"]
    BP -->|失败| RED3["Actions 标红<br/>deploy 未运行"]
    DP -->|健康检查失败| RED4["Actions 标红<br/>（可能已自动回滚）"]
    DP -->|成功| DONE["绿色：站点已更新"]
```

### 图 3：`build-push` 与 `deploy` 细节

```mermaid
sequenceDiagram
    autonumber
    participant GH as GitHub Actions (ubuntu-latest)
    participant ACR as 阿里云 ACR
    participant ECS as ECS /opt/deepseek-chat
    participant C as 容器: mysql / migrate / backend / web

    Note over GH: push 到 main，测试通过后开始
    GH->>GH: docker/login-action 登录 ACR (secrets)
    GH->>ACR: 推送 deepseek-chat-backend:SHA 标签与 latest（linux/amd64）
    GH->>ACR: 推送 deepseek-chat-web:SHA 标签与 latest（linux/amd64）

    Note over GH,ECS: deploy job（concurrency: production-deploy）
    GH->>GH: 写入 SSH 私钥（600）与 known_hosts（600）
    GH->>ECS: scp docker-compose.yml 与 deploy/remote-deploy.sh 到 ECS_DEPLOY_DIR
    GH->>ECS: ssh docker login ACR_REGISTRY -u ACR_USERNAME --password-stdin（密码走 stdin）
    GH->>ECS: ssh cd DIR 并 bash remote-deploy.sh SHA

    Note over ECS: remote-deploy.sh 内部（见 图 4）
    ECS->>ACR: docker compose pull backend migrate web
    ECS->>C: docker compose up -d --no-build --remove-orphans
    C-->>ECS: migrate 以 service_completed_successfully 退出后 backend/web 启动
    ECS->>ECS: 轮询 http://127.0.0.1:80/api/health（按 .env 的 HTTP_PORT，24×5s）
    alt 健康检查成功
        ECS->>ECS: echo SHA > .image_tag
        ECS-->>GH: exit 0（Actions 绿色）
    else 失败
        ECS-->>GH: exit 1（Actions 标红，脚本内部按 图 4 决定是否回滚）
    end
    GH->>GH: if always(): 删除 ~/.ssh/deploy_key
```

### 图 4：`deploy/remote-deploy.sh` 决策流程（ECS 上执行）

```mermaid
flowchart TD
    S["bash remote-deploy.sh TAG"] --> ENV{"部署目录有 .env 吗？<br/>ACR_REGISTRY / ACR_NAMESPACE 是否非空？"}
    ENV -->|否| E1["报错并 exit 1（不碰任何容器）"]
    ENV -->|是| P{"PREV_TAG = .image_tag 内容<br/>（不存在则空）"}
    P --> T["export BACKEND_IMAGE / WEB_IMAGE<br/>指向 :TAG"]
    T --> PULL["docker compose pull backend migrate web"]
    PULL -->|失败| FAIL
    PULL --> UP["docker compose up -d --no-build --remove-orphans"]
    UP -->|失败（含 migrate 失败）| FAIL
    UP --> H{"健康检查通过？<br/>curl http://127.0.0.1:80/api/health<br/>（按 .env 的 HTTP_PORT）最多 24 次 × 5 秒"}
    H -->|是| OK["echo TAG > .image_tag<br/>echo deployed TAG<br/>exit 0"]
    H -->|否| FAIL["打印 deploy of TAG failed"]

    FAIL --> HAS{"PREV_TAG 非空？"}
    HAS -->|否（首次部署）| E2["无自动回滚<br/>exit 1"]
    HAS -->|是| R["重新 export 旧 tag 的两个镜像变量"]
    R --> RPULL["docker compose pull backend migrate web"]
    RPULL -->|失败| RBAD["打印 rollback failed;<br/>manual action required"]
    RPULL --> RUP["docker compose up -d --no-build --remove-orphans"]
    RUP -->|失败| RBAD
    RUP --> RH{"健康检查通过？"}
    RH -->|是| ROK["打印 rolled back to PREV_TAG"]
    RH -->|否| RBAD
    ROK --> E3["exit 1（Actions 仍标红）"]
    RBAD --> E3
```

> 图 4 要点：回滚只恢复镜像，**不回退数据库迁移**（Alembic 只向前）；若旧镜像与已执行的新迁移不兼容，回滚后的健康检查仍可能失败，此时日志出现 `rollback to <OLD_TAG> failed; manual action required`，需人工处理（见第 8 节）。

### 图 5：容器启动依赖链（与流水线无关，供排障时参考）

```mermaid
flowchart LR
    MY["mysql:8.0<br/>healthcheck mysqladmin ping"] --> MG["migrate<br/>alembic upgrade head<br/>service_completed_successfully"]
    MG --> BE["backend<br/>uvicorn 单 worker<br/>expose 8000"]
    BE --> WEB["web<br/>nginx:80 唯一对外端口"]
    BE --> DB[("mysql 卷 mysql_data")]
    WEB --> USER["浏览器访问 http://ECS公网IP"]
```

---

## 0. 先回答：现在推 dev / 建 PR 会不会自动触发流水线？

**不会部署，只会跑测试。**

- 现有 PR #2 是 `dev → main`。**向 `dev` push 不会触发任何工作流**（工作流只在 `pull_request` 到 `main` 和 `push` 到 `main` 时触发）。
- 对 PR #2 的任何更新（包括把 `dev` 推上去）会让 PR 的 `pull_request` 事件触发 `backend-test` 与 `frontend-test` 两个 job；`build-push` 与 `deploy` 的 `if` 条件是 `github.event_name == 'push' && github.ref == 'refs/heads/main'`，**在 PR 上会被跳过**，不会推送镜像，也不会连接 ECS。
- 只有 **PR 被合并、提交真正进入 `main`**（产生 `push` 到 `main` 事件）时，才会跑完整链路并部署。
- 注意：合并前请先完成下面第 1–4 节的准备（Secrets 与 ECS 就绪），否则 `build-push`/`deploy` 会因缺少 Secrets 失败（测试 job 仍会通过）。

---

## 1. 验证前检查清单

在开始前逐项确认：

| # | 检查项 | 命令 / 入口 | 期望 |
|---|--------|-------------|------|
| 1 | GitHub 仓库 Actions 已启用 | 仓库 → Settings → Actions → General | 允许 Actions |
| 2 | ACR 已建命名空间与两个仓库 | 阿里云容器镜像服务控制台 → 个人实例 → 命名空间 | 有 `deepseek-chat-backend`、`deepseek-chat-web` 两个仓库 |
| 3 | ECS 已装 Docker 与 compose v2 | `ssh <ECS_USER>@<ECS_HOST> 'docker compose version'` | 输出 `Docker Compose version v2.x` |
| 4 | 部署用户能免 sudo 用 docker | `ssh <ECS_USER>@<ECS_HOST> 'docker ps'` | 正常输出（无 permission denied） |
| 5 | 部署目录存在且可写、非 git 仓库 | `ssh <ECS_USER>@<ECS_HOST> 'ls -ld /opt/deepseek-chat && test ! -d /opt/deepseek-chat/.git && echo NOT_GIT'` | 显示目录与 `NOT_GIT` |
| 6 | 部署目录 `.env` 就位（含 `ACR_REGISTRY`、`ACR_NAMESPACE`） | `ssh <ECS_USER>@<ECS_HOST> 'grep -E "^(APP_MASTER_KEY|ACR_REGISTRY|ACR_NAMESPACE)=" /opt/deepseek-chat/.env | sed "s/=.*/=<set>/"'` | 三行均显示 `<set>` 且无空值 |
| 7 | 安全组放行 80 端口（入方向 0.0.0.0/0 TCP 80） | 阿里云 ECS 控制台 → 安全组 | 有 80 规则 |
| 8 | 服务器有 curl | `ssh <ECS_USER>@<ECS_HOST> 'curl --version | head -1'` | 输出 curl 版本 |
| 9 | GitHub 仓库已配置全部 Secrets | 仓库 → Settings → Secrets and variables → Actions | 见第 3 节 9 项 |

---

## 2. ECS 一次性准备（若尚未完成）

> 以下命令在**你的本机**执行，`<ECS_USER>`、`<ECS_HOST>` 替换为实际值。

### 2.1 安装 Docker Engine 与 compose 插件（Ubuntu 22.04）

```bash
ssh <ECS_USER>@<ECS_HOST>
# 在服务器上执行（官方脚本，或按阿里云文档使用阿里云镜像源）
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker <ECS_USER>
# 重新登录 SSH 使 docker 组生效
exit
```

重新登录后确认：

```bash
ssh <ECS_USER>@<ECS_HOST> 'docker version --format "{{.Server.Version}}"; docker compose version'
```

### 2.2 创建非 git 部署目录并放 `.env`

```bash
ssh <ECS_USER>@<ECS_HOST> 'mkdir -p /opt/deepseek-chat && chmod 700 /opt/deepseek-chat'
```

把仓库的 `.env.example` 复制到本地临时文件，填写后上传为 `/opt/deepseek-chat/.env`：

```bash
# 本机：从仓库拷贝模板
cp .env.example /tmp/deepseek.env
# 编辑 /tmp/deepseek.env：
#   MYSQL_ROOT_PASSWORD=<强密码>
#   MYSQL_PASSWORD=<强密码，仅字母数字>
#   APP_MASTER_KEY=<下面生成>
#   另加两行（非敏感）：
#   ACR_REGISTRY=<如 registry.cn-hangzhou.aliyuncs.com>
#   ACR_NAMESPACE=<你的命名空间>
python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"
scp /tmp/deepseek.env <ECS_USER>@<ECS_HOST>:/opt/deepseek-chat/.env
ssh <ECS_USER>@<ECS_HOST> 'chmod 600 /opt/deepseek-chat/.env'
rm -f /tmp/deepseek.env
```

> 注意：
> - `.env` 里的 `ACR_REGISTRY`/`ACR_NAMESPACE` 必须与 GitHub Secrets 里的取值一致（`deploy/remote-deploy.sh` 只在服务器上读这两个值拼镜像名）。
> - `MYSQL_PASSWORD` 不要包含 `# $ @ / : % +` 等会破坏 `DATABASE_URL` 拼装的字符。
> - `APP_MASTER_KEY` 必须单独异地备份，丢失后所有用户的 Key 无法解密。
> - 如果服务器上已有旧的 git clone 目录（此前手动部署过），只需把它的 `.env` 复制到 `/opt/deepseek-chat/.env`，并把 `ACR_REGISTRY`/`ACR_NAMESPACE` 补进去；数据在具名卷 `mysql_data` 里，与目录无关。旧目录可保留或删除。

### 2.3 生成部署专用 SSH 密钥并把公钥装到 ECS

```bash
# 本机
ssh-keygen -t ed25519 -f ~/.ssh/deepseek_deploy -N '' -C "github-actions-deploy"
# 把公钥追加到 ECS 部署用户的 authorized_keys
ssh-copy-id -i ~/.ssh/deepseek_deploy.pub <ECS_USER>@<ECS_HOST>
# 验证可免密登录
ssh -i ~/.ssh/deepseek_deploy -o IdentitiesOnly=yes <ECS_USER>@<ECS_HOST> 'echo SSH_OK'
```

### 2.4 取得 known_hosts 指纹

```bash
ssh-keyscan -H <ECS_HOST>
```

把输出**全部行**保存下来（第 4 节填入 `ECS_SSH_KNOWN_HOSTS`）。若 ECS 重装或换了 IP，需要重新生成。

---

## 3. ACR 准备

1. 登录阿里云 → 容器镜像服务 ACR（个人版）→ 创建命名空间（如 `deepseek`）。
2. 在命名空间下创建两个仓库：`deepseek-chat-backend`、`deepseek-chat-web`。
3. 设置固定密码：控制台「访问凭证」→ 设置访问密码（或使用 RAM 用户的 AccessKey 方式，`docker login` 用户名/密码对应）。记下：
   - registry 地址（如 `registry.cn-hangzhou.aliyuncs.com`）
   - 命名空间
   - 用户名
   - 密码

> `ACR_PASSWORD` 是长期固定密码，轮换后需更新 GitHub Secret，并在 ECS 上重新 `docker login`。

---

## 4. 配置 GitHub Secrets

仓库 → Settings → Secrets and variables → Actions → **New repository secret**，逐个添加（共 9 项；`ECS_DEPLOY_DIR` 可放 Secrets 也可放 Variables）：

| 名称 | 值 |
|------|----|
| `ACR_REGISTRY` | 如 `registry.cn-hangzhou.aliyuncs.com` |
| `ACR_NAMESPACE` | ACR 命名空间 |
| `ACR_USERNAME` | ACR 用户名 |
| `ACR_PASSWORD` | ACR 固定密码 |
| `ECS_HOST` | ECS 公网 IP |
| `ECS_USER` | SSH 部署用户 |
| `ECS_SSH_KEY` | `cat ~/.ssh/deepseek_deploy`（**完整私钥内容**，含 BEGIN/END 行） |
| `ECS_SSH_KNOWN_HOSTS` | `ssh-keyscan -H <ECS_HOST>` 的完整输出 |
| `ECS_DEPLOY_DIR` | `/opt/deepseek-chat` |

确认 Secret 值没有多余首尾空格；`ECS_HOST` 只填 IP（不带 `http://`、不带用户名）。

---

## 5. 验证一：PR 只跑测试（不部署）

目标：证明 PR 触发时只有测试 job 运行，`build-push`/`deploy` 被跳过。

1. 把包含工作流的 `dev` 推送到远程（若还没推）：

   ```bash
   git checkout dev && git push origin dev
   ```

2. 打开现有 PR #2（`dev → main`）：https://github.com/zhishichang/DeepSeekProject/pull/2
   它会在 `pull_request` 事件上自动触发 `CI/CD` 工作流。
3. 进入 Actions → 最新一次 `CI/CD` 运行，检查：
   - `backend-test`：绿色，日志末尾 `118 passed`（或当前实际数量）
   - `frontend-test`：绿色，日志末尾包含 `pnpm test`/`type-check`/`build` 成功
   - `build-push`、`deploy`：显示 **Skipped**（灰色）
4. 若没有自动触发（如 PR 已合并或事件延迟），可在 Actions 页面点 `CI/CD` → `Run workflow` 不行（工作流没有 `workflow_dispatch`），改为对 PR 推送一个新提交（空提交亦可）再等触发：

   ```bash
   git checkout dev && git commit --allow-empty -m "chore: trigger PR ci" && git push origin dev
   ```

**期望**：只有 `backend-test`、`frontend-test` 运行且通过，`build-push`/`deploy` 跳过；ECS 上无任何变化、ACR 无新镜像。

---

## 6. 验证二：合并到 main 触发完整链路并部署

目标：证明合并后自动测试 → 构建推送 → 部署 → 健康检查通过。

前置：第 1–4 节全部完成。

1. 在 PR #2 页面点击 **Merge pull request**（普通 merge 即可；不需要 squash）。合并会向 `main` 产生 push。
2. 进入 Actions → `CI/CD` 最新一次运行（分支显示 `main`），依次观察四个 job：
   - `backend-test`、`frontend-test` 通过
   - `build-push` 通过；在 ACR 控制台 → 两个仓库的「镜像版本」里应看到两个新 tag：`<merge提交的sha>` 与 `latest`
   - `deploy` 通过；日志依次出现 `docker login` 成功、`Upload compose and deploy script`、`Deploy` 步骤输出 `deployed <sha>`
3. 在服务器上确认：

   ```bash
   ssh <ECS_USER>@<ECS_HOST> 'cd /opt/deepseek-chat && ls -la && cat .image_tag && docker compose ps -a'
   ```

   期望：目录里有 `docker-compose.yml`、`remote-deploy.sh`、`.env`、`.image_tag`（内容为本次 sha）；`mysql`/`backend`/`web` 为 `healthy`，`migrate` 为 `Exited (0)`。
4. 从你的本机访问站点（安全组已放行 80）：

   ```bash
   curl -s http://<ECS_HOST>/api/health        # 期望 {"status":"ok"}
   curl -s -o /dev/null -w '%{http_code}\n' http://<ECS_HOST>/       # 期望 200
   curl -s -o /dev/null -w '%{http_code}\n' http://<ECS_HOST>/c/abc  # 期望 200（SPA fallback）
   ```

5. 浏览器打开 `http://<ECS_HOST>`：应看到 Key 输入页；用你自己的 DeepSeek API Key 登录后可发消息、看到流式输出（若用真实 Key 测试，注意第 10 节风险）。
6. 确认数据卷与迁移：

   ```bash
   ssh <ECS_USER>@<ECS_HOST> 'cd /opt/deepseek-chat && docker compose exec -T mysql mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "SHOW TABLES FROM deepseek_chat" 2>/dev/null' 
   ```
   期望看到 `alembic_version`、`users`、`browser_sessions`、`conversations`、`messages`。
7. 确认服务器上 `.env` 未被改动（mtime/内容与第 2.2 节一致），部署目录无 `.git`。

**期望**：全链路绿色，站点可通过 IP 访问，`.image_tag` 等于合并提交的 SHA。

---

## 7. 验证三：自动回滚与失败标红

目标：证明健康检查失败时脚本自动回滚到上一个成功 tag，且 Actions 显示失败（红色）。

> 本验证会短暂让站点不可用，请选择低峰期；不会丢数据（不 `down`、不删卷）。

### 7.1 准备：确认当前成功 tag

```bash
ssh <ECS_USER>@<ECS_HOST> 'cd /opt/deepseek-chat && cat .image_tag'   # 记为 OLD_TAG
```

### 7.2 制造一个健康检查会失败的新版本

在本地 `dev` 上做一个会被合并进 `main` 的小改动，使部署后 `/api/health` 无法通过。简单做法：临时让前端 Nginx 配置不可用（`frontend/nginx.conf` 把 `upstream backend_up` 的 `server backend:8000;` 改为不存在的 `server backend:9999;`），这样 `web` 无法反代 `/api/health`，脚本健康检查必然超时；部署脚本在 120 秒后判定失败并回滚。

```bash
git checkout dev
# 编辑 frontend/nginx.conf: 将 server backend:8000; 临时改为 server backend:9999;
git add frontend/nginx.conf
git commit -m "test: break nginx upstream to verify rollback"
git push origin dev
```

然后把 PR #2 合并进 `main`（或另开一个 PR 合并）。等待 Actions：

- `build-push` 通过（新镜像带坏配置）
- `deploy` **失败（红色）**，日志出现 `deploy of <sha> failed`、`rolling back to <OLD_TAG>`，最终退出码非 0

### 7.3 确认已回滚

```bash
ssh <ECS_USER>@<ECS_HOST> 'cd /opt/deepseek-chat && cat .image_tag'   # 应仍是 OLD_TAG
curl -s http://<ECS_HOST>/api/health                                  # 应仍为 {"status":"ok"}
```

**期望**：Actions 红，`.image_tag` 保持 `OLD_TAG`，站点仍可用（跑在旧镜像上）。

### 7.4 恢复

把 `frontend/nginx.conf` 改回 `server backend:8000;`，提交并再次合并进 `main`，等待 `deploy` 绿色后确认 `.image_tag` 变为新的正确提交 SHA、健康检查通过。

> 若回滚后仍不健康（例如数据库已执行了不兼容的迁移），脚本会输出 `rollback to <OLD_TAG> failed; manual action required`；此时按第 8 节排障，必要时从备份恢复数据库。

---

## 8. 排障速查

| 现象 | 查看 / 处理 |
|------|-------------|
| `backend-test` 失败 | Actions 日志；本地复现 `cd backend && uv run pytest -q`。若因依赖下载慢（lockfile 指向清华镜像），可重跑 |
| `build-push` 报 `unauthorized` / `denied` | 检查 `ACR_REGISTRY`/`ACR_USERNAME`/`ACR_PASSWORD`/`ACR_NAMESPACE`；ACR 仓库是否已建；`docker login` 是否过期 |
| `build-push` 报 `denied: unknown manifest class for application/vnd.oci.empty.v1+json` | ACR 个人版不支持 buildx 默认附带的 provenance 证明清单；确认工作流两个 `docker/build-push-action` 步骤均有 `provenance: false` 与 `sbom: false`（当前版本已设置） |
| `deploy` 报 `Permission denied (publickey)` | `ECS_SSH_KEY` 是否为完整私钥、公钥是否在 `~/.ssh/authorized_keys`、`ECS_USER` 是否正确 |
| `deploy` 报 `Host key verification failed` | `ECS_SSH_KNOWN_HOSTS` 与当前主机指纹不符（换 IP/重装需重新 `ssh-keyscan -H`） |
| `scp` 报路径错误 | `ECS_DEPLOY_DIR` 必须是绝对路径且存在、部署用户可写 |
| 部署成功但 `curl 公网IP` 失败 | 安全组 80 端口、服务器防火墙（ufw）、`HTTP_PORT` 是否为 80 |
| 部署步骤超时失败 | `docker compose logs migrate` 看迁移；`.env` 的 `DATABASE_URL` 拼装（密码特殊字符）；磁盘空间 `df -h` |
| 手动查看 | `cd /opt/deepseek-chat && docker compose ps -a && docker compose logs --tail=100 backend web migrate` |

手动操作流水线部署的镜像时，请带当前 tag（否则默认是 `:local`）：

```bash
set -a; . ./.env; set +a
TAG=$(cat .image_tag)
export BACKEND_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/deepseek-chat-backend:$TAG"
export WEB_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/deepseek-chat-web:$TAG"
docker compose ps -a
```

---

## 9. 验证记录表（完成后填写）

| 验证项 | 通过/失败 | 证据（Actions 运行链接 / 输出） | 时间 |
|--------|-----------|----------------------------------|------|
| 验证一：PR 只跑测试 | | | |
| 验证二：合并 main 全链路部署 | | | |
| 验证三：健康检查失败自动回滚 | | | |
| 站点 `http://<ECS_HOST>` 可访问并登录聊天 | | | |

---

## 10. 安全与风险提示

- 当前为纯 IP、HTTP 部署：用户提交的 DeepSeek API Key 与登录 cookie 在公网明文传输，请勿在公开环境用真实 Key 做长期测试；后续如有域名请加 HTTPS 并把 `.env` 的 `COOKIE_SECURE` 设为 `true`。
- `ECS_SSH_KEY` 私钥泄露等于服务器访问权（部署用户在 docker 组 ≈ root）：仅放 GitHub Secrets，不写进任何文件；验证完成后可轮换该密钥对。
- `APP_MASTER_KEY` 必须异地备份；丢失后库中已存用户 Key 无法解密。
- 回滚只恢复镜像、不回退数据库迁移（Alembic 只向前）。
- 仓库为 public：任何凭据都不要粘贴到 issue、PR 描述或代码里。
