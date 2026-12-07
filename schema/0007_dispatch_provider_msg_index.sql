-- Migration 0007: Indexed lookup of outbound WhatsApp provider_msg_id for swipe-to-reply site routing.

CREATE INDEX idx_daily_brief_dispatches_provider_msg
  ON daily_brief_dispatches (provider_msg_id, dispatch_id);
