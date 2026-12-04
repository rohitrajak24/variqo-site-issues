"""HTTP credentials & no-redirect opener for Cloudflare Worker runner endpoints."""

from __future__ import annotations

import urllib.request
from collections.abc import Mapping
from dataclasses import dataclass, field

RUNNER_TOKEN_VARIABLE = "VARIQO_RUNNER_TOKEN"
ACCESS_ID_VARIABLE = "VARIQO_ACCESS_CLIENT_ID"
ACCESS_SECRET_VARIABLE = "VARIQO_ACCESS_CLIENT_SECRET"
RUNNER_TOKEN_HEADER = "x-variqo-runner-token"
ACCESS_ID_HEADER = "CF-Access-Client-Id"
ACCESS_SECRET_HEADER = "CF-Access-Client-Secret"


class PublishError(Exception):
    """Raised when required runner credentials are missing or invalid."""


@dataclass(frozen=True, slots=True)
class Credentials:
    """Runner and Cloudflare Access tokens (`repr` hides secrets)."""

    runner_token: str = field(repr=False)
    access_id: str | None = field(default=None, repr=False)
    access_secret: str | None = field(default=None, repr=False)

    def headers(self) -> dict[str, str]:
        out = {RUNNER_TOKEN_HEADER: self.runner_token}
        if self.access_id is not None and self.access_secret is not None:
            out[ACCESS_ID_HEADER] = self.access_id
            out[ACCESS_SECRET_HEADER] = self.access_secret
        return out


def credentials_from_env(environ: Mapping[str, str]) -> Credentials:
    """Load runner credentials strictly from environment variables."""
    token = environ.get(RUNNER_TOKEN_VARIABLE, "")
    if token == "":
        raise PublishError(f"{RUNNER_TOKEN_VARIABLE} is not set; cannot call Worker runner endpoint")
    access_id = environ.get(ACCESS_ID_VARIABLE) or None
    access_secret = environ.get(ACCESS_SECRET_VARIABLE) or None
    if (access_id is None) != (access_secret is None):
        raise PublishError(f"Set both {ACCESS_ID_VARIABLE} and {ACCESS_SECRET_VARIABLE}, or neither")
    return Credentials(token, access_id, access_secret)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:
        return None


def default_opener() -> urllib.request.OpenerDirector:
    """HTTP opener that follows no redirects and ignores environment proxy variables."""
    return urllib.request.build_opener(_NoRedirect(), urllib.request.ProxyHandler({}))
