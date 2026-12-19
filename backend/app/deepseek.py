from typing import TypedDict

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
