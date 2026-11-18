import { DiscoverQueueService } from './discover-queue.service';

describe('DiscoverQueueService', () => {
  const tenantRepo = { find: jest.fn() };
  const queue = { add: jest.fn() };
  const cache = { acquireLock: jest.fn() };
  const cls = { get: jest.fn().mockReturnValue('t1') };
  const settings = { getNumber: jest.fn() };
  const accounts = { readModeOn: jest.fn() };
  let service: DiscoverQueueService;

  beforeEach(() => {
    jest.clearAllMocks();
    settings.getNumber.mockResolvedValue(2);
    accounts.readModeOn.mockResolvedValue(true);
    cache.acquireLock.mockResolvedValue(true);
    service = new DiscoverQueueService(
      tenantRepo as any,
      queue as any,
      cache as any,
      cls as any,
      settings as any,
      accounts as any,
    );
  });

  it('does nothing at Off, before touching Redis', async () => {
    settings.getNumber.mockResolvedValue(0);
    await service.changed();
    expect(cache.acquireLock).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('skips churches outside the test list', async () => {
    accounts.readModeOn.mockResolvedValue(false);
    await service.changed();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('books one delayed rebuild per burst of edits', async () => {
    await service.changed();
    cache.acquireLock.mockResolvedValue(false);
    await service.changed();
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      { kind: 'listing', tenantId: 't1' },
      expect.objectContaining({ jobId: 'listing:t1', delay: 60_000 }),
    );
  });

  it('rebuilds straight away after verification', async () => {
    await service.rebuildNow('t2');
    expect(queue.add).toHaveBeenCalledWith(
      { kind: 'listing', tenantId: 't2' },
      expect.objectContaining({ jobId: 'listing:t2', delay: 0 }),
    );
  });

  it('builds every eligible church once when the switch goes up, and nothing when it goes down', async () => {
    tenantRepo.find.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    accounts.readModeOn.mockImplementation(
      async (_k: string, id: string) => id === 'a',
    );
    expect(await service.switchChanged(0, 1)).toBe(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(await service.switchChanged(2, 0)).toBe(0);
    expect(await service.switchChanged(2, 2)).toBe(0);
  });
});
