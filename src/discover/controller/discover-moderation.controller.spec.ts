import { IS_PUBLIC_ROUTE } from '../../auth/decorator/public.decorator';
import { DiscoverModerationController } from './discover-moderation.controller';

describe('DiscoverModerationController', () => {
  // Without it the member sign-in check rejects every staff request before PlatformAdminGuard runs.
  it('skips the member sign-in check so staff sign-in can be checked', () => {
    expect(
      Reflect.getMetadata(IS_PUBLIC_ROUTE, DiscoverModerationController),
    ).toBe(true);
  });
});
