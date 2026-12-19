from pydantic import BaseModel


class SessionStartIn(BaseModel):
    api_key: str


class BalanceOut(BaseModel):
    currency: str
    total_balance: str


class SessionOut(BaseModel):
    authenticated: bool
    balance: list[BalanceOut] | None


class DetailOut(BaseModel):
    detail: str
