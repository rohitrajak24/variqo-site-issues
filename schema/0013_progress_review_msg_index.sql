-- Index latest approval review message lookup by reviewer phone and timestamp.
CREATE INDEX IF NOT EXISTS idx_progress_review_phone_created
  ON progress_review_messages (reviewer_phone, created_at DESC);
