import { N_, type Msg } from "@batzio/i18n";

/** The steps of moving in, shared by the importer and the progress display (safe for client bundles). */
export const IMPORT_PHASES = [
  "company",
  "reference",
  "years",
  "contacts",
  "archived_contacts",
  "relations",
  "items",
  "projects",
  "timesheets",
  "notes",
  "tasks",
  "quotes",
  "orders",
  "deliveries",
  "invoices",
  "purchase_orders",
  "bills",
  "expenses",
  "entries",
  "journal",
  "booking",
  "check",
  "files",
] as const;
export type ImportPhase = (typeof IMPORT_PHASES)[number];

export interface PhaseCount {
  imported: number;
  skipped: number;
  failed: number;
}

export interface AccountDifference {
  number: string;
  name: string;
  /** In Rappen, positive = debit. */
  source: number;
  here: number;
}

export interface YearCheck {
  name: string;
  from: string;
  to: string;
  rows: number;
  accounts: number;
  assets: number;
  liabilities: number;
  profit: number;
  differences: AccountDifference[];
}

/** The reports here against the journal as it came from the other program. */
export interface Reconciliation {
  years: YearCheck[];
  /** Bookings made here that the source does not know. */
  own: number;
  /** Rows dated outside every business year. */
  outside: number;
  /** Rows with fractions of a Rappen. */
  fractions: number;
  matches: boolean;
}

export interface ImportProgress {
  phase: ImportPhase | "done";
  cursor: number;
  counts: Partial<Record<ImportPhase, PhaseCount>>;
  warnings: Msg[];
  startedAt: string;
  finishedAt: string | null;
  /** Where the data comes from: another program's API or a journal file. */
  mode?: "api" | "file";
  /** Marks what this run has seen. */
  run?: string;
  /** When the last complete run began: records unchanged since are left alone. */
  since?: string | null;
  report?: Reconciliation | null;
}

/** Labels for progress displays (translated by the UI). */
export const PHASE_LABELS: Record<ImportPhase, string> = {
  company: N_("Company profile"),
  reference: N_("Accounts, VAT codes and lists"),
  years: N_("Business years and VAT periods"),
  contacts: N_("Contacts"),
  archived_contacts: N_("Archived contacts"),
  relations: N_("Contact relations"),
  items: N_("Products & services"),
  projects: N_("Projects"),
  timesheets: N_("Time tracking"),
  notes: N_("Notes"),
  tasks: N_("Tasks"),
  quotes: N_("Quotes"),
  orders: N_("Sales orders"),
  deliveries: N_("Delivery notes"),
  invoices: N_("Invoices"),
  purchase_orders: N_("Purchase orders"),
  bills: N_("Supplier bills"),
  expenses: N_("Expenses"),
  entries: N_("Manual journal entries"),
  journal: N_("Journal"),
  booking: N_("Bookings"),
  check: N_("Comparison of all reports"),
  files: N_("Files and receipts"),
};
