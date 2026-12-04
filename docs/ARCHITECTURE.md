# Architecture Overview — `variqo-site-issues`

## Isolation Guarantees
1. **Separate Database & Worker**: Uses dedicated Cloudflare D1 (`variqo-site-issues`) and Worker binding `DB_ISSUES`, completely decoupled from main `variqo-antigravity` project databases.
2. **Append-Only Auditability**: Every update or resolution on `site_issue_updates` appends a new row referencing `supersedes` (`UNIQUE`) and writes a corresponding entry into `audit_log`. SQLite `BEFORE UPDATE` and `BEFORE DELETE` triggers block in-place mutation.
3. **Cross-CEO Isolation Guard**: Outgoing Meta WhatsApp dispatches and rendered HTML/PDF boards enforce 4 independent checks: config disjointness (`allowed_sites`), pre-send row quarantine for unmapped/conflicting rows, per-CEO vs internal output separation, and word-boundary leak assertion before PDF upload or text dispatch.
4. **Per-Site `excel | web` Source Ownership**: `site_input_sources` assigns each site exclusively to `web` or `excel` so Excel rows and Web Form rows never collide or duplicate during daily dispatch.
