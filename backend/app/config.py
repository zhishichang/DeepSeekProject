import base64

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "mysql+aiomysql://root:root@127.0.0.1:3307/deepseek_chat"
    app_master_key: str = ""
    deepseek_base_url: str = "https://api.deepseek.com"
    cookie_secure: bool = False
    app_timezone: str = "Asia/Shanghai"
    session_ttl_days: int = 30
    max_conversations: int = 200
    user_message_limit: int = 32768

    def master_key_bytes(self) -> bytes:
        raw = base64.b64decode(self.app_master_key)
        if len(raw) != 32:
            raise ValueError("APP_MASTER_KEY 必须是 32 字节的 base64")
        return raw
