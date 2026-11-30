import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsNumber, IsArray, IsEnum, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class CreateOperatorDto {
  @ApiProperty({ example: 'user-uuid-here' })
  @IsNotEmpty()
  @IsString()
  userId: string;

  @ApiPropertyOptional({ example: 'EMP-001' })
  @IsOptional()
  @IsString()
  employeeId?: string;
}

export class RegisterDeviceDto {
  @ApiProperty({ example: 'SN-12345678' })
  @IsNotEmpty()
  @IsString()
  serialNumber: string;

  @ApiPropertyOptional({ example: 'PAX A920' })
  @IsOptional()
  @IsString()
  model?: string;

  @ApiPropertyOptional()
  @IsOptional()
  metadata?: any;
}

export class AssignOperatorDto {
  @ApiProperty({ example: 'operator-uuid' })
  @IsNotEmpty()
  @IsString()
  operatorId: string;

  @ApiProperty({ example: 'event-uuid' })
  @IsNotEmpty()
  @IsString()
  eventId: string;
}

class TransactionItemDto {
  @ApiProperty({ example: 'ticket-category-uuid' })
  @IsNotEmpty()
  @IsString()
  ticketCategoryId: string;

  @ApiProperty({ example: 2 })
  @IsNotEmpty()
  @IsNumber()
  quantity: number;
}

/// Raw card/response data captured from the Remita K11 SDK alongside a
/// transaction, for support and reconciliation. cardNumber arrives
/// pre-masked by the SDK itself (e.g. "540***********1234") — this is
/// never the full PAN.
class RemitaDataDto {
  @ApiPropertyOptional({ example: '540***********1234' })
  @IsOptional()
  @IsString()
  cardNumber?: string;

  @ApiPropertyOptional({ example: 'JOHN DOE' })
  @IsOptional()
  @IsString()
  cardHolderName?: string;

  @ApiPropertyOptional({ example: '12/27' })
  @IsOptional()
  @IsString()
  cardExpireDate?: string;

  @ApiPropertyOptional({ example: '123456789012', description: 'Retrieval reference number' })
  @IsOptional()
  @IsString()
  rrn?: string;

  @ApiPropertyOptional({ example: '000123', description: 'System trace audit number' })
  @IsOptional()
  @IsString()
  stan?: string;

  @ApiPropertyOptional({ example: 'A1B2C3' })
  @IsOptional()
  @IsString()
  authCode?: string;

  @ApiPropertyOptional({ example: '00' })
  @IsOptional()
  @IsString()
  processCode?: string;

  @ApiPropertyOptional({ example: 'RMT-REF-123456', description: "Remita's own transaction reference" })
  @IsOptional()
  @IsString()
  transactionReference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  externalTransRef?: string;

  @ApiPropertyOptional({ example: 50 })
  @IsOptional()
  @IsNumber()
  feeAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  terminalId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  merchantId?: string;

  @ApiPropertyOptional({ description: "The SDK's own process/result message, verbatim" })
  @IsOptional()
  @IsString()
  processMessage?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  amount?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  transactionType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  dateTime?: string;
}

export class ProcessTransactionDto {
  @ApiProperty({ example: 'TXN-20261120-ABC123' })
  @IsNotEmpty()
  @IsString()
  transactionRef: string;

  @ApiProperty({ example: 'event-uuid' })
  @IsNotEmpty()
  @IsString()
  eventId: string;

  @ApiProperty({ type: [TransactionItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TransactionItemDto)
  items: TransactionItemDto[];

  @ApiProperty({ enum: ['CARD', 'CASH', 'TRANSFER'], example: 'CARD' })
  @IsNotEmpty()
  @IsString()
  paymentMethod: 'CARD' | 'CASH' | 'TRANSFER';

  @ApiPropertyOptional({ example: 'John Doe' })
  @IsOptional()
  @IsString()
  customerName?: string;

  @ApiPropertyOptional({ example: 'john@example.com' })
  @IsOptional()
  @IsString()
  customerEmail?: string;

  @ApiPropertyOptional({ example: '+2348012345678' })
  @IsOptional()
  @IsString()
  customerPhone?: string;

  @ApiProperty({ example: 'device-uuid' })
  @IsNotEmpty()
  @IsString()
  deviceId: string;

  @ApiPropertyOptional({ example: 'PAY-REF-123' })
  @IsOptional()
  @IsString()
  paymentReference?: string;

  @ApiPropertyOptional({ type: RemitaDataDto, description: 'Full raw card/response data from the Remita SDK' })
  @IsOptional()
  @ValidateNested()
  @Type(() => RemitaDataDto)
  remita?: RemitaDataDto;
}

/// A card/cash/transfer attempt that never completed (declined, timed out,
/// terminal error) — logged for reporting, but never touches ticket
/// inventory or creates tickets/a receipt, unlike ProcessTransactionDto.
export class RecordFailedTransactionDto {
  @ApiProperty({ example: 'TXN-20261120-ABC123' })
  @IsNotEmpty()
  @IsString()
  transactionRef: string;

  @ApiProperty({ example: 'event-uuid' })
  @IsNotEmpty()
  @IsString()
  eventId: string;

  @ApiPropertyOptional({ type: [TransactionItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TransactionItemDto)
  items?: TransactionItemDto[];

  @ApiProperty({ enum: ['CARD', 'CASH', 'TRANSFER'], example: 'CARD' })
  @IsNotEmpty()
  @IsString()
  paymentMethod: 'CARD' | 'CASH' | 'TRANSFER';

  @ApiProperty({ example: 'device-uuid' })
  @IsNotEmpty()
  @IsString()
  deviceId: string;

  @ApiPropertyOptional({ example: 'Card declined by issuer' })
  @IsOptional()
  @IsString()
  failureReason?: string;

  @ApiPropertyOptional({ type: RemitaDataDto, description: 'Full raw card/response data from the Remita SDK, if any was received before the failure' })
  @IsOptional()
  @ValidateNested()
  @Type(() => RemitaDataDto)
  remita?: RemitaDataDto;
}

export class ProcessRefundDto {
  @ApiProperty({ example: 'TXN-20261120-ABC123' })
  @IsNotEmpty()
  @IsString()
  transactionRef: string;

  @ApiProperty({ example: 5000 })
  @IsNotEmpty()
  @IsNumber()
  amount: number;

  @ApiProperty({ example: 'Customer requested refund' })
  @IsNotEmpty()
  @IsString()
  reason: string;
}

export class AssignDeviceDto {
  @ApiProperty({ example: 'operator-uuid' })
  @IsNotEmpty()
  @IsString()
  operatorId: string;

  @ApiProperty({ example: 'device-uuid' })
  @IsNotEmpty()
  @IsString()
  deviceId: string;
}

export class ResetPasswordDto {
  @ApiProperty({ example: 'newSecurePassword123' })
  @IsNotEmpty()
  @IsString()
  newPassword: string;
}
