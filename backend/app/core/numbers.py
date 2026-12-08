from decimal import Decimal


def plain_decimal(value: Decimal) -> str:
    """The exact value, without exponent notation or trailing zeros."""
    written = format(value, "f")
    return written.rstrip("0").rstrip(".") if "." in written else written
