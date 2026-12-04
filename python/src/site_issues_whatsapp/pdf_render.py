"""Headless Chromium/Edge HTML-to-PDF renderer for 1-page CEO escalation boards."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

_KNOWN_BROWSER_PATHS: tuple[str, ...] = (
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
)
_WHICH_CANDIDATES: tuple[str, ...] = ("msedge", "chrome", "google-chrome", "chromium")


class PdfRenderError(RuntimeError):
    """Raised when headless Chromium/Edge cannot render an HTML board to PDF."""


def find_chromium_binary() -> Path | None:
    """Locate Microsoft Edge or Google Chrome without scanning directories."""
    for raw in _KNOWN_BROWSER_PATHS:
        candidate = Path(raw)
        if candidate.is_file():
            return candidate
    for cmd in _WHICH_CANDIDATES:
        found = shutil.which(cmd)
        if found:
            return Path(found)
    return None


def render_html_to_pdf(
    html_path: Path,
    pdf_path: Path,
    *,
    browser_path: Path | None = None,
    timeout_s: float = 30.0,
) -> Path:
    """Render `html_path` to a landscape 1-page PDF at `pdf_path` via headless browser."""
    if not html_path.is_file():
        raise PdfRenderError(f"Source HTML file not found: {html_path}")
    bin_path = browser_path or find_chromium_binary()
    if bin_path is None or not bin_path.is_file():
        raise PdfRenderError("No Edge/Chrome browser found for headless PDF rendering")

    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="variqo_wa_pdf_") as profile_dir:
        cmd = [
            str(bin_path),
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-default-browser-check",
            "--no-pdf-header-footer",
            f"--user-data-dir={profile_dir}",
            f"--print-to-pdf={pdf_path.resolve()}",
            html_path.resolve().as_uri(),
        ]
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=timeout_s,
                check=False,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise PdfRenderError(f"Headless PDF render failed: {exc}") from exc

    if not pdf_path.is_file():
        err_txt = (proc.stderr or proc.stdout or "").strip()
        raise PdfRenderError(
            f"Browser exited ({proc.returncode}) without writing PDF {pdf_path}: {err_txt}"
        )
    header = pdf_path.read_bytes()[:5]
    if header != b"%PDF-":
        raise PdfRenderError(f"Output file is not a valid PDF ({header!r}): {pdf_path}")
    return pdf_path
