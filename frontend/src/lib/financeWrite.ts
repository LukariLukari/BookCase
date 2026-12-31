import { transactionRows } from './financeRead';

// Each edit is one PostgreSQL statement: ownership checks, the update and the updated
// rows share a single round trip and either all apply or none do.
export type TransactionEdit = {
  accountId: string; destinationAccountId: string; type: string; amount: string; categoryId: string; description: string; date: string;
};
export type EditRow = {
  found: boolean; currency: string | null; destinationCurrency: string | null; categoryFound: boolean; transactions: unknown[];
};

export function editTransactionQuery(userId: string, id: string, edit: TransactionEdit) {
  return {
    text: `WITH target AS (
  SELECT "id", "bookId" FROM "FinanceTransaction" WHERE "id" = $2::text AND "userId" = $1::text
), source AS (
  SELECT "id", "currency" FROM "MoneyAccount" WHERE "id" = $3::text AND "userId" = $1::text AND "bookId" = (SELECT "bookId" FROM target)
), destination AS (
  SELECT "id", "currency" FROM "MoneyAccount" WHERE $5::text = 'transfer' AND "id" = $4::text AND "userId" = $1::text AND "bookId" = (SELECT "bookId" FROM target)
), chosen AS (
  SELECT "id", "name" FROM "FinanceCategory" WHERE "id" = $7::text AND "userId" = $1::text AND "type" = $5::text
), changed AS (
  UPDATE "FinanceTransaction" t SET "accountId" = source."id", "currency" = source."currency", "type" = $5::text, "amount" = $6::numeric,
    "destinationAccountId" = (SELECT "id" FROM destination), "categoryId" = (SELECT "id" FROM chosen),
    "category" = COALESCE((SELECT "name" FROM chosen), 'Chuyển tiền'), "description" = NULLIF($8::text, ''),
    "transactionDate" = $9::timestamp, "updatedAt" = timezone('UTC', now())
  FROM target, source
  WHERE t."id" = target."id" AND (
    ($5::text = 'transfer' AND EXISTS(SELECT 1 FROM destination WHERE destination."id" <> source."id" AND destination."currency" = source."currency"))
    OR ($5::text IN ('income','expense') AND EXISTS(SELECT 1 FROM chosen))
  )
  RETURNING t.*
)
SELECT EXISTS(SELECT 1 FROM target) AS found, (SELECT "currency" FROM source) AS currency,
  (SELECT "currency" FROM destination) AS "destinationCurrency", EXISTS(SELECT 1 FROM chosen) AS "categoryFound",
  ${transactionRows('changed')} AS transactions`,
    values: [userId, id, edit.accountId, edit.destinationAccountId, edit.type, edit.amount, edit.categoryId, edit.description, edit.date],
  };
}

// A null field stays unchanged. Transfers keep their wallets and have no category.
export type BulkChanges = { accountId: string | null; categoryId: string | null; date: string | null; description: string | null; amount: string | null };
export type BulkRow = { bookFound: boolean; accountFound: boolean; categoryFound: boolean; currencyMatches: boolean; transactions: unknown[] };

export function bulkEditQuery(userId: string, bookId: string, ids: string[], changes: BulkChanges) {
  return {
    text: `WITH book AS (
  SELECT "id" FROM "ExpenseBook" WHERE "id" = $2::text AND "userId" = $1::text
), target AS (
  SELECT "id", "type", "currency" FROM "FinanceTransaction"
  WHERE "userId" = $1::text AND "bookId" = (SELECT "id" FROM book) AND "id" IN (SELECT jsonb_array_elements_text($3::jsonb))
), source AS (
  SELECT "id", "currency" FROM "MoneyAccount" WHERE "id" = $4::text AND "userId" = $1::text AND "bookId" = (SELECT "id" FROM book)
), chosen AS (
  SELECT "id", "name", "type" FROM "FinanceCategory" WHERE "id" = $5::text AND "userId" = $1::text AND "type" IN ('income','expense')
), checks AS (
  SELECT EXISTS(SELECT 1 FROM book) AS "bookFound",
    ($4::text IS NULL OR EXISTS(SELECT 1 FROM source)) AS "accountFound",
    ($5::text IS NULL OR EXISTS(SELECT 1 FROM chosen)) AS "categoryFound",
    ($4::text IS NULL OR NOT EXISTS(SELECT 1 FROM target WHERE "type" <> 'transfer' AND "currency" <> (SELECT "currency" FROM source))) AS "currencyMatches"
), changed AS (
  UPDATE "FinanceTransaction" t SET
    "accountId" = CASE WHEN t."type" = 'transfer' THEN t."accountId" ELSE COALESCE((SELECT "id" FROM source), t."accountId") END,
    "type" = CASE WHEN t."type" = 'transfer' THEN t."type" ELSE COALESCE((SELECT "type" FROM chosen), t."type") END,
    "categoryId" = CASE WHEN t."type" = 'transfer' THEN t."categoryId" ELSE COALESCE((SELECT "id" FROM chosen), t."categoryId") END,
    "category" = CASE WHEN t."type" = 'transfer' THEN t."category" ELSE COALESCE((SELECT "name" FROM chosen), t."category") END,
    "transactionDate" = COALESCE($6::timestamp, t."transactionDate"),
    "description" = CASE WHEN $7::text IS NULL THEN t."description" ELSE NULLIF($7::text, '') END,
    "amount" = COALESCE($8::numeric, t."amount"), "updatedAt" = timezone('UTC', now())
  FROM target, checks
  WHERE t."id" = target."id" AND checks."bookFound" AND checks."accountFound" AND checks."categoryFound" AND checks."currencyMatches"
  RETURNING t.*
)
SELECT checks.*, ${transactionRows('changed')} AS transactions FROM checks`,
    values: [userId, bookId, JSON.stringify(ids), changes.accountId, changes.categoryId, changes.date, changes.description, changes.amount],
  };
}

export const maxAmount = 9_999_999_999_999_999;
// The stored timestamp has no time zone and always holds UTC.
export function parseTransactionDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T12:00:00+07:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().replace('Z', '');
}
export function parseAmount(value: unknown): string | null {
  const amount = typeof value === 'string' && value.trim() ? Number(value) : typeof value === 'number' ? value : NaN;
  const fixed = Number.isFinite(amount) && amount <= maxAmount ? amount.toFixed(2) : '';
  return Number(fixed) > 0 ? fixed : null;
}
