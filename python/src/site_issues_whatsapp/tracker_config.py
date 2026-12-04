"""Routing configuration loader for the 11-column Multi-Site Escalation Tracker."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import yaml

from .config import META_GROUP_MAX_HUMANS, ConfigError, DeliveryMode, PersonContact

ExecutiveRole = Literal["ceo", "gm_planning"]
SiteInputSource = Literal["excel", "web"]

_E164_RE = re.compile(r"^\+[1-9]\d{7,14}$")
_HONORIFIC_RE = re.compile(r"^(?:mr|ms|mrs|dr|shri|smt)\.?\s+", re.IGNORECASE)
_SPACE_RE = re.compile(r"\s+")


@dataclass(frozen=True, slots=True)
class TrackerTemplates:
    """Meta Cloud API settings and approved Utility templates for escalation tracker runs."""

    api_version: str
    default_language: str
    ceo_tracker_digest: str
    gm_tracker_digest: str
    site_tracker_chaser: str


@dataclass(frozen=True, slots=True)
class TrackerRecipientGroup:
    """Delivery mapping for one CEO or Planning GM executive."""

    display_name: str
    normalized_key: str
    role: ExecutiveRole
    delivery_mode: DeliveryMode
    recipients: tuple[PersonContact, ...]
    cc_recipients: tuple[PersonContact, ...] = ()
    include_head_office: bool = True
    include_site_coordinators: bool = False
    meta_group_id: str | None = None
    allowed_sites: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class TrackerRoutingConfig:
    """Complete routing configuration for the multi-site escalation tracker."""

    version: int
    tracker_path: str
    sheet_name: str
    max_issues_per_message: int
    meta: TrackerTemplates
    people_directory: Mapping[str, TrackerRecipientGroup]
    site_coordinators: Mapping[str, tuple[PersonContact, ...]]
    head_office_recipients: tuple[PersonContact, ...] = ()
    web_api_url: str | None = None
    site_input_sources: Mapping[str, SiteInputSource] = None  # type: ignore[assignment]

    def __post_init__(self) -> None:
        if self.site_input_sources is None:
            object.__setattr__(self, "site_input_sources", {})


def normalize_person_key(name: str) -> str:
    """Normalize executive or site name (strip Mr./Ms./Dr. honorifics and collapse spaces)."""
    cleaned = _SPACE_RE.sub(" ", name.strip())
    while True:
        stripped = _HONORIFIC_RE.sub("", cleaned).strip()
        if stripped == cleaned:
            break
        cleaned = stripped
    return cleaned.lower()


def _req_str(raw: Mapping[str, Any], key: str, ctx: str) -> str:
    val = raw.get(key)
    if not isinstance(val, str) or not val.strip():
        raise ConfigError(f"{ctx}: '{key}' must be a non-empty string")
    return val.strip()


def _parse_contacts(items: Any, ctx: str) -> tuple[PersonContact, ...]:
    if not isinstance(items, list) or not items:
        raise ConfigError(f"{ctx}: must be a non-empty list")
    out: list[PersonContact] = []
    for idx, entry in enumerate(items):
        if not isinstance(entry, Mapping):
            raise ConfigError(f"{ctx}[{idx}]: must be a mapping")
        name = _req_str(entry, "name", f"{ctx}[{idx}]")
        phone = _req_str(entry, "phone", f"{ctx}[{idx}]")
        if not _E164_RE.match(phone):
            raise ConfigError(f"{ctx}[{idx}]: invalid E.164 phone '{phone}'")
        out.append(PersonContact(name=name, phone=phone))
    return tuple(out)


def _parse_templates(raw: Any) -> TrackerTemplates:
    if not isinstance(raw, Mapping):
        raise ConfigError("meta: must be a mapping")
    tpl = raw.get("templates")
    if not isinstance(tpl, Mapping):
        raise ConfigError("meta.templates: must be a mapping")
    return TrackerTemplates(
        api_version=_req_str(raw, "api_version", "meta"),
        default_language=_req_str(raw, "default_language", "meta"),
        ceo_tracker_digest=_req_str(tpl, "ceo_tracker_digest", "meta.templates"),
        gm_tracker_digest=_req_str(tpl, "gm_tracker_digest", "meta.templates"),
        site_tracker_chaser=_req_str(tpl, "site_tracker_chaser", "meta.templates"),
    )


def _parse_allowed_sites(raw: Any, ctx: str) -> frozenset[str]:
    if raw is None:
        return frozenset()
    if not isinstance(raw, list):
        raise ConfigError(f"{ctx}.allowed_sites: must be a list")
    sites: set[str] = set()
    for item in raw:
        if not isinstance(item, str) or not item.strip():
            raise ConfigError(f"{ctx}.allowed_sites: entries must be non-empty strings")
        sites.add(normalize_person_key(item))
    return frozenset(sites)


def _parse_optional_contacts(items: Any, ctx: str) -> tuple[PersonContact, ...]:
    if items is None:
        return ()
    if isinstance(items, list) and not items:
        return ()
    return _parse_contacts(items, ctx)


def _check_group_cap(
    entry: TrackerRecipientGroup, head_office: Sequence[PersonContact]
) -> None:
    if entry.delivery_mode != "group":
        return
    combined: set[str] = {c.phone for c in entry.recipients}
    combined.update(c.phone for c in entry.cc_recipients)
    if entry.include_head_office:
        combined.update(c.phone for c in head_office)
    if len(combined) > META_GROUP_MAX_HUMANS:
        raise ConfigError(
            f"people_directory.{entry.display_name}: Official Meta Groups API caps groups at "
            f"{META_GROUP_MAX_HUMANS} unique humans across recipients+cc+head_office (got {len(combined)})"
        )


def _validate_ceo_secondary_isolation(
    directory: Mapping[str, TrackerRecipientGroup],
    ceo_primary_phones: Mapping[str, str],
    head_office: Sequence[PersonContact],
    site_coordinators: Mapping[str, tuple[PersonContact, ...]],
) -> None:
    for entry in directory.values():
        _check_group_cap(entry, head_office)
        if entry.role == "ceo":
            for cc in entry.cc_recipients:
                owner = ceo_primary_phones.get(cc.phone)
                if owner is not None and owner != entry.display_name:
                    raise ConfigError(
                        f"Cross-CEO isolation error: CEO '{owner}' phone '{cc.phone}' "
                        f"cannot be in cc_recipients of '{entry.display_name}'"
                    )
    for ho in head_office:
        if ho.phone in ceo_primary_phones:
            raise ConfigError(
                f"Cross-CEO isolation error: CEO phone '{ho.phone}' cannot be in head_office_recipients"
            )
    for site_name, coords in site_coordinators.items():
        for coord in coords:
            if coord.phone in ceo_primary_phones:
                raise ConfigError(
                    f"Cross-CEO isolation error: CEO phone '{coord.phone}' cannot be a coordinator for '{site_name}'"
                )


def _validate_disjoint_ceos(
    directory: Mapping[str, TrackerRecipientGroup],
    head_office: Sequence[PersonContact],
    site_coordinators: Mapping[str, tuple[PersonContact, ...]],
) -> None:
    """Enforce zero shared CEO primary phones, OBA group IDs, or overlapping allowed_sites across CEOs."""
    ceo_primary_phones: dict[str, str] = {}
    ceo_groups: dict[str, str] = {}
    ceo_sites: dict[str, str] = {}
    for entry in directory.values():
        if entry.role != "ceo":
            continue
        for recip in entry.recipients:
            prev = ceo_primary_phones.get(recip.phone)
            if prev is not None and prev != entry.display_name:
                raise ConfigError(
                    f"Cross-CEO isolation error: phone '{recip.phone}' is shared between "
                    f"'{prev}' and '{entry.display_name}'"
                )
            ceo_primary_phones[recip.phone] = entry.display_name
        if entry.meta_group_id:
            prev_g = ceo_groups.get(entry.meta_group_id)
            if prev_g is not None and prev_g != entry.display_name:
                raise ConfigError(
                    f"Cross-CEO isolation error: meta_group_id '{entry.meta_group_id}' is shared "
                    f"between '{prev_g}' and '{entry.display_name}'"
                )
            ceo_groups[entry.meta_group_id] = entry.display_name
        for site_key in entry.allowed_sites:
            prev_s = ceo_sites.get(site_key)
            if prev_s is not None and prev_s != entry.display_name:
                raise ConfigError(
                    f"Cross-CEO isolation error: site '{site_key}' appears in allowed_sites "
                    f"for both '{prev_s}' and '{entry.display_name}'"
                )
            ceo_sites[site_key] = entry.display_name
    _validate_ceo_secondary_isolation(directory, ceo_primary_phones, head_office, site_coordinators)


def _parse_people(raw: Any) -> dict[str, TrackerRecipientGroup]:
    if not isinstance(raw, Mapping) or not raw:
        raise ConfigError("people_directory: must be a non-empty mapping")
    directory: dict[str, TrackerRecipientGroup] = {}
    for person_name, entry in raw.items():
        if not isinstance(person_name, str) or not person_name.strip() or not isinstance(entry, Mapping):
            raise ConfigError("people_directory: keys must be non-empty strings mapped to objects")
        ctx = f"people_directory.{person_name}"
        role = _req_str(entry, "role", ctx)
        if role not in ("ceo", "gm_planning"):
            raise ConfigError(f"{ctx}: role must be 'ceo' or 'gm_planning'")
        mode = _req_str(entry, "delivery_mode", ctx)
        if mode not in ("direct", "group"):
            raise ConfigError(f"{ctx}: delivery_mode must be 'direct' or 'group'")
        recipients = _parse_contacts(entry.get("recipients"), f"{ctx}.recipients")
        cc_recipients = _parse_optional_contacts(entry.get("cc_recipients"), f"{ctx}.cc_recipients")
        inc_ho = entry.get("include_head_office", True)
        if not isinstance(inc_ho, bool):
            raise ConfigError(f"{ctx}: include_head_office must be a boolean")
        inc_site = entry.get("include_site_coordinators", False)
        if not isinstance(inc_site, bool):
            raise ConfigError(f"{ctx}: include_site_coordinators must be a boolean")
        raw_gid = entry.get("meta_group_id")
        gid = str(raw_gid).strip() if isinstance(raw_gid, str) and raw_gid.strip() else None
        allowed = _parse_allowed_sites(entry.get("allowed_sites"), ctx)
        norm = normalize_person_key(person_name)
        if norm in directory:
            raise ConfigError(f"people_directory: duplicate normalized key '{norm}'")
        directory[norm] = TrackerRecipientGroup(
            display_name=person_name.strip(),
            normalized_key=norm,
            role=role,  # type: ignore[arg-type]
            delivery_mode=mode,  # type: ignore[arg-type]
            recipients=recipients,
            cc_recipients=cc_recipients,
            include_head_office=inc_ho,
            include_site_coordinators=inc_site,
            meta_group_id=gid,
            allowed_sites=allowed,
        )
    return directory


def site_owner_ceo_map(cfg: TrackerRoutingConfig) -> dict[str, str]:
    """Return `{normalized_site_key: normalized_ceo_key}` for all CEO-owned sites."""
    owners: dict[str, str] = {}
    for entry in cfg.people_directory.values():
        if entry.role != "ceo":
            continue
        for skey in entry.allowed_sites:
            owners[skey] = entry.normalized_key
    return owners


def _parse_site_coordinators(raw: Any) -> dict[str, tuple[PersonContact, ...]]:
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise ConfigError("site_coordinators: must be a mapping")
    coords: dict[str, tuple[PersonContact, ...]] = {}
    for site_name, contacts in raw.items():
        if not isinstance(site_name, str) or not site_name.strip():
            raise ConfigError("site_coordinators: keys must be non-empty strings")
        norm = normalize_person_key(site_name)
        coords[norm] = _parse_contacts(contacts, f"site_coordinators.{site_name}")
    return coords


def _parse_site_input_sources(raw: Any) -> dict[str, SiteInputSource]:
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise ConfigError("site_input_sources: must be a mapping")
    out: dict[str, SiteInputSource] = {}
    for site_name, source in raw.items():
        if not isinstance(site_name, str) or not site_name.strip():
            raise ConfigError("site_input_sources: site names must be non-empty strings")
        val = str(source).strip().lower()
        if val not in ("excel", "web"):
            raise ConfigError(
                f"site_input_sources.{site_name}: source must be 'excel' or 'web', got '{source}'"
            )
        out[normalize_person_key(site_name)] = val  # type: ignore[assignment]
    return out


def load_tracker_config(path: Path) -> TrackerRoutingConfig:
    """Load and validate `whatsapp_tracker_routing.yaml`."""
    if not path.is_file():
        raise ConfigError(f"tracker routing config not found: {path}")
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(raw, Mapping):
        raise ConfigError("tracker routing config root must be a YAML mapping")
    version = raw.get("version")
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        raise ConfigError("version must be a positive integer")
    max_issues = raw.get("max_issues_per_message", 4)
    if isinstance(max_issues, bool) or not isinstance(max_issues, int) or max_issues < 1:
        raise ConfigError("max_issues_per_message must be a positive integer")
    raw_url = raw.get("web_api_url")
    web_api_url = str(raw_url).strip().rstrip("/") if isinstance(raw_url, str) and raw_url.strip() else None
    directory = _parse_people(raw.get("people_directory"))
    coords = _parse_site_coordinators(raw.get("site_coordinators"))
    head_office = _parse_optional_contacts(raw.get("head_office_recipients"), "head_office_recipients")
    _validate_disjoint_ceos(directory, head_office, coords)
    return TrackerRoutingConfig(
        version=version,
        tracker_path=_req_str(raw, "tracker_path", "root"),
        sheet_name=str(raw.get("sheet_name", "Escalation_Tracker")).strip() or "Escalation_Tracker",
        max_issues_per_message=max_issues,
        meta=_parse_templates(raw.get("meta")),
        people_directory=directory,
        site_coordinators=coords,
        head_office_recipients=head_office,
        web_api_url=web_api_url,
        site_input_sources=_parse_site_input_sources(raw.get("site_input_sources")),
    )


def resolve_tracker_config_path(repo: Path, explicit: Path | None = None) -> Path:
    """Prefer explicit path, then gitignored `local/config/whatsapp_tracker_routing.yaml`, else `config/`."""
    if explicit is not None:
        return explicit
    local_override = repo / "local" / "config" / "whatsapp_tracker_routing.yaml"
    if local_override.is_file():
        return local_override
    return repo / "config" / "whatsapp_tracker_routing.yaml"
