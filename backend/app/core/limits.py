"""A cap on request bodies.

FastAPI reads an upload before it checks who is asking, so the cap sits in front of everything.
"""

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.errors import error_response

# Room for a 5 MB CSV and for 10,000 fills as JSON.
MAX_BODY_BYTES = 8 * 1024 * 1024


class BodyTooLarge(HTTPException):
    # An HTTPException, because FastAPI turns anything else raised while reading into a 400.
    def __init__(self) -> None:
        super().__init__(status_code=413)


def body_too_large_response() -> JSONResponse:
    return error_response(413, "request_too_large", "The request body is too large")


def handle_body_too_large(request: Request, error: BodyTooLarge) -> JSONResponse:
    return body_too_large_response()


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp, max_bytes: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        declared = dict(scope["headers"]).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > self.max_bytes:
            await body_too_large_response()(scope, receive, send)
            return
        received = 0

        # Counted as well, since a chunked request declares no length.
        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > self.max_bytes:
                raise BodyTooLarge
            return message

        await self.app(scope, limited_receive, send)
