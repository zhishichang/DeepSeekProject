from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from app.chat.service import ServiceError, prepare_generation, stream_generation
from app.deps import CurrentUser, DbSessionDep, SettingsDep
from app.schemas import SendMessageIn

router = APIRouter(prefix="/api/conversations", tags=["messages"])


@router.post("/{conversation_id}/messages")
async def send_message(
    conversation_id: str,
    body: SendMessageIn,
    request: Request,
    user: CurrentUser,
    db: DbSessionDep,
    settings: SettingsDep,
):
    try:
        prepared = await prepare_generation(db, user, settings, conversation_id, body)
    except ServiceError as e:
        return JSONResponse(status_code=e.status, content={"detail": e.detail, **(e.extra or {})})
    return StreamingResponse(
        stream_generation(settings, prepared, request.app.state.sessionmaker),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
