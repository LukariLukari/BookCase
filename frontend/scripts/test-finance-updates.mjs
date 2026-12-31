import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/app/business/expenses/transactionUpdates.ts', import.meta.url), 'utf8');
const exports = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports });
const { accountDelta, categoryDelta, mergeTransaction, overlayTransactions, recentAccountId, applyTransactionChanges, changeTotals, editTransactionRow } = exports;
const row = (patch = {}) => ({ id: 'one', type: 'expense', amount: 30, categoryId: 'food', date: '2026-11-02T05:00:00.000Z', createdAt: '2026-11-02T06:00:00.000Z', account: { id: 'cash' }, destinationAccount: null, ...patch });
const delta = (...args) => ({ ...accountDelta(...args) });

test('Confirmed income and expense update only their wallet and category', () => {
  assert.deepEqual(delta('cash', row()), { balance: -30, count: 1 });
  assert.deepEqual(delta('cash', row({ type: 'income' })), { balance: 30, count: 1 });
  assert.deepEqual(delta('bank', row()), { balance: 0, count: 0 });
  assert.equal(categoryDelta('food', row()), 1);
});

test('Transfers update both wallets without contributing to category counts', () => {
  const transfer = row({ type: 'transfer', categoryId: null, destinationAccount: { id: 'bank' } });
  assert.deepEqual(delta('cash', transfer), { balance: -30, count: 1 });
  assert.deepEqual(delta('bank', transfer), { balance: 30, count: 1 });
  assert.equal(categoryDelta('food', transfer), 0);
});

test('Editing reverses the old amount, type, wallet and category before applying the result', () => {
  const previous = row();
  const saved = row({ type: 'income', amount: 50, categoryId: 'salary', account: { id: 'bank' } });
  assert.deepEqual(delta('cash', saved, previous), { balance: 30, count: -1 });
  assert.deepEqual(delta('bank', saved, previous), { balance: 50, count: 1 });
  assert.equal(categoryDelta('food', saved, previous), -1);
  assert.equal(categoryDelta('salary', saved, previous), 1);
  assert.deepEqual(delta('cash', row({ amount: 40 }), previous), { balance: -10, count: 0 });
  assert.equal(categoryDelta('food', row({ amount: 40 }), previous), 0);
});

test('Editing transfer direction reverses both original wallet effects', () => {
  const previous = row({ type: 'transfer', destinationAccount: { id: 'bank' }, categoryId: null });
  const saved = row({ type: 'transfer', amount: 20, account: { id: 'bank' }, destinationAccount: { id: 'cash' }, categoryId: null });
  assert.deepEqual(delta('cash', saved, previous), { balance: 50, count: 0 });
  assert.deepEqual(delta('bank', saved, previous), { balance: -50, count: 0 });
});

test('Incremental merge orders backdated entries and edits, without duplicates or mutation', () => {
  const items = [row(), row({ id: 'old', date: '2026-10-01T05:00:00.000Z' })];
  const saved = row({ id: 'middle', date: '2026-10-15T05:00:00.000Z' });
  assert.deepEqual(Array.from(mergeTransaction(items, saved), item => item.id), ['one', 'middle', 'old']);
  assert.deepEqual(Array.from(mergeTransaction(items, row({ date: '2026-09-01T05:00:00.000Z' })), item => item.id), ['old', 'one']);
  assert.deepEqual(Array.from(mergeTransaction(items, row({ id: 'new', createdAt: '2026-11-02T07:00:00.000Z' })), item => item.id), ['new', 'one', 'old']);
  assert.equal(items.length, 2);
  assert.equal(items[0].date, '2026-11-02T05:00:00.000Z');
});

test('Pending rows appear immediately, roll back independently and never duplicate a server snapshot', () => {
  const snapshot = [row()];
  const first = row({ id: 'pending-a', amount: 11 });
  const second = row({ id: 'pending-b', amount: 22 });
  assert.equal(overlayTransactions(snapshot, [first, second]).length, 3);
  // First request fails while the other is still in flight.
  const rolledBack = overlayTransactions(snapshot, [second]);
  assert.equal(rolledBack.length, 2);
  assert.ok(!rolledBack.some(item => item.id === first.id));
  // Second commits before its HTTP acknowledgement arrives.
  const committed = mergeTransaction(snapshot, second);
  assert.equal(overlayTransactions(committed, [second]).length, 2);
  assert.equal(overlayTransactions(snapshot, []), snapshot);
  assert.equal(snapshot.length, 1);
});

test('New entries default to the wallet of the most recently created income or expense', () => {
  const accounts = [{ id: 'cash' }, { id: 'bank' }];
  const backdated = row({ id: 'backdated', date: '2026-10-01T05:00:00.000Z', createdAt: '2026-11-03T06:00:00.000Z', account: { id: 'bank' } });
  const transfer = row({ id: 'transfer', type: 'transfer', createdAt: '2026-11-04T06:00:00.000Z', destinationAccount: { id: 'bank' } });
  const deleted = row({ id: 'deleted', createdAt: '2026-11-05T06:00:00.000Z', account: { id: 'removed' } });
  assert.equal(recentAccountId([deleted, transfer, row(), backdated], accounts), 'bank');
  assert.equal(recentAccountId([transfer], accounts), undefined);
  assert.equal(recentAccountId([], accounts), undefined);
});

test('Applying a bulk change and then its reversal restores the list, balances and counts', () => {
  const items = [row(), row({ id: 'two', type: 'income', amount: 50, categoryId: 'salary' }), row({ id: 'three', date: '2026-10-01T05:00:00.000Z' })];
  const saved = items.slice(0, 2).map(item => editTransactionRow(item, { date: '2026-09-01', amount: '7' }, { id: 'bank', name: 'Bank', type: 'bank' }, { id: 'food', name: 'Food', type: 'expense', icon: 'i', color: 'c' }));
  const changes = saved.map((item, index) => ({ id: item.id, saved: item, previous: items[index] }));
  const next = applyTransactionChanges(items, changes);
  assert.deepEqual(Array.from(next, item => item.id), ['three', 'one', 'two']);
  const totals = changeTotals(changes);
  assert.deepEqual({ ...totals.accounts.get('cash') }, { balance: -20, count: -2 });
  assert.deepEqual({ ...totals.accounts.get('bank') }, { balance: -14, count: 2 });
  assert.equal(totals.categories.get('food'), 1);
  assert.equal(totals.categories.get('salary'), -1);
  const undo = changes.map(change => ({ id: change.id, saved: change.previous, previous: change.saved }));
  assert.deepEqual(Array.from(applyTransactionChanges(next, undo), item => item.id), ['one', 'two', 'three']);
  for (const total of changeTotals([...changes, ...undo]).accounts.values()) assert.deepEqual({ ...total }, { balance: 0, count: 0 });
});

test('Deletions reverse both wallets of a transfer; bulk edits keep its wallets and category', () => {
  const transfer = row({ type: 'transfer', categoryId: null, destinationAccount: { id: 'bank' } });
  const totals = changeTotals([{ id: 'one', saved: null, previous: transfer }]).accounts;
  assert.deepEqual([{ ...totals.get('cash') }, { ...totals.get('bank') }], [{ balance: 30, count: -1 }, { balance: -30, count: -1 }]);
  assert.equal(applyTransactionChanges([transfer], [{ id: 'one', saved: null }]).length, 0);
  const edited = editTransactionRow(transfer, { description: 'x' }, { id: 'other' }, { id: 'food', type: 'expense' });
  assert.deepEqual([edited.type, edited.categoryId, edited.account.id, edited.description], ['transfer', null, 'cash', 'x']);
});
