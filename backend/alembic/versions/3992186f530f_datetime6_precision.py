"""datetime6 precision

Revision ID: 3992186f530f
Revises: d359bb76b045
Create Date: 2026-12-19 11:40:32.895444

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import mysql


# revision identifiers, used by Alembic.
revision: str = '3992186f530f'
down_revision: Union[str, Sequence[str], None] = 'd359bb76b045'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """MySQL DATETIME(0) 截断微秒导致 user/assistant 同秒乱序，改为 DATETIME(6) 保留微秒精度。"""
    _alter(fsp=6)


def downgrade() -> None:
    _alter(fsp=0)


_COLUMNS = [
    ("users", "created_at"),
    ("users", "last_seen_at"),
    ("browser_sessions", "expires_at"),
    ("conversations", "created_at"),
    ("conversations", "updated_at"),
    ("messages", "created_at"),
]


def _alter(fsp: int) -> None:
    if op.get_bind().dialect.name != "mysql":
        return
    dt = sa.DateTime().with_variant(mysql.DATETIME(fsp=fsp), "mysql")
    for table, col in _COLUMNS:
        op.alter_column(table, col, existing_type=dt, type_=dt, existing_nullable=False)
