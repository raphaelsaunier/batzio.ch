import type { Migration } from "../migrate";

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

/** Columns every business table carries. */
const STAMPS = `
  created_at TEXT NOT NULL DEFAULT ${NOW},
  updated_at TEXT NOT NULL DEFAULT ${NOW},
  created_by TEXT,
  updated_by TEXT`;

/**
 * Tenant schema. Each tenant has its own D1 database containing these tables.
 * Money is stored as INTEGER minor units (Rappen/cents); unit prices and
 * quantities are REAL.
 */
export const tenantMigrations: Migration[] = [
  {
    id: 1,
    name: "init",
    sql: `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE sequences (
  key TEXT PRIMARY KEY,
  format TEXT NOT NULL,
  next_value INTEGER NOT NULL DEFAULT 1,
  reset TEXT NOT NULL DEFAULT 'yearly',
  last_year INTEGER
);

-- ---------------------------------------------------------------- master data
CREATE TABLE countries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,${STAMPS}
);

CREATE TABLE languages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,${STAMPS}
);

CREATE TABLE salutations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  letter_salutation TEXT,${STAMPS}
);

CREATE TABLE titles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,${STAMPS}
);

CREATE TABLE contact_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  color TEXT,${STAMPS}
);

CREATE TABLE contact_sectors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,${STAMPS}
);

CREATE TABLE payment_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,${STAMPS}
);

CREATE TABLE payment_terms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  days INTEGER NOT NULL DEFAULT 30,
  discount_days INTEGER,
  discount_percent REAL,
  text TEXT,${STAMPS}
);

CREATE TABLE units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,${STAMPS}
);

CREATE TABLE currencies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  symbol TEXT,
  is_base INTEGER NOT NULL DEFAULT 0,
  rate REAL NOT NULL DEFAULT 1,
  rounding REAL NOT NULL DEFAULT 0.01,${STAMPS}
);

CREATE TABLE exchange_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  currency_code TEXT NOT NULL,
  date TEXT NOT NULL,
  rate REAL NOT NULL,
  source TEXT,${STAMPS},
  UNIQUE (currency_code, date)
);

CREATE TABLE account_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  parent_id INTEGER REFERENCES account_groups(id),
  sort INTEGER NOT NULL DEFAULT 0,${STAMPS}
);

CREATE TABLE taxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  rate REAL NOT NULL DEFAULT 0,
  type TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'standard',
  account_id INTEGER,
  vat_form_digit TEXT,
  valid_from TEXT,
  valid_to TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,${STAMPS}
);

CREATE TABLE accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  group_id INTEGER REFERENCES account_groups(id),
  default_tax_id INTEGER REFERENCES taxes(id),
  currency_code TEXT,
  description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_system INTEGER NOT NULL DEFAULT 0,${STAMPS}
);

CREATE TABLE business_years (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  closed_at TEXT,
  closing_entry_id INTEGER,${STAMPS}
);

CREATE TABLE vat_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'effective',
  status TEXT NOT NULL DEFAULT 'open',
  submitted_at TEXT,
  settlement_entry_id INTEGER,${STAMPS}
);

CREATE TABLE bank_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  iban TEXT,
  qr_iban TEXT,
  bic TEXT,
  bank_name TEXT,
  account_id INTEGER REFERENCES accounts(id),
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  qr_reference_prefix TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,${STAMPS}
);

CREATE TABLE stock_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT,${STAMPS}
);

CREATE TABLE stock_areas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id INTEGER NOT NULL REFERENCES stock_locations(id),
  name TEXT NOT NULL,${STAMPS}
);

CREATE TABLE fictional_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  firstname TEXT NOT NULL,
  lastname TEXT NOT NULL,
  email TEXT,
  title TEXT,${STAMPS}
);

-- ------------------------------------------------------------------- contacts
CREATE TABLE contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nr TEXT,
  type TEXT NOT NULL DEFAULT 'company',
  name_1 TEXT NOT NULL,
  name_2 TEXT,
  salutation_id INTEGER REFERENCES salutations(id),
  title_id INTEGER REFERENCES titles(id),
  birthday TEXT,
  street TEXT,
  house_number TEXT,
  address_addition TEXT,
  postcode TEXT,
  city TEXT,
  country_code TEXT NOT NULL DEFAULT 'CH',
  email TEXT,
  email_2 TEXT,
  phone TEXT,
  phone_mobile TEXT,
  website TEXT,
  language TEXT NOT NULL DEFAULT 'de',
  group_ids TEXT,
  sector_id INTEGER REFERENCES contact_sectors(id),
  owner_user_id TEXT,
  vat_number TEXT,
  iban TEXT,
  payment_term_id INTEGER REFERENCES payment_terms(id),
  currency_code TEXT,
  discount_percent REAL,
  is_customer INTEGER NOT NULL DEFAULT 1,
  is_supplier INTEGER NOT NULL DEFAULT 0,
  remarks TEXT,
  archived_at TEXT,${STAMPS}
);
CREATE INDEX contacts_name ON contacts(name_1);
CREATE UNIQUE INDEX contacts_nr ON contacts(nr) WHERE nr IS NOT NULL;

CREATE TABLE contact_relations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  related_contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  description TEXT,${STAMPS}
);

CREATE TABLE additional_addresses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'delivery',
  street TEXT,
  house_number TEXT,
  postcode TEXT,
  city TEXT,
  country_code TEXT NOT NULL DEFAULT 'CH',
  description TEXT,${STAMPS}
);

CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  body TEXT,
  event_date TEXT,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  project_id INTEGER,
  user_id TEXT,${STAMPS}
);

-- ---------------------------------------------------------------- inventory
CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nr TEXT,
  name TEXT NOT NULL,
  description TEXT,
  type TEXT NOT NULL DEFAULT 'product',
  unit_id INTEGER REFERENCES units(id),
  sale_price REAL,
  purchase_price REAL,
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  sales_tax_id INTEGER REFERENCES taxes(id),
  purchase_tax_id INTEGER REFERENCES taxes(id),
  revenue_account_id INTEGER REFERENCES accounts(id),
  expense_account_id INTEGER REFERENCES accounts(id),
  is_stock_tracked INTEGER NOT NULL DEFAULT 0,
  stock_quantity REAL NOT NULL DEFAULT 0,
  stock_minimum REAL,
  stock_location_id INTEGER REFERENCES stock_locations(id),
  stock_area_id INTEGER REFERENCES stock_areas(id),
  supplier_id INTEGER REFERENCES contacts(id),
  ean TEXT,
  weight_kg REAL,
  archived_at TEXT,${STAMPS}
);
CREATE UNIQUE INDEX items_nr ON items(nr) WHERE nr IS NOT NULL;

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id),
  date TEXT NOT NULL,
  quantity REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT 'adjustment',
  document_id INTEGER,
  note TEXT,${STAMPS}
);
CREATE INDEX stock_movements_item ON stock_movements(item_id, date);

-- ------------------------------------------------- sales & purchase documents
CREATE TABLE documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  nr TEXT,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  contact_id INTEGER REFERENCES contacts(id),
  contact_person_id INTEGER REFERENCES contacts(id),
  address TEXT,
  delivery_address TEXT,
  responsible_user_id TEXT,
  project_id INTEGER,
  language TEXT NOT NULL DEFAULT 'de',
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  exchange_rate REAL NOT NULL DEFAULT 1,
  vat_mode TEXT NOT NULL DEFAULT 'excl',
  date TEXT NOT NULL,
  due_date TEXT,
  payment_term_id INTEGER REFERENCES payment_terms(id),
  bank_account_id INTEGER REFERENCES bank_accounts(id),
  reference TEXT,
  header TEXT,
  footer TEXT,
  total_net INTEGER NOT NULL DEFAULT 0,
  total_vat INTEGER NOT NULL DEFAULT 0,
  rounding INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  amount_paid INTEGER NOT NULL DEFAULT 0,
  amount_open INTEGER NOT NULL DEFAULT 0,
  qr_reference TEXT,
  source_id INTEGER REFERENCES documents(id),
  repetition TEXT,
  next_run_date TEXT,
  issued_at TEXT,
  sent_at TEXT,
  accepted_at TEXT,
  rejected_at TEXT,
  cancelled_at TEXT,
  paid_at TEXT,
  reminder_level INTEGER NOT NULL DEFAULT 0,
  journal_entry_id INTEGER,
  notes TEXT,${STAMPS}
);
CREATE INDEX documents_kind ON documents(kind, status, date);
CREATE INDEX documents_contact ON documents(contact_id);
CREATE UNIQUE INDEX documents_nr ON documents(kind, nr) WHERE nr IS NOT NULL;

CREATE TABLE document_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT 'custom',
  item_id INTEGER REFERENCES items(id),
  code TEXT,
  text TEXT,
  quantity REAL NOT NULL DEFAULT 1,
  unit_name TEXT,
  unit_price REAL NOT NULL DEFAULT 0,
  discount_percent REAL NOT NULL DEFAULT 0,
  tax_id INTEGER REFERENCES taxes(id),
  tax_rate REAL NOT NULL DEFAULT 0,
  account_id INTEGER REFERENCES accounts(id),
  is_optional INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX document_positions_doc ON document_positions(document_id, sort);

CREATE TABLE document_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  bank_account_id INTEGER REFERENCES bank_accounts(id),
  payment_type_id INTEGER REFERENCES payment_types(id),
  is_cash_discount INTEGER NOT NULL DEFAULT 0,
  title TEXT,
  bank_transaction_id INTEGER,
  journal_entry_id INTEGER,${STAMPS}
);
CREATE INDEX document_payments_doc ON document_payments(document_id);

CREATE TABLE reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  level INTEGER NOT NULL DEFAULT 1,
  date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  fee INTEGER NOT NULL DEFAULT 0,
  title TEXT,
  header TEXT,
  footer TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  sent_at TEXT,${STAMPS}
);
CREATE INDEX reminders_doc ON reminders(document_id);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  user_name TEXT,${STAMPS}
);
CREATE INDEX comments_doc ON comments(document_id);

-- ------------------------------------------------------------------ purchases
CREATE TABLE bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nr TEXT,
  vendor_nr TEXT,
  contact_id INTEGER REFERENCES contacts(id),
  title TEXT,
  date TEXT NOT NULL,
  due_date TEXT,
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  exchange_rate REAL NOT NULL DEFAULT 1,
  vat_mode TEXT NOT NULL DEFAULT 'incl',
  status TEXT NOT NULL DEFAULT 'draft',
  total_net INTEGER NOT NULL DEFAULT 0,
  total_vat INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  amount_paid INTEGER NOT NULL DEFAULT 0,
  amount_open INTEGER NOT NULL DEFAULT 0,
  iban TEXT,
  qr_reference TEXT,
  payment_message TEXT,
  file_id INTEGER,
  project_id INTEGER,
  journal_entry_id INTEGER,
  booked_at TEXT,
  notes TEXT,${STAMPS}
);
CREATE INDEX bills_status ON bills(status, due_date);
CREATE UNIQUE INDEX bills_nr ON bills(nr) WHERE nr IS NOT NULL;

CREATE TABLE bill_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  text TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  tax_id INTEGER REFERENCES taxes(id),
  tax_rate REAL NOT NULL DEFAULT 0,
  account_id INTEGER REFERENCES accounts(id)
);
CREATE INDEX bill_lines_bill ON bill_lines(bill_id, sort);

CREATE TABLE outgoing_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER REFERENCES bills(id) ON DELETE SET NULL,
  contact_id INTEGER REFERENCES contacts(id),
  execution_date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  bank_account_id INTEGER REFERENCES bank_accounts(id),
  recipient_name TEXT,
  iban TEXT,
  qr_reference TEXT,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  exported_at TEXT,
  paid_at TEXT,
  journal_entry_id INTEGER,${STAMPS}
);
CREATE INDEX outgoing_payments_status ON outgoing_payments(status, execution_date);

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nr TEXT,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  contact_id INTEGER REFERENCES contacts(id),
  amount INTEGER NOT NULL DEFAULT 0,
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  tax_id INTEGER REFERENCES taxes(id),
  account_id INTEGER REFERENCES accounts(id),
  payment_account_id INTEGER REFERENCES accounts(id),
  project_id INTEGER,
  status TEXT NOT NULL DEFAULT 'draft',
  file_id INTEGER,
  journal_entry_id INTEGER,
  notes TEXT,${STAMPS}
);

-- ----------------------------------------------------------------- accounting
CREATE TABLE journal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_nr TEXT,
  date TEXT NOT NULL,
  description TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'manual',
  source_type TEXT,
  source_id INTEGER,
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  exchange_rate REAL NOT NULL DEFAULT 1,
  total INTEGER NOT NULL DEFAULT 0,
  is_locked INTEGER NOT NULL DEFAULT 0,
  reversal_of_id INTEGER REFERENCES journal_entries(id),
  file_id INTEGER,${STAMPS}
);
CREATE INDEX journal_entries_date ON journal_entries(date);
CREATE INDEX journal_entries_source ON journal_entries(source_type, source_id);

CREATE TABLE journal_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  debit_account_id INTEGER NOT NULL REFERENCES accounts(id),
  credit_account_id INTEGER NOT NULL REFERENCES accounts(id),
  amount INTEGER NOT NULL,
  tax_id INTEGER REFERENCES taxes(id),
  vat_amount INTEGER,
  description TEXT,
  contact_id INTEGER
);
CREATE INDEX journal_lines_entry ON journal_lines(entry_id);

CREATE TABLE postings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  line_id INTEGER,
  date TEXT NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  debit INTEGER NOT NULL DEFAULT 0,
  credit INTEGER NOT NULL DEFAULT 0,
  tax_id INTEGER,
  tax_role TEXT,
  description TEXT,
  contra_account_id INTEGER
);
CREATE INDEX postings_account ON postings(account_id, date);
CREATE INDEX postings_date ON postings(date);
CREATE INDEX postings_tax ON postings(tax_id, date);
CREATE INDEX postings_entry ON postings(entry_id);

-- -------------------------------------------------------------------- banking
CREATE TABLE bank_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
  booking_date TEXT NOT NULL,
  value_date TEXT,
  amount INTEGER NOT NULL,
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  counterparty TEXT,
  counterparty_iban TEXT,
  reference TEXT,
  remittance TEXT,
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'unmatched',
  match_type TEXT,
  match_id INTEGER,
  journal_entry_id INTEGER,
  import_batch TEXT,${STAMPS}
);
CREATE UNIQUE INDEX bank_transactions_ext ON bank_transactions(bank_account_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX bank_transactions_status ON bank_transactions(status, booking_date);

-- ----------------------------------------------------------- projects & time
CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nr TEXT,
  name TEXT NOT NULL,
  contact_id INTEGER REFERENCES contacts(id),
  contact_person_id INTEGER REFERENCES contacts(id),
  responsible_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  type TEXT NOT NULL DEFAULT 'customer',
  start_date TEXT,
  end_date TEXT,
  budget_type TEXT NOT NULL DEFAULT 'none',
  budget_hours REAL,
  budget_amount INTEGER,
  hourly_rate REAL,
  description TEXT,
  archived_at TEXT,${STAMPS}
);

CREATE TABLE project_milestones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  due_date TEXT,
  description TEXT,
  is_done INTEGER NOT NULL DEFAULT 0,${STAMPS}
);

CREATE TABLE work_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  milestone_id INTEGER REFERENCES project_milestones(id),
  name TEXT NOT NULL,
  estimated_hours REAL,
  description TEXT,
  is_done INTEGER NOT NULL DEFAULT 0,${STAMPS}
);

CREATE TABLE business_activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  hourly_rate REAL,
  is_billable INTEGER NOT NULL DEFAULT 1,
  account_id INTEGER REFERENCES accounts(id),${STAMPS}
);

CREATE TABLE timesheets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  user_name TEXT,
  user_id TEXT,
  duration_minutes INTEGER NOT NULL DEFAULT 0,
  start_time TEXT,
  end_time TEXT,
  description TEXT,
  contact_id INTEGER REFERENCES contacts(id),
  project_id INTEGER REFERENCES projects(id),
  work_package_id INTEGER REFERENCES work_packages(id),
  activity_id INTEGER REFERENCES business_activities(id),
  is_billable INTEGER NOT NULL DEFAULT 1,
  hourly_rate REAL,
  status TEXT NOT NULL DEFAULT 'open',
  document_id INTEGER REFERENCES documents(id),${STAMPS}
);
CREATE INDEX timesheets_project ON timesheets(project_id, date);

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  description TEXT,
  due_date TEXT,
  assignee_name TEXT,
  assignee_user_id TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'todo',
  contact_id INTEGER REFERENCES contacts(id),
  project_id INTEGER REFERENCES projects(id),
  done_at TEXT,${STAMPS}
);
CREATE INDEX tasks_status ON tasks(status, due_date);

-- -------------------------------------------------------------------- payroll
CREATE TABLE employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nr TEXT,
  firstname TEXT NOT NULL,
  lastname TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  birthday TEXT,
  ahv_number TEXT,
  street TEXT,
  house_number TEXT,
  postcode TEXT,
  city TEXT,
  country_code TEXT NOT NULL DEFAULT 'CH',
  iban TEXT,
  job_title TEXT,
  entry_date TEXT,
  exit_date TEXT,
  workload_percent REAL NOT NULL DEFAULT 100,
  salary_type TEXT NOT NULL DEFAULT 'monthly',
  monthly_salary INTEGER NOT NULL DEFAULT 0,
  hourly_rate REAL,
  thirteenth_salary INTEGER NOT NULL DEFAULT 1,
  bvg_rate REAL NOT NULL DEFAULT 0,
  nbu_rate REAL NOT NULL DEFAULT 0,
  ktg_rate REAL NOT NULL DEFAULT 0,
  withholding_tax_rate REAL NOT NULL DEFAULT 0,
  child_allowance INTEGER NOT NULL DEFAULT 0,
  vacation_days REAL NOT NULL DEFAULT 25,
  is_active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,${STAMPS}
);

CREATE TABLE absences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'vacation',
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  days REAL NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'approved',
  note TEXT,${STAMPS}
);
CREATE INDEX absences_employee ON absences(employee_id, start_date);

CREATE TABLE payslips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  year INTEGER NOT NULL,
  month INTEGER NOT NULL,
  gross INTEGER NOT NULL DEFAULT 0,
  ahv INTEGER NOT NULL DEFAULT 0,
  alv INTEGER NOT NULL DEFAULT 0,
  bvg INTEGER NOT NULL DEFAULT 0,
  nbu INTEGER NOT NULL DEFAULT 0,
  ktg INTEGER NOT NULL DEFAULT 0,
  withholding_tax INTEGER NOT NULL DEFAULT 0,
  allowances INTEGER NOT NULL DEFAULT 0,
  net INTEGER NOT NULL DEFAULT 0,
  employer_cost INTEGER NOT NULL DEFAULT 0,
  details TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  journal_entry_id INTEGER,${STAMPS},
  UNIQUE (employee_id, year, month)
);

-- ---------------------------------------------------------------------- files
CREATE TABLE files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  mime_type TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  storage_key TEXT NOT NULL,
  ref_type TEXT,
  ref_id INTEGER,
  description TEXT,${STAMPS}
);
CREATE INDEX files_ref ON files(ref_type, ref_id);

-- ------------------------------------------------------------------ audit log
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT ${NOW},
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  resource TEXT,
  resource_id TEXT,
  summary TEXT,
  changes TEXT,
  ip TEXT,
  user_agent TEXT,
  hash TEXT
);
CREATE INDEX audit_log_resource ON audit_log(resource, resource_id);
CREATE INDEX audit_log_at ON audit_log(at);
`,
  },
  {
    id: 2,
    name: "agent_inbox",
    sql: `
CREATE TABLE inbox_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL DEFAULT 'upload',
  kind TEXT NOT NULL DEFAULT 'unknown',
  status TEXT NOT NULL DEFAULT 'new',
  title TEXT NOT NULL,
  summary TEXT,
  file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
  sender TEXT,
  subject TEXT,
  body TEXT,
  payload TEXT,
  result TEXT,
  error TEXT,
  thread_id TEXT,${STAMPS}
);
CREATE INDEX inbox_items_status ON inbox_items(status, created_at);

CREATE TABLE agent_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  display TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  created_by TEXT
);
CREATE INDEX agent_messages_thread ON agent_messages(thread_id, id);

ALTER TABLE files ADD COLUMN anthropic_file_id TEXT;
ALTER TABLE files ADD COLUMN sha256 TEXT;
`,
  },
  {
    id: 3,
    name: "compat_api",
    sql: `
-- Fields the compatibility API accepts but Batzio does not model (fax, Skype…),
-- kept per record so they round-trip unchanged.
CREATE TABLE compat_extras (
  kind TEXT NOT NULL,
  record_id INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT ${NOW},
  PRIMARY KEY (kind, record_id)
);

-- Moving in from other accounting software: source id → Batzio id, so an
-- interrupted or repeated import never duplicates records.
CREATE TABLE import_map (
  kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  PRIMARY KEY (kind, source_id)
);

-- VAT settings per calendar year.
CREATE TABLE calendar_years (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL UNIQUE,
  is_vat_subject INTEGER NOT NULL DEFAULT 1,
  is_annual_reporting INTEGER NOT NULL DEFAULT 0,
  vat_accounting_method TEXT NOT NULL DEFAULT 'effective',
  vat_accounting_type TEXT NOT NULL DEFAULT 'agreed',
  default_tax_income_id INTEGER REFERENCES taxes(id),
  default_tax_expense_id INTEGER REFERENCES taxes(id),${STAMPS}
);
`,
  },
  {
    id: 4,
    name: "audit_provenance_and_duplicates",
    sql: `
-- Where a change came from (Batzi conversation and tool, MCP client, API request,
-- quick sentence, email, import) and which change it undoes. Rows from version 2
-- seal both into the hash chain; version 1 rows keep verifying as before.
ALTER TABLE audit_log ADD COLUMN context TEXT;
ALTER TABLE audit_log ADD COLUMN rollback_of INTEGER;
ALTER TABLE audit_log ADD COLUMN hash_version INTEGER NOT NULL DEFAULT 1;
CREATE INDEX audit_log_rollback ON audit_log(rollback_of);

-- Retried requests (Idempotency-Key) replay the first answer instead of acting twice.
CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

-- Records that look like a copy of an earlier one (same receipt twice, same supplier bill,
-- same customer entered twice), until someone merges, removes or dismisses them.
CREATE TABLE duplicates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  resource TEXT NOT NULL,
  record_id INTEGER NOT NULL,
  original_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 100,
  status TEXT NOT NULL DEFAULT 'open',${STAMPS},
  UNIQUE (resource, record_id, original_id)
);
CREATE INDEX duplicates_status ON duplicates(status);
`,
  },
  {
    id: 5,
    name: "swiss_accounting_compliance",
    sql: `
-- Per-year counters for yearly sequences so prior-year postings never reset the current year.
CREATE TABLE sequence_counters (
  key TEXT NOT NULL,
  year INTEGER NOT NULL,
  next_value INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (key, year)
);

-- Tax side on journal lines (debit/credit) and foreign-currency tracking on postings.
ALTER TABLE journal_lines ADD COLUMN tax_side TEXT;
ALTER TABLE postings ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'CHF';
ALTER TABLE postings ADD COLUMN exchange_rate REAL NOT NULL DEFAULT 1;
ALTER TABLE postings ADD COLUMN amount_foreign INTEGER;

-- Reverse-charge (Bezugsteuer) tax configuration.
ALTER TABLE taxes ADD COLUMN is_reverse_charge INTEGER NOT NULL DEFAULT 0;
ALTER TABLE taxes ADD COLUMN contra_account_id INTEGER REFERENCES accounts(id);
ALTER TABLE taxes ADD COLUMN contra_vat_form_digit TEXT;

-- Supply period (Art. 26 MWSTG) and immutable issued flag on sales documents.
ALTER TABLE documents ADD COLUMN supply_date TEXT;
ALTER TABLE documents ADD COLUMN supply_date_to TEXT;
ALTER TABLE documents ADD COLUMN was_issued INTEGER NOT NULL DEFAULT 0;

-- Foreign-currency base amounts and exchange rates on payments and expenses.
ALTER TABLE document_payments ADD COLUMN amount_base INTEGER;
ALTER TABLE document_payments ADD COLUMN exchange_rate REAL;
ALTER TABLE outgoing_payments ADD COLUMN amount_base INTEGER;
ALTER TABLE outgoing_payments ADD COLUMN exchange_rate REAL;
ALTER TABLE expenses ADD COLUMN exchange_rate REAL NOT NULL DEFAULT 1;

-- Employer contribution rates and weekly hours for Swiss payroll (BVG/KTG/NBU).
ALTER TABLE employees ADD COLUMN bvg_employer_rate REAL;
ALTER TABLE employees ADD COLUMN ktg_employer_rate REAL;
ALTER TABLE employees ADD COLUMN weekly_hours REAL;

-- Earlier versions could hand out a number twice. The first entry keeps it, later ones
-- become "2026-00002/2", and the audit log says so.
CREATE INDEX journal_entries_ref_lookup ON journal_entries(ref_nr);
CREATE TABLE _renumbered AS
SELECT j.id AS id, j.ref_nr AS old_nr,
       j.ref_nr || '/' || (SELECT COUNT(*) FROM journal_entries o WHERE o.ref_nr = j.ref_nr AND o.id <= j.id) AS new_nr
FROM journal_entries j
WHERE EXISTS (SELECT 1 FROM journal_entries o WHERE o.ref_nr = j.ref_nr AND o.id < j.id);
UPDATE journal_entries SET ref_nr = (SELECT new_nr FROM _renumbered r WHERE r.id = journal_entries.id)
WHERE id IN (SELECT id FROM _renumbered);
INSERT INTO audit_log (actor_type, actor_name, source, action, resource, resource_id, summary, changes, hash_version)
SELECT 'system', 'Batzio', 'system', 'update', 'journal_entries', CAST(id AS TEXT),
       'Number ' || old_nr || ' was used twice, now ' || new_nr,
       json_object('ref_nr', json_object('from', old_nr, 'to', new_nr)), 2
FROM _renumbered;
DROP TABLE _renumbered;
DROP INDEX journal_entries_ref_lookup;

-- Prevent duplicate journal reference numbers.
CREATE UNIQUE INDEX journal_entries_ref_nr ON journal_entries(ref_nr) WHERE ref_nr IS NOT NULL;

-- Backfill yearly sequence counters and was_issued for already-migrated tenants.
INSERT OR IGNORE INTO sequence_counters (key, year, next_value)
SELECT key, COALESCE(last_year, CAST(strftime('%Y','now') AS INTEGER)), next_value
FROM sequences
WHERE reset = 'yearly';

UPDATE documents SET was_issued = 1 WHERE status != 'draft' OR issued_at IS NOT NULL;
`,
  },
  {
    id: 6,
    name: "ledger_exactness",
    sql: `
-- Write-offs are no consideration received (VAT on the cash basis).
ALTER TABLE document_payments ADD COLUMN is_write_off INTEGER NOT NULL DEFAULT 0;
UPDATE document_payments SET is_write_off = 1 WHERE title = 'Write-off' AND bank_account_id IS NULL AND payment_type_id IS NULL;

-- Salary payments belong to a payslip (they were recognised by their message before).
ALTER TABLE outgoing_payments ADD COLUMN payslip_id INTEGER REFERENCES payslips(id) ON DELETE SET NULL;
UPDATE outgoing_payments SET payslip_id = (
  SELECT p.id FROM payslips p JOIN employees e ON e.id = p.employee_id
  WHERE outgoing_payments.message = printf('Salary %02d/%d – ', p.month, p.year) || trim(e.firstname || ' ' || e.lastname) LIMIT 1
) WHERE bill_id IS NULL AND message LIKE 'Salary %';
CREATE INDEX outgoing_payments_payslip ON outgoing_payments(payslip_id) WHERE payslip_id IS NOT NULL;

-- FX revaluations are ordinary results of the year, not closing entries.
UPDATE journal_entries SET type = 'fx_revaluation' WHERE type = 'closing' AND description LIKE 'Foreign currency revaluation %';
-- Exchange differences carry no foreign amount.
UPDATE postings SET amount_foreign = 0 WHERE amount_foreign IS NULL AND description = 'Exchange rate difference';

-- ESTV form since 1 January 2024: acquisition tax is declared under 383.
UPDATE taxes SET contra_vat_form_digit = '383' WHERE contra_vat_form_digit = '382' AND rate IN (8.1, 3.8, 2.6);

-- Indexes for the questions asked on every screen. The one on postings answers
-- balances and ledgers without reading the table itself.
DROP INDEX postings_account;
CREATE INDEX postings_account ON postings(account_id, date, entry_id, debit, credit);
CREATE INDEX outgoing_payments_bill ON outgoing_payments(bill_id) WHERE bill_id IS NOT NULL;
CREATE INDEX audit_log_unsealed ON audit_log(id) WHERE hash IS NULL;
CREATE INDEX documents_date ON documents(kind, date);
CREATE INDEX bills_date ON bills(date);
CREATE INDEX bills_contact ON bills(contact_id);
CREATE INDEX bank_transactions_date ON bank_transactions(booking_date);
CREATE INDEX document_payments_date ON document_payments(date);

-- Difference between VAT charged and VAT owed with the net tax rate method.
INSERT INTO accounts (number, name, type, group_id, is_active, is_system)
SELECT '3809', 'MWST Saldosteuersatz', 'revenue', (SELECT group_id FROM accounts WHERE number = '3800'), 1, 0
WHERE EXISTS (SELECT 1 FROM accounts WHERE number = '3800') AND NOT EXISTS (SELECT 1 FROM accounts WHERE number = '3809');
`,
  },
  {
    id: 7,
    name: "moving_in",
    sql: `
-- Another program's journal, row by row as it is booked there. Bookings are built from
-- it, and the reports are checked against it.
CREATE TABLE import_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL UNIQUE,
  run TEXT NOT NULL,
  group_key TEXT NOT NULL,
  ref_class TEXT,
  ref_id TEXT,
  ref_uuid TEXT,
  ref_nr TEXT,
  date TEXT NOT NULL,
  debit_account_id INTEGER,
  credit_account_id INTEGER,
  cents INTEGER NOT NULL,
  exact REAL NOT NULL,
  currency_code TEXT NOT NULL DEFAULT 'CHF',
  exchange_rate REAL NOT NULL DEFAULT 1,
  foreign_cents INTEGER,
  description TEXT,
  tax_id INTEGER,
  vat_cents INTEGER,
  boundary TEXT
);
CREATE INDEX import_journal_group ON import_journal(group_key);
CREATE INDEX import_journal_date ON import_journal(date);

-- The bookings to build, in order, each a group of the rows above.
CREATE TABLE import_groups (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  group_key TEXT NOT NULL UNIQUE,
  date TEXT NOT NULL
);

-- What other records of the source say about a booking (VAT codes, receipt numbers, files).
CREATE TABLE import_notes (
  kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (kind, source_id)
);

ALTER TABLE journal_entries ADD COLUMN import_key TEXT;
ALTER TABLE journal_entries ADD COLUMN import_hash TEXT;
CREATE UNIQUE INDEX journal_entries_import_key ON journal_entries(import_key) WHERE import_key IS NOT NULL;

-- Net tax rates can change from year to year.
ALTER TABLE calendar_years ADD COLUMN net_tax_rate_1 REAL;
ALTER TABLE calendar_years ADD COLUMN net_tax_rate_2 REAL;
`,
  },
];
