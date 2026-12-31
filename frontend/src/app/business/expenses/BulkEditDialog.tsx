'use client';

import { useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import ModalShell from './FinanceDialog';
import { FinanceDatePicker, FinanceSelect } from './FinancePicker';
import type { FinanceCategory } from './categoryData';
import type { TransactionChanges } from './transactionUpdates';

type Item = { type: 'income' | 'expense' | 'transfer'; currency: string };
const keep = 'Giữ nguyên';
const formatAmount = (value: string) => { const [whole, decimal] = value.split('.'); return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimal === undefined ? '' : `.${decimal}`); };

export default function BulkEditDialog({ items, accounts, categories, close, save }: {
  items: Item[];
  accounts: { id: string; name: string; currency: string }[];
  categories: FinanceCategory[];
  close: () => void;
  save: (changes: TransactionChanges) => void;
}) {
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [date, setDate] = useState('');
  const [description, setDescription] = useState('');
  const [clearDescription, setClearDescription] = useState(false);
  const [amount, setAmount] = useState('');
  const { editable, transfers, currencies } = useMemo(() => {
    const editable = items.filter(item => item.type !== 'transfer');
    return { editable, transfers: items.length - editable.length, currencies: new Set(editable.map(item => item.currency)) };
  }, [items]);
  // Moving money to a wallet in another currency would change its value.
  const matchingAccounts = currencies.size === 1 ? accounts.filter(account => currencies.has(account.currency)) : [];
  const category = categories.find(item => item.id === categoryId);
  const typeChanges = category ? editable.filter(item => item.type !== category.type).length : 0;
  const amountValid = !amount || Number(amount) > 0;
  const note = description.trim();
  const changes: TransactionChanges = {
    ...(accountId ? { accountId } : {}), ...(categoryId ? { categoryId } : {}), ...(date ? { date } : {}),
    ...(clearDescription ? { description: '' } : note ? { description: note } : {}), ...(amount && amountValid ? { amount } : {}),
  };
  const ready = items.length > 0 && amountValid && Object.keys(changes).length > 0;

  return <ModalShell title={`Sửa ${items.length} giao dịch`} close={close}>
    <form className="finance-bulk-form" onSubmit={event => { event.preventDefault(); if (ready) save(changes); }}>
      <p>Chỉ những ô bạn thay đổi mới được áp dụng cho các giao dịch đã chọn.</p>
      {editable.length > 0 && <>
        <div className="finance-bulk-field"><span>Khoản tiền</span>
          <FinanceSelect label="Đổi khoản tiền" placeholder={keep} value={accountId} disabled={!matchingAccounts.length} onChange={setAccountId}
            options={[{ value: '', label: keep }, ...matchingAccounts.map(account => ({ value: account.id, label: `${account.name} · ${account.currency}` }))]} />
          {!matchingAccounts.length && <small>Các giao dịch đã chọn có nhiều loại tiền tệ nên không đổi chung khoản tiền được.</small>}
        </div>
        <div className="finance-bulk-field"><span>Danh mục</span>
          <FinanceSelect label="Đổi danh mục" placeholder={keep} value={categoryId} onChange={setCategoryId}
            options={[{ value: '', label: keep }, ...[...categories].sort((a, b) => a.type.localeCompare(b.type) || (b.usageCount || 0) - (a.usageCount || 0)).map(item => ({ value: item.id, label: `${item.type === 'income' ? 'Thu' : 'Chi'} · ${item.name}`, icon: item.icon, color: item.color }))]} />
          {typeChanges > 0 && <small role="alert" className="finance-bulk-warning">{typeChanges} khoản {category!.type === 'income' ? 'chi sẽ chuyển thành khoản thu' : 'thu sẽ chuyển thành khoản chi'}, số dư ví thay đổi theo.</small>}
        </div>
      </>}
      <div className="finance-bulk-field"><span>Ngày giao dịch</span>
        <div className="finance-bulk-date"><div><FinanceDatePicker label="Đổi ngày giao dịch" emptyLabel={keep} value={date} onChange={setDate} /></div>
          {date && <button type="button" onClick={() => setDate('')}>Bỏ</button>}</div>
      </div>
      <label className="finance-bulk-field"><span>Ghi chú</span>
        <input value={clearDescription ? '' : description} disabled={clearDescription} onChange={event => setDescription(event.target.value)} placeholder={clearDescription ? 'Sẽ xóa ghi chú' : keep} /></label>
      <label className="finance-bulk-check"><input type="checkbox" checked={clearDescription} onChange={event => setClearDescription(event.target.checked)} /> Xóa ghi chú hiện có</label>
      <label className="finance-bulk-field"><span>Số tiền của mỗi giao dịch</span>
        <input inputMode="decimal" value={formatAmount(amount)} placeholder={keep} onChange={event => { const raw = event.target.value.replace(/,/g, '').trim(); if (/^\d{0,15}(\.\d{0,2})?$/.test(raw)) setAmount(raw); }} />
        {!amountValid && <small role="alert" className="finance-bulk-warning">Số tiền phải lớn hơn 0.</small>}</label>
      {transfers > 0 && <p className="finance-bulk-note">{transfers} giao dịch chuyển tiền chỉ đổi được ngày, ghi chú và số tiền.</p>}
      <button type="submit" disabled={!ready} className="finance-bulk-save"><Check size={18} /> Áp dụng cho {items.length} giao dịch</button>
    </form>
  </ModalShell>;
}
