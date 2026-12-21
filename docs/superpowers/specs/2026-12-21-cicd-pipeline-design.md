# GitHub Actions CI/CD 流水线设计文档

日期：2026-12-21
状态：待确认成稿
前置规格：`docs/superpowers/specs/2026-12-21-container-deployment-design.md`（容器化部署）

## 1. 意图与目标

用 GitHub Actions 为项目建立 CI/CD：PR 自动跑测试；代码合入 `main` 后自动完成测试、构建镜像、推送阿里云 ACR，并 SSH 部署到阿里云 ECS（Ubuntu 22.04 64 位）。目标是一旦 `main` 有新提交，全链路无人值守完成，部署结果可在 Actions 页面直接看到。

为什么这样做：
- 部署形态已确定为单机 Docker Compose（4 服务 + 一次性 migrate），流水线只需“建镜像 → 推仓库 → 服务器拉取并重启”。
- 服务器上已有本地 `.env`（`APP_MASTER_KEY`、MySQL 密码等），流水线绝不能覆盖或外泄它；GitHub 仓库是 **public**，所有凭据只能放 GitHub Secrets / 服务器本地。
- 用不可变镜像 tag（提交 SHA）部署，天然支持快速回滚到上一版。

## 2. 已确认的决策（用户选定）

| 决策 | 选择 |
|------|------|
| CI/CD 平台 | GitHub Actions |
| 镜像仓库 | 阿里云 ACR |
| 服务器 | 阿里云 ECS，Ubuntu 22.04 64 位（x86_64），Docker + Compose v2 |
| 服务器同步方式 | **方案 A**：GitHub 托管 runner 跑 CI/CD；部署时 CI scp 更新后的 `docker-compose.yml` 到 ECS，再 SSH 执行 `docker compose pull && up -d` |
| `.env` | 只在 ECS 部署目录中维护，不进 GitHub、不被流水线修改 |
| 触发时机 | PR 只跑 CI（测试）；`push` 到 `main` 走完整 CI → 构建推送 → 部署 |

## 3. 目标 / 非目标 / 反目标

**目标**
- 合入 `main` 后自动：跑通前后端测试 → 构建 `backend`/`web` 两个镜像 → 推送 ACR → 部署到 ECS → 轮询 `/api/health` 确认成功。
- 任一步失败则后续不执行、Actions 标红；部署健康检查失败时自动回滚到上一个成功 tag（有记录时）。
- 同一时间只允许一个部署在跑（避免并发 `docker compose up` 踩踏）。
- 本地开发 `docker compose up -d --build` 不受影响（镜像名默认值保持原样）。

**非目标（本期不做）**
- 多环境（staging/production）、审批门禁、蓝绿/滚动部署。
- 自托管 runner、K8s、多台服务器。
- 镜像漏洞扫描、自动依赖更新、语义化版本 tag。
- 数据库迁移回滚（Alembic 只前进）。
- 自动清理 ACR 旧镜像 / 服务器旧镜像。

**反目标**
- 任何密钥（SSH 私钥、ACR 密码、`APP_MASTER_KEY`、数据库密码）出现在工作流文件、仓库、日志或命令行参数中。
- 部署覆盖 ECS 上的 `.env`。
- 部署失败却显示绿色成功。
- 流水线在服务器上重新 `docker build`（服务器只拉镜像，不编译）。
- 多个 `main` 部署并发运行。

## 4. 约束

- 仓库为 public → 凭据必须放 GitHub Secrets；第三方 Action 尽量固定版本（建议按 commit SHA 锁定）。
- ECS 系统 Ubuntu 22.04 64 位；需已安装 Docker Engine + Docker Compose v2（`docker compose version` 可用）；部署用户需在 `docker` 组或有 sudo；开放 80 端口。
- ECS 上部署目录已有 `.env`（来自根目录 `.env.example`）与首次启动后的 `mysql_data` 数据卷。
- 现有 compose 的 `backend`/`migrate` 共用镜像 `deepseek-chat-backend:local`，`web` 为 `deepseek-chat-web:local`，且都带有 `build:` 上下文。
- 后端并发锁为进程内锁 → 生产仍是单 worker 单副本。
- 现有测试命令：后端 `cd backend && uv run pytest -q`；前端 `cd frontend && pnpm test && pnpm type-check && pnpm build`。
- 工具链版本：Python 3.12 / uv（`uv.lock`）、Node 22 / pnpm 12.3.4（`pnpm-lock.yaml`）。
- 镜像构建平台 `linux/amd64`（ECS x86_64）。

## 5. 候选做法与取舍

- **A（选定）GitHub 托管 runner + scp compose + SSH 拉镜像部署**
  - CI 在 runner 上测试、构建、推送 ACR；部署步骤用 scp 上传新 `docker-compose.yml`，SSH 在 ECS 上执行 `docker compose pull` 与 `up -d`；`.env` 留在服务器原地。
  - 优点：服务器只做拉镜像与重启，职责清晰；不依赖服务器 git 工作区；tag 即回滚点。
  - 代价：需要配置 GitHub Secrets（ACR、SSH）与 ECS 上一次性的 Docker/`.env` 准备。
- **B（否决）服务器保留 git clone，部署时 SSH `git pull`**
  - 省去 scp，但服务器有仓库工作区易与手工改动冲突，`.env` 与仓库同目录也容易误提交/误清理。
- **C（否决）ECS 自托管 runner**
  - 需在服务器常驻 runner 进程并维护升级；公网仓库下 runner 执行不可信 PR 的风险更高；对单机项目过重。

## 6. 架构与数据流

```
PR 打开/更新 ──▶ [ci] backend-test ─┐
                 [ci] frontend-test ─┴─▶ (PR 到此为止，不部署)

push main ──▶ [ci] backend-test ─┐
              [ci] frontend-test ─┴─▶ [build-push] 构建 backend/web 镜像
                                         tag: <GITHUB_SHA> + latest
                                         push 到 ACR（docker/login-action）
                                          │  needs
                                          ▼
                                      [deploy]
                                         1. checkout（拿 docker-compose.yml 与 deploy/remote-deploy.sh）
                                         2. 配置 SSH（私钥 + known_hosts）
                                         3. scp docker-compose.yml、deploy/remote-deploy.sh 到 ECS 部署目录
                                         4. 通过 ssh stdin 把 ACR 密码传给 `docker login --password-stdin`（不进 argv/日志）
                                         5. ssh 执行 remote-deploy.sh <IMAGE_TAG>
                                              ├─ 记录当前 .image_tag（上一次成功 tag）
                                              ├─ BACKEND_IMAGE/WEB_IMAGE=<ACR>/<ns>/...:<TAG> docker compose pull
                                              ├─ docker compose up -d --no-build --remove-orphans
                                              ├─ 轮询 http://127.0.0.1/api/health（最多 120s）
                                              ├─ 成功：写 .image_tag=<TAG>，退出 0
                                              └─ 失败：用旧 tag 重新 pull/up/健康检查，退出 1（Actions 标红）
```

## 7. 组件设计

### 7.1 新增 / 修改文件

| 文件 | 说明 |
|------|------|
| `.github/workflows/ci-cd.yml`（新增） | 单一工作流：`pull_request` → 测试；`push main` → 测试 → 构建推送 → 部署 |
| `deploy/remote-deploy.sh`（新增） | 在 ECS 上执行的部署脚本（被 scp 上传），负责 pull/up/健康检查/回滚 |
| `docker-compose.yml`（修改） | `image:` 改为可覆盖变量：`backend` 与 `migrate` 用 `${BACKEND_IMAGE:-deepseek-chat-backend:local}`，`web` 用 `${WEB_IMAGE:-deepseek-chat-web:local}`；保留 `build:` 与本地默认值 |
| `README.md`（修改） | 新增「CI/CD 自动化部署」章节：前置准备、Secrets 清单、触发说明、回滚与排查 |

### 7.2 工作流 `.github/workflows/ci-cd.yml`

- 触发：
  ```yaml
  on:
    pull_request:
      branches: [main]
    push:
      branches: [main]
  ```
- 顶层权限最小化：`permissions: { contents: read }`。
- `concurrency`：部署任务用 `group: production-deploy`、`cancel-in-progress: false`（排队不取消）；PR 的测试任务可按 ref 取消旧的（`cancel-in-progress: true`）。
- **Job `backend-test`**（runs-on `ubuntu-latest`）：
  - `actions/checkout`
  - 安装 uv（如 `astral-sh/setup-uv`，指定 Python 3.12 / 按 `uv.lock`）
  - `cd backend && uv sync --frozen && uv run pytest -q`
- **Job `frontend-test`**（runs-on `ubuntu-latest`）：
  - `actions/checkout`、`pnpm/action-setup`（版本 12.3.4）、`actions/setup-node`（node 22，缓存 pnpm）
  - `cd frontend && pnpm install --frozen-lockfile && pnpm test && pnpm type-check && pnpm build`
- **Job `build-push`**（`needs: [backend-test, frontend-test]`，`if: github.event_name == 'push' && github.ref == 'refs/heads/main'`）：
  - `docker/setup-buildx-action`
  - `docker/login-action`（registry = `secrets.ACR_REGISTRY`，username/password = `secrets.ACR_USERNAME` / `secrets.ACR_PASSWORD`）
  - `docker/build-push-action` 两次（或矩阵）：
    - backend：context `./backend`，tags `${ACR_REGISTRY}/${ACR_NAMESPACE}/deepseek-chat-backend:${GITHUB_SHA}` 与 `:latest`，`platforms: linux/amd64`，`push: true`，缓存 `type=gha`
    - web：context `./frontend`，tags `${ACR_REGISTRY}/${ACR_NAMESPACE}/deepseek-chat-web:${GITHUB_SHA}` 与 `:latest`
    - 两个构建都设置 `provenance: false`、`sbom: false`：buildx 默认附带的 OCI provenance 证明清单包含 `application/vnd.oci.empty.v1+json` 描述符，阿里云 ACR 个人版会拒绝（`denied: unknown manifest class for application/vnd.oci.empty.v1+json`）。
  - 产物输出 `tag=${{ github.sha }}`（部署用 SHA tag 而非 latest）。
- **Job `deploy`**（`needs: build-push`，`if: github.event_name == 'push' && github.ref == 'refs/heads/main'`，`environment: production` 可选、不设人工审批）：
  - `actions/checkout`
  - 写 SSH 私钥（`secrets.ECS_SSH_KEY`，`chmod 600`）、写 `known_hosts`（`secrets.ECS_SSH_KNOWN_HOSTS`，或 `ssh-keyscan -H` 生成——建议用 Secret 固定主机指纹）
  - `scp` 上传 `docker-compose.yml` 与 `deploy/remote-deploy.sh` 到 `$ECS_USER@$ECS_HOST:$ECS_DEPLOY_DIR/`
  - `printf '%s' "$ACR_PASSWORD" | ssh ... "docker login <ACR_REGISTRY> -u <ACR_USERNAME> --password-stdin"`（只有密码走 stdin，不进 argv；`ACR_REGISTRY`/`ACR_USERNAME` 在命令行出现，它们不是密钥；`docker login` 会把凭据保存在 ECS 部署用户的 `~/.docker/config.json`，这是 ECS 拉取私有镜像所必需的，文档提示该文件权限 600 与轮换 ACR 密码时需重新登录）
  - `ssh ... "bash $ECS_DEPLOY_DIR/remote-deploy.sh <GITHUB_SHA>"`（镜像 registry/namespace 从服务器 `.env` 读取，见 7.3/7.4；SSH 命令行不含任何密钥）
  - 部署失败时步骤非 0，Actions 自动标红。
- 部署步骤的 SSH 连接选项：`-o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=15`。

### 7.3 `deploy/remote-deploy.sh`

- 入参：`$1` = 新 tag（`GITHUB_SHA`）；脚本所在目录即部署目录（`cd "$(dirname "$0")"`）。
- 非敏感配置放在 ECS 部署目录的 `.env` 里：新增 `ACR_REGISTRY`、`ACR_NAMESPACE`、（可选）`BACKEND_REPO`/`WEB_REPO`（默认 `deepseek-chat-backend` / `deepseek-chat-web`）。脚本用 `set -a; . ./.env; set +a` 读入这些变量（这些不是密钥，可以入 `.env`；`.env` 原本就只存在于服务器）。compose 仍会自动读取同一个 `.env`；`BACKEND_IMAGE`/`WEB_IMAGE` 由脚本计算后 `export` 覆盖。
- 逻辑：
  - `set -euo pipefail`；`cd` 到部署目录；读入 `.env` 中的 `ACR_REGISTRY`/`ACR_NAMESPACE` 等；缺失则报错退出。
  - `PREV_TAG`：若 `.image_tag` 存在则读取，否则为空。
  - `BACKEND_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$BACKEND_REPO:$TAG"`，`WEB_IMAGE=...` 并 `export`。
  - `docker compose pull backend migrate web`（不 pull mysql；不 build）。
  - `docker compose up -d --no-build --remove-orphans`：compose 会先等待 `migrate` 以 `service_completed_successfully` 退出（`up` 本身会阻塞到 migrate 结束），migrate 失败则 `up` 非 0。
  - 健康检查：循环最多 24 次、每次间隔 5 秒，`curl -fsS http://127.0.0.1/api/health` 返回 200 即成功（120s 覆盖 migrate 运行 + backend 启动 + web healthy）。
  - 成功：`echo "$TAG" > .image_tag`；退出 0。
  - 失败（`pull`/`up` 非 0 或健康检查超时）且有 `PREV_TAG`：打印错误，`export` 旧 tag 的两个镜像变量，`docker compose pull backend migrate web && docker compose up -d --no-build --remove-orphans`，再等健康检查一次；无论回滚结果如何最终退出 1（让 Actions 标红，人需知道本次部署失败）。若 migrate 失败也走同一回滚路径，但**回滚只恢复旧镜像、不回退数据库 schema**；若旧版本与已执行的新迁移不兼容，回滚可能仍不健康，此时脚本打印明确错误，需人工介入。
  - 失败且无 `PREV_TAG`（首次部署）：直接退出 1，无自动回滚。
- 不触碰 `.env`；不执行 `docker compose down`；不清数据卷。
- `docker login` 不进脚本：由工作流在调用脚本前通过 SSH 单独执行一次（见 7.2），这样脚本本身不含凭据逻辑。

### 7.4 Secrets / Variables 与镜像名约定

GitHub 仓库 Settings → Secrets and variables → Actions：

| 名称 | 类型 | 示例 / 说明 |
|------|------|-------------|
| `ACR_REGISTRY` | Secret | `registry.cn-hangzhou.aliyuncs.com` |
| `ACR_NAMESPACE` | Secret | ACR 命名空间 |
| `ACR_USERNAME` | Secret | 阿里云账号/RAM 用户 |
| `ACR_PASSWORD` | Secret | ACR 固定密码 |
| `ECS_HOST` | Secret | ECS 公网 IP |
| `ECS_USER` | Secret | SSH 用户（需在 docker 组） |
| `ECS_SSH_KEY` | Secret | 部署用 SSH 私钥（ed25519） |
| `ECS_SSH_KNOWN_HOSTS` | Secret | 目标主机的 `known_hosts` 行（防中间人） |
| `ECS_DEPLOY_DIR` | Variable 或 Secret | 如 `/opt/deepseek-chat` |

- 镜像仓库命名：`$ACR_REGISTRY/$ACR_NAMESPACE/deepseek-chat-backend` 与 `.../deepseek-chat-web`；需在 ACR 控制台预建命名空间与两个仓库（个人版免费）。
- 服务器 `.env` 额外增加非敏感项 `ACR_REGISTRY`、`ACR_NAMESPACE`（与 GitHub 侧取值一致），供 `remote-deploy.sh` 拼镜像名；根目录 `.env.example` 同步加这两项（带注释）。
- 仓库根目录 `.env.example` 的其余应用配置不变。

### 7.5 `docker-compose.yml` 修改点

- `migrate` 与 `backend`：`image: ${BACKEND_IMAGE:-deepseek-chat-backend:local}`（保留 `build: {context: ./backend}`）。
- `web`：`image: ${WEB_IMAGE:-deepseek-chat-web:local}`（保留 `build: {context: ./frontend}`）。
- 其余（健康检查、依赖、卷、日志、端口）不变。本地开发 `docker compose up -d --build` 仍构建并使用 `:local` 默认名。

### 7.6 ECS 一次性准备（写入 README）

1. Ubuntu 22.04 安装 Docker Engine 与 docker compose 插件；部署用户 `usermod -aG docker <user>` 后重新登录（或确认 `docker ps` 无需 sudo）。脚本不使用 `sudo`。
2. 创建一个**非 git 的独立部署目录**（如 `/opt/deepseek-chat`），由部署用户拥有并可写（`scp` 直接写入 `docker-compose.yml` 与 `remote-deploy.sh`）；如服务器上已有旧的 git clone，可只把其中的 `.env` 复制到新目录（数据在具名卷 `mysql_data` 中，与目录无关），旧 clone 可删除。
3. 部署目录放入 `.env`（按 `.env.example` 填好 `APP_MASTER_KEY`、MySQL 密码，以及 `ACR_REGISTRY`、`ACR_NAMESPACE`，权限 600）。
4. 首次部署可由本次流水线完成（无旧 tag，失败时不会自动回滚，需人工处理），或先手动在该目录执行一次 `docker compose up -d --build` 初始化数据卷；手动初始化后的 `:local` 镜像不会被记为 `PREV_TAG`，首次流水线部署失败仍无自动回滚。
5. 安全组放行 80 端口。
6. 在服务器上确认 `curl` 可用（健康检查用；Ubuntu 一般自带）。
7. 生成部署专用 SSH 密钥对（建议单独一把 ed25519，只授权该用户），公钥写入 ECS 的 `~/.ssh/authorized_keys`；用 `ssh-keyscan -H <ECS_HOST>` 得到主机指纹存入 GitHub Secret `ECS_SSH_KNOWN_HOSTS`。
8. 在 GitHub 仓库 Settings → Actions → General 确认 Actions 已启用（public 仓库默认开启）。

## 8. 验证与验收

GitHub Actions 的真实运行无法在本地完全复现，验证分两层：

**本地可验证（实现阶段）**
1. `docker-compose.yml` 改动后，本地 `BACKEND_IMAGE=... WEB_IMAGE=... docker compose config -q` 输出镜像名替换正确；不设变量时仍为 `:local`；本地 `docker compose up -d --build` 仍可用。
2. 用 `docker compose config` 或静态检查验证 workflow YAML 语法合法（如 `actionlint` 可用则运行；否则 YAML parse）。
3. `deploy/remote-deploy.sh` 用桩（stub）`docker`/`curl` 验证：成功写 `.image_tag`；失败且无旧 tag 退出 1；失败且有旧 tag 时调用旧镜像重新 up 并退出 1；不修改 `.env`。
4. `bash -n deploy/remote-deploy.sh` 通过。

**需在真实环境完成（用户确认后）**
5. 配置 Secrets 后在 `main` 合并一次触发：backend-test/frontend-test 通过 → build-push 推送 ACR 成功 → deploy 步骤成功 → `curl http://<ECS_IP>/api/health` 返回 `{"status":"ok"}`。
6. 在 PR 上开一次：仅测试任务运行，无构建推送与部署。
7. 故意让健康检查失败（或部署坏版本）验证自动回滚与 Actions 标红。

## 9. 风险与已知限制

- **回滚不覆盖数据库迁移**：自动回滚只恢复镜像；Alembic 迁移只向前，若新镜像做了不兼容迁移，旧镜像可能启动失败。涉及破坏性迁移时需人工介入并先备份。
- **首次部署 / ACR 网络**：GitHub 托管 runner 位于境外，推送/登录阿里云 ACR 可能较慢或不稳定；若频繁超时，可后续改用自托管 runner 或其他镜像仓库。本期按 ACR 实现。
- **服务器密钥**：SSH 私钥泄露即等于服务器访问权（部署用户有 docker 组权限 ≈ root）；应使用专用密钥并限制仅 Secrets 可见；建议轮换。
- **ACR 密码为长期固定密码**：轮换时需同步更新 GitHub Secret，并在 ECS 上重新 `docker login`（`~/.docker/config.json` 中保存的旧凭据会失效）。
- **首次流水线部署无自动回滚**：`.image_tag` 只记录流水线成功部署过的 tag；首次流水线部署失败需按 README 手动恢复。
- **部署目录必须有 `.image_tag` 写权限**：目录归属部署用户；若部署用户与目录属主不一致，`scp` 或写 `.image_tag` 会失败。
- **concurrency 只防同工作流**：若后续加别的部署入口，需共用 concurrency group。
- **public 仓库 + GitHub 托管 runner**：PR 来自 fork 时无法读取 Secrets（Actions 默认机制），不会泄露密钥；不要改成 `pull_request_target` 并检出 PR 代码。
- **无自动备份**：与容器化部署设计一致，仍依赖人工备份。

## 10. 留给实现者决定

- 各 Action 的具体版本/commit SHA 锁定方式。
- `environment: production` 是否使用（默认建议使用但不配审批人）。
- known_hosts 用 Secret 固定指纹还是 `ssh-keyscan`（建议 Secret）。
- `remote-deploy.sh` 健康检查总时长/间隔（建议 24×5s=120s）。
- 是否在部署成功后清理旧镜像（默认不清理）。
- 是否额外在 workflow 中加入 `docker compose config` 校验步骤。
- README 中 CI/CD 章节的文案组织。
