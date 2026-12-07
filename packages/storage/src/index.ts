import {
  CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand,
  ListObjectsV2Command, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';

export type ObjectStore = ReturnType<typeof createObjectStore>;
interface StoreConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export function requireEnv(name: string, env = process.env) {
  const value = env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

export function objectStoreFromEnv(env = process.env) {
  return createObjectStore({ endpoint: requireEnv('S3_ENDPOINT', env), bucket: requireEnv('S3_BUCKET', env),
    region: env.S3_REGION ?? 'us-east-1', forcePathStyle: env.S3_FORCE_PATH_STYLE !== 'false',
    accessKeyId: requireEnv('S3_ACCESS_KEY_ID', env), secretAccessKey: requireEnv('S3_SECRET_ACCESS_KEY', env),
  });
}

export function createObjectStore(config: StoreConfig) {
  const { bucket, endpoint, region, forcePathStyle, accessKeyId, secretAccessKey } = config;
  const client = new S3Client({ endpoint, region, forcePathStyle, credentials: { accessKeyId, secretAccessKey },
    maxAttempts: 2, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  });

  function isMissing(error: unknown) {
    return (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;
  }

  async function ensureBucket() {
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch (error) {
      if (!isMissing(error)) throw error;
      try {
        await client.send(new CreateBucketCommand({ Bucket: bucket }));
      } catch (createError) {
        if ((createError as { name?: string }).name !== 'BucketAlreadyOwnedByYou') throw createError;
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
      }
    }
  }

  async function put(key: string, bytes: Uint8Array, contentType: string, signal?: AbortSignal) {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentLength: bytes.byteLength, ContentType: contentType }), { abortSignal: signal });
  }

  async function get(key: string, maxBytes: number, signal?: AbortSignal) {
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
    const body = response.Body;
    if (!body) throw new Error('对象响应缺少内容');
    if (response.ContentLength !== undefined && response.ContentLength > maxBytes) {
      body.transformToWebStream().cancel().catch(() => undefined);
      throw new Error('对象超过读取上限');
    }
    const reader = body.transformToWebStream().getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > maxBytes) throw new Error('对象超过读取上限');
        chunks.push(Buffer.from(part.value));
      }
      return Buffer.concat(chunks, size);
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  const head = (key: string, signal?: AbortSignal) => client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
  const remove = (key: string) => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  const list = (prefix: string) => client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 1000 }));

  return { ensureBucket, put, get, head, remove, list, close: () => client.destroy() };
}
