import json
from typing import AsyncIterator, TypedDict

import httpx

BalanceInfo = TypedDict("BalanceInfo", {"currency": str, "total_balance": str})


async def fetch_balance(api_key: str, base_url: str) -> tuple[int, list[BalanceInfo] | None]:
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.get(
                f"{base_url}/user/balance",
                headers={"Authorization": f"Bearer {api_key}"},
            )
    except httpx.HTTPError:
        return 0, None
    if resp.status_code != 200:
        return resp.status_code, None
    try:
        infos = resp.json().get("balance_infos") or []
    except ValueError:
        return 0, None
    balance: list[BalanceInfo] = [
        {
            "currency": b.get("currency", "CNY"),
            "total_balance": b.get("total_balance", "0.00"),
        }
        for b in infos
    ]
    return 200, balance


class UpstreamStatusError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


async def open_chat_stream(api_key: str, base_url: str, body: dict) -> AsyncIterator[str]:
    async with httpx.AsyncClient(timeout=httpx.Timeout(connect=10.0, read=None, write=30.0, pool=10.0)) as c:
        async with c.stream(
            "POST",
            f"{base_url}/chat/completions",
            json=body,
            headers={"Authorization": f"Bearer {api_key}"},
        ) as resp:
            if resp.status_code != 200:
                raw = await resp.aread()
                msg = raw.decode("utf-8", "replace")[:500]
                try:
                    data = json.loads(raw)
                    msg = data["error"]["message"]
                except Exception:
                    pass
                raise UpstreamStatusError(resp.status_code, msg)
            async for line in resp.aiter_lines():
                yield line
