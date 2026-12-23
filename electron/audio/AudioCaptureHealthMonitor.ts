export type AudioCaptureHealthState = 'starting' | 'healthy' | 'recovering' | 'failed';

interface HealthClock {
    now(): number;
    setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
    clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

/** Evidence and retry budget only; capture construction remains in main's recovery handler. */
export class AudioCaptureHealthMonitor {
    public state: AudioCaptureHealthState = 'starting';
    public attempts = 0;
    private token = 0;
    private active = false;
    private watchdogGraceUntil = 0;
    private blocked = false;
    private gapStart: number | null = null;
    private gaps: { start: number; end: number }[] = [];
    private recovering = false;
    private lastHeartbeatAt = 0;
    private receivedSamples: number | null = null;
    private firstDataAt: number | null = null;
    private lastDataAt: number | null = null;
    private firstHeartbeatAt: number | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private readonly clock: HealthClock;

    constructor(private readonly options: {
        clock?: HealthClock;
        onState: (state: AudioCaptureHealthState, permanent: boolean) => void;
        onFailure: () => void;
    }) {
        this.clock = options.clock ?? { now: Date.now, setTimeout, clearTimeout };
    }

    public bind(): number {
        this.stop();
        this.recovering = false;
        this.receivedSamples = null;
        this.setState(this.attempts > 0 ? 'recovering' : 'starting');
        return this.token;
    }

    public start(token: number, continuous: boolean): void {
        if (token !== this.token || this.state === 'failed') return;
        this.active = true;
        this.lastHeartbeatAt = this.clock.now();
        this.watchdogGraceUntil = 0;
        if (continuous) this.armWatchdog(token);
    }

    public observeHeartbeat(token: number, receivedSamples: number): void {
        if (!this.accepts(token) || !Number.isSafeInteger(receivedSamples) || receivedSamples < 0) return;
        if (this.receivedSamples === null ? receivedSamples > 0 : receivedSamples !== this.receivedSamples) {
            // Speech-gated system audio may never emit data; sustained raw callbacks also prove recovery.
            const now = this.clock.now();
            if (this.firstHeartbeatAt === null || now - this.lastHeartbeatAt > 1000) this.firstHeartbeatAt = now;
            else if (now - this.firstHeartbeatAt >= 5000) this.attempts = 0;
            this.lastHeartbeatAt = now;
            this.watchdogGraceUntil = 0;
            this.finishGap(now);
            if (this.state === 'recovering') this.setState('healthy');
        }
        this.receivedSamples = receivedSamples;
        this.armWatchdog(token);
    }

    public recordData(token: number, byteLength: number): void {
        if (!this.accepts(token) || byteLength < 2 || byteLength % 2 !== 0) return;
        const now = this.clock.now();
        if (this.lastDataAt === null || now - this.lastDataAt > 1000) this.firstDataAt = now;
        this.lastDataAt = now;
        this.finishGap(now);
        this.setState('healthy');
        if (this.firstDataAt !== null && now - this.firstDataAt >= 5000) this.attempts = 0;
    }

    public beginRecovery(token: number, permanent = false, refresh = false): boolean {
        if (token !== this.token || this.state === 'failed' || this.recovering) return false;
        this.clearTimer();
        this.active = false;
        this.firstDataAt = this.lastDataAt = this.firstHeartbeatAt = null;
        this.gapStart ??= this.clock.now();
        if (permanent || (!refresh && this.attempts >= 3)) {
            this.blocked = permanent;
            this.setState('failed', permanent);
            return false;
        }
        this.recovering = true;
        if (!refresh) this.attempts++;
        this.setState('recovering');
        return true;
    }

    public get isCapturing(): boolean { return this.active && this.state !== 'failed'; }

    private finishGap(end: number): void {
        if (this.gapStart === null) return;
        this.gaps.push({ start: this.gapStart, end });
        this.gapStart = null;
    }

    public interruptions(end: number): { start: number; end: number }[] {
        return this.gapStart === null ? [...this.gaps] : [...this.gaps, { start: this.gapStart, end }];
    }

    public get canRetry(): boolean { return this.state === 'failed' && !this.blocked; }

    public resetSession(): void {
        this.gapStart = null;
        this.gaps = [];
        this.retry();
    }

    public retry(): void {
        this.blocked = false;
        this.stop();
        this.attempts = 0;
        this.recovering = false;
        this.setState('starting');
    }

    public isCurrent(token: number): boolean { return token === this.token; }

    public stop(): void {
        this.clearTimer();
        this.active = false;
        this.firstDataAt = this.lastDataAt = this.firstHeartbeatAt = null;
        this.token++;
    }

    private accepts(token: number): boolean { return token === this.token && this.active && this.state !== 'failed'; }
    private setState(state: AudioCaptureHealthState, permanent = false): void {
        if (state === this.state) return;
        this.state = state;
        this.options.onState(state, permanent);
    }
    private armWatchdog(token: number): void {
        this.clearTimer();
        const due = Math.max(this.lastHeartbeatAt + 8000, this.watchdogGraceUntil);
        this.timer = this.clock.setTimeout(() => {
            this.timer = null;
            if (!this.accepts(token)) return;
            // After a blocked event loop, let the 250 ms native poll catch up once.
            const now = this.clock.now();
            if (!this.watchdogGraceUntil && now - due > 500) {
                this.watchdogGraceUntil = now + 500;
                this.armWatchdog(token);
                return;
            }
            this.gapStart ??= this.lastHeartbeatAt;
            this.setState('recovering');
            this.options.onFailure();
        }, Math.max(0, due - this.clock.now()));
    }
    private clearTimer(): void {
        if (this.timer !== null) this.clock.clearTimeout(this.timer);
        this.timer = null;
    }
}
