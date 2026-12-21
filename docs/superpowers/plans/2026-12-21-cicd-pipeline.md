# GitHub Actions CI/CD 流水线 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 合入 `main` 时由 GitHub Actions 自动跑测试、构建 backend/web 镜像、推送阿里云 ACR，并通过 SSH 在阿里云 ECS（Ubuntu 22.04）上 `docker compose pull && up -d` 完成部署，健康检查失败自动回滚到上一个成功 tag。

**Architecture:** 单个工作流 `.github/workflows/ci-cd.yml`：`backend-test`、`frontend-test`（PR 与 main 都跑）→ `build-push`（仅 main，docker/build-push-action 推 ACR）→ `deploy`（仅 main，scp `docker-compose.yml` 与 `deploy/remote-deploy.sh` 到 ECS，SSH `docker login --password-stdin` 后执行部署脚本）。`docker-compose.yml` 的镜像名改为 `${BACKEND_IMAGE:-...:local}` / `${WEB_IMAGE:-...:local}` 以便被流水线覆盖；`remote-deploy.sh` 在 ECS 上负责 pull / up / 健康检查 / 回滚 / 记录 `.image_tag`。

**Tech Stack:** GitHub Actions（actions/checkout、astral-sh/setup-uv、pnpm/action-setup、actions/setup-node、docker/setup-buildx-action、docker/login-action、docker/build-push-action）、Alibaba Cloud ACR、SSH/scp、Docker Compose v2、Bash.

**Spec:** `docs/superpowers/specs/2026-12-21-cicd-pipeline-design.md`（执行前先读）

## Global Constraints

- 凭据（`ACR_PASSWORD`、`ECS_SSH_KEY`、`ECS_SSH_KNOWN_HOSTS`、`APP_MASTER_KEY`、数据库密码）绝不写入工作流文件、仓库、日志或 SSH 命令行参数；`docker login` 密码只走 stdin。仓库是 public。
- 工作流顶层 `permissions: { contents: read }`；触发只用 `pull_request` 与 `push`（不用 `pull_request_target`）。
- `concurrency`：部署作业使用 `group: production-deploy`、`cancel-in-progress: false`；测试作业按 ref 分组可取消旧运行。
- 镜像 tag 使用 `${{ github.sha }}`（不可变）并同时推 `latest`；部署用 SHA tag。镜像名 `${ACR_REGISTRY}/${ACR_NAMESPACE}/deepseek-chat-backend` 与 `.../deepseek-chat-web`；平台 `linux/amd64`；构建缓存 `type=gha`。
- `docker-compose.yml` 仅改镜像名为变量覆盖（默认值仍是 `:local`），保留 `build:`；不得改动端口（web 仅 `${HTTP_PORT:-80}:80`）、健康检查、依赖关系、卷、日志。
- `remote-deploy.sh` 不触碰 `.env`、不执行 `docker compose down`、不清数据卷；只用 `docker compose pull/up/ps`；健康检查 `curl -fsS http://127.0.0.1/api/health` 最多 24 次 × 5 秒；成功写 `.image_tag`；失败且有 `PREV_TAG` 回滚后最终退出 1；失败且无 `PREV_TAG` 直接退出 1；不依赖 `sudo`。
- 部署命令：`bash remote-deploy.sh <TAG>`；脚本从自身所在目录的 `.env` 读 `ACR_REGISTRY`、`ACR_NAMESPACE`（及可选 `BACKEND_REPO`/`WEB_REPO`）。
- 不修改应用业务代码与测试；本地开发 `docker compose up -d --build` 必须保持可用。
- Git 流程（CLAUDE.md 第 4 节）：分支 `feature/deploy_GitHub_Actions流水线`；每个 Step 完成后提交一次，提交信息结尾加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；`[x]` 随 Step 提交。仓库根 `/Users/zsc/Desktop/2601B/DeepSeekProject`。
- 真实 ECS/ACR/Secrets 的端到端验证不在本地可控范围内：只能做静态与桩命令验证；真实触发验证写入 README 作为用户手动步骤，不伪造通过。

## Review Focus

1. **`deploy` 步骤在 `pull_request` 事件下绝不执行**：条件必须同时包含 `github.event_name == 'push'` 与 `github.ref == 'refs/heads/main'`，PR 只跑测试。
2. **`remote-deploy.sh` 的 `set -euo pipefail` 与错误分支**：`docker compose pull` 或 `up` 非 0（含 migrate 失败）时不能中途静默退出，必须进入回滚/报错路径；最终退出码必须非 0。
3. **健康检查轮询必须覆盖 migrate 运行时长**：`docker compose up -d` 会阻塞等待 `service_completed_successfully`；轮询 24×5s 足够；脚本不得提前判定成功。
4. **`.env` 不被覆盖且变量正确导出**：`scp` 只上传 `docker-compose.yml` 与 `deploy/remote-deploy.sh`；脚本 `set -a; . ./.env; set +a` 后再 export `BACKEND_IMAGE`/`WEB_IMAGE`，确保 compose 插值使用新 tag（而不是 `.env` 里没有的默认 `:local`）。
5. **首次部署无 `PREV_TAG` 时失败不误回滚**：`.image_tag` 不存在/为空 → 直接退出 1，不尝试用空 tag 拉镜像。
6. **工作流 YAML 语法与表达式正确**：`needs`、`if:` 表达式、Secrets 引用（`secrets.X`）与 `env` 传递正确；`ssh`/`scp` 使用 `StrictHostKeyChecking=yes`、`BatchMode=yes`；私钥文件权限 600 且在 job 结束时（`if: always()`）清理。

---

## 文件结构

| 文件 | 责任 |
|------|------|
| `docker-compose.yml` | 镜像名改为 `${BACKEND_IMAGE:-deepseek-chat-backend:local}` / `${WEB_IMAGE:-deepseek-chat-web:local}` |
| `.env.example` | 增加非敏感 `ACR_REGISTRY`、`ACR_NAMESPACE` 注释项（默认空） |
| `deploy/remote-deploy.sh` | 在 ECS 执行：读 `.env` → 计算镜像 → pull → up → 健康检查 → 写 `.image_tag` / 回滚 |
| `.github/workflows/ci-cd.yml` | 3 jobs：test（2 个并行）→ build-push → deploy |
| `deploy/tests/test_remote_deploy.sh`（可选，本地验证用桩脚本） | 用 stub `docker`/`curl` 验证成功、失败无旧 tag、失败有旧 tag 回滚、migrate 失败路径（不进入部署目录的运行时依赖） |
| `README.md` | 新增「CI/CD 自动化部署（GitHub Actions）」章节：Secrets 清单、ECS 一次性准备、触发与排障 |

任务拆分（一个 Task 内分 Step）：

### Task 1: CI/CD 流水线（compose 变量化 + 远程部署脚本 + 工作流 + README）

**Files:**
- Modify: `docker-compose.yml`, `.env.example`, `README.md`
- Create: `.github/workflows/ci-cd.yml`, `deploy/remote-deploy.sh`

**Interfaces:**
- Consumes: 现有 `docker-compose.yml` 服务名（`mysql`/`migrate`/`backend`/`web`）、`GET /api/health`、根目录 `.env.example`。
- Produces: 环境变量 `BACKEND_IMAGE`、`WEB_IMAGE`（compose 插值）；服务器 `.env` 变量 `ACR_REGISTRY`、`ACR_NAMESPACE`、可选 `BACKEND_REPO`/`WEB_REPO`；脚本入参 `$1`=tag，产出 `.image_tag` 文件；GitHub Secrets 名（见 README）与工作流 job 名 `backend-test`、`frontend-test`、`build-push`、`deploy`。

- [x] **Step 1: 修改 `docker-compose.yml` 镜像名为变量覆盖**

将：
- `migrate` 与 `backend` 的 `image: deepseek-chat-backend:local` 改为 `image: ${BACKEND_IMAGE:-deepseek-chat-backend:local}`；
- `web` 的 `image: deepseek-chat-web:local` 改为 `image: ${WEB_IMAGE:-deepseek-chat-web:local}`。
保持 `build:` 与其它字段不变。

验证：
```bash
docker compose config -q && echo DEFAULT_OK
BACKEND_IMAGE=reg.example.com/ns/be:abc WEB_IMAGE=reg.example.com/ns/web:abc docker compose config | grep -E "image: (reg|deepseek)"
```
Expected: `DEFAULT_OK`；替换后 backend/migrate 显示 `reg.example.com/ns/be:abc`，web 显示 `reg.example.com/ns/web:abc`；不设变量时仍为 `:local`。

- [x] **Step 2: 在 `.env.example` 增加 ACR 非敏感项**

在 `APP_TIMEZONE` 之后追加：

```dotenv
# ===== 阿里云 ACR（CI/CD 部署脚本在服务器上读取，与 GitHub Secrets 一致）=====
ACR_REGISTRY=
ACR_NAMESPACE=
```

- [x] **Step 3: 写 `deploy/remote-deploy.sh`**

要求（实现者按此写，变量名与退出码必须一致）：

```bash
#!/usr/bin/env bash
set -euo pipefail
TAG="${1:?usage: remote-deploy.sh <image-tag>}"
cd "$(dirname "$0")"
set -a; . ./.env; set +a
: "${ACR_REGISTRY:?ACR_REGISTRY missing in .env}"
: "${ACR_NAMESPACE:?ACR_NAMESPACE missing in .env}"
BACKEND_REPO="${BACKEND_REPO:-deepseek-chat-backend}"
WEB_REPO="${WEB_REPO:-deepseek-chat-web}"
PREV_TAG=""
if [ -f .image_tag ]; then PREV_TAG="$(tr -d '[:space:]' < .image_tag)"; fi
export BACKEND_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$BACKEND_REPO:$TAG"
export WEB_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$WEB_REPO:$TAG"

health() {
  for _ in $(seq 1 24); do
    if curl -fsS http://127.0.0.1/api/health >/dev/null 2>&1; then return 0; fi
    sleep 5
  done
  return 1
}

deploy() {
  docker compose pull backend migrate web || return 1
  docker compose up -d --no-build --remove-orphans || return 1
}

if deploy && health; then
  echo "$TAG" > .image_tag
  echo "deployed $TAG"
  exit 0
fi

echo "deploy of $TAG failed" >&2
if [ -n "$PREV_TAG" ]; then
  echo "rolling back to $PREV_TAG" >&2
  export BACKEND_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$BACKEND_REPO:$PREV_TAG"
  export WEB_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$WEB_REPO:$PREV_TAG"
  if deploy && health; then echo "rolled back to $PREV_TAG" >&2
  else echo "rollback to $PREV_TAG failed; manual action required" >&2; fi
fi
exit 1
```

> 注：`deploy` 函数里 `docker compose pull` 或 `up` 非 0 会因 `set -e` 让 `if deploy && health` 的 `deploy` 返回非 0 而进入失败分支（在 `if` 条件中不会直接中止脚本）。首次无 `.image_tag` 时 `PREV_TAG` 为空，只退出 1。`.image_tag` 只在成功后写入。脚本需 `chmod +x`。

- [x] **Step 4: 用 stub 脚本本地验证 `remote-deploy.sh` 行为（不接触真实 Docker）**

在临时目录创建 stub `docker` 与 `curl`（放在 `PATH` 前面），分别模拟：
1. `pull`/`up`/健康检查都成功 → 退出 0，`.image_tag` 写入 `<TAG>`；
2. `up` 失败、无 `.image_tag` → 退出 1，不出现旧 tag 拉取；
3. `up` 成功但健康检查失败、已有 `.image_tag=old` → 第二次 `pull` 使用 `old` tag，最终退出 1，`.image_tag` 仍为 `old`；
4. 缺少 `ACR_REGISTRY` → 立即退出非 0。
记录命令与输出（作为验证证据）；不要把 stub 文件提交进仓库（可放 `/tmp/` 或 `deploy/tests/` 仅本地）。
另运行 `bash -n deploy/remote-deploy.sh` 通过。

- [x] **Step 5: 写 `.github/workflows/ci-cd.yml`**

```yaml
name: CI/CD

on:
  pull_request:
    branches: [main]
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: ci-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  backend-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: astral-sh/setup-uv@v6
        with:
          enable-cache: true
      - run: cd backend && uv sync --frozen && uv run pytest -q
  frontend-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 12.3.4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
          cache-dependency-path: frontend/pnpm-lock.yaml
      - run: cd frontend && pnpm install --frozen-lockfile && pnpm test && pnpm type-check && pnpm build

  build-push:
    needs: [backend-test, frontend-test]
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        with:
          registry: ${{ secrets.ACR_REGISTRY }}
          username: ${{ secrets.ACR_USERNAME }}
          password: ${{ secrets.ACR_PASSWORD }}
      - uses: docker/build-push-action@v6
        with:
          context: ./backend
          platforms: linux/amd64
          push: true
          tags: |
            ${{ secrets.ACR_REGISTRY }}/${{ secrets.ACR_NAMESPACE }}/deepseek-chat-backend:${{ github.sha }}
            ${{ secrets.ACR_REGISTRY }}/${{ secrets.ACR_NAMESPACE }}/deepseek-chat-backend:latest
          cache-from: type=gha
          cache-to: type=gha,mode=max
      - uses: docker/build-push-action@v6
        with:
          context: ./frontend
          platforms: linux/amd64
          push: true
          tags: |
            ${{ secrets.ACR_REGISTRY }}/${{ secrets.ACR_NAMESPACE }}/deepseek-chat-web:${{ github.sha }}
            ${{ secrets.ACR_REGISTRY }}/${{ secrets.ACR_NAMESPACE }}/deepseek-chat-web:latest
          cache-from: type=gha
          cache-to: type=gha,mode=max

  deploy:
    needs: build-push
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    concurrency:
      group: production-deploy
      cancel-in-progress: false
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
      - name: Configure SSH
        env:
          SSH_KEY: ${{ secrets.ECS_SSH_KEY }}
          KNOWN_HOSTS: ${{ secrets.ECS_SSH_KNOWN_HOSTS }}
        run: |
          mkdir -p ~/.ssh && chmod 700 ~/.ssh
          printf '%s\n' "$SSH_KEY" > ~/.ssh/deploy_key && chmod 600 ~/.ssh/deploy_key
          printf '%s\n' "$KNOWN_HOSTS" > ~/.ssh/known_hosts && chmod 644 ~/.ssh/known_hosts
      - name: Upload compose and deploy script
        env:
          HOST: ${{ secrets.ECS_HOST }}
          USER: ${{ secrets.ECS_USER }}
          DIR: ${{ secrets.ECS_DEPLOY_DIR }}
        run: |
          scp -i ~/.ssh/deploy_key -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=15 \
            docker-compose.yml deploy/remote-deploy.sh "$USER@$HOST:$DIR/"
      - name: Login to ACR on server
        env:
          HOST: ${{ secrets.ECS_HOST }}
          USER: ${{ secrets.ECS_USER }}
          REGISTRY: ${{ secrets.ACR_REGISTRY }}
          ACR_USER: ${{ secrets.ACR_USERNAME }}
          ACR_PASSWORD: ${{ secrets.ACR_PASSWORD }}
        run: |
          printf '%s' "$ACR_PASSWORD" | ssh -i ~/.ssh/deploy_key -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=15 \
            "$USER@$HOST" "docker login '$REGISTRY' -u '$ACR_USER' --password-stdin"
      - name: Deploy
        env:
          HOST: ${{ secrets.ECS_HOST }}
          USER: ${{ secrets.ECS_USER }}
          DIR: ${{ secrets.ECS_DEPLOY_DIR }}
        run: |
          ssh -i ~/.ssh/deploy_key -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=15 \
            "$USER@$HOST" "cd '$DIR' && bash remote-deploy.sh '${{ github.sha }}'"
      - name: Cleanup SSH key
        if: always()
        run: rm -f ~/.ssh/deploy_key
```

> 实现注意：`backend-test` 的测试不需要真实 `APP_MASTER_KEY`（`conftest.py` 提供固定测试密钥与 sqlite）；`setup-uv`、`pnpm/action-setup` 等 Action 版本按实际可用版本锁定（可改为 commit SHA，以满足“尽量固定版本”的设计要求，至少使用主版本标签）。若 `pnpm/action-setup` 与 `corepack` 冲突，删除其中一种。

- [x] **Step 6: 校验工作流与脚本**

Run:
```bash
python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/ci-cd.yml')); print('YAML_OK')" 2>&1 || echo "PyYAML unavailable"
command -v actionlint >/dev/null && actionlint .github/workflows/ci-cd.yml || echo "actionlint not installed (skipped)"
bash -n deploy/remote-deploy.sh && echo "SH_OK"
```
Expected: `YAML_OK`（或说明无 PyYAML）、`SH_OK`；actionlint 不可用时明确记录跳过原因。

- [x] **Step 7: 更新 `README.md` 增加 CI/CD 章节**

内容：触发规则（PR/合并 main）、Jobs 顺序、GitHub Secrets 清单（`ACR_REGISTRY`、`ACR_NAMESPACE`、`ACR_USERNAME`、`ACR_PASSWORD`、`ECS_HOST`、`ECS_USER`、`ECS_SSH_KEY`、`ECS_SSH_KNOWN_HOSTS`、`ECS_DEPLOY_DIR`）、ECS 一次性准备（Docker + compose v2、部署用户 docker 组、非 git 部署目录、`.env` 含 `ACR_REGISTRY`/`ACR_NAMESPACE`、放行 80、生成专用 SSH 密钥并 `ssh-keyscan -H <IP>` 得到 known_hosts、Actions 已启用）、首次部署无自动回滚说明、回滚只恢复镜像不回退迁移、排障（`docker compose ps -a`、`docker compose logs migrate`、`.image_tag`、`docker login` 凭据过期时重新登录）。

- [x] **Step 8: 提交**

```bash
git add docker-compose.yml .env.example deploy/remote-deploy.sh .github/workflows/ci-cd.yml README.md \
        docs/superpowers/plans/2026-12-21-cicd-pipeline.md
git commit -m "feat(deploy): add GitHub Actions CI/CD pipeline (ACR + SSH deploy)

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 验证清单（Task 结束后）

- `docker compose config -q` 通过；默认镜像名为 `:local`，用 `BACKEND_IMAGE`/`WEB_IMAGE` 覆盖生效。
- `bash -n deploy/remote-deploy.sh` 通过；stub 验证 4 种路径（成功写 tag、失败无旧 tag、失败有旧 tag 回滚、缺变量报错）。
- workflow YAML 可解析（PyYAML）；条件表达式：PR 下 `build-push`/`deploy` 被跳过。
- README CI/CD 章节完整。
- 真实 ECS/ACR 端到端：需用户配置 Secrets 后合入 main 触发一次（写入 README，本地标记为“需用户手动验证”）。
