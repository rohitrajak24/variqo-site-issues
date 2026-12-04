"""Declarative YAML configuration loader & validator for WhatsApp multi-site routing."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import yaml

ColumnKind = Literal["text", "number", "status"]
DeliveryMode = Literal["direct", "group"]
AudienceKind = Literal["internal_exec", "client_exec"]

META_GROUP_MAX_HUMANS = 7  # Meta OBA Groups API hard cap: 7 humans + 1 business bot = 8 total.
_E164_RE = re.compile(r"^\+[1-9]\d{7,14}$")
_HHMM_RE = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
_VALID_KINDS: frozenset[str] = frozenset({"text", "number", "status"})
_VALID_MODES: frozenset[str] = frozenset({"direct", "group"})
_VALID_AUDIENCES: frozenset[str] = frozenset({"internal_exec", "client_exec"})


class ConfigError(ValueError):
    """Raised when `whatsapp_routing.yaml` violates schema or Meta limits."""


@dataclass(frozen=True, slots=True)
class ColumnSpec:
    """Dynamic Excel column definition editable purely in YAML."""

    key: str
    header: str
    kind: ColumnKind = "text"
    unit: str | None = None
    required: bool = False
    max_spike_factor: float | None = None
    show_to_ceo: bool = True
    internal_only: bool = False


@dataclass(frozen=True, slots=True)
class PersonContact:
    """Named WhatsApp recipient or site coordinator in E.164 format."""

    name: str
    phone: str


@dataclass(frozen=True, slots=True)
class SiteConfig:
    """One project site / city workbook source and its site-team coordinators."""

    site_id: str
    display_name: str
    city: str
    excel_path: str
    sheet_name: str
    coordinators: tuple[PersonContact, ...]
    extra_columns: tuple[ColumnSpec, ...] = ()


@dataclass(frozen=True, slots=True)
class GroupConfig:
    """One executive or leadership WhatsApp group / fan-out target."""

    group_id: str
    display_name: str
    sites: tuple[str, ...]
    delivery_mode: DeliveryMode
    audience: AudienceKind
    recipients: tuple[PersonContact, ...]
    meta_group_id: str | None = None
    max_sites_per_message: int = 3
    chaser_time_ist: str = "18:05"
    digest_time_ist: str = "19:00"


@dataclass(frozen=True, slots=True)
class MetaTemplatesConfig:
    """Meta Cloud API version, template language, and approved Utility template names."""

    api_version: str
    default_language: str
    ceo_digest: str
    site_chaser: str
    site_error: str
    group_invite: str


@dataclass(frozen=True, slots=True)
class WhatsAppRoutingConfig:
    """Complete multi-site, multi-group WhatsApp routing configuration."""

    version: int
    meta: MetaTemplatesConfig
    columns: tuple[ColumnSpec, ...]
    sites: Mapping[str, SiteConfig]
    groups: Mapping[str, GroupConfig]


def _req_str(raw: Mapping[str, Any], key: str, ctx: str) -> str:
    val = raw.get(key)
    if not isinstance(val, str) or not val.strip():
        raise ConfigError(f"{ctx}: '{key}' must be a non-empty string")
    return val.strip()


def _opt_str(raw: Mapping[str, Any], key: str) -> str | None:
    val = raw.get(key)
    if val is None:
        return None
    if not isinstance(val, str):
        raise ConfigError(f"'{key}' must be a string or null")
    stripped = val.strip()
    return stripped or None


def _parse_columns(items: Any, ctx: str) -> tuple[ColumnSpec, ...]:
    if not isinstance(items, list):
        raise ConfigError(f"{ctx}: must be a list")
    seen: set[str] = set()
    parsed: list[ColumnSpec] = []
    for idx, entry in enumerate(items):
        if not isinstance(entry, Mapping):
            raise ConfigError(f"{ctx}[{idx}]: must be a mapping")
        key = _req_str(entry, "key", f"{ctx}[{idx}]")
        if key in seen:
            raise ConfigError(f"{ctx}: duplicate column key '{key}'")
        seen.add(key)
        header = _req_str(entry, "header", f"{ctx}.{key}")
        kind = str(entry.get("kind", "text")).strip()
        if kind not in _VALID_KINDS:
            raise ConfigError(f"{ctx}.{key}: invalid kind '{kind}'")
        spike_raw = entry.get("max_spike_factor")
        spike: float | None = None
        if spike_raw is not None:
            if isinstance(spike_raw, bool) or not isinstance(spike_raw, (int, float)) or spike_raw <= 1:
                raise ConfigError(f"{ctx}.{key}: max_spike_factor must be > 1")
            spike = float(spike_raw)
        parsed.append(
            ColumnSpec(
                key=key,
                header=header,
                kind=kind,  # type: ignore[arg-type]
                unit=_opt_str(entry, "unit"),
                required=bool(entry.get("required", False)),
                max_spike_factor=spike,
                show_to_ceo=bool(entry.get("show_to_ceo", True)),
                internal_only=bool(entry.get("internal_only", False)),
            )
        )
    return tuple(parsed)


def _parse_contacts(items: Any, ctx: str) -> tuple[PersonContact, ...]:
    if not isinstance(items, list) or not items:
        raise ConfigError(f"{ctx}: must be a non-empty list")
    contacts: list[PersonContact] = []
    for idx, entry in enumerate(items):
        if not isinstance(entry, Mapping):
            raise ConfigError(f"{ctx}[{idx}]: must be a mapping")
        name = _req_str(entry, "name", f"{ctx}[{idx}]")
        phone = _req_str(entry, "phone", f"{ctx}[{idx}]")
        if not _E164_RE.match(phone):
            raise ConfigError(f"{ctx}[{idx}]: invalid E.164 phone '{phone}'")
        contacts.append(PersonContact(name=name, phone=phone))
    return tuple(contacts)


def _parse_meta(raw: Any) -> MetaTemplatesConfig:
    if not isinstance(raw, Mapping):
        raise ConfigError("meta: must be a mapping")
    templates = raw.get("templates")
    if not isinstance(templates, Mapping):
        raise ConfigError("meta.templates: must be a mapping")
    return MetaTemplatesConfig(
        api_version=_req_str(raw, "api_version", "meta"),
        default_language=_req_str(raw, "default_language", "meta"),
        ceo_digest=_req_str(templates, "ceo_digest", "meta.templates"),
        site_chaser=_req_str(templates, "site_chaser", "meta.templates"),
        site_error=_req_str(templates, "site_error", "meta.templates"),
        group_invite=_req_str(templates, "group_invite", "meta.templates"),
    )


def _parse_sites(raw: Any) -> dict[str, SiteConfig]:
    if not isinstance(raw, Mapping) or not raw:
        raise ConfigError("sites: must be a non-empty mapping")
    sites: dict[str, SiteConfig] = {}
    for site_id, entry in raw.items():
        if not isinstance(site_id, str) or not site_id.strip() or not isinstance(entry, Mapping):
            raise ConfigError("sites: keys must be non-empty strings mapped to objects")
        sid = site_id.strip()
        extra = _parse_columns(entry.get("extra_columns", []), f"sites.{sid}.extra_columns")
        sites[sid] = SiteConfig(
            site_id=sid,
            display_name=_req_str(entry, "display_name", f"sites.{sid}"),
            city=_req_str(entry, "city", f"sites.{sid}"),
            excel_path=_req_str(entry, "excel_path", f"sites.{sid}"),
            sheet_name=str(entry.get("sheet_name", "Daily_Update")).strip() or "Daily_Update",
            coordinators=_parse_contacts(entry.get("coordinators"), f"sites.{sid}.coordinators"),
            extra_columns=extra,
        )
    return sites


def _parse_groups(raw: Any, site_ids: set[str]) -> dict[str, GroupConfig]:
    if not isinstance(raw, Mapping) or not raw:
        raise ConfigError("groups: must be a non-empty mapping")
    groups: dict[str, GroupConfig] = {}
    for group_id, entry in raw.items():
        if not isinstance(group_id, str) or not group_id.strip() or not isinstance(entry, Mapping):
            raise ConfigError("groups: keys must be non-empty strings mapped to objects")
        gid = group_id.strip()
        ctx = f"groups.{gid}"
        raw_sites = entry.get("sites")
        if not isinstance(raw_sites, list) or not raw_sites:
            raise ConfigError(f"{ctx}.sites: must be a non-empty list")
        mapped_sites = tuple(str(s).strip() for s in raw_sites)
        unknown = [s for s in mapped_sites if s not in site_ids]
        if unknown:
            raise ConfigError(f"{ctx}.sites: unknown site(s) {unknown}")
        mode = _req_str(entry, "delivery_mode", ctx)
        if mode not in _VALID_MODES:
            raise ConfigError(f"{ctx}: delivery_mode '{mode}' must be direct or group")
        audience = _req_str(entry, "audience", ctx)
        if audience not in _VALID_AUDIENCES:
            raise ConfigError(f"{ctx}: audience '{audience}' must be internal_exec or client_exec")
        recipients = _parse_contacts(entry.get("recipients"), f"{ctx}.recipients")
        if mode == "group" and len(recipients) > META_GROUP_MAX_HUMANS:
            raise ConfigError(
                f"{ctx}: Official Meta Groups API caps groups at {META_GROUP_MAX_HUMANS} humans "
                f"(+ 1 bot = 8 total); got {len(recipients)}"
            )
        max_per_msg = entry.get("max_sites_per_message", 3)
        if isinstance(max_per_msg, bool) or not isinstance(max_per_msg, int) or max_per_msg < 1:
            raise ConfigError(f"{ctx}: max_sites_per_message must be a positive integer")
        chaser_t = str(entry.get("chaser_time_ist", "18:05")).strip()
        digest_t = str(entry.get("digest_time_ist", "19:00")).strip()
        if not _HHMM_RE.match(chaser_t) or not _HHMM_RE.match(digest_t):
            raise ConfigError(f"{ctx}: chaser_time_ist / digest_time_ist must be HH:MM")
        groups[gid] = GroupConfig(
            group_id=gid,
            display_name=_req_str(entry, "display_name", ctx),
            sites=mapped_sites,
            delivery_mode=mode,  # type: ignore[arg-type]
            audience=audience,  # type: ignore[arg-type]
            recipients=recipients,
            meta_group_id=_opt_str(entry, "meta_group_id"),
            max_sites_per_message=max_per_msg,
            chaser_time_ist=chaser_t,
            digest_time_ist=digest_t,
        )
    return groups


def load_routing_config(path: Path) -> WhatsAppRoutingConfig:
    """Load and validate `whatsapp_routing.yaml`."""
    if not path.is_file():
        raise ConfigError(f"routing config not found: {path}")
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(raw, Mapping):
        raise ConfigError("routing config root must be a YAML mapping")
    version = raw.get("version")
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        raise ConfigError("version must be a positive integer")
    columns = _parse_columns(raw.get("columns", []), "columns")
    if not columns:
        raise ConfigError("columns: must define at least one column")
    meta = _parse_meta(raw.get("meta"))
    sites = _parse_sites(raw.get("sites"))
    groups = _parse_groups(raw.get("groups"), set(sites))
    return WhatsAppRoutingConfig(
        version=version,
        meta=meta,
        columns=columns,
        sites=sites,
        groups=groups,
    )


def resolve_routing_config_path(repo: Path, explicit: Path | None = None) -> Path:
    """Prefer explicit path, then gitignored `local/config/whatsapp_routing.yaml`, else `config/`."""
    if explicit is not None:
        return explicit
    local_override = repo / "local" / "config" / "whatsapp_routing.yaml"
    if local_override.is_file():
        return local_override
    return repo / "config" / "whatsapp_routing.yaml"


def effective_columns_for_site(
    cfg: WhatsAppRoutingConfig, site_id: str
) -> tuple[ColumnSpec, ...]:
    """Merge global columns with site-specific `extra_columns`, preserving order."""
    site = cfg.sites[site_id]
    merged: list[ColumnSpec] = list(cfg.columns)
    index_by_key: dict[str, int] = {col.key: idx for idx, col in enumerate(merged)}
    extra: Sequence[ColumnSpec] = site.extra_columns
    for col in extra:
        if col.key in index_by_key:
            merged[index_by_key[col.key]] = col
        else:
            index_by_key[col.key] = len(merged)
            merged.append(col)
    return tuple(merged)
