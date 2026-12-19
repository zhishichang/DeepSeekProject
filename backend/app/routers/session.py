from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete

from app.deepseek import fetch_balance
from app.deps import (
    COOKIE_NAME,
    DbSessionDep,
    SettingsDep,
    clear_uid_cookie,
    get_optional_user,
    set_uid_cookie,
)
from app.db import utcnow
from app.models import BrowserSession, User
from app.schemas import BalanceOut, SessionOut, SessionStartIn
from app.security import decrypt_key, encrypt_key, hash_key, new_token

router = APIRouter(prefix="/api/session", tags=["session"])


@router.get("", response_model=SessionOut)
async def get_session(
    request: Request,
    response: Response,
    db: DbSessionDep,
    settings: SettingsDep,
    user: User | None = Depends(get_optional_user),
):
    if user is None:
        return SessionOut(authenticated=False, balance=None)
    api_key = decrypt_key(user.api_key_encrypted, settings.master_key_bytes())
    status, balance = await fetch_balance(api_key, settings.deepseek_base_url)
    if status == 200 and balance is not None:
        return SessionOut(authenticated=True, balance=[BalanceOut(**b) for b in balance])
    return SessionOut(authenticated=True, balance=None)


@router.post("", response_model=SessionOut)
async def create_session(
    body: SessionStartIn,
    response: Response,
    db: DbSessionDep,
    settings: SettingsDep,
):
    key = body.api_key.strip()
    if len(key) < 8 or len(key) > 512:
        raise HTTPException(status_code=400, detail="invalid_key_format")
    status, balance = await fetch_balance(key, settings.deepseek_base_url)
    if status == 401:
        raise HTTPException(status_code=400, detail="invalid_key")
    if status != 200:
        raise HTTPException(status_code=502, detail="upstream_unavailable")
    now = utcnow()
    uid = hash_key(key)
    user = await db.get(User, uid)
    if user is None:
        db.add(
            User(
                id=uid,
                api_key_encrypted=encrypt_key(key, settings.master_key_bytes()),
                created_at=now,
                last_seen_at=now,
            )
        )
    else:
        user.last_seen_at = now
    await db.flush()
    token = new_token()
    db.add(
        BrowserSession(
            token_hash=hash_key(token),
            user_id=uid,
            expires_at=now + timedelta(days=settings.session_ttl_days),
        )
    )
    await db.commit()
    set_uid_cookie(response, token, settings)
    return SessionOut(authenticated=True, balance=[BalanceOut(**b) for b in (balance or [])])


@router.delete("", status_code=204)
async def delete_session(request: Request, db: DbSessionDep):
    token = request.cookies.get(COOKIE_NAME)
    if token:
        await db.execute(delete(BrowserSession).where(BrowserSession.token_hash == hash_key(token)))
        await db.commit()
    resp = Response(status_code=204)
    clear_uid_cookie(resp)
    return resp
