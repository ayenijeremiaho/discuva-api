import { Logger } from '@nestjs/common';
import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { DISCOVER_QUEUE, DiscoverJob } from '../discover.constants';
import { DiscoverListingService } from '../service/discover-listing.service';
import { DiscoverVisitService } from '../service/discover-visit.service';
import { DiscoverInsightsService } from '../service/discover-insights.service';

@Processor(DISCOVER_QUEUE)
export class DiscoverProcessor {
  private readonly logger = new Logger(DiscoverProcessor.name);

  constructor(
    private readonly listings: DiscoverListingService,
    private readonly visits: DiscoverVisitService,
    private readonly insights: DiscoverInsightsService,
  ) {}

  @Process()
  async handle(job: Job<DiscoverJob>): Promise<void> {
    const { kind, tenantId, visitId, token, month } = job.data;
    if (kind === 'listing') await this.listings.rebuild(tenantId);
    else if (kind === 'visit-remind' && visitId)
      await this.visits.remind(tenantId, visitId, token ?? null);
    else if (kind === 'visit-after' && visitId)
      await this.visits.afterVisit(tenantId, visitId);
    else if (kind === 'insights-close' && month)
      await this.insights.closeMonth(month);
  }

  @OnQueueFailed()
  onFailed(job: Job<DiscoverJob>, error: Error): void {
    this.logger.error(
      `Discover ${job.data.kind} for ${job.data.tenantId} failed: ${error.message}`,
    );
  }
}
