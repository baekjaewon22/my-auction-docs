-- Bound-range sales lookups sort and filter by created_at.
CREATE INDEX IF NOT EXISTS idx_sales_records_created_at
  ON sales_records(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_records_contract_date_created_at
  ON sales_records(contract_date, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_records_deposit_date_created_at
  ON sales_records(deposit_date, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_records_card_deposit_date_created_at
  ON sales_records(card_deposit_date, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_records_refund_approved_at
  ON sales_records(refund_approved_at);

CREATE INDEX IF NOT EXISTS idx_sales_records_journal_entry_id
  ON sales_records(journal_entry_id);

CREATE INDEX IF NOT EXISTS idx_documents_updated_at
  ON documents(updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_journal_entries_activity_target
  ON journal_entries(activity_type, target_date);

CREATE INDEX IF NOT EXISTS idx_journal_entries_activity_subtype_target
  ON journal_entries(activity_type, activity_subtype, target_date);

CREATE INDEX IF NOT EXISTS idx_journal_entries_branch_target
  ON journal_entries(branch, target_date);

CREATE INDEX IF NOT EXISTS idx_freelancer_schedules_inspection_bid_date
  ON freelancer_auction_schedules(json_extract(data, '$.bidDate'))
  WHERE activity_type = '임장';

CREATE INDEX IF NOT EXISTS idx_dismissed_alerts_date
  ON dismissed_alerts(dismissed_at DESC);

CREATE INDEX IF NOT EXISTS idx_dismissed_alerts_user_date
  ON dismissed_alerts(dismissed_by, dismissed_at DESC);
