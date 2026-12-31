import { NextResponse } from 'next/server';
import { getRequestUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { querySql } from '@/lib/sql';
import { editTransactionQuery, parseAmount, parseTransactionDate, type EditRow } from '@/lib/financeWrite';

const deny = () => NextResponse.json({ detail: 'Phiên đăng nhập không hợp lệ.' }, { status: 401 });

export async function PUT(request: Request, context: RouteContext<'/api/business/finance/transactions/[id]'>) {
  const user = getRequestUser(request);
  if (!user) return deny();
  const { id } = await context.params;
  const bad = (detail: string, status = 400) => NextResponse.json({ detail }, { status });
  const body = await request.json().catch(() => null);
  const type = String(body?.type || ''), amount = parseAmount(body?.amount), date = parseTransactionDate(body?.date);
  if (!body || !amount || !date) return bad('Vui lòng nhập đầy đủ thông tin giao dịch.');
  if (!['income', 'expense', 'transfer'].includes(type)) return bad('Vui lòng chọn một danh mục hợp lệ.');
  const { text, values } = editTransactionQuery(user.id, id, {
    accountId: String(body.accountId || ''), destinationAccountId: String(body.destinationAccountId || ''), type, amount,
    categoryId: String(body.categoryId || ''), description: String(body.description || '').trim(), date,
  });
  const [row] = await querySql<EditRow>(text, values);
  if (!row.found) return bad('Không tìm thấy giao dịch.', 404);
  if (!row.currency) return bad('Vui lòng nhập đầy đủ thông tin giao dịch.');
  if (row.transactions.length) return NextResponse.json(row.transactions[0]);
  if (type !== 'transfer') return bad('Vui lòng chọn một danh mục hợp lệ.');
  return bad(row.destinationCurrency && row.destinationCurrency !== row.currency ? 'Chỉ có thể chuyển tiền giữa hai ví cùng loại tiền tệ.' : 'Vui lòng chọn hai ví khác nhau.');
}

export async function DELETE(request: Request, context: RouteContext<'/api/business/finance/transactions/[id]'>) {
  const user = getRequestUser(request);
  if (!user) return deny();
  const { id } = await context.params;
  const { count } = await prisma.financeTransaction.deleteMany({ where: { id, userId: user.id } });
  if (!count) return NextResponse.json({ detail: 'Không tìm thấy giao dịch.' }, { status: 404 });
  return NextResponse.json({ success: true });
}
