"""Shared SQLite transaction helper."""

from __future__ import annotations

import itertools
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager

_SAVEPOINT_SEQ = itertools.count(1)


@contextmanager
def db_tx(conn: sqlite3.Connection) -> Iterator[None]:
    """Run a block inside an atomic SQLite transaction or nested savepoint."""
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield
            conn.execute("COMMIT")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        return

    sp_name = f"tx_{next(_SAVEPOINT_SEQ)}"
    conn.execute(f"SAVEPOINT {sp_name}")
    try:
        yield
        conn.execute(f"RELEASE SAVEPOINT {sp_name}")
    except BaseException:
        if conn.in_transaction:
            conn.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
            conn.execute(f"RELEASE SAVEPOINT {sp_name}")
        raise
