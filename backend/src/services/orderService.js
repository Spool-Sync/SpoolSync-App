import { PrismaClient } from '@prisma/client';
import { getIO } from '../websocket/index.js';

const prisma = new PrismaClient();

const orderInclude = { filamentType: true };

export async function create(data) {
  const order = await prisma.order.create({ data, include: orderInclude });
  getIO()?.emit('order:created', order);
  return order;
}

export async function list({ status } = {}) {
  return prisma.order.findMany({
    where: { ...(status && { status }) },
    include: orderInclude,
    orderBy: { orderDate: 'desc' },
  });
}

export async function getById(orderId) {
  return prisma.order.findUniqueOrThrow({ where: { orderId }, include: orderInclude });
}

export async function update(orderId, data) {
  const order = await prisma.order.update({ where: { orderId }, data, include: orderInclude });
  getIO()?.emit('order:updated', order);
  return order;
}

export async function remove(orderId) {
  await prisma.order.delete({ where: { orderId } });
  getIO()?.emit('order:deleted', { orderId });
}

export async function triggerReorder() {
  const spools = await prisma.spool.findMany({
    where: { orderStatus: 'REORDER_NEEDED' },
    include: { filamentType: true },
  });

  const byType = new Map();
  for (const spool of spools) {
    if (!byType.has(spool.filamentTypeId))
      byType.set(spool.filamentTypeId, { spool, count: 0 });
    byType.get(spool.filamentTypeId).count++;
  }

  const created = [];
  for (const { spool, count } of byType.values()) {
    const order = await prisma.order.create({
      data: {
        filamentTypeId: spool.filamentTypeId,
        quantity: count,
        unit: 'spools',
        status: 'ORDERED',
      },
      include: { filamentType: true },
    });
    created.push(order);
    getIO()?.emit('order:created', order);
  }

  await prisma.spool.updateMany({
    where: { orderStatus: 'REORDER_NEEDED' },
    data: { orderStatus: 'ORDERED' },
  });

  return { processed: created.length, orders: created };
}
