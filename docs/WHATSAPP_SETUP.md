# WhatsApp Executive Update Pipeline — Stage 1 Go-Live Guide

> **Architecture (`D-420`):** Official Meta WhatsApp Cloud API (`direct` 1-to-1 or Official OBA `group` `<= 7` humans), append-only `whatsapp_ops.sqlite`, 4-layer Cross-CEO Isolation Guard, and private 1-page PDF attachments uploaded directly via Meta `/media` (`document.id` — never public URLs).

---

## 1. Meta Business & Cloud API Setup (One-Time)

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
