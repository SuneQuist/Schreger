import type { ChannelPool } from './channels';

export interface BankLease<Bank extends { pool: ChannelPool }> {
  bank: Bank;
  channel: number;
}

// A bank owns its own channel numbers. Two banks may legitimately lease the
// same numeric channel; the pair (bank, channel) is the runtime identity.
export function releaseBankChannels<Bank extends { pool: ChannelPool }>(
  leases: readonly BankLease<Bank>[],
  fence: number
): void {
  for (const { bank, channel } of leases)
    bank.pool.release([channel], fence);
}

export async function acquireBankChannels<Bank extends { pool: ChannelPool }>(
  banks: readonly Bank[],
  now: () => number,
  cancelled: () => boolean,
  signal?: AbortSignal
): Promise<BankLease<Bank>[] | null> {
  const leases: BankLease<Bank>[] = [];

  try {
    for (const bank of banks) {
      signal?.throwIfAborted();
      if (cancelled()) {
        releaseBankChannels(leases, now());

        return null;
      }

      const [channel] = await bank.pool.acquire(1, signal);

      leases.push({ bank, channel });
    }

    signal?.throwIfAborted();
    if (cancelled()) {
      releaseBankChannels(leases, now());

      return null;
    }

    return leases;
  } catch (error) {
    releaseBankChannels(leases, now());

    throw error;
  }
}
