import { DiscoverProcessor } from './discover.processor';

describe('DiscoverProcessor', () => {
  const listings = { rebuild: jest.fn() };
  const visits = { remind: jest.fn(), afterVisit: jest.fn() };
  const insights = { closeMonth: jest.fn() };
  const processor = new DiscoverProcessor(
    listings as any,
    visits as any,
    insights as any,
  );
  const run = (data: object) => processor.handle({ data } as any);

  beforeEach(() => jest.clearAllMocks());

  it('rebuilds a listing', async () => {
    await run({ kind: 'listing', tenantId: 't1' });
    expect(listings.rebuild).toHaveBeenCalledWith('t1');
  });

  it("sends the evening-before reminder with the visitor's own link", async () => {
    await run({
      kind: 'visit-remind',
      tenantId: 't1',
      visitId: 'v1',
      token: 'grace.tok',
    });
    expect(visits.remind).toHaveBeenCalledWith('t1', 'v1', 'grace.tok');
  });

  it('sends the morning-after email', async () => {
    await run({ kind: 'visit-after', tenantId: 't1', visitId: 'v1' });
    expect(visits.afterVisit).toHaveBeenCalledWith('t1', 'v1');
  });

  it('writes out a closed month of Discover views', async () => {
    await run({ kind: 'insights-close', tenantId: '', month: '2026-11' });
    expect(insights.closeMonth).toHaveBeenCalledWith('2026-11');
  });
});
