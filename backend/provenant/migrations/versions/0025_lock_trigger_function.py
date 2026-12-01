"""Lock down the append-only trigger function: a fixed search_path, and nobody but its owner may execute it.

Triggers keep firing: Postgres checks EXECUTE when a trigger is created, not when it fires. Supabase grants EXECUTE on
new functions in `public` to its API roles when `postgres` creates them, so those are revoked by name where they exist.

Revision ID: 0025
Revises: 0024
"""
import sqlalchemy as sa
from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None

FUNCTION = "provenant_forbid_mutation()"
API_ROLES = ("anon", "authenticated", "service_role")


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(f"ALTER FUNCTION {FUNCTION} SET search_path = pg_catalog")
    op.execute(f"REVOKE EXECUTE ON FUNCTION {FUNCTION} FROM PUBLIC")
    existing = {r for (r,) in op.get_bind().execute(sa.text("SELECT rolname FROM pg_roles"))}
    for role in API_ROLES:
        if role in existing:
            op.execute(f"REVOKE EXECUTE ON FUNCTION {FUNCTION} FROM {role}")


def downgrade() -> None:
    """Back to the Postgres defaults. Grants a host made to its own roles are not restored."""
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(f"GRANT EXECUTE ON FUNCTION {FUNCTION} TO PUBLIC")
    op.execute(f"ALTER FUNCTION {FUNCTION} RESET search_path")
