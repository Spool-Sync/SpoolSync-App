// OpenPrintTag instance_uuid derivation. Expected values come from Python's
// uuid.uuid5 run on the spec's own example (docs_src/nfc_data_format.md 3.2.1).
//
// Run: node --test test/openPrintTagUuid.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  deriveInstanceUuid,
  normalizeUuid,
  resolveInstanceUuid,
  uidBytes,
  resolveTagFormat,
} from '../src/utils/openPrintTagUuid.js';

const SPEC_UID = 'e0:04:01:08:66:2f:6f:bc';
const SPEC_INSTANCE = 'bf63e92d-9ca5-53d7-9fab-ffdd0240c585';

test('derives the spec example instance_uuid from an NFC-V UID', () => {
  assert.equal(deriveInstanceUuid(SPEC_UID), SPEC_INSTANCE);
});

test('accepts the UID with any separator or case', () => {
  for (const id of ['E0:04:01:08:66:2F:6F:BC', 'e0040108662f6fbc', 'e0-04-01-08-66-2f-6f-bc', ' e0 04 01 08 66 2f 6f bc ']) {
    assert.equal(deriveInstanceUuid(id), SPEC_INSTANCE, id);
  }
});

test('reverses an NFC-V UID read LSB first', () => {
  assert.equal(deriveInstanceUuid('bc:6f:2f:66:08:01:04:e0'), SPEC_INSTANCE);
});

test('derives from a 7-byte ISO 14443 UID as given', () => {
  assert.equal(deriveInstanceUuid('04:a1:b2:c3:d4:e5:f6'), '0c6cb164-2c07-5e0f-8d10-ada2e366bfb6');
});

test('derives nothing from what is not a chip UID', () => {
  for (const id of [null, undefined, '', 'SN-12345', 'abc', 'e0:04:01', 'zz:04:01:08:66:2f:6f:bc', '0102030405']) {
    assert.equal(uidBytes(id), null, String(id));
    assert.equal(deriveInstanceUuid(id), null, String(id));
  }
});

test('an explicit instance_uuid wins over the derived one', () => {
  const explicit = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
  assert.equal(resolveInstanceUuid(explicit, SPEC_UID), explicit.toLowerCase());
  assert.equal(resolveInstanceUuid('not-a-uuid', SPEC_UID), SPEC_INSTANCE);
  assert.equal(resolveInstanceUuid(null, null), null);
  assert.equal(normalizeUuid(42), null);
});


test('resolveTagFormat: is null without a tag', () => {
  assert.equal(resolveTagFormat('OPENPRINTTAG', null, null), null);
});
test('resolveTagFormat: takes the format the client read, in any case', () => {
  assert.equal(resolveTagFormat('nfc', '04:a1:b2:c3:d4:e5:f6', null), 'NFC');
  assert.equal(resolveTagFormat('OPENPRINTTAG', '04:a1:b2:c3:d4:e5:f6', null), 'OPENPRINTTAG');
});
test('resolveTagFormat: infers OpenPrintTag from an explicit instance_uuid', () => {
  assert.equal(resolveTagFormat(undefined, '04:a1:b2:c3:d4:e5:f6', '2f0b4c3e-8d1a-4c5b-9e7f-1a2b3c4d5e6f'), 'OPENPRINTTAG');
});
test('resolveTagFormat: is unknown otherwise, and ignores bogus formats', () => {
  assert.equal(resolveTagFormat(undefined, '04:a1:b2:c3:d4:e5:f6', null), null);
  assert.equal(resolveTagFormat('MIFARE', '04:a1:b2:c3:d4:e5:f6', null), null);
});
