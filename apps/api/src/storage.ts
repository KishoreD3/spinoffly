import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Env } from './env.js';

/**
 * Thin wrapper over S3-compatible storage (Cloudflare R2 in production, MinIO locally).
 * Video bytes never touch the API: the browser uploads parts straight to storage.
 */
export interface Storage {
  startMultipart(key: string, contentType: string): Promise<string>;
  presignParts(key: string, uploadId: string, partCount: number): Promise<string[]>;
  completeMultipart(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void>;
  publicUrl(key: string): string;
}

const PART_URL_TTL_SECONDS = 6 * 60 * 60;

export function createStorage(env: Env): Storage {
  const s3 = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
  });
  const Bucket = env.S3_BUCKET;

  return {
    async startMultipart(key, contentType) {
      const out = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: contentType }));
      if (!out.UploadId) throw new Error('Storage did not return an upload id');
      return out.UploadId;
    },
    presignParts(key, uploadId, partCount) {
      return Promise.all(
        Array.from({ length: partCount }, (_, i) =>
          getSignedUrl(s3, new UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber: i + 1 }), {
            expiresIn: PART_URL_TTL_SECONDS,
          }),
        ),
      );
    },
    async completeMultipart(key, uploadId, parts) {
      const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
      await s3.send(
        new CompleteMultipartUploadCommand({
          Bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: sorted.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
        }),
      );
    },
    publicUrl(key) {
      return `${env.MEDIA_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}`;
    },
  };
}
