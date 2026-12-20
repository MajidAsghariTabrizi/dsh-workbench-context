from subscriptions import can_access as permitted


def access(subscription):
    return "granted" if permitted(subscription) else "denied"
