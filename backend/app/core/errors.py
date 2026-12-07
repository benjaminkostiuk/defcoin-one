"""The one error shape: { "error": { "code", "message", "fields" } }."""

import logging
from collections.abc import Mapping
from http import HTTPStatus
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.exc import DBAPIError, InterfaceError, OperationalError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError
from starlette.exceptions import HTTPException

from app.db.session import DatabaseNotConfigured

logger = logging.getLogger(__name__)


class ErrorDetail(BaseModel):
    code: str
    message: str
    fields: dict[str, str] | None = None


class ErrorResponse(BaseModel):
    error: ErrorDetail


def error_responses(*status_codes: int) -> dict[int | str, dict[str, Any]]:
    """The `responses` argument that documents the shared shape for these statuses."""
    return {status_code: {"model": ErrorResponse} for status_code in status_codes}


class ApiError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        headers: Mapping[str, str] | None = None,
        fields: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.headers = headers
        self.fields = fields


def error_response(
    status_code: int,
    code: str,
    message: str,
    *,
    fields: dict[str, str] | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    body = ErrorResponse(error=ErrorDetail(code=code, message=message, fields=fields))
    return JSONResponse(body.model_dump(), status_code=status_code, headers=headers)


def handle_api_error(request: Request, error: ApiError) -> JSONResponse:
    return error_response(
        error.status_code, error.code, error.message, fields=error.fields, headers=error.headers
    )


def handle_http_error(request: Request, error: HTTPException) -> JSONResponse:
    code = HTTPStatus(error.status_code).name.lower()
    return error_response(error.status_code, code, str(error.detail), headers=error.headers)


def handle_validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
    # FastAPI's own handler echoes the submitted values, which may include a password.
    fields: dict[str, str] = {}
    for problem in error.errors():
        if problem["type"] == "json_invalid":
            return error_response(422, "invalid_request", "The body is not valid JSON")
        location = problem["loc"]
        name = ".".join(str(part) for part in location[1:]) or str(location[0])
        fields[name] = problem["msg"]
    return error_response(422, "invalid_request", "The request is not valid", fields=fields)


def handle_database_not_configured(request: Request, error: DatabaseNotConfigured) -> JSONResponse:
    return error_response(503, "database_unavailable", "The database is not configured")


def handle_database_down(request: Request, error: Exception) -> JSONResponse:
    reason = error.orig if isinstance(error, DBAPIError) else error
    logger.warning("Database request failed: %s: %s", type(reason).__name__, reason)
    return error_response(503, "database_unavailable", "The database is unavailable")


def handle_unexpected_error(request: Request, error: Exception) -> JSONResponse:
    # The server still logs the traceback. The caller learns nothing about it.
    return error_response(
        500, "internal_error", "Something went wrong", headers={"Cache-Control": "no-store"}
    )


def register_error_handlers(app: FastAPI) -> None:
    app.exception_handler(ApiError)(handle_api_error)
    app.exception_handler(HTTPException)(handle_http_error)
    app.exception_handler(RequestValidationError)(handle_validation_error)
    app.exception_handler(DatabaseNotConfigured)(handle_database_not_configured)
    for database_error in (OperationalError, InterfaceError, PoolTimeoutError):
        app.exception_handler(database_error)(handle_database_down)
    app.exception_handler(Exception)(handle_unexpected_error)
