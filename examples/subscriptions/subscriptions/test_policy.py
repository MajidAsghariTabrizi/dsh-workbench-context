from .policy import can_access


def test_can_access_requires_an_item_and_payment():
    assert can_access({"items": ["book"], "paid": True}) is True
    assert can_access({"items": ["book"], "paid": False}) is False
    assert can_access({"items": [], "paid": True}) is False
