import { Logger } from '@nestjs/common';
import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Job } from 'bull';
import { Repository } from 'typeorm';
import { ConnectionHealth } from '../entity/connection-health.entity';
import {
  CONNECTION_HEALTH_QUEUE,
  ConnectionReminderJob,
  ConnectionStatus,
} from '../connection-health.constants';
import { ConnectionAlertService } from '../service/connection-alert.service';
import { ConnectionHealthService } from '../service/connection-health.service';

const formatDay = (d: Date) =>
  d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// The morning reminder: one delayed job per broken connection, which books the next one until it's fixed.
@Processor(CONNECTION_HEALTH_QUEUE)
export class ConnectionHealthProcessor {
  private readonly logger = new Logger(ConnectionHealthProcessor.name);

  constructor(
    @InjectRepository(ConnectionHealth)
    private readonly repo: Repository<ConnectionHealth>,
    private readonly alerts: ConnectionAlertService,
    private readonly health: ConnectionHealthService,
  ) {}

  @Process()
  async remind(job: Job<ConnectionReminderJob>): Promise<void> {
    const { tenantId, kind, ref } = job.data;
    const row = await this.repo.findOneBy({ tenantId, kind, ref });
    if (job.data.type === 'expiry') {
      // Reconnected since this was booked: the stored expiry moved on.
      if (row?.expiresAt?.toISOString() !== job.data.expiresAt) return;
      this.health.warn(
        kind,
        `Login expires on ${formatDay(row.expiresAt)}. Reconnect it before then.`,
        { tenantId, ref },
      );
      return;
    }
    if (row?.status !== ConnectionStatus.FAILING) return;
    row.remindersSent += 1;
    await this.repo.update(row.id, { remindersSent: row.remindersSent });
    await this.alerts.reminder(row);
    await this.health.scheduleReminder(tenantId, kind, ref);
  }

  @OnQueueFailed()
  onFailed(job: Job<ConnectionReminderJob>, error: Error): void {
    this.logger.error(
      `Connection reminder for ${job.data.tenantId} ${job.data.kind} failed: ${error.message}`,
    );
  }
}
