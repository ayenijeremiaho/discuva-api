import { Injectable, Logger } from '@nestjs/common';
import { Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { TenantJobEnvelope } from '../../tenant/utility/job-envelope';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { ServiceSessionService } from '../service/service-session.service';
import {
  LIVE_ALERTS_QUEUE,
  LiveAlertService,
} from '../service/live-alert.service';

// A service's timed alert came due: a session ended or undone meanwhile has nothing to send.
@Injectable()
@Processor(LIVE_ALERTS_QUEUE)
export class LiveAlertProcessor {
  private readonly logger = new Logger(LiveAlertProcessor.name);

  constructor(
    private readonly sessions: ServiceSessionService,
    private readonly alerts: LiveAlertService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  @Process('due')
  async handle(
    job: Job<TenantJobEnvelope & { sessionCode: string }>,
  ): Promise<void> {
    await runInTenantContext(this.cls, this.txHost, job.data, async () => {
      const state = await this.sessions
        .getState(job.data.sessionCode)
        .catch(() => null);
      if (state) await this.alerts.sendDue(state);
    });
  }
}
