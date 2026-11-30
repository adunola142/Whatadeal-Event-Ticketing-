import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { UserRole, TransactionStatus } from '@prisma/client';
import { POSService } from './pos.service';
import {
  CreateOperatorDto,
  RegisterDeviceDto,
  AssignOperatorDto,
  ProcessTransactionDto,
  RecordFailedTransactionDto,
  ProcessRefundDto,
  AssignDeviceDto,
  ResetPasswordDto,
} from './dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles, CurrentUser } from '../../common/decorators';
import { scopeOf } from '../../common/utils/organization-scope';

@ApiTags('POS')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('pos')
export class POSController {
  constructor(private posService: POSService) {}

  // ---- Operator Management ----

  @Post('operators')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Register a POS operator (Super Admin)' })
  createOperator(@Body() data: CreateOperatorDto) {
    return this.posService.createOperator(data);
  }

  @Get('operators')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'List all POS operators (Super Admin)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  listOperators(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    return this.posService.listOperators({ page, limit, search, dateFrom, dateTo });
  }

  // ---- Device Management ----

  @Post('devices')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Register a POS device' })
  registerDevice(@Body() data: RegisterDeviceDto) {
    return this.posService.registerDevice(data);
  }

  @Get('devices')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'List all POS devices' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  listDevices(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    return this.posService.listDevices({ page, limit, search, dateFrom, dateTo });
  }

  // ---- Event Assignments ----

  @Post('assignments')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Assign operator to event (Super Admin)' })
  assignOperator(@Body() data: AssignOperatorDto) {
    return this.posService.assignOperatorToEvent(data.operatorId, data.eventId);
  }

  @Delete('assignments/:operatorId/:eventId')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Unassign operator from event (Super Admin)' })
  unassignOperator(
    @Param('operatorId') operatorId: string,
    @Param('eventId') eventId: string,
  ) {
    return this.posService.unassignOperatorFromEvent(operatorId, eventId);
  }

  // ---- POS Operator: My Events ----

  @Get('my-events')
  @Roles(UserRole.POS_OPERATOR)
  @ApiOperation({ summary: 'Get all currently assigned events, any status (POS Operator)' })
  getMyEvents(@CurrentUser('id') userId: string) {
    return this.posService.getAssignedEvents(userId, false);
  }

  @Get('my-history')
  @Roles(UserRole.POS_OPERATOR)
  @ApiOperation({ summary: 'Get past events with sales summary (POS Operator)' })
  getMyHistory(@CurrentUser('id') userId: string) {
    return this.posService.getOperatorHistory(userId);
  }

  // ---- Transaction Processing ----

  @Post('transactions')
  @Roles(UserRole.POS_OPERATOR)
  @ApiOperation({ summary: 'Process a ticket sale (POS Operator)' })
  processTransaction(
    @CurrentUser('id') userId: string,
    @Body() data: ProcessTransactionDto,
  ) {
    return this.posService.processTransaction({
      ...data,
      operatorUserId: userId,
    });
  }

  @Post('transactions/failed')
  @Roles(UserRole.POS_OPERATOR)
  @ApiOperation({ summary: 'Log a sale attempt that never completed (POS Operator)' })
  recordFailedTransaction(
    @CurrentUser('id') userId: string,
    @Body() data: RecordFailedTransactionDto,
  ) {
    return this.posService.recordFailedTransaction({
      ...data,
      operatorUserId: userId,
    });
  }

  @Get('my-device')
  @Roles(UserRole.POS_OPERATOR)
  @ApiOperation({ summary: "Get the terminal assigned to me (POS Operator)" })
  getMyDevice(@CurrentUser('id') userId: string) {
    return this.posService.getMyDevice(userId);
  }

  @Get('transactions')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.POS_OPERATOR)
  @ApiOperation({ summary: 'List transactions (Admin sees all; POS Operator sees only their own)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  listTransactions(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('status') status?: TransactionStatus,
    @Query('search') search?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @CurrentUser('id') userId?: string,
    @CurrentUser('role') userRole?: UserRole,
  ) {
    return this.posService.listTransactions(
      { page, limit, status, search, dateFrom, dateTo },
      userId && userRole ? { userId, role: userRole } : undefined,
    );
  }

  @Get('transactions/:ref')
  @ApiOperation({ summary: 'Get transaction by reference' })
  getTransaction(
    @Param('ref') ref: string,
    @CurrentUser('id') actorId: string,
    @CurrentUser('role') actorRole: UserRole,
  ) {
    return this.posService.getTransaction(ref, scopeOf(actorId, actorRole));
  }

  @Get('transactions/event/:eventId')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
  @ApiOperation({ summary: 'Get transactions for an event' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, enum: ['PENDING', 'COMPLETED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'] })
  getEventTransactions(
    @Param('eventId') eventId: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('status') status?: TransactionStatus,
    @CurrentUser('id') actorId?: string,
    @CurrentUser('role') actorRole?: UserRole,
  ) {
    return this.posService.getEventTransactions(
      eventId,
      { page, limit, status },
      actorId && actorRole ? scopeOf(actorId, actorRole) : undefined,
    );
  }

  // ---- Ticket Validation ----

  @Post('tickets/:ticketNumber/validate')
  @Roles(UserRole.POS_OPERATOR)
  @ApiOperation({ summary: 'Validate and check-in a ticket (POS Operator)' })
  validateTicket(
    @Param('ticketNumber') ticketNumber: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.posService.validateTicket(ticketNumber, userId);
  }

  // ---- Refunds ----

  @Post('refunds')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Process a refund (Super Admin)' })
  processRefund(@Body() data: ProcessRefundDto) {
    return this.posService.processRefund(data);
  }

  @Get('refunds')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
  @ApiOperation({ summary: 'List refunds (Admin)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  listRefunds(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @CurrentUser('id') userId?: string,
    @CurrentUser('role') userRole?: UserRole,
  ) {
    return this.posService.listRefunds(
      { page, limit, status, search, dateFrom, dateTo },
      userId && userRole ? { userId, role: userRole } : undefined,
    );
  }

  @Get('refunds/:id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
  @ApiOperation({ summary: 'Get refund details' })
  getRefund(
    @Param('id') id: string,
    @CurrentUser('id') actorId: string,
    @CurrentUser('role') actorRole: UserRole,
  ) {
    return this.posService.getRefund(id, scopeOf(actorId, actorRole));
  }

  @Get('refunds/transaction/:transactionRef')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
  @ApiOperation({ summary: 'Get refunds for a transaction' })
  getTransactionRefunds(
    @Param('transactionRef') transactionRef: string,
    @CurrentUser('id') actorId: string,
    @CurrentUser('role') actorRole: UserRole,
  ) {
    return this.posService.getTransactionRefunds(transactionRef, scopeOf(actorId, actorRole));
  }

  // ---- Receipts ----

  @Get('receipts/:id')
  @ApiOperation({ summary: 'Get receipt by ID' })
  getReceipt(
    @Param('id') id: string,
    @CurrentUser('id') actorId: string,
    @CurrentUser('role') actorRole: UserRole,
  ) {
    return this.posService.getReceipt(id, scopeOf(actorId, actorRole));
  }

  @Get('receipts/transaction/:transactionRef')
  @ApiOperation({ summary: 'Get receipt by transaction reference' })
  getReceiptByTransaction(
    @Param('transactionRef') transactionRef: string,
    @CurrentUser('id') actorId: string,
    @CurrentUser('role') actorRole: UserRole,
  ) {
    return this.posService.getReceiptByTransaction(transactionRef, scopeOf(actorId, actorRole));
  }

  @Patch('receipts/:id/printed')
  @Roles(UserRole.POS_OPERATOR)
  @ApiOperation({ summary: 'Mark receipt as printed' })
  markReceiptPrinted(
    @Param('id') id: string,
    @CurrentUser('id') actorId: string,
    @CurrentUser('role') actorRole: UserRole,
  ) {
    return this.posService.markReceiptPrinted(id, scopeOf(actorId, actorRole));
  }

  // ---- Device Assignments ----

  @Post('device-assignments')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Assign device to operator (Super Admin)' })
  assignDevice(@Body() data: AssignDeviceDto) {
    return this.posService.assignDeviceToOperator(data);
  }

  @Delete('device-assignments/:operatorId/:deviceId')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Unassign device from operator (Super Admin)' })
  unassignDevice(
    @Param('operatorId') operatorId: string,
    @Param('deviceId') deviceId: string,
  ) {
    return this.posService.unassignDevice(operatorId, deviceId);
  }

  @Get('device-assignments')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'List device assignments' })
  @ApiQuery({ name: 'operatorId', required: false, type: String })
  @ApiQuery({ name: 'deviceId', required: false, type: String })
  listDeviceAssignments(
    @Query('operatorId') operatorId?: string,
    @Query('deviceId') deviceId?: string,
  ) {
    return this.posService.listDeviceAssignments({ operatorId, deviceId });
  }

  // ---- Admin Reset Operator Password ----

  @Patch('operators/:id/reset-password')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Reset operator password (Super Admin)' })
  resetOperatorPassword(
    @Param('id') id: string,
    @Body() data: ResetPasswordDto,
  ) {
    return this.posService.resetOperatorPassword(id, data.newPassword);
  }
}
