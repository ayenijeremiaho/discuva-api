import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { IsDateString, IsOptional } from 'class-validator';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { PlanGuard } from '../../billing/guard/plan.guard';
import { RequiresPlan } from '../../billing/decorator/requires-plan.decorator';
import { PlanFeature } from '../../billing/enum/plan-feature.enum';
import { TicketIncomeService } from '../service/ticket-income.service';

export class TicketIncomeQueryDto {
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;
}

// Sits with the other Finance reports, same plan and permission.
@UseGuards(AdminGuard, PlanGuard)
@RequiresPlan(PlanFeature.FINANCE)
@Controller('admin/finance/reports')
export class TicketIncomeController {
  constructor(private readonly income: TicketIncomeService) {}

  @RequiresPermission(AdminPermission.FINANCE_REPORT)
  @Get('ticket-income')
  report(@Query() query: TicketIncomeQueryDto) {
    return this.income.report(query.fromDate, query.toDate);
  }
}
