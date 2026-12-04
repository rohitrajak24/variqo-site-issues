"""Official Meta WhatsApp Cloud API HTTP client (stdlib-only, zero BSP fees)."""

from __future__ import annotations

import http.client
import json
import time
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from http import HTTPStatus
from typing import Any

from .formatter import DocumentAttachment, build_meta_template_body

GRAPH_BASE_URL = "https://graph.facebook.com"
TOKEN_ENV = "META_WHATSAPP_ACCESS_TOKEN"
PHONE_ID_ENV = "META_WHATSAPP_PHONE_NUMBER_ID"
API_VERSION_ENV = "META_WHATSAPP_API_VERSION"


class MetaApiError(RuntimeError):
    """Raised when Meta Cloud API credentials are missing or a request fails cleanly."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        error_code: int | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code


@dataclass(frozen=True, slots=True)
class MetaCredentials:
    """Meta Cloud API credentials; `repr` masks the bearer token."""

    access_token: str = field(repr=False)
    phone_number_id: str
    api_version: str = "v21.0"


@dataclass(frozen=True, slots=True)
class SendResult:
    """Outcome of one Meta Cloud API message or group request."""

    ok: bool
    http_status: int
    meta_message_id: str | None
    error_detail: str | None
    response_body: dict[str, Any]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow HTTP redirects that could forward Authorization headers."""

    def redirect_request(self, *args: object, **kwargs: object) -> None:
        return None


def default_opener() -> urllib.request.OpenerDirector:
    """HTTP opener with no redirect following and no implicit env proxy."""
    return urllib.request.build_opener(_NoRedirect(), urllib.request.ProxyHandler({}))


def credentials_from_env(
    environ: Mapping[str, str], *, default_api_version: str = "v21.0"
) -> MetaCredentials:
    """Read Meta Cloud API credentials from environment variables."""
    token = environ.get(TOKEN_ENV, "").strip()
    phone_id = environ.get(PHONE_ID_ENV, "").strip()
    version = environ.get(API_VERSION_ENV, default_api_version).strip() or default_api_version
    if not token:
        raise MetaApiError(f"{TOKEN_ENV} is not set")
    if not phone_id:
        raise MetaApiError(f"{PHONE_ID_ENV} is not set")
    return MetaCredentials(access_token=token, phone_number_id=phone_id, api_version=version)


def _decode_json_bytes(raw: bytes) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8", errors="replace"))
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _extract_error(body: Mapping[str, Any], status_code: int) -> tuple[int | None, str]:
    err = body.get("error")
    if isinstance(err, Mapping):
        code = err.get("code")
        msg = err.get("message") or f"HTTP {status_code}"
        return (int(code) if isinstance(code, int) else None), str(msg)
    return None, f"HTTP {status_code}"


class MetaCloudClient:
    """Direct HTTPS client for Meta WhatsApp Cloud API (1-to-1 and OBA Groups API)."""

    def __init__(
        self,
        credentials: MetaCredentials,
        *,
        base_url: str = GRAPH_BASE_URL,
        timeout_s: float = 20.0,
        max_retries: int = 3,
        opener: urllib.request.OpenerDirector | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._creds = credentials
        self._base = f"{base_url.rstrip('/')}/{credentials.api_version}/{credentials.phone_number_id}"
        self._timeout_s = timeout_s
        self._max_retries = max(1, max_retries)
        self._opener = opener or default_opener()
        self._sleep = sleep

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self._creds.access_token}",
            "Content-Type": "application/json",
            "User-Agent": "variqo-whatsapp-ops/1.0",
        }

    def _request_raw(
        self,
        method: str,
        suffix: str,
        *,
        data: bytes | None,
        headers: dict[str, str],
    ) -> tuple[int, dict[str, Any]]:
        url = f"{self._base}/{suffix.lstrip('/')}"
        last_err: Exception | None = None
        for attempt in range(self._max_retries):
            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            try:
                with self._opener.open(req, timeout=self._timeout_s) as resp:
                    return int(resp.status), _decode_json_bytes(resp.read())
            except urllib.error.HTTPError as exc:
                parsed = _decode_json_bytes(exc.read())
                if exc.code < HTTPStatus.INTERNAL_SERVER_ERROR:
                    return int(exc.code), parsed
                last_err = exc
            except (urllib.error.URLError, TimeoutError, http.client.HTTPException, OSError) as exc:
                last_err = exc

            if attempt + 1 < self._max_retries:
                self._sleep(float(2**attempt))

        raise MetaApiError(f"Meta Cloud API request failed after retries: {last_err}")

    def _request_json(
        self, method: str, suffix: str, body: Mapping[str, Any] | None = None
    ) -> tuple[int, dict[str, Any]]:
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        return self._request_raw(method, suffix, data=data, headers=self._headers())

    def upload_media(
        self,
        file_bytes: bytes,
        *,
        mime_type: str = "application/pdf",
        filename: str = "report.pdf",
    ) -> str:
        """Upload a private PDF/media file to Meta `/media` and return its `media_id`."""
        boundary = f"----VariqoWaBoundary{uuid.uuid4().hex}"
        safe_name = filename.replace('"', "")
        parts = [
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="messaging_product"\r\n\r\n'
            "whatsapp\r\n",
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="type"\r\n\r\n'
            f"{mime_type}\r\n",
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{safe_name}"\r\n'
            f"Content-Type: {mime_type}\r\n\r\n",
        ]
        body = (
            parts[0].encode("utf-8")
            + parts[1].encode("utf-8")
            + parts[2].encode("utf-8")
            + file_bytes
            + f"\r\n--{boundary}--\r\n".encode()
        )
        headers = {
            "Authorization": f"Bearer {self._creds.access_token}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "User-Agent": "variqo-whatsapp-ops/1.0",
        }
        status, parsed = self._request_raw("POST", "media", data=body, headers=headers)
        if not (HTTPStatus.OK <= status < HTTPStatus.MULTIPLE_CHOICES):
            err_code, err_msg = _extract_error(parsed, status)
            raise MetaApiError(
                f"Failed to upload media '{safe_name}': {err_msg}",
                status_code=status,
                error_code=err_code,
            )
        media_id = str(parsed.get("id") or "").strip()
        if not media_id:
            raise MetaApiError(f"Meta /media response missing media id: {parsed}")
        return media_id

    def send_payload(self, payload: Mapping[str, Any]) -> SendResult:
        """Send an already-built `/messages` JSON payload."""
        status, parsed = self._request_json("POST", "messages", payload)
        if HTTPStatus.OK <= status < HTTPStatus.MULTIPLE_CHOICES:
            msgs = parsed.get("messages")
            msg_id: str | None = None
            if isinstance(msgs, list) and msgs and isinstance(msgs[0], Mapping):
                raw_id = msgs[0].get("id")
                msg_id = str(raw_id) if raw_id else None
            return SendResult(True, status, msg_id, None, parsed)

        err_code, err_msg = _extract_error(parsed, status)
        detail = f"Meta error {err_code}: {err_msg}" if err_code is not None else err_msg
        return SendResult(False, status, None, detail, parsed)

    def send_template_direct(
        self,
        *,
        to_phone: str,
        template_name: str,
        language_code: str,
        body_params: Sequence[str],
        document: DocumentAttachment | None = None,
    ) -> SendResult:
        """Send a Utility template 1-to-1 to a single E.164 recipient."""
        payload = build_meta_template_body(
            delivery_mode="direct",
            target_id=to_phone,
            template_name=template_name,
            language_code=language_code,
            body_params=body_params,
            document=document,
        )
        return self.send_payload(payload)

    def send_template_group(
        self,
        *,
        group_id: str,
        template_name: str,
        language_code: str,
        body_params: Sequence[str],
        document: DocumentAttachment | None = None,
    ) -> SendResult:
        """Send a Utility template into an Official Meta OBA Group."""
        payload = build_meta_template_body(
            delivery_mode="group",
            target_id=group_id,
            template_name=template_name,
            language_code=language_code,
            body_params=body_params,
            document=document,
        )
        return self.send_payload(payload)

    def create_oba_group(self, subject: str, description: str = "") -> tuple[str, str]:
        """Create an invite-only Meta OBA group and fetch its join invite link."""
        create_body: dict[str, str] = {"messaging_product": "whatsapp", "subject": subject}
        if description:
            create_body["description"] = description
        status, created = self._request_json("POST", "groups", create_body)
        if not (HTTPStatus.OK <= status < HTTPStatus.MULTIPLE_CHOICES):
            err_code, err_msg = _extract_error(created, status)
            raise MetaApiError(
                f"Failed to create OBA group '{subject}': {err_msg}",
                status_code=status,
                error_code=err_code,
            )
        group_id = str(created.get("id") or "").strip()
        if not group_id:
            raise MetaApiError(f"Meta /groups response missing group id: {created}")

        inv_status, inv_body = self._request_json("GET", f"{group_id}/invite_link")
        if not (HTTPStatus.OK <= inv_status < HTTPStatus.MULTIPLE_CHOICES):
            err_code, err_msg = _extract_error(inv_body, inv_status)
            raise MetaApiError(
                f"Created group {group_id} but failed to fetch invite link: {err_msg}",
                status_code=inv_status,
                error_code=err_code,
            )
        invite_link = str(inv_body.get("invite_link") or "").strip()
        if not invite_link:
            raise MetaApiError(f"Invite link missing for group {group_id}")
        return group_id, invite_link
