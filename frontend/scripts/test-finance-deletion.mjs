// Uses in-memory database doubles; never connects to or modifies a live database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function loadModule(file, imports = {}) {
  const exports = {};
  const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports, Date, Number, JSON, require: name => imports[name] });
  return exports;
}
const financeWrite = loadModule('../src/lib/financeWrite.ts', { './financeRead': loadModule('../src/lib/financeRead.ts') });

function loadRoute(name, prisma, authenticated = true, querySql = async () => { throw new Error('Unexpected SQL'); }) {
  const source = fs.readFileSync(new URL(`../src/app/api/business/finance/${name}/route.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const imports = {
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
    '@/lib/auth': { getRequestUser: () => authenticated ? { id: 'owner' } : null },
    '@/lib/db': { prisma },
    '@/lib/sql': { querySql },
    '@/lib/financeWrite': financeWrite,
  };
  vm.runInNewContext(code, { exports, require: name => {
    assert.ok(name in imports, `Unexpected import: ${name}`);
    return imports[name];
  }, Date, Set });
  return exports;
}

function fixture() {
  let rows = [
    { id: 'income', userId: 'owner', bookId: 'book', accountId: 'cash', type: 'income', amount: 100 },
    { id: 'expense', userId: 'owner', bookId: 'book', accountId: 'cash', type: 'expense', amount: 30 },
    { id: 'transfer', userId: 'owner', bookId: 'book', accountId: 'cash', destinationAccountId: 'bank', type: 'transfer', amount: 20 },
    { id: 'foreign', userId: 'other', bookId: 'foreign-book', type: 'income', amount: 999 },
    { id: 'other-book', userId: 'owner', bookId: 'second-book', type: 'income', amount: 999 },
  ];
  let mutations = 0;
  const accounts = [{ id: 'cash', openingBalance: 50 }, { id: 'bank', openingBalance: 10 }];
  const prisma = {
    expenseBook: {
      findFirst: async ({ where }) => where.userId === 'owner' && where.id === 'book' ? { id: 'book' } : null,
      findMany: async () => [{ id: 'book', name: 'Test', defaultCurrency: 'VND', accounts: accounts.map(account => ({
        ...account, name: account.id, type: 'cash', currency: 'VND', creditLimit: null, editHistory: [],
        transactions: rows.filter(row => row.accountId === account.id),
        incomingTransfers: rows.filter(row => row.destinationAccountId === account.id),
      })) }],
    },
    financeTransaction: { groupBy: async ({ by, where }) => {
      const groups = new Map();
      for (const row of rows.filter(row => row.userId === where.userId && (!where.type || row.type === where.type))) {
        const values = by.map(key => row[key]);
        if (values.some(value => value === undefined || value === null)) continue;
        const key = JSON.stringify(values);
        const group = groups.get(key) || { ...Object.fromEntries(by.map((key, index) => [key, values[index]])), _sum: { amount: 0 }, _count: { _all: 0 } };
        group._sum.amount += row.amount;
        group._count._all++;
        groups.set(key, group);
      }
      return [...groups.values()];
    }, deleteMany: async ({ where }) => {
      mutations++;
      const remaining = rows.filter(row => !(row.userId === where.userId && row.bookId === where.bookId && where.id.in.includes(row.id)));
      const count = rows.length - remaining.length;
      rows = remaining;
      return { count };
    } },
  };
  return { prisma, rows: () => rows, mutations: () => mutations };
}
const request = body => new Request('https://test.local/api/business/finance/transactions', { method: 'DELETE', body: JSON.stringify(body) });

test('Bulk deletion requires authentication and a nonempty explicit selection', async () => {
  const f = fixture();
  assert.equal((await loadRoute('transactions', f.prisma, false).DELETE(request({ bookId: 'book', ids: ['income'] }))).status, 401);
  const route = loadRoute('transactions', f.prisma);
  for (const body of [null, {}, { bookId: 'book', ids: [] }, { bookId: 'book', ids: [''] }, { bookId: 'book', ids: [1] }]) {
    assert.equal((await route.DELETE(request(body))).status, 400);
  }
  assert.equal((await route.DELETE(new Request('https://test.local', { method: 'DELETE', body: '{' }))).status, 400);
  assert.equal(f.mutations(), 0);
});

test('Deletion stays within the authenticated book and confirmed IDs; retries are safe', async () => {
  const f = fixture(), route = loadRoute('transactions', f.prisma);
  assert.equal((await route.DELETE(request({ bookId: 'foreign-book', ids: ['foreign'] }))).status, 404);
  assert.equal(f.mutations(), 0);
  const body = { bookId: 'book', ids: ['income', 'income', 'foreign', 'other-book', 'missing'] };
  assert.equal((await (await route.DELETE(request(body))).json()).deletedCount, 1);
  assert.deepEqual(f.rows().map(row => row.id), ['expense', 'transfer', 'foreign', 'other-book']);
  assert.equal((await (await route.DELETE(request(body))).json()).deletedCount, 0);
});

test('Deleting income, expense and transfers restores both wallet balances to opening balances', async () => {
  const f = fixture(), route = loadRoute('transactions', f.prisma), books = loadRoute('books', f.prisma);
  const balances = async () => (await (await books.GET(request({}))).json())[0].accounts.map(account => [account.balance, account.transactionCount]);
  assert.deepEqual(await balances(), [[100, 3], [30, 1]]);
  await route.DELETE(request({ bookId: 'book', ids: ['expense'] }));
  assert.deepEqual(await balances(), [[130, 2], [30, 1]]);
  await route.DELETE(request({ bookId: 'book', ids: ['transfer'] }));
  assert.deepEqual(await balances(), [[150, 1], [10, 0]]);
  await route.DELETE(request({ bookId: 'book', ids: ['income'] }));
  assert.deepEqual(await balances(), [[50, 0], [10, 0]]);
  assert.equal(f.rows().filter(row => row.bookId === 'book').length, 0);
});

test('A failed atomic deletion is not reported as success', async () => {
  const f = fixture();
  f.prisma.financeTransaction.deleteMany = async () => { throw new Error('Database unavailable'); };
  await assert.rejects(loadRoute('transactions', f.prisma).DELETE(request({ bookId: 'book', ids: ['income', 'expense'] })), /Database unavailable/);
  assert.equal(f.rows().length, 5);
});


test('Delete all removes the complete confirmed selection in a single operation', async () => {
  const f = fixture(), route = loadRoute('transactions', f.prisma);
  const result = await route.DELETE(request({ bookId: 'book', ids: ['income', 'expense', 'transfer'] }));
  assert.equal((await result.json()).deletedCount, 3);
  assert.equal(f.mutations(), 1);
  assert.deepEqual(f.rows().map(row => row.id), ['foreign', 'other-book']);
});

test('Bulk edits validate input and send one statement scoped to the owner and book', async () => {
  const calls = [];
  const ok = { bookFound: true, accountFound: true, categoryFound: true, currencyMatches: true, transactions: [{ id: 'income' }] };
  let row = ok;
  const load = authenticated => loadRoute('transactions', fixture().prisma, authenticated, async (text, values) => { calls.push({ text, values }); return [row]; });
  const patch = (body, authenticated = true) => load(authenticated).PATCH(new Request('https://test.local', { method: 'PATCH', body: JSON.stringify(body) }));
  const base = { bookId: 'book', ids: ['income', 'income', 'expense'] };
  assert.equal((await patch({ ...base, changes: { amount: '5' } }, false)).status, 401);
  for (const body of [null, {}, { ...base, ids: [], changes: { amount: '5' } }, base, { ...base, changes: {} }, { ...base, changes: { amount: '0' } }, { ...base, changes: { amount: 'x' } }, { ...base, changes: { date: '2026-13-01' } }]) {
    assert.equal((await patch(body)).status, 400);
  }
  assert.equal(calls.length, 0);
  const response = await patch({ ...base, changes: { accountId: 'bank', date: '2026-12-25', description: ' ', amount: '12.5' } });
  assert.deepEqual(await response.json(), { transactions: [{ id: 'income' }] });
  assert.equal(calls.length, 1);
  assert.deepEqual(Array.from(calls[0].values), ['owner', 'book', '["income","expense"]', 'bank', null, '2026-12-25T05:00:00.000', '', '12.50']);
  for (const [flag, status] of [['bookFound', 404], ['accountFound', 404], ['categoryFound', 400], ['currencyMatches', 400]]) {
    row = { ...ok, [flag]: false, transactions: [] };
    assert.equal((await patch({ ...base, changes: { accountId: 'usd' } })).status, status);
  }
});

test('A single edit uses one statement and never reports a rejected edit as saved', async () => {
  let row, calls = 0;
  const route = loadRoute('transactions/[id]', fixture().prisma, true, async () => { calls++; return [row]; });
  const put = body => route.PUT(new Request('https://test.local', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'income' }) });
  const body = { accountId: 'cash', categoryId: 'food', type: 'expense', amount: '30', date: '2026-12-25', description: '' };
  for (const patch of [{ amount: '-1' }, { date: '' }, { type: 'other' }]) assert.equal((await put({ ...body, ...patch })).status, 400);
  assert.equal(calls, 0);
  row = { found: true, currency: 'VND', destinationCurrency: null, categoryFound: true, transactions: [{ id: 'income' }] };
  assert.equal((await (await put(body)).json()).id, 'income');
  assert.equal(calls, 1);
  row = { ...row, transactions: [] };
  assert.equal((await put(body)).status, 400);
  row = { ...row, found: false };
  assert.equal((await put(body)).status, 404);
});
