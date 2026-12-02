import { dayPrice, layoutPackage, riskyPhrases } from './advert-days';

describe('advert days', () => {
  it('puts weekend items on Friday to Sunday of a Sunday event', () => {
    const days = layoutPackage(
      [{ place: 'V1', days: 3, from: 'event_weekend' }],
      '2026-11-22',
      '2026-11-01',
    );
    expect(days.map((d) => d.day)).toEqual([
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ]);
  });

  it('stops a weekend run at the event day', () => {
    const days = layoutPackage(
      [{ place: 'V1', days: 3, from: 'event_weekend' }],
      '2026-11-21',
      '2026-11-01',
    );
    expect(days.map((d) => d.day)).toEqual(['2026-11-20', '2026-11-21']);
  });

  it('runs other items up to the event day', () => {
    const days = layoutPackage(
      [{ place: 'P1', days: 3 }],
      '2026-11-25',
      '2026-11-01',
    );
    expect(days.map((d) => d.day)).toEqual([
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
    ]);
  });

  it('drops days inside the lead time', () => {
    const days = layoutPackage(
      [{ place: 'P1', days: 3 }],
      '2026-11-25',
      '2026-11-24',
    );
    expect(days.map((d) => d.day)).toEqual(['2026-11-24', '2026-11-25']);
  });

  it('adds the weekend premium on Friday to Sunday only', () => {
    const place = { creditsPerDay: 20, weekendPremiumPct: 25 };
    expect(dayPrice(place, '2026-11-20')).toBe(25);
    expect(dayPrice(place, '2026-11-23')).toBe(20);
  });

  it('flags risky promises', () => {
    expect(riskyPhrases('Guaranteed BREAKTHROUGH night')).toEqual([
      'guaranteed',
      'breakthrough',
    ]);
    expect(riskyPhrases('An evening of praise')).toEqual([]);
  });
});
