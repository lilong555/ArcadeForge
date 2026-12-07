import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { limits, uuid } from '@arcadeforge/contracts';
import { digest } from '@arcadeforge/runtime';
import { z } from 'zod';
import { requireUser } from './auth.js';
import { checkOrigin, HttpError, missing, rateLimiter } from './context.js';
import type { Services } from './context.js';

const formats = new Map([['.png', 'png'], ['.jpg', 'jpeg'], ['.jpeg', 'jpeg'], ['.webp', 'webp']]);
const documents = new Set(['.md', '.txt', '.json']);
const inputError = (message: string) => new HttpError(415, 'invalid_upload', message);

async function sanitize(name: string, bytes: Buffer) {
  const extension = extname(name).toLowerCase();
  const expected = formats.get(extension);
  if (!bytes.length) throw inputError('文件内容为空');
  if (expected) {
    try {
      const image = sharp(bytes, { limitInputPixels: limits.imagePixels, failOn: 'error' });
      const metadata = await image.metadata();
      if (metadata.format !== expected || (metadata.pages ?? 1) > 1 || !metadata.width || !metadata.height) throw new Error('invalid format');
      const reencoded = await image.rotate().png().toBuffer({ resolveWithObject: true });
      if (reencoded.data.length > limits.imageTotalBytes) throw new HttpError(413, 'image_too_large', '净化后的图片超过 8 MiB');
      return { bytes: reencoded.data, kind: 'image' as const, mime: 'image/png', width: reencoded.info.width, height: reencoded.info.height };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw inputError('图片类型或像素尺寸不受支持，请上传静态 PNG、JPEG 或 WebP');
    }
  }
  if (!documents.has(extension)) throw inputError('请上传 PNG、JPEG、WebP、Markdown、纯文本或 JSON');
  if (bytes.length > limits.documentBytes) throw new HttpError(413, 'document_too_large', '单份规则文档最大为 256 KiB');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (Array.from(text).some(character => character.charCodeAt(0) < 32 && !'\n\r\t'.includes(character))) throw new Error('binary document');
    if (extension === '.json') JSON.parse(text);
    return { bytes, kind: 'document' as const, mime: extension === '.json' ? 'application/json' : 'text/plain', width: null, height: null };
  } catch {
    throw inputError('文档需要使用 UTF-8 编码，JSON 需要有效语法');
  }
}

export function assetRoutes(app: FastifyInstance, services: Services) {
  const { db, config, objects } = services;
  const throttle = rateLimiter(30, 60_000);
  app.post('/api/assets', async (request, reply) => {
    checkOrigin(request, config);
    const user = await requireUser(request, services);
    if (!config.appIsLocal && !config.allowedCreators.has(user.email)) throw new HttpError(403, 'create_restricted', '该账户未获创作许可');
    throttle(user.id);
    if (!request.isMultipart()) throw inputError('请使用表单上传文件');
    let upload: { name: string; bytes: Buffer } | undefined;
    let usage: unknown = '参考素材';
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        const bytes = await part.toBuffer();
        if (part.fieldname === 'file') upload = { bytes, name: part.filename.replace(/[\p{Cc}/\\]/gu, '_').slice(0, 220) };
      } else if (part.fieldname === 'usage') usage = part.value;
    }
    if (!upload) throw inputError('请选择要上传的文件');
    const purpose = z.string().trim().min(1).max(200).parse(usage);
    const clean = await sanitize(upload.name, upload.bytes);
    const id = randomUUID();
    const key = `assets/${user.id}/${id}`;
    await objects.put(key, clean.bytes, clean.mime);
    try {
      await db.pool.query(`INSERT INTO assets(id,owner_id,kind,status,object_key,original_name,mime,bytes,sha256,width,height,usage)
        VALUES ($1,$2,$3,'ready',$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, user.id, clean.kind, key, upload.name, clean.mime, clean.bytes.length, digest(clean.bytes), clean.width, clean.height, purpose]);
    } catch (error) {
      // Keep bytes if COMMIT could have reached PostgreSQL before the connection failed.
      request.log.warn({ requestId: request.id, assetId: id }, 'asset metadata write failed');
      throw error;
    }
    return reply.code(201).send({ assetId: id, kind: clean.kind, status: 'ready', originalName: upload.name, usage: purpose, previewUrl: `/api/assets/${id}/content` });
  });

  app.get('/api/assets/:id/content', async (request, reply) => {
    const user = await requireUser(request, services);
    const id = z.object({ id: uuid }).parse(request.params).id;
    const { rows: [asset] } = await db.pool.query<{ kind: string; object_key: string; bytes: number; sha256: string; mime: string }>(
      `SELECT kind,object_key,bytes,sha256,mime FROM assets WHERE id=$1 AND owner_id=$2 AND status='ready'`, [id, user.id]);
    if (!asset) throw missing();
    const bytes = await objects.get(asset.object_key, asset.bytes);
    if (digest(bytes) !== asset.sha256) throw new Error('素材摘要校验失败');
    if (asset.kind === 'document') reply.header('Content-Disposition', 'attachment');
    return reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff').type(asset.mime).send(bytes);
  });
}
