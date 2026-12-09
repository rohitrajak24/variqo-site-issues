# WhatsApp Executive Update Pipeline — Instant & Scheduled Go-Live Guide

> **Pluggable Instant Dispatch + Daily Digest (`D-420+`):**
> - **Route A (Live Today — 1-QR Office-SIM Bridge):** Web Save -> Cloudflare Worker (`WHATSAPP_TRANSPORT=queue`) -> D1 `whatsapp_outbox` -> local/VPS Baileys Bridge (`.\ops\start_whatsapp_bridge.ps1`). Supports **both existing WhatsApp groups (`...@g.us`) and 1-to-1 phones (`+91...`)**.
> - **Route B (Official Meta Cloud API, 100% Cloud 24x7):** Flip a single config switch (`.\ops\switch_whatsapp_transport.ps1 -Transport meta ...`) with zero code rewrite.
> - **4-Layer Cross-CEO Isolation:** Disjoint `whatsapp_site_routes` PK, target collision rejection (`409`), word-boundary leak guard (`blocked_leak`), and append-only `whatsapp_delivery_events` + `audit_log`.

---

## 0. Route A — Go Live Today With 1-QR Office-SIM Bridge

1. **Link the Dedicated Office SIM Once & Discover Group JIDs:**
   ```powershell
   .\ops\start_whatsapp_bridge.ps1 -ListGroups
   ```
   Scan the terminal QR code from your dedicated Office-SIM WhatsApp (**Linked Devices → Link a Device**). Session keys save outside git at `%LOCALAPPDATA%\variqo-site-issues\bridge-auth`. Once connected, it prints every joined WhatsApp group and its `120363...@g.us` JID.
2. **Configure CEO Targets in the Admin Web UI (`https://tools.variqo.in/issues/`):**
   Under **WhatsApp Instant CEO Routing**, click **Edit** on each CEO (`Mr. Pawan Saluja`, `Mr. Veerendra Singh`, `Mr. A. Saravanan`), paste either their `+91...` phone or `120363...@g.us` group JID plus optional CC targets (GM Sir / Head Office), and click **Save CEO WhatsApp Route**.
3. **Start Instant Polling & Send a Test Alert:**
   ```powershell
   .\ops\start_whatsapp_bridge.ps1
   ```
   Leave this running (or move `bridge/` to a small always-on PC/VPS), then click **Send Test** in the Admin Web UI to confirm delivery within ~5 seconds.
4. **Switch to Route B (Official Meta Cloud API) Later With 1 Command:**
   Once Meta Business Verification + the `ceo_issue_alert_v1` Utility template (4 body parameters: `{{1}}` header, `{{2}}` issue, `{{3}}` criticality/aging/status, `{{4}}` responsibility/timeline/editor) are approved:
   ```powershell
   .\ops\switch_whatsapp_transport.ps1 -Transport meta -MetaPhoneNumberId "<PHONE_NUMBER_ID>" -SetSecrets
   ```

---

## 1. Meta Business & Cloud API Setup (Route B & Scheduled PDF Digests)

1. **Dedicated Phone Number:** Register a fresh SIM that is **not** active on consumer WhatsApp or the WhatsApp Business mobile app.
2. **Meta Business Verification:** Upload GST Certificate / Certificate of Incorporation inside Meta Business Portfolio (`1–3` business days).
3. **System User Permanent Token:** Create a Meta Developer App → WhatsApp Cloud API → generate a non-expiring System User token with `whatsapp_business_messaging` + `whatsapp_business_management` permissions.
4. **Create 3 Utility Templates** in WhatsApp Manager (`Language: English`):

   - **`ceo_issue_tracker_v1`** *(Category: Utility, Header: `Document (PDF)`)*:
     ```text
     *{{1}}*
     Summary: {{2}}
     Issues: {{3}}
     Note: {{4}}
     ```
   - **`gm_planning_tracker_v1`** *(Category: Utility, Header: `Document (PDF)` or `None`)*:
     ```text
     *{{1}}*
     Summary: {{2}}
     Roll-Up: {{3}}
     Pending Sites: {{4}}
     ```
   - **`site_tracker_chaser_v1`** *(Category: Utility, Header: `None`)*:
     ```text
     Reminder for *{{1}}* ({{2}}): Please update these pending columns in the daily tracker before 18:45 IST — {{3}}.
     ```

---

## 2. Configure Local Secrets & Routing (Never Committed to Git)

1. Save your Meta credentials in User environment variables (never inside git or `.yaml` files):
   ```powershell
   [Environment]::SetEnvironmentVariable("META_WHATSAPP_ACCESS_TOKEN", "<your-system-user-token>", "User")
   [Environment]::SetEnvironmentVariable("META_WHATSAPP_PHONE_NUMBER_ID", "<your-phone-number-id>", "User")
   ```
2. Edit gitignored `local/config/whatsapp_tracker_routing.yaml` (start from [config/whatsapp_tracker_routing.yaml](../config/whatsapp_tracker_routing.yaml)):
   - Point `tracker_path` to your synced OneDrive `.xlsx` workbook and set `sheet_name`.
   - Give every `role: "ceo"` entry a **strictly disjoint** `allowed_sites` list and unique E.164 `+91...` phone numbers (or `meta_group_id` for OBA groups).
   - Map `site_coordinators` so the `18:05 IST` chaser nudges incomplete site teams automatically.

---

## 3. Dry-Run Verification & Schedule Installation

1. Preview isolated CEO/internal HTML boards and 1-page PDFs (writes under gitignored `output/whatsapp/`):
   ```powershell
   .\ops\run_whatsapp_daily.ps1 -Mode tracker-preview -AttachPdf
   ```
2. Test a single executive live send once Meta templates are approved:
   ```powershell
   .\ops\run_whatsapp_daily.ps1 -Mode tracker-send -Person "CEO West" -AttachPdf -Live
   ```
3. Preview or install the daily Windows Scheduled Tasks (`18:05 IST` chaser + `19:00 IST` digest):
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File ops\install_whatsapp_schedule.ps1 -DryRun -AttachPdf -Live
   powershell -NoProfile -ExecutionPolicy Bypass -File ops\install_whatsapp_schedule.ps1 -AttachPdf -Live
   ```

---

## 4. Human-First Templates & Buttons (Meta WhatsApp Manager)

To make first-contact morning messages (outside the 24-hour free window) 1-sentence and tap-only, configure these 4 short **Utility** templates in Meta WhatsApp Manager (`Language: English`):

1. **`variqo_site_nudge_v1`** *(Category: Utility, Header: `None`)*
   - Body:
     ```text
     *{{1}}*
     Good morning, please share today's update before 9:30 AM ({{2}}).
     ```
   - Buttons:
     - **Visit Website (URL):** `Open Portal` → `https://tools.variqo.in/issues/` (or dynamic `{{3}}`)
     - **Quick Reply:** `No New Issues Today`
     - **Quick Reply:** `Update Issues`

2. **`variqo_daily_brief_pdf_v1`** *(Category: Utility, Header: `Document (PDF)`)*
   - Body:
     ```text
     *{{1}}*
     {{2}}
     {{3}}
     {{4}}
     ```
   - Buttons (for CEOs/GM):
     - **Quick Reply:** `Noted`
     - **Quick Reply:** `Check a Site`
     - **Quick Reply:** `Call Partner / ED`

3. **`variqo_progress_review_v1`** *(Category: Utility, Header: `Document (PDF)` — optional dedicated template for 09:30 AM Partner/ED review)*
   - Body:
     ```text
     *{{1}}*
     Good morning, {{2}} are ready for your review.
     ```
   - Buttons:
     - **Quick Reply:** `Approve All`
     - **Quick Reply:** `Hold / Reject Site`
     - **Quick Reply:** `Request Update`

4. **`variqo_client_reply_urgent_v1`** *(Category: Utility, Header: `None`)*
   - Body:
     ```text
     *{{1}}* ({{2}})
     "{{3}}"
     Portal: {{4}}
     ```
