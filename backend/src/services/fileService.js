import { PrismaClient } from '@prisma/client';
import { writeFile, unlink, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { parseFile } from '../utils/gcodeParser.js';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();
const STORAGE_PATH = process.env.FILE_STORAGE_PATH || './files';

async function ensureStorageDir() {
  if (!existsSync(STORAGE_PATH)) {
    await mkdir(STORAGE_PATH, { recursive: true });
  }
}

export async function uploadFile(buffer, originalName, contentType) {
  await ensureStorageDir();

  const ext = /\.bgcode$/i.test(originalName) ? '.bgcode' : '.gcode';
  const uuid = randomUUID();
  const storedName = `${uuid}${ext}`;
  const filePath = path.join(STORAGE_PATH, storedName);

  const meta = parseFile(buffer, originalName);

  await writeFile(filePath, buffer);

  const record = await prisma.printFile.create({
    data: {
      name: originalName,
      storedName,
      size: buffer.length,
      contentType,
      printerModel: meta.printerModel,
      tools: meta.tools ?? undefined,
      estimatedTime: meta.estimatedTime,
      filamentUsed: meta.filamentUsed,
    },
  });

  logger.info(`[fileService] uploaded "${originalName}" → ${storedName}`);
  return record;
}

export async function listFiles() {
  return prisma.printFile.findMany({ orderBy: { createdAt: 'desc' } });
}

export async function getById(fileId) {
  const file = await prisma.printFile.findUnique({ where: { fileId } });
  if (!file) throw Object.assign(new Error('File not found'), { status: 404 });
  return file;
}

export async function deleteFile(fileId) {
  const file = await getById(fileId);
  const filePath = path.join(STORAGE_PATH, file.storedName);
  try {
    await unlink(filePath);
  } catch (err) {
    logger.warn(`[fileService] could not delete from disk: ${err.message}`);
  }
  await prisma.printFile.delete({ where: { fileId } });
  logger.info(`[fileService] deleted "${file.name}" (${fileId})`);
}

export async function getFilePath(fileId) {
  const file = await getById(fileId);
  return { file, filePath: path.join(STORAGE_PATH, file.storedName) };
}
