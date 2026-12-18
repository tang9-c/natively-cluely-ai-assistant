import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

export class ImageHashService {
    // A small text change can leave a perceptual hash unchanged. Only identical
    // file contents may share a vision result or an optimized image.
    async computeHash(imagePath: string): Promise<string | undefined> {
        try {
            const hash = createHash('sha256');
            for await (const chunk of createReadStream(imagePath)) {
                hash.update(chunk);
            }
            return hash.digest('hex');
        } catch {
            // A missing or unreadable image must never reuse a cached result.
            return undefined;
        }
    }
}
