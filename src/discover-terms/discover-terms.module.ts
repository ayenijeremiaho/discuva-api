import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DiscoverTerms } from '../adverts/entity/discover-terms.entity';
import { DiscoverTermsAcceptance } from './entity/discover-terms-acceptance.entity';
import { DiscoverTermsService } from './service/discover-terms.service';
import { DiscoverTermsController } from './controller/discover-terms.controller';

@Module({
  imports: [TypeOrmModule.forFeature([DiscoverTerms, DiscoverTermsAcceptance])],
  controllers: [DiscoverTermsController],
  providers: [DiscoverTermsService],
  exports: [DiscoverTermsService],
})
export class DiscoverTermsModule {}
