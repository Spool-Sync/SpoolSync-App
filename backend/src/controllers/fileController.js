import * as fileService from '../services/fileService.js';
import * as printerPrintService from '../services/printerPrintService.js';

export async function list(req, res, next) {
  try {
    res.json(await fileService.listFiles());
  } catch (err) {
    next(err);
  }
}

export async function uploadFile(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file provided' });
    const record = await fileService.uploadFile(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype || 'application/octet-stream',
    );
    res.status(201).json(record);
  } catch (err) {
    next(err);
  }
}

export async function remove(req, res, next) {
  try {
    await fileService.deleteFile(req.params.fileId);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

export async function printOnPrinter(req, res, next) {
  try {
    if (!req.body.printerId) return res.status(400).json({ message: 'printerId is required' });
    const result = await printerPrintService.printFileOnPrinter(
      req.body.printerId,
      req.params.fileId,
      {
        printAfterUpload: req.body.printAfterUpload !== false,
        uploadId: req.body.uploadId ?? null,
      },
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
}
