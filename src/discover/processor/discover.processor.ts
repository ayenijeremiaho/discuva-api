import { Logger } from '@nestjs/common';
import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { DISCOVER_QUEUE, DiscoverJob } from '../discover.constants';
import { DiscoverListingService } from '../service/discover-listing.service';
import { DiscoverVisitService } from '../service/discover-visit.service';

@Processor(DISCOVER_QUEUE)
export class DiscoverProcessor {
  private readonly logger = new Logger(DiscoverProcessor.name);

  constructor(
    private readonly listings: DiscoverListingService,
    private readonly visits: DiscoverVisitService,
  ) {}

  @Process()
  async handle(job: Job<DiscoverJob>): Promise<void> {
    if (job.data.kind === 'listing')
      await this.listings.rebuild(job.data.tenantId);
  }

  @OnQueueFailed()
  onFailed(job: Job<DiscoverJob>, error: Error): void {
    this.logger.error(
      `Discover ${job.data.kind} for ${job.data.tenantId} failed: ${error.message}`,
    );
  }
}
