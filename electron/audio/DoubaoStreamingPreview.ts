import { randomUUID } from 'crypto';
import { gunzipSync } from 'zlib';
import WebSocket from 'ws';

const ENDPOINT = 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async';
const MAX_RESPONSE = 1024 * 1024;
const MAX_PENDING_PCM = 16000 * 2 * 3; // Three seconds of mono PCM16.

function packet(type: number, body: Buffer): Buffer {
    // Version 1, one header word, JSON for configuration and raw bytes for audio.
    const header = Buffer.from([0x11, type, type === 0x10 ? 0x10 : 0, 0, 0, 0, 0, 0]);
    header.writeUInt32BE(body.length, 4);
    return Buffer.concat([header, body]);
}

function readText(frame: Buffer): string {
    if (frame[0] !== 0x11 || frame[1] >> 4 !== 9 || ![0x10, 0x11].includes(frame[2])) {
        throw new Error('Unexpected SAUC response');
    }
    const offset = frame[1] & 1 ? 8 : 4; // Optional sequence number.
    const body = frame.subarray(offset + 4);
    if (frame.readUInt32BE(offset) !== body.length) throw new Error('Invalid SAUC length');
    const json = frame[2] === 0x11 ? gunzipSync(body, { maxOutputLength: MAX_RESPONSE }) : body;
    const text = JSON.parse(json.toString('utf8')).result?.text;
    return typeof text === 'string' ? text.trim() : '';
}

/** One optional SAUC socket per active AUC segment. AUC alone owns final results. */
export class DoubaoStreamingPreview {
    private socket?: WebSocket;
    private pending: Buffer[] = [];
    private pendingBytes = 0;
    private retryAt = 0;
    private failed = false;

    constructor(private readonly connect = (url: string, options: WebSocket.ClientOptions) =>
        new WebSocket(url, options)) {}

    get active(): boolean {
        return !!this.socket;
    }

    write(key: string, pcm: Buffer, onText: (text: string) => void): void {
        if (this.failed || !key) return;
        if (Date.now() < this.retryAt) {
            this.failed = true;
            return;
        }
        try {
            const socket = this.socket ?? this.open(key, onText);
            if (this.pendingBytes + socket.bufferedAmount + pcm.length > MAX_PENDING_PCM) {
                this.fail();
                return;
            }
            if (socket.readyState === WebSocket.OPEN) {
                socket.send(packet(0x20, pcm));
            } else {
                this.pending.push(pcm);
                this.pendingBytes += pcm.length;
            }
        } catch {
            this.fail();
        }
    }

    private open(key: string, onText: (text: string) => void): WebSocket {
        const socket = this.socket = this.connect(ENDPOINT, {
            handshakeTimeout: 3000, maxPayload: MAX_RESPONSE,
            headers: {
                'X-Api-Key': key,
                'X-Api-Resource-Id': 'volc.seedasr.sauc.duration',
                'X-Api-Connect-Id': randomUUID(),
                'X-Api-Request-Id': randomUUID(),
            },
        });
        const disconnected = () => {
            if (this.socket === socket) this.fail();
        };
        socket.on('error', disconnected);
        socket.on('close', disconnected);
        socket.on('open', () => {
            if (this.socket !== socket) return;
            try {
                socket.send(packet(0x10, Buffer.from(JSON.stringify({
                    user: { uid: randomUUID() },
                    audio: { format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 },
                    request: { model_name: 'bigmodel', result_type: 'full' },
                }))));
                for (const pcm of this.pending) socket.send(packet(0x20, pcm));
                this.pending = [];
                this.pendingBytes = 0;
            } catch {
                this.fail();
            }
        });
        socket.on('message', (frame: Buffer) => {
            if (this.socket !== socket) return;
            let text: string;
            try {
                text = readText(frame);
            } catch {
                this.fail();
                return;
            }
            if (text) onText(text);
        });
        return socket;
    }

    private fail(): void {
        this.finish();
        this.failed = true;
        this.retryAt = Date.now() + 30000;
        console.warn('[DoubaoStreamingPreview] Preview unavailable, continuing with AUC finals');
    }

    finish(): void {
        const socket = this.socket;
        this.socket = undefined;
        this.pending = [];
        this.pendingBytes = 0;
        this.failed = false;
        if (!socket) return;
        try {
            if (socket.readyState === WebSocket.OPEN) {
                socket.send(packet(0x22, Buffer.alloc(0)));
                socket.close();
            } else if (socket.readyState === WebSocket.CONNECTING) {
                socket.terminate();
            }
        } catch {
            socket.terminate();
        }
    }
}
