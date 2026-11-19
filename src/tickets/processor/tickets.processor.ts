import { Logger } from '@nestjs/common';
import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { TICKETS_QUEUE, TicketJob } from '../tickets.constants';
import { TicketSaleService } from '../service/ticket-sale.service';

@Processor(TICKETS_QUEUE)
export class TicketsProcessor {
  private readonly logger = new Logger(TicketsProcessor.name);

  constructor(private readonly sales: TicketSaleService) {}

  @Process()
  async handle(job: Job<TicketJob>): Promise<void> {
    if (job.data.kind === 'expire-hold')
      await this.sales.expireHold(
        job.data.tenantId,
        job.data.schemaName,
        job.data.orderId,
      );
  }

  @OnQueueFailed()
  onFailed(job: Job<TicketJob>, error: Error): void {
    this.logger.error(`Ticket job ${job.data.kind} failed: ${error.message}`);
  }
}
