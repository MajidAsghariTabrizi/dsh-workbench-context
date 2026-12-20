def can_access(subscription):
    return len(subscription["items"]) > 0 and subscription["paid"] is True
