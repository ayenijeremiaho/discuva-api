import { DiscoverInsightsService } from './discover-insights.service';

describe('DiscoverInsightsService closeMonth', () => {
  const build = (query: jest.Mock) => {
    const cache = {
      membersGlobal: jest.fn().mockResolvedValue(['t1', 't2']),
      hashTakeGlobal: jest.fn().mockResolvedValue({ listing: '3', w1: '3' }),
      delGlobal: jest.fn().mockResolvedValue(1),
    };
    const svc = new DiscoverInsightsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { query } as never,
      {} as never,
      cache as never,
      {} as never,
      {} as never,
    );
    jest
      .spyOn((svc as any).logger, 'error')
      .mockImplementation(() => undefined);
    return { svc, cache };
  };

  it('saves every church and clears what it held', async () => {
    const { svc, cache } = build(jest.fn().mockResolvedValue([]));
    await svc.closeMonth('2026-11');
    expect(cache.hashTakeGlobal).toHaveBeenCalledTimes(2);
    expect(cache.delGlobal).toHaveBeenCalledWith(
      expect.stringContaining(':closing'),
    );
    expect(cache.delGlobal).toHaveBeenLastCalledWith(
      expect.stringContaining('2026-11'),
    );
  });

  it('keeps going past a failed church, then fails the job so it retries', async () => {
    const query = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValue([]);
    const { svc, cache } = build(query);
    await expect(svc.closeMonth('2026-11')).rejects.toThrow('retrying');
    expect(query).toHaveBeenCalledTimes(2);
    expect(cache.delGlobal).toHaveBeenCalledTimes(1);
  });
});
