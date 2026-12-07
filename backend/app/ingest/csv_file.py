"""The parts of reading an upload that are the same for every exchange."""

import csv
import io
from dataclasses import dataclass

from app.core.errors import ApiError

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_ROWS = 10_000


@dataclass(frozen=True)
class CsvRow:
    line: int
    # None when the row does not have one value per header.
    values: dict[str, str] | None


def invalid_csv(message: str) -> ApiError:
    return ApiError(422, "invalid_csv", message, fields={"file": message})


def read_rows(content: bytes, columns: tuple[str, ...]) -> list[CsvRow]:
    """The data rows of a file that has at least these columns. Extra columns are ignored."""
    if len(content) > MAX_FILE_BYTES:
        raise ApiError(413, "file_too_large", "The file is larger than 5 MB")
    try:
        # utf-8-sig drops the byte order mark that spreadsheet programs add.
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise invalid_csv("The file is not UTF-8 text") from None

    reader = csv.DictReader(io.StringIO(text, newline=""), strict=True)
    rows: list[CsvRow] = []
    try:
        if reader.fieldnames is None:
            raise invalid_csv("The file is empty")
        missing = [column for column in columns if column not in reader.fieldnames]
        if missing:
            raise invalid_csv(f"Missing columns: {', '.join(missing)}")
        for record in reader:
            if len(rows) == MAX_ROWS:
                raise ApiError(422, "too_many_rows", f"The file has more than {MAX_ROWS} rows")
            # DictReader files surplus values under None, and gives None for absent ones.
            complete = None not in record and None not in record.values()
            rows.append(CsvRow(reader.line_num, record if complete else None))
    except csv.Error:
        raise invalid_csv("The file is not valid CSV") from None
    return rows
