import { ConflictException } from '@nestjs/common';

// Checked before the insert: a failed insert aborts the surrounding transaction, so it can't be retried.
export async function uniqueReference(
  make: () => string,
  taken: (reference: string) => Promise<boolean>,
  tries = 6,
): Promise<string> {
  for (let i = 0; i < tries; i++) {
    const reference = make();
    if (!(await taken(reference))) return reference;
  }
  throw new ConflictException('Please try again.');
}

// Two requests picked the same free reference at once: the loser is asked to try again rather than seeing a 500.
export function conflictOnDuplicate<T>(insert: Promise<T>): Promise<T> {
  return insert.catch((err: unknown) => {
    const code =
      (err as { code?: string })?.code ??
      (err as { driverError?: { code?: string } })?.driverError?.code;
    if (code === '23505')
      throw new ConflictException(
        'That clashed with another one. Please try again.',
      );
    throw err;
  });
}
