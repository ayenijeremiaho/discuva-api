import { Logger } from '@nestjs/common';
import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { ADVERTS_QUEUE, AdvertJob } from '../adverts.constants';
import { AdvertReviewService } from '../service/advert-review.service';

@Processor(ADVERTS_QUEUE)
export class AdvertsProcessor {
  private readonly logger = new Logger(AdvertsProcessor.name);

  constructor(private readonly review: AdvertReviewService) {}

  @Process()
  async handle(job: Job<AdvertJob>): Promise<void> {
    if (job.data.kind === 'fix-expired') await this.review.fixExpired(job.data);
    if (job.data.kind === 'flush-counts')
      await this.review.flushCounts(job.data.advertId);
  }

  @OnQueueFailed()
  onFailed(job: Job<AdvertJob>, error: Error): void {
    this.logger.error(`Advert job ${job.data.kind} failed: ${error.message}`);
  }
}
