#!/bin/sh
set -eu

# 等待 MySQL 端口可连接（覆盖宿主机重启后 compose 不按 depends_on 排序的窗口）
python - <<'PY'
import os
import socket
import sys
import time
from urllib.parse import urlsplit

url = os.environ.get("DATABASE_URL", "")
if not url.startswith("mysql"):
    sys.exit(0)

u = urlsplit(url)
host = u.hostname or "mysql"
port = u.port or 3306
deadline = time.monotonic() + 60
while True:
    try:
        with socket.create_connection((host, port), timeout=2):
            sys.exit(0)
    except OSError:
        if time.monotonic() >= deadline:
            print(f"MySQL {host}:{port} 未就绪，退出", file=sys.stderr)
            sys.exit(1)
        time.sleep(2)
PY

exec "$@"
