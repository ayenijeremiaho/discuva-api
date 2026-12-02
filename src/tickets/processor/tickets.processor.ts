import { Logger } from '@nestjs/common';
import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { TICKETS_QUEUE, TicketJob } from '../tickets.constants';
import { TicketSaleService } from '../service/ticket-sale.service';
import { TicketMessageService } from '../service/ticket-message.service';
import { TicketNoticeService } from '../service/ticket-notice.service';

@Processor(TICKETS_QUEUE)
export class TicketsProcessor {
  private readonly logger = new Logger(TicketsProcessor.name);

  constructor(
    private readonly sales: TicketSaleService,
    private readonly messages: TicketMessageService,
    private readonly notices: TicketNoticeService,
  ) {}

  @Process()
  async handle(job: Job<TicketJob>): Promise<void> {
    if (job.data.kind === 'expire-hold')
      await this.sales.expireHold(
        job.data.tenantId,
        job.data.schemaName,
        job.data.orderId,
      );
    if (job.data.kind === 'reminder') await this.notices.sendReminder(job.data);
    if (job.data.kind === 'event-changed')
      await this.notices.sendChange(job.data);
    if (job.data.kind === 'event-cancelled')
      await this.notices.sendCancelled(job.data);
    if (job.data.kind === 'refund-sent')
      await this.notices.sendRefundSent(job.data);
    if (job.data.kind === 'message')
      await this.messages.deliver(
        job.data.tenantId,
        job.data.schemaName,
        job.data.messageId,
      );
  }

  @OnQueueFailed()
  onFailed(job: Job<TicketJob>, error: Error): void {
    this.logger.error(`Ticket job ${job.data.kind} failed: ${error.message}`);
  }
}
