#!/bin/sh
set -eu

# 等待 MySQL 真正可连接（覆盖宿主机重启后 compose 不按 depends_on 排序的窗口）
python - <<'PY'
import os
import sys
import time
from urllib.parse import unquote, urlsplit

import pymysql

url = os.environ.get("DATABASE_URL", "")
if not url.startswith("mysql"):
    sys.exit(0)

u = urlsplit(url)
host = u.hostname or "mysql"
port = u.port or 3306
user = unquote(u.username or "")
password = unquote(u.password or "")
database = u.path.lstrip("/") or None
deadline = time.monotonic() + 60
while True:
    try:
        conn = pymysql.connect(
            host=host,
            port=port,
            user=user,
            password=password,
            database=database,
            connect_timeout=2,
        )
        conn.close()
        sys.exit(0)
    except pymysql.MySQLError as e:
        if time.monotonic() >= deadline:
            print(f"MySQL {host}:{port} 未就绪，退出: {e}", file=sys.stderr)
            sys.exit(1)
        time.sleep(2)
PY

exec "$@"
