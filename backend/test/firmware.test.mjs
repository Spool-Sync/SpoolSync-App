// Tests for the firmware OTA feature:
//   1. printer-model → build-preset mapping (all real firmware id_str values)
//   2. version ordering / equality
//   3. the websocket inline-transfer protocol (push a buffer, simulate the
//      firmware's chunk requests, assert byte-perfect reassembly + completion)
//
// Run: node --test test/firmware.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { mapPrinterModel, __test as fw } from '../src/services/firmwareService.js';
import { pushInlineFile, hasLiveConnectSocket, __test as ws } from '../src/websocket/connectWs.js';

test('maps every real firmware printer_model id_str to its build preset', () => {
  const cases = {
    MK4: 'mk4', MK4S: 'mk4', 'MK4SMMU3': 'mk4',
    'MK3.5': 'mk3.5', 'MK3.5S': 'mk3.5', 'MK3.9': 'mk3.5', 'MK3.9SMMU3': 'mk3.5',
    MINI: 'mini',
    XL: 'xl',
    iX: 'ix',
    COREONE: 'coreone', COREONEOAK: 'coreone',
    COREONEL: 'coreonel',
  };
  for (const [idStr, preset] of Object.entries(cases)) {
    assert.equal(mapPrinterModel({ connectionDetails: { printerModel: idStr } }), preset, `${idStr} → ${preset}`);
  }
});

test('falls back to printerType and returns null when unknown', () => {
  assert.equal(mapPrinterModel({ connectionDetails: { printerType: 'MK4' } }), 'mk4');
  assert.equal(mapPrinterModel({ connectionDetails: { printerModel: 'WIDGET-3000' } }), null);
  assert.equal(mapPrinterModel({ connectionDetails: {} }), null);
});

test('orders versions newest-first and compares equality loosely', () => {
  const { compareVersionsDesc, versionsEqual } = fw;
  const sorted = ['6.5.3+9', '6.5.3+177', '6.5.10+1', '6.5.3'].sort(compareVersionsDesc);
  assert.deepEqual(sorted, ['6.5.10+1', '6.5.3+177', '6.5.3+9', '6.5.3']);
  assert.ok(versionsEqual('6.5.3+177', 'v6.5.3+177'));
  assert.ok(!versionsEqual('6.5.3+177', '6.5.3+9'));
});

test('pushInlineFile streams a buffer over the websocket and resolves on completion', async () => {
  const printerId = 'test-printer';
  const sent = [];
  const fakeWs = { OPEN: 1, readyState: 1, send: (d) => sent.push(Buffer.from(d)) };
  ws.printerSockets.set(printerId, fakeWs);
  try {
    assert.ok(hasLiveConnectSocket(printerId));

    // ~2.5 inline segments (segment size is 512*512 = 262144) to exercise the
    // multi-request path.
    const buffer = randomBytes(262144 * 2 + 5000);
    const onProgressValues = [];
    const done = pushInlineFile(printerId, {
      buffer, destPath: '/usb/spoolfw.bbf', onProgress: (n) => onProgressValues.push(n),
    });

    // First frame must be the START_INLINE_DOWNLOAD JSON command: 'J' + 8 hex + body
    const start = sent.shift();
    assert.equal(String.fromCharCode(start[0]), 'J');
    const fileId = parseInt(start.subarray(1, 9).toString('ascii'), 16);
    const startCmd = JSON.parse(start.subarray(9).toString('utf8'));
    assert.equal(startCmd.command, 'START_INLINE_DOWNLOAD');
    assert.equal(startCmd.kwargs.path, '/usb/spoolfw.bbf');
    assert.equal(startCmd.kwargs.orig_size, buffer.length);

    // Simulate the firmware: request consecutive segments and collect T-frame
    // payloads. The firmware advances start by the bytes it received.
    const SEG = 262144;
    const received = [];
    for (let pos = 0; pos < buffer.length; ) {
      const end = Math.min(pos + SEG - 1, buffer.length - 1);
      await ws.handleMessage(printerId, Buffer.from(JSON.stringify({ transfer: 'inline', file_id: fileId, start: pos, end })));
      // Drain T-frames produced for this request.
      while (sent.length) {
        const f = sent.shift();
        assert.equal(String.fromCharCode(f[0]), 'T');
        assert.equal(parseInt(f.subarray(1, 9).toString('ascii'), 16), fileId);
        received.push(f.subarray(9));
      }
      pos = end + 1;
    }

    await done; // resolves only when the whole file was served
    assert.ok(Buffer.concat(received).equals(buffer), 'reassembled bytes match the source buffer');
    assert.equal(onProgressValues.at(-1), buffer.length);
  } finally {
    ws.printerSockets.delete(printerId);
  }
});

test('pushInlineFile rejects when the printer is not connected', async () => {
  await assert.rejects(
    () => pushInlineFile('nobody', { buffer: Buffer.alloc(10), destPath: '/usb/x.bbf', onProgress: () => {} }),
    /not connected/i,
  );
});
