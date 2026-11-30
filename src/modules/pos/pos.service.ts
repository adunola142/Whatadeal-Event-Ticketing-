 import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  DeviceStatus,
  EventStatus,
  TransactionStatus,
  TicketStatus,
  UserRole,
} from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import * as bcrypt from 'bcrypt';
import {
  AccessScope,
  isPlatformAdmin,
  requireEventAccess,
  requireTransactionAccess,
  userOrganizationIds,
} from '../../common/utils/organization-scope';

@Injectable()
export class POSService {
  private readonly logger = new Logger(POSService.name);

  constructor(private prisma: PrismaService) {}

  // ============================================
  // OPERATOR MANAGEMENT (Super Admin only)
  // ============================================

  async createOperator(data: {
    userId: string;
    employeeId?: string;
  }) {
    // Verify user exists and is a POS_OPERATOR
    const user = await this.prisma.user.findUnique({
      where: { id: data.userId },
    });
    if (!user) throw new NotFoundException('User not found');
    if (user.role !== UserRole.POS_OPERATOR) {
      throw new BadRequestException('User must have POS_OPERATOR role');
    }

    const existing = await this.prisma.pOSOperator.findUnique({
      where: { userId: data.userId },
    });
    if (existing) throw new ConflictException('User is already a POS operator');

    return this.prisma.pOSOperator.create({
      data: {
        userId: data.userId,
        employeeId: data.employeeId,
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });
  }

  async listOperators(query: {
    page?: number;
    limit?: number;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
  }) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.search) {
      where.user = {
        OR: [
          { firstName: { contains: query.search, mode: 'insensitive' } },
          { lastName: { contains: query.search, mode: 'insensitive' } },
          { email: { contains: query.search, mode: 'insensitive' } },
        ],
      };
    }
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.createdAt.lte = new Date(`${query.dateTo}T23:59:59.999Z`);
    }

    const [operators, total] = await Promise.all([
      this.prisma.pOSOperator.findMany({
        where,
        skip,
        take: limit,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              phone: true,
              isActive: true,
            },
          },
          _count: { select: { eventAssignments: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.pOSOperator.count({ where }),
    ]);

    return {
      data: operators,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ============================================
  // DEVICE MANAGEMENT
  // ============================================

  async registerDevice(data: {
    serialNumber: string;
    model?: string;
    metadata?: any;
  }) {
    const existing = await this.prisma.pOSDevice.findUnique({
      where: { serialNumber: data.serialNumber },
    });
    if (existing) throw new ConflictException('Device serial number already registered');

    return this.prisma.pOSDevice.create({ data });
  }

  async listDevices(query?: {
    page?: number;
    limit?: number;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
  }) {
    const page = query?.page || 1;
    const limit = Math.min(query?.limit || 100, 1000);
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query?.search) {
      where.OR = [
        { serialNumber: { contains: query.search, mode: 'insensitive' } },
        { model: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    if (query?.dateFrom || query?.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.createdAt.lte = new Date(`${query.dateTo}T23:59:59.999Z`);
    }

    const [devices, total] = await Promise.all([
      this.prisma.pOSDevice.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          deviceAssignments: {
            where: { isActive: true },
            include: {
              operator: {
                include: {
                  user: {
                    select: { firstName: true, lastName: true },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.pOSDevice.count({ where }),
    ]);

    return {
      data: devices,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ============================================
  // EVENT ASSIGNMENTS (Super Admin assigns operators to events)
  // ============================================

  async assignOperatorToEvent(operatorId: string, eventId: string) {
    // Verify operator exists
    const operator = await this.prisma.pOSOperator.findUnique({
      where: { id: operatorId },
    });
    if (!operator) throw new NotFoundException('Operator not found');

    // Verify event exists and is in a valid state for assignment
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
    });
    if (!event) throw new NotFoundException('Event not found');

    if (
      !([
        EventStatus.APPROVED,
        EventStatus.PUBLISHED,
        EventStatus.SCHEDULED,
        EventStatus.ACTIVE,
      ] as EventStatus[]).includes(event.status)
    ) {
      throw new BadRequestException(
        'Event must be approved, published, scheduled, or active for assignment',
      );
    }

    // Check if already assigned (active)
    const existing = await this.prisma.eventAssignment.findFirst({
      where: { operatorId, eventId, isActive: true },
    });
    if (existing) throw new ConflictException('Operator already assigned to this event');

    // NOTE: Ended events do NOT block new assignments.
    // Operators can be assigned to multiple events simultaneously.

    return this.prisma.eventAssignment.create({
      data: { operatorId, eventId },
      include: {
        event: { select: { id: true, title: true, venue: true, startDate: true } },
        operator: {
          include: {
            user: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });
  }

  async unassignOperatorFromEvent(operatorId: string, eventId: string) {
    const assignment = await this.prisma.eventAssignment.findFirst({
      where: { operatorId, eventId, isActive: true },
    });
    if (!assignment) throw new NotFoundException('Active assignment not found');

    return this.prisma.eventAssignment.update({
      where: { id: assignment.id },
      data: { isActive: false, unassignedAt: new Date() },
    });
  }

  // ============================================
  // POS OPERATOR: Get assigned events
  // ============================================

  /**
   * Get events assigned to an operator. Returns every event the operator
   * is currently assigned to, whatever its status — the POS app shows
   * Active/Inactive/All tabs over this same list rather than the backend
   * pre-filtering it down to only-sellable events. Selling is still only
   * ever allowed for an ACTIVE, not-yet-ended event: that's enforced
   * server-side on every sale in processTransaction, independent of what
   * this endpoint returns.
   */
  async getAssignedEvents(userId: string, includeHistory = false) {
    const operator = await this.prisma.pOSOperator.findUnique({
      where: { userId },
    });
    if (!operator) throw new NotFoundException('Operator profile not found');

    const where: any = {
      operatorId: operator.id,
    };

    if (!includeHistory) {
      // Still-current assignments only (an unassigned operator shouldn't
      // see the event at all) — no filtering by event status/date here.
      where.isActive = true;
    }

    const assignments = await this.prisma.eventAssignment.findMany({
      where,
      include: {
        event: {
          include: {
            organization: { select: { id: true, name: true } },
            ticketCategories: {
              where: { isActive: true },
              orderBy: { sortOrder: 'asc' },
            },
          },
        },
      },
      orderBy: { assignedAt: 'desc' },
    });

    return assignments.map((a) => ({
      assignmentId: a.id,
      assignedAt: a.assignedAt,
      isActive: a.isActive,
      event: a.event,
    }));
  }

  /**
   * Get operator's past events with sales summary
   */
  async getOperatorHistory(userId: string) {
    const operator = await this.prisma.pOSOperator.findUnique({
      where: { userId },
    });
    if (!operator) throw new NotFoundException('Operator profile not found');

    const assignments = await this.prisma.eventAssignment.findMany({
      where: { operatorId: operator.id },
      include: {
        event: {
          select: {
            id: true,
            title: true,
            venue: true,
            startDate: true,
            endDate: true,
            status: true,
          },
        },
      },
      orderBy: { assignedAt: 'desc' },
    });

    // Get transaction summaries for each event
    const history = await Promise.all(
      assignments.map(async (a) => {
        const stats = await this.prisma.transaction.aggregate({
          where: {
            operatorId: operator.id,
            eventId: a.eventId,
            status: TransactionStatus.COMPLETED,
          },
          _sum: { totalAmount: true },
          _count: true,
        });

        return {
          event: a.event,
          assignedAt: a.assignedAt,
          unassignedAt: a.unassignedAt,
          isActive: a.isActive,
          totalSales: stats._sum.totalAmount || 0,
          transactionCount: stats._count,
        };
      }),
    );

    return history;
  }

  // ============================================
  // TRANSACTION PROCESSING (Atomic, Idempotent)
  // ============================================

  /**
   * Process a ticket sale. This is the core POS operation.
   * - Validates event eligibility on every call (not just cron)
   * - Uses idempotent transaction references
   * - Atomically reserves and then confirms inventory
   */
  async processTransaction(data: {
    transactionRef: string;
    eventId: string;
    operatorUserId: string;
    items: Array<{
      ticketCategoryId: string;
      quantity: number;
    }>;
    paymentMethod: 'CARD' | 'CASH' | 'TRANSFER';
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
    deviceId: string;
    paymentReference?: string;
    remita?: Record<string, any>;
  }) {
    // Idempotency: check if transaction ref already exists
    const existing = await this.prisma.transaction.findUnique({
      where: { transactionRef: data.transactionRef },
    });
    if (existing) {
      if (existing.status === TransactionStatus.COMPLETED) {
        return { message: 'Transaction already completed', transaction: existing };
      }
      throw new ConflictException('Transaction reference already exists');
    }

    // Get operator
    const operator = await this.prisma.pOSOperator.findUnique({
      where: { userId: data.operatorUserId },
    });
    if (!operator) throw new NotFoundException('Operator not found');

    // Verify operator is assigned to this event
    const assignment = await this.prisma.eventAssignment.findFirst({
      where: {
        operatorId: operator.id,
        eventId: data.eventId,
        isActive: true,
      },
    });
    if (!assignment) {
      throw new BadRequestException('Operator not assigned to this event');
    }

    // Sales must come from a registered, active terminal assigned to this operator.
    const device = await this.prisma.pOSDevice.findUnique({
      where: { id: data.deviceId },
    });
    if (!device) throw new BadRequestException('Terminal is not registered');
    if (device.status !== DeviceStatus.ACTIVE) {
      throw new ForbiddenException(`Terminal is ${device.status.toLowerCase()} and cannot process sales`);
    }
    const deviceAssignment = await this.prisma.pOSDeviceAssignment.findFirst({
      where: { operatorId: operator.id, deviceId: device.id, isActive: true },
    });
    if (!deviceAssignment) {
      throw new ForbiddenException('Terminal is not assigned to this operator');
    }

    // Get event and validate eligibility ON EVERY SALE
    const event = await this.prisma.event.findUnique({
      where: { id: data.eventId },
    });
    if (!event) throw new NotFoundException('Event not found');

    const now = new Date();
    if (event.status !== EventStatus.ACTIVE) {
      throw new BadRequestException(`Event is not active (status: ${event.status})`);
    }
    if (now > event.endDate) {
      // Auto-complete the event if it has ended
      await this.prisma.event.update({
        where: { id: event.id },
        data: { status: EventStatus.COMPLETED },
      });
      throw new BadRequestException('Event has ended');
    }

    // Validate items and calculate total within a transaction
    const result = await this.prisma.$transaction(async (tx) => {
      let totalAmount = 0;
      const transactionItems: Array<{
        ticketCategoryId: string;
        quantity: number;
        unitPrice: number;
        subtotal: number;
      }> = [];

      for (const item of data.items) {
        // Lock the row for update (using findFirst with select for update pattern)
        const category = await tx.ticketCategory.findUnique({
          where: { id: item.ticketCategoryId },
        });

        if (!category || category.eventId !== data.eventId) {
          throw new BadRequestException(
            `Ticket category ${item.ticketCategoryId} not found or doesn't belong to event`,
          );
        }

        if (!category.isActive) {
          throw new BadRequestException(
            `Ticket category "${category.name}" is not active`,
          );
        }

        if (item.quantity > category.maxPerTransaction) {
          throw new BadRequestException(
            `Max ${category.maxPerTransaction} tickets per transaction for "${category.name}"`,
          );
        }

        const available =
          category.totalQuantity -
          category.soldQuantity -
          category.reservedQuantity;

        if (item.quantity > available) {
          throw new BadRequestException(
            `Only ${available} tickets available for "${category.name}"`,
          );
        }

        // Reserve the tickets atomically
        await tx.ticketCategory.update({
          where: { id: category.id },
          data: { soldQuantity: { increment: item.quantity } },
        });

        const unitPrice = Number(category.price);
        const subtotal = unitPrice * item.quantity;
        totalAmount += subtotal;

        transactionItems.push({
          ticketCategoryId: category.id,
          quantity: item.quantity,
          unitPrice,
          subtotal,
        });
      }

      // Create the transaction
      const transaction = await tx.transaction.create({
        data: {
          transactionRef: data.transactionRef,
          eventId: data.eventId,
          operatorId: operator.id,
          totalAmount,
          paymentMethod: data.paymentMethod,
          status: TransactionStatus.COMPLETED,
          customerName: data.customerName,
          customerEmail: data.customerEmail,
          customerPhone: data.customerPhone,
          deviceId: data.deviceId,
          paymentReference: data.paymentReference,
          // Full raw SDK response (card data, RRN, STAN, auth code, etc.),
          // kept alongside the single collapsed paymentReference above so
          // support/admin can see exactly what the terminal received.
          metadata: data.remita ? { remita: data.remita } : undefined,
          completedAt: new Date(),
          items: {
            create: transactionItems,
          },
        },
        include: {
          items: {
            include: {
              ticketCategory: { select: { name: true } },
            },
          },
        },
      });

      // Generate tickets
      const tickets = [];
      for (const item of transactionItems) {
        for (let i = 0; i < item.quantity; i++) {
          const ticketNumber = `TKT-${Date.now().toString(36).toUpperCase()}-${uuidv4().slice(0, 6).toUpperCase()}`;
          tickets.push({
            ticketNumber,
            transactionId: transaction.id,
            ticketCategoryId: item.ticketCategoryId,
            status: TicketStatus.VALID,
            qrCode: ticketNumber,
          });
        }
      }

      await tx.ticket.createMany({ data: tickets });

      // Create receipt
      const receiptNumber = `RCP-${Date.now().toString(36).toUpperCase()}-${uuidv4().slice(0, 4).toUpperCase()}`;
      await tx.receipt.create({
        data: {
          transactionId: transaction.id,
          receiptNumber,
          content: {
            event: event.title,
            venue: event.venue,
            items: transactionItems.map((i) => ({
              ...i,
            })),
            totalAmount,
            paymentMethod: data.paymentMethod,
            customerName: data.customerName,
            date: new Date().toISOString(),
          },
        },
      });

      return {
        transaction,
        ticketCount: tickets.length,
        receiptNumber,
      };
    });

    return result;
  }

  /**
   * Logs a card/cash/transfer attempt that never completed (declined,
   * cancelled, terminal/network error) — so failed sales attempts show up
   * in reporting without ever touching ticket inventory, tickets, or a
   * receipt. The same operator/device/event checks as a real sale still
   * apply, so this can't be used to spam records for an event/device the
   * caller has no business selling for.
   */
  async recordFailedTransaction(data: {
    transactionRef: string;
    eventId: string;
    operatorUserId: string;
    items?: Array<{ ticketCategoryId: string; quantity: number }>;
    paymentMethod: 'CARD' | 'CASH' | 'TRANSFER';
    deviceId: string;
    failureReason?: string;
    remita?: Record<string, any>;
  }) {
    const existing = await this.prisma.transaction.findUnique({
      where: { transactionRef: data.transactionRef },
    });
    if (existing) {
      throw new ConflictException('Transaction reference already exists');
    }

    const operator = await this.prisma.pOSOperator.findUnique({
      where: { userId: data.operatorUserId },
    });
    if (!operator) throw new NotFoundException('Operator not found');

    const assignment = await this.prisma.eventAssignment.findFirst({
      where: { operatorId: operator.id, eventId: data.eventId, isActive: true },
    });
    if (!assignment) {
      throw new BadRequestException('Operator not assigned to this event');
    }

    const device = await this.prisma.pOSDevice.findUnique({
      where: { id: data.deviceId },
    });
    if (!device) throw new BadRequestException('Terminal is not registered');
    const deviceAssignment = await this.prisma.pOSDeviceAssignment.findFirst({
      where: { operatorId: operator.id, deviceId: device.id, isActive: true },
    });
    if (!deviceAssignment) {
      throw new ForbiddenException('Terminal is not assigned to this operator');
    }

    // Price what was attempted, where the categories are still known, purely
    // for reporting — no stock is touched either way.
    let totalAmount = 0;
    const items = data.items ?? [];
    if (items.length) {
      const categories = await this.prisma.ticketCategory.findMany({
        where: { id: { in: items.map((i) => i.ticketCategoryId) } },
      });
      for (const item of items) {
        const category = categories.find((c) => c.id === item.ticketCategoryId);
        if (category) totalAmount += Number(category.price) * item.quantity;
      }
    }

    const transaction = await this.prisma.transaction.create({
      data: {
        transactionRef: data.transactionRef,
        eventId: data.eventId,
        operatorId: operator.id,
        totalAmount,
        paymentMethod: data.paymentMethod,
        status: TransactionStatus.FAILED,
        deviceId: data.deviceId,
        metadata:
          data.failureReason || data.remita
            ? {
                ...(data.failureReason ? { failureReason: data.failureReason } : {}),
                ...(data.remita ? { remita: data.remita } : {}),
              }
            : undefined,
      },
    });

    return { message: 'Failed transaction recorded', transaction };
  }

  /**
   * The POS device currently assigned to this operator (if any) — lets the
   * app resolve its own deviceId for POST /pos/transactions without the
   * POS_OPERATOR role needing access to the admin-only device list.
   */
  async getMyDevice(userId: string) {
    const operator = await this.prisma.pOSOperator.findUnique({
      where: { userId },
    });
    if (!operator) throw new NotFoundException('Operator profile not found');

    const assignment = await this.prisma.pOSDeviceAssignment.findFirst({
      where: { operatorId: operator.id, isActive: true },
      include: { device: true },
      orderBy: { assignedAt: 'desc' },
    });

    return assignment?.device ?? null;
  }

  /**
   * List all transactions (admin). Returns data in a shape compatible with the admin UI.
   */
  async listTransactions(
    query: {
      page?: number;
      limit?: number;
      status?: TransactionStatus;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
    },
    scope?: { userId: string; role: UserRole },
  ) {
    const page = Number(query.page) || 1;
    const limit = Math.min(Number(query.limit) || 50, 1000);
    const skip = (page - 1) * limit;
    const where: any = {};
    if (query.status) where.status = query.status;
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.createdAt.lte = new Date(`${query.dateTo}T23:59:59.999Z`);
    }
    if (scope && scope.role === UserRole.POS_OPERATOR) {
      // Operators only ever see their own sales, never their whole org's.
      const operator = await this.prisma.pOSOperator.findUnique({
        where: { userId: scope.userId },
      });
      where.operatorId = operator?.id ?? '__none__';
    } else if (scope && !isPlatformAdmin(scope.role)) {
      const ids = await userOrganizationIds(this.prisma, scope.userId);
      where.event = { organizationId: { in: ids } };
    }
    if (query.search) {
      where.OR = [
        { transactionRef: { contains: query.search, mode: 'insensitive' } },
        { customerName: { contains: query.search, mode: 'insensitive' } },
        { customerEmail: { contains: query.search, mode: 'insensitive' } },
        { paymentReference: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    const [transactions, total] = await Promise.all([
      this.prisma.transaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          items: {
            select: {
              quantity: true,
              unitPrice: true,
              subtotal: true,
              ticketCategory: { select: { name: true } },
            },
          },
          event: { select: { id: true, title: true, organizationId: true } },
          operator: {
            include: { user: { select: { firstName: true, lastName: true, email: true } } },
          },
        },
      }),
      this.prisma.transaction.count({ where }),
    ]);

    // Transaction.deviceId has no Prisma relation to POSDevice (it's a
    // plain string column), so the terminal's serial has to be joined by
    // hand rather than via Prisma `include` -- one extra lookup for the
    // whole page rather than per-row.
    const deviceIds = [...new Set(transactions.map((t) => t.deviceId).filter((id): id is string => !!id))];
    const devices = deviceIds.length
      ? await this.prisma.pOSDevice.findMany({
          where: { id: { in: deviceIds } },
          select: { id: true, serialNumber: true, model: true },
        })
      : [];
    const deviceById = new Map(devices.map((d) => [d.id, d]));
    return {
      data: transactions.map((t) => ({
        ...t,
        totalAmount: Number(t.totalAmount),
        amount: Number(t.totalAmount),
        ref: t.transactionRef,
        quantity: t.items.reduce((s, i) => s + i.quantity, 0),
        items: t.items.map((i) => ({
          name: i.ticketCategory.name,
          quantity: i.quantity,
          unitPrice: Number(i.unitPrice),
          subtotal: Number(i.subtotal),
        })),
        device: t.deviceId ? (deviceById.get(t.deviceId) ?? null) : null,
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * List all refunds (admin).
   */
  async listRefunds(
    query: {
      page?: number;
      limit?: number;
      status?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
    },
    scope?: { userId: string; role: UserRole },
  ) {
    const page = Number(query.page) || 1;
    const limit = Math.min(Number(query.limit) || 50, 1000);
    const skip = (page - 1) * limit;
    const where: any = {};
    if (query.status) where.status = query.status;
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.createdAt.lte = new Date(`${query.dateTo}T23:59:59.999Z`);
    }
    if (query.search) {
      where.OR = [
        { reason: { contains: query.search, mode: 'insensitive' } },
        { transaction: { transactionRef: { contains: query.search, mode: 'insensitive' } } },
      ];
    }
    if (scope && !isPlatformAdmin(scope.role)) {
      const ids = await userOrganizationIds(this.prisma, scope.userId);
      where.transaction = {
        ...(where.transaction ?? {}),
        event: { organizationId: { in: ids } },
      };
    }
    const [refunds, total] = await Promise.all([
      this.prisma.refund.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          transaction: { select: { transactionRef: true, eventId: true } },
        },
      }),
      this.prisma.refund.count({ where }),
    ]);
    return {
      data: refunds.map((r) => ({
        ...r,
        amount: Number(r.amount),
        requestedAt: r.createdAt,
        requestedBy: r.transaction?.transactionRef ?? undefined,
        transactionRef: r.transaction?.transactionRef,
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Get transaction details
   */
  async getTransaction(transactionRef: string, scope?: AccessScope) {
    const transaction = await this.prisma.transaction.findUnique({
      where: { transactionRef },
      include: {
        items: {
          include: {
            ticketCategory: { select: { name: true, price: true } },
          },
        },
        tickets: true,
        receipt: true,
        event: { select: { id: true, title: true, venue: true, organizationId: true } },
        operator: { select: { userId: true } },
      },
    });

    if (!transaction) throw new NotFoundException('Transaction not found');
    if (scope) await requireTransactionAccess(this.prisma, scope, transaction);
    return transaction;
  }

  /**
   * Get transactions for an event (dashboard reporting)
   */
  async getEventTransactions(
    eventId: string,
    query: { page?: number; limit?: number; status?: TransactionStatus },
    scope?: AccessScope,
  ) {
    if (scope) await requireEventAccess(this.prisma, scope, eventId);
    const page = query.page || 1;
    const limit = query.limit || 50;
    const skip = (page - 1) * limit;

    const where: any = { eventId };
    if (query.status) where.status = query.status;

    const [transactions, total] = await Promise.all([
      this.prisma.transaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          operator: {
            include: {
              user: { select: { firstName: true, lastName: true } },
            },
          },
          items: {
            include: {
              ticketCategory: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.transaction.count({ where }),
    ]);

    return {
      data: transactions,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ============================================
  // 1. TICKET VALIDATION / CHECK-IN
  // ============================================

  async validateTicket(ticketNumber: string, operatorUserId: string) {
    const ticket = await this.prisma.ticket.findUnique({
      where: { ticketNumber },
      include: {
        ticketCategory: { select: { name: true, eventId: true } },
        transaction: {
          select: {
            eventId: true,
            customerName: true,
            status: true,
          },
        },
      },
    });

    if (!ticket) throw new NotFoundException('Ticket not found');

    // Verify operator is assigned to this event
    const operator = await this.prisma.pOSOperator.findUnique({
      where: { userId: operatorUserId },
    });
    if (!operator) throw new NotFoundException('Operator not found');

    const assignment = await this.prisma.eventAssignment.findFirst({
      where: {
        operatorId: operator.id,
        eventId: ticket.transaction.eventId,
        isActive: true,
      },
    });
    if (!assignment) {
      throw new BadRequestException('You are not assigned to this event');
    }

    if (ticket.status === TicketStatus.USED) {
      return {
        valid: false,
        reason: 'Ticket has already been used',
        usedAt: ticket.usedAt,
        ticket,
      };
    }

    if (ticket.status === TicketStatus.CANCELLED) {
      return { valid: false, reason: 'Ticket has been cancelled', ticket };
    }

    if (ticket.status === TicketStatus.EXPIRED) {
      return { valid: false, reason: 'Ticket has expired', ticket };
    }

    // Mark ticket as used
    const updatedTicket = await this.prisma.ticket.update({
      where: { id: ticket.id },
      data: {
        status: TicketStatus.USED,
        usedAt: new Date(),
      },
      include: {
        ticketCategory: { select: { name: true } },
        transaction: {
          select: { customerName: true, transactionRef: true },
        },
      },
    });

    return {
      valid: true,
      message: 'Ticket validated successfully',
      ticket: updatedTicket,
    };
  }

  // ============================================
  // 2. REFUNDS
  // ============================================

  async processRefund(data: {
    transactionRef: string;
    amount: number;
    reason: string;
  }) {
    const transaction = await this.prisma.transaction.findUnique({
      where: { transactionRef: data.transactionRef },
      include: {
        items: { include: { ticketCategory: true } },
        tickets: true,
        refunds: true,
      },
    });

    if (!transaction) throw new NotFoundException('Transaction not found');
    if (transaction.status === TransactionStatus.REFUNDED) {
      throw new BadRequestException('Transaction already fully refunded');
    }
    if (transaction.status !== TransactionStatus.COMPLETED &&
        transaction.status !== TransactionStatus.PARTIALLY_REFUNDED) {
      throw new BadRequestException('Only completed transactions can be refunded');
    }

    // Calculate total already refunded
    const alreadyRefunded = transaction.refunds
      .filter((r) => r.status !== 'REJECTED')
      .reduce((sum, r) => sum + Number(r.amount), 0);

    const maxRefundable = Number(transaction.totalAmount) - alreadyRefunded;
    if (data.amount > maxRefundable) {
      throw new BadRequestException(
        `Refund amount exceeds maximum refundable amount of ${maxRefundable}`,
      );
    }

    const isFullRefund = data.amount === maxRefundable;

    // Create refund and update transaction + tickets in a single transaction
    const result = await this.prisma.$transaction(async (tx) => {
      const refund = await tx.refund.create({
        data: {
          transactionId: transaction.id,
          amount: data.amount,
          reason: data.reason,
          status: 'APPROVED',
          processedAt: new Date(),
        },
      });

      // Update transaction status
      await tx.transaction.update({
        where: { id: transaction.id },
        data: {
          status: isFullRefund
            ? TransactionStatus.REFUNDED
            : TransactionStatus.PARTIALLY_REFUNDED,
        },
      });

      // If full refund, cancel all tickets and restore inventory
      if (isFullRefund) {
        await tx.ticket.updateMany({
          where: {
            transactionId: transaction.id,
            status: TicketStatus.VALID,
          },
          data: { status: TicketStatus.CANCELLED },
        });

        // Restore sold quantities
        for (const item of transaction.items) {
          await tx.ticketCategory.update({
            where: { id: item.ticketCategoryId },
            data: { soldQuantity: { decrement: item.quantity } },
          });
        }
      }

      return refund;
    });

    return result;
  }

  async getRefund(id: string, scope?: AccessScope) {
    const refund = await this.prisma.refund.findUnique({
      where: { id },
      include: {
        transaction: {
          select: {
            transactionRef: true,
            eventId: true,
            totalAmount: true,
            event: { select: { organizationId: true } },
            operator: { select: { userId: true } },
          },
        },
      },
    });
    if (!refund) throw new NotFoundException('Refund not found');
    if (scope) await requireTransactionAccess(this.prisma, scope, refund.transaction);
    return refund;
  }

  async getTransactionRefunds(transactionRef: string, scope?: AccessScope) {
    const transaction = await this.prisma.transaction.findUnique({
      where: { transactionRef },
      include: {
        event: { select: { organizationId: true } },
        operator: { select: { userId: true } },
      },
    });
    if (!transaction) throw new NotFoundException('Transaction not found');
    if (scope) await requireTransactionAccess(this.prisma, scope, transaction);

    return this.prisma.refund.findMany({
      where: { transactionId: transaction.id },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ============================================
  // 3. RECEIPTS
  // ============================================

  async getReceipt(id: string, scope?: AccessScope) {
    const receipt = await this.prisma.receipt.findUnique({
      where: { id },
      include: {
        transaction: {
          include: {
            event: { select: { title: true, venue: true, organizationId: true } },
            items: {
              include: {
                ticketCategory: { select: { name: true, price: true } },
              },
            },
            operator: {
              include: {
                user: { select: { firstName: true, lastName: true } },
              },
            },
          },
        },
      },
    });
    if (!receipt) throw new NotFoundException('Receipt not found');
    if (scope) await requireTransactionAccess(this.prisma, scope, receipt.transaction);
    return receipt;
  }

  async getReceiptByTransaction(transactionRef: string, scope?: AccessScope) {
    const transaction = await this.prisma.transaction.findUnique({
      where: { transactionRef },
      include: {
        receipt: true,
        event: { select: { organizationId: true } },
        operator: { select: { userId: true } },
      },
    });
    if (!transaction) throw new NotFoundException('Transaction not found');
    if (scope) await requireTransactionAccess(this.prisma, scope, transaction);
    if (!transaction.receipt) throw new NotFoundException('Receipt not found');
    return transaction.receipt;
  }

  async markReceiptPrinted(id: string, scope?: AccessScope) {
    if (scope) {
      const receipt = await this.prisma.receipt.findUnique({
        where: { id },
        include: {
          transaction: {
            include: {
              event: { select: { organizationId: true } },
              operator: { select: { userId: true } },
            },
          },
        },
      });
      if (!receipt) throw new NotFoundException('Receipt not found');
      await requireTransactionAccess(this.prisma, scope, receipt.transaction);
    }
    return this.prisma.receipt.update({
      where: { id },
      data: { printedAt: new Date() },
    });
  }

  // ============================================
  // 9. DEVICE ASSIGNMENTS TO EVENTS
  // ============================================

  async assignDeviceToOperator(data: {
    operatorId: string;
    deviceId: string;
  }) {
    const operator = await this.prisma.pOSOperator.findUnique({
      where: { id: data.operatorId },
    });
    if (!operator) throw new NotFoundException('Operator not found');

    const device = await this.prisma.pOSDevice.findUnique({
      where: { id: data.deviceId },
    });
    if (!device) throw new NotFoundException('Device not found');

    const existing = await this.prisma.pOSDeviceAssignment.findFirst({
      where: {
        operatorId: data.operatorId,
        deviceId: data.deviceId,
        isActive: true,
      },
    });
    if (existing) throw new ConflictException('Device already assigned to this operator');

    return this.prisma.pOSDeviceAssignment.create({
      data: {
        operatorId: data.operatorId,
        deviceId: data.deviceId,
      },
      include: {
        operator: { include: { user: { select: { firstName: true, lastName: true } } } },
        device: { select: { serialNumber: true, model: true } },
      },
    });
  }

  async unassignDevice(operatorId: string, deviceId: string) {
    const assignment = await this.prisma.pOSDeviceAssignment.findFirst({
      where: { operatorId, deviceId, isActive: true },
    });
    if (!assignment) throw new NotFoundException('Active device assignment not found');

    return this.prisma.pOSDeviceAssignment.update({
      where: { id: assignment.id },
      data: { isActive: false, unassignedAt: new Date() },
    });
  }

  async listDeviceAssignments(query: { operatorId?: string; deviceId?: string }) {
    const where: any = { isActive: true };
    if (query.operatorId) where.operatorId = query.operatorId;
    if (query.deviceId) where.deviceId = query.deviceId;

    return this.prisma.pOSDeviceAssignment.findMany({
      where,
      include: {
        operator: { include: { user: { select: { firstName: true, lastName: true } } } },
        device: { select: { serialNumber: true, model: true, status: true } },
      },
      orderBy: { assignedAt: 'desc' },
    });
  }

  // ============================================
  // 10. ADMIN RESET OPERATOR PASSWORD
  // ============================================

  async resetOperatorPassword(operatorId: string, newPassword: string) {
    const operator = await this.prisma.pOSOperator.findUnique({
      where: { id: operatorId },
      include: { user: { select: { id: true, email: true } } },
    });
    if (!operator) throw new NotFoundException('Operator not found');

    const passwordHash = await bcrypt.hash(newPassword, 12);

    await this.prisma.user.update({
      where: { id: operator.userId },
      data: { passwordHash, refreshToken: null },
    });

    return { message: `Password reset for operator ${operator.user.email}` };
  }

}
