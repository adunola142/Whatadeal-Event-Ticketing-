import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { EventStatus, UserRole } from '@prisma/client';
import {
  AccessScope,
  isPlatformAdmin,
  requireEventAccess,
  requireOrgAccess,
  requireTransactionAccess,
  userOrganizationIds,
} from '../../common/utils/organization-scope';

const EXPIRY_SWEEP_MS = 60 * 60 * 1000;

/**
 * The admin and POS clients both read a ticket category's inventory as
 * `capacity`, but the real Prisma column is `totalQuantity` — this adds
 * `capacity` as an alias alongside the original fields so existing API
 * consumers that already read `totalQuantity` keep working too.
 */
function withCapacityAlias<T extends { totalQuantity: number }>(
  category: T,
): T & { capacity: number } {
  return { ...category, capacity: category.totalQuantity };
}

@Injectable()
export class EventsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EventsService.name);
  private expiryTimer?: NodeJS.Timeout;

  constructor(private prisma: PrismaService) {}

  onApplicationBootstrap() {
    void this.completeExpiredEvents();
    this.expiryTimer = setInterval(() => void this.completeExpiredEvents(), EXPIRY_SWEEP_MS);
    this.expiryTimer.unref();
  }

  onModuleDestroy() {
    if (this.expiryTimer) clearInterval(this.expiryTimer);
  }

  /** Marks active events whose end date has passed as completed, so they leave the POS list. */
  async completeExpiredEvents() {
    try {
      const result = await this.prisma.event.updateMany({
        where: { status: EventStatus.ACTIVE, endDate: { lt: new Date() } },
        data: { status: EventStatus.COMPLETED },
      });
      if (result.count > 0) this.logger.log(`Completed ${result.count} expired event(s)`);
      return result.count;
    } catch (err) {
      this.logger.warn(`Event expiry sweep failed: ${(err as Error).message}`);
      return 0;
    }
  }

  async create(
    data: {
      title: string;
      description?: string;
      venue: string;
      address?: string;
      city?: string;
      state?: string;
      country?: string;
      startDate: string;
      endDate: string;
      maxCapacity?: number;
      isPublic?: boolean;
      bannerImage?: string;
    },
    organizationId: string | undefined,
    scope?: AccessScope,
  ) {
    // requireOrgAccess lets a platform admin through regardless of
    // organizationId, but still demands one from anyone else — so a
    // missing org here can only ever belong to a Super Admin's event.
    if (scope) await requireOrgAccess(this.prisma, scope, organizationId);
    const slug = this.generateSlug(data.title);

    // A Super Admin's own events don't need the org-admin approval workflow:
    // they go straight to APPROVED, ready to publish & push to POS. Anyone
    // else (org admin, event manager) still starts at DRAFT and must submit
    // for approval.
    const isSuperAdminCreated = scope?.role === UserRole.SUPER_ADMIN;
    const now = new Date();

    return this.prisma.event.create({
      data: {
        organizationId: organizationId || undefined,
        title: data.title,
        slug,
        description: data.description,
        venue: data.venue,
        address: data.address,
        city: data.city,
        state: data.state,
        country: data.country || 'Nigeria',
        startDate: new Date(data.startDate),
        endDate: new Date(data.endDate),
        maxCapacity: data.maxCapacity,
        isPublic: data.isPublic ?? true,
        bannerImage: data.bannerImage,
        status: isSuperAdminCreated ? EventStatus.APPROVED : EventStatus.DRAFT,
        ...(isSuperAdminCreated
          ? { submittedAt: now, approvedById: scope!.userId, approvedAt: now }
          : {}),
      },
    });
  }

  async findAll(
    query: {
      page?: number;
      limit?: number;
      status?: EventStatus;
      organizationId?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
    },
    scope?: { userId: string; role: UserRole },
  ) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.status) where.status = query.status;
    if (query.dateFrom || query.dateTo) {
      // Filters on the event's own date (startDate), not when the record
      // was created -- "events happening in this range" is what a date
      // filter on this screen means.
      where.startDate = {};
      if (query.dateFrom) where.startDate.gte = new Date(query.dateFrom);
      if (query.dateTo) where.startDate.lte = new Date(`${query.dateTo}T23:59:59.999Z`);
    }
    if (scope && !isPlatformAdmin(scope.role)) {
      const ids = await userOrganizationIds(this.prisma, scope.userId);
      where.organizationId =
        query.organizationId && ids.includes(query.organizationId)
          ? query.organizationId
          : { in: ids };
    } else if (query.organizationId) {
      where.organizationId = query.organizationId;
    }
    if (query.search) {
      where.OR = [
        { title: { contains: query.search, mode: 'insensitive' } },
        { venue: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [events, total] = await Promise.all([
      this.prisma.event.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          organization: { select: { id: true, name: true } },
          ticketCategories: {
            select: { id: true, totalQuantity: true, soldQuantity: true },
          },
          _count: { select: { ticketCategories: true, transactions: true } },
        },
      }),
      this.prisma.event.count({ where }),
    ]);

    return {
      data: events.map((e) => ({
        ...e,
        ticketCategories: e.ticketCategories.map(withCapacityAlias),
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: string, scope?: AccessScope) {
    const event = await this.prisma.event.findUnique({
      where: { id },
      include: {
        organization: { select: { id: true, name: true } },
        ticketCategories: { orderBy: { sortOrder: 'asc' } },
        _count: { select: { transactions: true, eventAssignments: true } },
        // Only the currently-assigned operators -- an unassigned one
        // (isActive: false) shouldn't show up as working this event.
        eventAssignments: {
          where: { isActive: true },
          orderBy: { assignedAt: 'asc' },
          include: {
            operator: {
              include: {
                user: { select: { firstName: true, lastName: true, email: true, phone: true } },
              },
            },
          },
        },
      },
    });
    if (!event) throw new NotFoundException('Event not found');
    if (scope) await requireOrgAccess(this.prisma, scope, event.organizationId);
    return {
      ...event,
      ticketCategories: event.ticketCategories.map(withCapacityAlias),
      assignedOperators: event.eventAssignments.map((a) => ({
        id: a.operator.id,
        firstName: a.operator.user.firstName,
        lastName: a.operator.user.lastName,
        email: a.operator.user.email,
        phone: a.operator.user.phone,
        employeeId: a.operator.employeeId,
        assignedAt: a.assignedAt,
      })),
    };
  }

  async update(
    id: string,
    data: {
      title?: string;
      description?: string;
      venue?: string;
      address?: string;
      city?: string;
      state?: string;
      startDate?: string;
      endDate?: string;
      maxCapacity?: number;
      isPublic?: boolean;
      bannerImage?: string;
    },
    userId: string,
    userRole: UserRole,
  ) {
    const event = await this.findOne(id);

    // Only draft or rejected events can be edited
    if (
      !([EventStatus.DRAFT, EventStatus.REJECTED] as EventStatus[]).includes(event.status)
    ) {
      throw new BadRequestException(
        'Only draft or rejected events can be edited',
      );
    }

    // Check permissions: super admin or org member
    if (userRole !== UserRole.SUPER_ADMIN) {
      await this.verifyOrgMembership(userId, event.organizationId);
    }

    const updateData: any = { ...data };
    if (data.startDate) updateData.startDate = new Date(data.startDate);
    if (data.endDate) updateData.endDate = new Date(data.endDate);

    return this.prisma.event.update({
      where: { id },
      data: updateData,
    });
  }

  /**
   * Organization submits event for Whatadeal approval
   */
  async submitForApproval(id: string, userId: string, userRole: UserRole) {
    const event = await this.findOne(id);

    if (
      !([EventStatus.DRAFT, EventStatus.REJECTED] as EventStatus[]).includes(event.status)
    ) {
      throw new BadRequestException(
        'Only draft or rejected events can be submitted for approval',
      );
    }

    // Verify user is part of the organization
    if (userRole !== UserRole.SUPER_ADMIN) {
      await this.verifyOrgMembership(userId, event.organizationId);
    }

    // Validate event has ticket categories
    if (event.ticketCategories.length === 0) {
      throw new BadRequestException(
        'Event must have at least one ticket category before submission',
      );
    }

    return this.prisma.event.update({
      where: { id },
      data: {
        status: EventStatus.PENDING_APPROVAL,
        submittedAt: new Date(),
        rejectionReason: null, // Clear previous rejection reason
      },
    });
  }

  /**
   * Whatadeal (super admin) approves an event
   */
  async approve(id: string, approvedById: string) {
    const event = await this.findOne(id);

    if (event.status !== EventStatus.PENDING_APPROVAL) {
      throw new BadRequestException('Only pending events can be approved');
    }

    return this.prisma.event.update({
      where: { id },
      data: {
        status: EventStatus.APPROVED,
        approvedById,
        approvedAt: new Date(),
      },
    });
  }

  /**
   * Whatadeal (super admin) rejects an event
   */
  async reject(id: string, reason: string) {
    const event = await this.findOne(id);

    if (event.status !== EventStatus.PENDING_APPROVAL) {
      throw new BadRequestException('Only pending events can be rejected');
    }

    return this.prisma.event.update({
      where: { id },
      data: {
        status: EventStatus.REJECTED,
        rejectionReason: reason,
      },
    });
  }

  /**
   * Publish an approved event (makes it visible on POS)
   */
  async publish(id: string, userId: string, userRole: UserRole) {
    const event = await this.findOne(id);

    if (event.status !== EventStatus.APPROVED) {
      throw new BadRequestException('Only approved events can be published');
    }

    return this.prisma.event.update({
      where: { id },
      data: { status: EventStatus.PUBLISHED },
    });
  }

  /**
   * Activate an event (sales can begin)
   */
  async activate(id: string) {
    const event = await this.findOne(id);

    if (
      !([EventStatus.PUBLISHED, EventStatus.SCHEDULED] as EventStatus[]).includes(event.status)
    ) {
      throw new BadRequestException(
        'Only published or scheduled events can be activated',
      );
    }

    return this.prisma.event.update({
      where: { id },
      data: { status: EventStatus.ACTIVE },
    });
  }

  /**
   * Complete an event
   */
  async complete(id: string) {
    const event = await this.findOne(id);

    if (event.status !== EventStatus.ACTIVE) {
      throw new BadRequestException('Only active events can be completed');
    }

    return this.prisma.event.update({
      where: { id },
      data: { status: EventStatus.COMPLETED },
    });
  }

  /**
   * Cancel an event
   */
  async cancel(id: string, scope?: AccessScope) {
    const event = await this.findOne(id, scope);

    if (([EventStatus.COMPLETED, EventStatus.CANCELLED] as EventStatus[]).includes(event.status)) {
      throw new BadRequestException('Event cannot be cancelled');
    }

    return this.prisma.event.update({
      where: { id },
      data: { status: EventStatus.CANCELLED },
    });
  }

  /**
   * Permanently deletes an event — Super Admin only, and only while it has
   * no transactions. An event that has ever sold a ticket is cancelled,
   * never deleted, so the sales record stays intact.
   */
  async remove(id: string) {
    const event = await this.prisma.event.findUnique({ where: { id } });
    if (!event) throw new NotFoundException('Event not found');

    const transactionCount = await this.prisma.transaction.count({
      where: { eventId: id },
    });
    if (transactionCount > 0) {
      throw new BadRequestException(
        'This event already has transactions and cannot be deleted — cancel it instead.',
      );
    }

    await this.prisma.$transaction([
      this.prisma.eventAssignment.deleteMany({ where: { eventId: id } }),
      this.prisma.ticketCategory.deleteMany({ where: { eventId: id } }),
      this.prisma.event.delete({ where: { id } }),
    ]);

    return { message: 'Event deleted' };
  }

  /**
   * Check if event is eligible for ticket sales.
   * Called on EVERY sale attempt — not just cron-based.
   */
  isEligibleForSales(event: {
    status: EventStatus;
    startDate: Date;
    endDate: Date;
  }): { eligible: boolean; reason?: string } {
    if (event.status !== EventStatus.ACTIVE) {
      return { eligible: false, reason: `Event status is ${event.status}, must be ACTIVE` };
    }

    const now = new Date();
    if (now > event.endDate) {
      return { eligible: false, reason: 'Event has ended' };
    }

    return { eligible: true };
  }

  private async verifyOrgMembership(
    userId: string,
    organizationId: string | null,
  ) {
    if (!organizationId) {
      // No non-admin should ever reach here for an org-less event — only
      // a Super Admin can create one, and callers only invoke this when
      // userRole !== SUPER_ADMIN. Treat it as unauthorized rather than
      // querying a membership that can't exist.
      throw new ForbiddenException('Not a member of this organization');
    }
    const member = await this.prisma.organizationMember.findUnique({
      where: {
        userId_organizationId: { userId, organizationId },
      },
    });
    if (!member || !member.isActive) {
      throw new ForbiddenException('Not a member of this organization');
    }
    return member;
  }

  private generateSlug(title: string): string {
    const base = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const suffix = Date.now().toString(36).slice(-4);
    return `${base}-${suffix}`;
  }
}
