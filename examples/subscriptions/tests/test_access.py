from app.access import access


def test_grants_a_paid_subscription_with_an_item():
    assert access({"items": ["book"], "paid": True}) == "granted"


def test_denies_a_subscription_that_has_not_been_paid_for():
    assert access({"items": ["book"], "paid": False}) == "denied"


if __name__ == "__main__":
    import sys

    failures = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
            except AssertionError:
                print("FAIL " + name)
                failures += 1
    if failures:
        print(str(failures) + " test(s) failed")
        sys.exit(1)
    print("ok: access() behavior as expected")
