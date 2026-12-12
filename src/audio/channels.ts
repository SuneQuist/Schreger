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
  private peakActive = 0;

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

  private async waitForFence(fence: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    // One additional standby channel keeps a rapid restart responsive. If that
    // is also quarantined, wait for the already scheduled messages to expire
    // instead of creating a new permanent channel on every Play/Stop cycle.
    const ms = Math.max(1, Math.min(250, Math.ceil((fence - this.synth.currentTime) * 1000)));
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve();
      };
      const abort = () => finish(signal?.reason ?? new DOMException('Channel allocation cancelled.', 'AbortError'));
      const timer = globalThis.setTimeout(() => finish(), ms);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  // Called serially by the transport. If allocation fails, roll back all leases.
  async acquire(count: number, signal?: AbortSignal): Promise<number[]> {
    const allocated: number[] = [];
    const began = Date.now();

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
          const blocked = [...this.blockedUntil.entries()]
            .filter(([channel, fence]) => !this.leased.has(channel) && fence > this.synth.currentTime)
            .map(([, fence]) => fence);
          const earliest = blocked.length ? Math.min(...blocked) : undefined;
          const playableChannels = this.synth.midiChannels.length - 1;

          if (earliest !== undefined && playableChannels >= this.peakActive + 1) {
            if (Date.now() - began > 5000)
              throw Error('Audio channels are still waiting for the playback clock. Resume audio and try again.');
            await this.waitForFence(earliest, signal);
          } else {
            await this.createChannel(signal);
          }

          continue;
        }

        this.leased.add(index);
        this.peakActive = Math.max(this.peakActive, this.leased.size - 1);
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
