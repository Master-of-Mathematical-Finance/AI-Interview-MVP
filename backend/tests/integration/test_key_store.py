from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.key_store import SqlKeyStore
from tests.integration.conftest import make_user


async def test_a_student_has_one_key_which_can_be_replaced_and_deleted(db: AsyncSession) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    bob = await make_user(db, "bob@mail.utoronto.ca")
    store = SqlKeyStore(db)
    assert await store.get(user_id=alice) is None

    first = await store.save(user_id=alice, encrypted_key="v1:Zmlyc3Q=", last_four="wxyz")
    assert (first.encrypted_key, first.last_four) == ("v1:Zmlyc3Q=", "wxyz")
    await store.save(user_id=bob, encrypted_key="v1:Ym9i", last_four="abcd")
    await db.execute(text("update public.openai_keys set saved_at = now() - interval '1 day'"))
    second = await store.save(user_id=alice, encrypted_key="v1:c2Vjb25k", last_four="1234")
    assert await store.get(user_id=alice) == second
    # Each ends its transaction, so none is held open while OpenAI is asked.
    assert not db.in_transaction()
    assert second.saved_at == first.saved_at  # the time of this save (one transaction here)

    await store.delete(user_id=alice, encrypted_key="v1:Zmlyc3Q=")
    assert await store.get(user_id=alice) == second  # replaced meanwhile: it stays
    await store.delete(user_id=alice, encrypted_key="v1:c2Vjb25k")
    assert await store.get(user_id=alice) is None

    # Each student's own, and nobody else's.
    await store.save(user_id=alice, encrypted_key="v1:c2Vjb25k", last_four="1234")
    await store.delete(user_id=bob, encrypted_key="v1:c2Vjb25k")
    assert await store.get(user_id=alice)
    await store.delete(user_id=alice)
    assert await store.get(user_id=bob)
    await store.delete(user_id=bob)
    assert await store.get(user_id=bob) is None
