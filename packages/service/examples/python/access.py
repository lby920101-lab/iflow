#!/usr/bin/env python3
"""P6 验收示例（Python，只依赖标准库）：「仅凭 token 建频道 → 发消息 → 查预算」。

用法：
    IFLOW_API_URL=http://127.0.0.1:41234 \\
    IFLOW_TOKEN=iflow_xxx_yyy \\
    python packages/service/examples/python/access.py

token 需要 read + write scope；脚本不打印 token，失败时只打印状态码与错误体。
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from typing import Any


def _config() -> tuple[str, str]:
    base = os.environ.get("IFLOW_API_URL", "")
    if not base and os.environ.get("IFLOW_PORT"):
        base = f"http://127.0.0.1:{os.environ['IFLOW_PORT']}"
    token = os.environ.get("IFLOW_TOKEN") or os.environ.get("IFLOW_API_TOKEN") or ""
    if not base or not token:
        print(
            "用法: IFLOW_API_URL=http://127.0.0.1:<port> IFLOW_TOKEN=iflow_<prefix>_<secret> python access.py",
            file=sys.stderr,
        )
        raise SystemExit(2)
    return base.rstrip("/"), token


BASE_URL, TOKEN = _config()


def call(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(BASE_URL + path, data=data, method=method)
    request.add_header("Authorization", f"Bearer {TOKEN}")
    request.add_header("Accept", "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            text = response.read().decode("utf-8")
            return json.loads(text) if text else None
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"{method} {path} -> HTTP {error.code}: {detail}") from error


def main() -> None:
    whoami = call("GET", "/v1/ext/whoami")
    channel = call(
        "POST",
        "/v1/ext/channels",
        {"name": f"third-party-{int(time.time())}", "topic": "P6 验收：Python 脚本创建"},
    )
    sent = call(
        "POST",
        f"/v1/ext/channels/{channel['id']}/messages",
        {"body": "来自 Python 脚本的问候；构建完成，请验收。"},
    )
    budgets = call("GET", "/v1/ext/budgets")
    print(
        json.dumps(
            {
                "project": whoami["project"],
                "scopes": whoami["scopes"],
                "channel": {"id": channel["id"], "name": channel["name"]},
                "message": {"id": sent["message"]["id"], "seq": sent["message"]["seq"]},
                "budgets": budgets["items"],
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1) from error
