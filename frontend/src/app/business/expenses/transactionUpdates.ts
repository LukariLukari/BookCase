type SavedTransaction = {
  id: string;
  type: 'income' | 'expense' | 'transfer';
  amount: number;
  categoryId: string | null;
  date: string;
  createdAt: string;
  account: { id: string };
  destinationAccount: { id: string } | null;
};

export function accountDelta(id: string, saved: SavedTransaction, previous: SavedTransaction | null = null) {
  const effect = (item: SavedTransaction | null) => {
    if (!item) return { balance: 0, count: 0 };
    const source = item.account.id === id;
    const destination = item.type === 'transfer' && item.destinationAccount?.id === id;
    return {
      balance: (source ? (item.type === 'income' ? item.amount : -item.amount) : 0) + (destination ? item.amount : 0),
      count: Number(source) + Number(destination),
    };
  };
  const next = effect(saved), old = effect(previous);
  return { balance: next.balance - old.balance, count: next.count - old.count };
}

export function categoryDelta(id: string, saved: SavedTransaction, previous: SavedTransaction | null = null) {
  return Number(saved.categoryId === id) - Number(previous?.categoryId === id);
}

// The wallet of the newest entry by creation time, so backdated entries count too.
export function recentAccountId(items: SavedTransaction[], accounts: { id: string }[]): string | undefined {
  const available = new Set(accounts.map(account => account.id));
  let recent: SavedTransaction | undefined;
  for (const item of items) {
    if (item.type !== 'transfer' && available.has(item.account.id) && (!recent || item.createdAt > recent.createdAt)) recent = item;
  }
  return recent?.account.id;
}

// Binary search the insertion point; copy once and preserve references to unchanged rows.
export function mergeTransaction<T extends SavedTransaction>(items: T[], saved: T): T[] {
  const remaining = items.filter(item => item.id !== saved.id);
  let low = 0, high = remaining.length;
  while (low < high) {
    const middle = (low + high) >>> 1, item = remaining[middle];
    if (item.date > saved.date || (item.date === saved.date && item.createdAt >= saved.createdAt)) low = middle + 1;
    else high = middle;
  }
  remaining.splice(low, 0, saved);
  return remaining;
}

export function overlayTransactions<T extends SavedTransaction>(items: T[], pending: T[]): T[] {
  if (!pending.length) return items;
  // A snapshot can already contain an in-flight write. The UUID is the identity.
  const known = new Set(items.map(item => item.id));
  let result = items;
  for (const item of pending) if (!known.has(item.id)) {
    result = mergeTransaction(result, item);
    known.add(item.id);
  }
  return result;
}

// null means the transaction does not exist before or after the change.
export type TransactionChange<T extends SavedTransaction = SavedTransaction> = { id: string; saved: T | null; previous: T | null };

export function changeTotals(changes: TransactionChange[]) {
  const accounts = new Map<string, { balance: number; count: number }>(), categories = new Map<string, number>();
  const add = (item: SavedTransaction | null, sign: 1 | -1) => {
    if (!item) return;
    for (const id of new Set([item.account.id, ...(item.type === 'transfer' && item.destinationAccount ? [item.destinationAccount.id] : [])])) {
      const delta = accountDelta(id, item), total = accounts.get(id) || { balance: 0, count: 0 };
      accounts.set(id, { balance: total.balance + sign * delta.balance, count: total.count + sign * delta.count });
    }
    if (item.categoryId) categories.set(item.categoryId, (categories.get(item.categoryId) || 0) + sign);
  };
  for (const { saved, previous } of changes) { add(saved, 1); add(previous, -1); }
  return { accounts, categories };
}

export function applyTransactionChanges<T extends SavedTransaction>(items: T[], changes: { id: string; saved: T | null }[]): T[] {
  if (!changes.length) return items;
  if (changes.length === 1 && changes[0].saved) return mergeTransaction(items, changes[0].saved);
  const latest = new Map(changes.map(change => [change.id, change.saved]));
  const result = items.filter(item => !latest.has(item.id));
  const saved = [...latest.values()].filter((item): item is NonNullable<typeof item> => !!item);
  if (!saved.length) return result;
  const later = (a: string, b: string) => a < b ? 1 : a > b ? -1 : 0;
  return [...result, ...saved].sort((a, b) => later(a.date, b.date) || later(a.createdAt, b.createdAt));
}

export type TransactionChanges = { accountId?: string; categoryId?: string; date?: string; description?: string; amount?: string };
type EditableTransaction = SavedTransaction & {
  currency: string; category: string; categoryIcon: string | null; categoryColor: string | null; description: string;
  account: { id: string; name: string; type: string };
};

// Mirrors the server's bulk edit so the list updates before the response arrives.
export function editTransactionRow<T extends EditableTransaction>(item: T, changes: TransactionChanges,
  account?: { id: string; name: string; type: string }, category?: { id: string; name: string; type: string; icon: string; color: string }): T {
  return {
    ...item,
    ...(item.type !== 'transfer' && account ? { account: { id: account.id, name: account.name, type: account.type } } : {}),
    ...(item.type !== 'transfer' && category ? { type: category.type, categoryId: category.id, category: category.name, categoryIcon: category.icon, categoryColor: category.color } : {}),
    ...(changes.date ? { date: new Date(`${changes.date}T12:00:00+07:00`).toISOString() } : {}),
    ...(changes.description !== undefined ? { description: changes.description } : {}),
    ...(changes.amount ? { amount: Number(changes.amount) } : {}),
  };
}
