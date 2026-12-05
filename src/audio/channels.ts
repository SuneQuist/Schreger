export interface ChannelBackend {
  readonly currentTime: number;
  readonly midiChannels: readonly unknown[];
  addNewChannel(): void;
  eventHandler: {
    addEvent(event: 'channelAdded', id: string, callback: () => void): void;
    removeEvent(event: 'channelAdded', id: string): void;
  };
}

// A lease remains unavailable until every queued message targeting it has expired.
// Channel 0 is reserved for audition, never for a particular instrument type.
export class ChannelPool {
  private leased = new Set<number>([0]);
  private blockedUntil = new Map<number, number>();
  private sequence = 0;

  constructor(private synth: ChannelBackend) { }

  private async createChannel(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const initialCount = this.synth.midiChannels.length;

    await new Promise<void>((resolve, reject) => {
      const id = `pool-${++this.sequence}`;

      const cleanup = () => {
        clearTimeout(timer);
        this.synth.eventHandler.removeEvent('channelAdded', id);
        signal?.removeEventListener('abort', abort);
      };
      const abort = () => {
        cleanup();
        reject(signal?.reason ?? new DOMException('Channel allocation cancelled.', 'AbortError'));
      };
      const timer = globalThis.setTimeout(() => {
        cleanup();
        reject(Error('Audio channel allocation timed out'));
      }, 5000);

      signal?.addEventListener('abort', abort, { once: true });
      this.synth.eventHandler.addEvent('channelAdded', id, () => {
        if (this.synth.midiChannels.length > initialCount) {
          cleanup();
          resolve();
        }
      });

      try {
        this.synth.addNewChannel();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  // Called serially by the transport. If allocation fails, roll back all leases.
  async acquire(count: number, signal?: AbortSignal): Promise<number[]> {
    const allocated: number[] = [];

    try {
      while (allocated.length < count) {
        signal?.throwIfAborted();
        let index = -1;

        for (let channel = 1; channel < this.synth.midiChannels.length; channel++) {
          if (!this.leased.has(channel) && (this.blockedUntil.get(channel) ?? 0) <= this.synth.currentTime) {
            index = channel;

            break;
          }
        }

        if (index < 0) {
          await this.createChannel(signal);

          continue;
        }

        this.leased.add(index);
        this.blockedUntil.delete(index);
        allocated.push(index);
      }

      return allocated;
    } catch (error) {
      for (const channel of allocated)
        this.leased.delete(channel);

      throw error;
    }
  }

  release(channels: number[], fence: number) {
    for (const channel of channels) {
      if (channel === 0)
        continue;

      this.leased.delete(channel);
      this.blockedUntil.set(channel, fence);
    }
  }
}
