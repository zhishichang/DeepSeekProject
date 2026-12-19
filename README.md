# DeepSeek 聊天助手网页端

用户自带 DeepSeek API Key 即可使用的类 DeepSeek 聊天助手：多轮对话、SSE 流式输出、深度思考、联网搜索，聊天历史保存在 MySQL。

## 目录

- `backend/` — FastAPI + SQLAlchemy 2 async + Alembic + MySQL 8（uv 管理）
- `frontend/` — Vue 3 + TypeScript + Tailwind CSS v4 + Vite（pnpm 管理）
- `docs/superpowers/` — 设计规格、实现计划与实现步骤

## 本地开发

1. 启动 MySQL（映射到宿主 3307 端口，库名 `deepseek_chat`）：

   ```bash
   docker compose up -d mysql
   ```

2. 配置后端环境变量：

   ```bash
   cd backend
   cp .env.example .env
   # 生成主密钥并填入 .env 的 APP_MASTER_KEY
   python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"
   ```

3. 启动后端：

   ```bash
   cd backend
   uv sync
   uv run alembic upgrade head
   uv run uvicorn app.main:app --reload --port 8000
   ```

4. 启动前端：

   ```bash
   cd frontend
   pnpm install
   pnpm dev
   ```
