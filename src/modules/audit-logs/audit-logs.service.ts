import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class AuditLogsService {
  constructor(private prisma: PrismaService) {}

  async create(data: {
    action: string;
    entity: string;
    entityId?: string;
    userId?: string;
    oldValue?: Record<string, any>;
    newValue?: Record<string, any>;
    ipAddress?: string;
    userAgent?: string;
  }) {
    return this.prisma.auditLog.create({
      data: {
        action: data.action,
        entity: data.entity,
        entityId: data.entityId,
        userId: data.userId,
        oldValue: data.oldValue
          ? JSON.parse(JSON.stringify(data.oldValue))
          : undefined,
        newValue: data.newValue
          ? JSON.parse(JSON.stringify(data.newValue))
          : undefined,
        ipAddress: data.ipAddress,
        userAgent: data.userAgent,
      },
    });
  }

  async findAll(query: {
    page?: number;
    limit?: number;
    entity?: string;
    entityId?: string;
    userId?: string;
    action?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
  }) {
    const page = Number(query.page) || 1;
    const limit = Math.min(Number(query.limit) || 20, 1000);
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.entity) where.entity = query.entity;
    if (query.entityId) where.entityId = query.entityId;
    if (query.userId) where.userId = query.userId;
    if (query.action) where.action = query.action;
    if (query.search) {
      where.OR = [
        { action: { contains: query.search, mode: 'insensitive' } },
        { entity: { contains: query.search, mode: 'insensitive' } },
        { entityId: { contains: query.search, mode: 'insensitive' } },
        { user: { is: { email: { contains: query.search, mode: 'insensitive' } } } },
        { user: { is: { firstName: { contains: query.search, mode: 'insensitive' } } } },
        { user: { is: { lastName: { contains: query.search, mode: 'insensitive' } } } },
      ];
    }
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.createdAt.lte = new Date(`${query.dateTo}T23:59:59.999Z`);
    }

    const [data, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: { id: true, email: true, firstName: true, lastName: true },
          },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    const categoryOf = (entity: string) =>
      ({
        organizations: 'organization',
        events: 'event',
        'ticket-categories': 'event',
        pos: 'pos',
        transactions: 'payment',
        refunds: 'payment',
        settlements: 'payment',
        users: 'access',
        auth: 'access',
        settings: 'settings',
      } as Record<string, string>)[entity] ?? 'settings';

    return {
      data: data.map((row) => {
        const actor = row.user
          ? `${row.user.firstName ?? ''} ${row.user.lastName ?? ''}`.trim() || row.user.email
          : 'System';
        return {
          ...row,
          at: row.createdAt,
          actor,
          actorRole: '',
          target: row.entityId ? `${row.entity} · ${row.entityId}` : row.entity,
          category: categoryOf(row.entity),
        };
      }),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string) {
    return this.prisma.auditLog.findUnique({
      where: { id },
      include: {
        user: {
          select: { id: true, email: true, firstName: true, lastName: true },
        },
      },
    });
  }
}
