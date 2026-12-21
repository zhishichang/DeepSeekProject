from datetime import datetime

from pydantic import BaseModel, ConfigDict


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


class ConversationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    created_at: datetime
    updated_at: datetime


class ConversationPatchIn(BaseModel):
    title: str


class MessageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    role: str
    content: str
    reasoning_content: str | None
    meta: dict | None
    created_at: datetime


class ConversationItemsOut(BaseModel):
    items: list[ConversationOut]


class MessageItemsOut(BaseModel):
    items: list[MessageOut]


class SendMessageIn(BaseModel):
    content: str | None = None
    model: str = "deepseek-flash"
    thinking: bool = False
    web_search: bool = False
    regenerate: bool = False
