const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

function createObjectStorage() {
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  if (!bucket && !accessKeyId && !secretAccessKey && !process.env.S3_ENDPOINT) return null;
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('Для объектного хранилища нужны S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY.');
  }

  const client = new S3Client({
    region: process.env.S3_REGION || 'auto',
    endpoint: process.env.S3_ENDPOINT || undefined,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    credentials: { accessKeyId, secretAccessKey }
  });

  async function signedUrl(key) {
    return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: 3600 });
  }

  async function upload(file) {
    if (!file || !file.path) throw new Error('Файл не был сохранён во временное хранилище.');
    const extension = path.extname(file.originalname || '').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
    const key = 'uploads/' + crypto.randomUUID() + extension;
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: fs.createReadStream(file.path),
      ContentLength: file.size,
      ContentType: file.mimetype || 'application/octet-stream'
    }));
    return { key, url: await signedUrl(key) };
  }

  return { upload, signedUrl };
}

module.exports = { createObjectStorage };
