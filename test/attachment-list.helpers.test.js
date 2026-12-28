const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getAttachmentName,
  belongsToTicketFolder,
  getDisplayName,
  buildAttachmentList,
  isSafeFileName,
  contentTypeFor,
  isInlineExtension,
  buildContentDisposition,
  escapeLike,
  MAX_DOWNLOAD_BYTES,
} = require('../src/services/attachment-list.helpers');

const REAL =
  '/web/projop/filestorage/tickets/fsa/442925//20261222-192929-1-Monitor-SLA-Guia-de-estados.docx.pdf/20261222-192929-1-Monitor-SLA-Guia-de-estados.docx.pdf';

test('getAttachmentName returns the last path segment', () => {
  assert.equal(getAttachmentName(REAL), '20261222-192929-1-Monitor-SLA-Guia-de-estados.docx.pdf');
  assert.equal(getAttachmentName('a/b/c.txt'), 'c.txt');
  assert.equal(getAttachmentName('c.txt'), 'c.txt');
  assert.equal(getAttachmentName(''), '');
  assert.equal(getAttachmentName(null), '');
});

test('belongsToTicketFolder matches the ticket number segment only', () => {
  assert.equal(belongsToTicketFolder(REAL, '442925'), true);
  assert.equal(belongsToTicketFolder(REAL, '44292'), false);
  assert.equal(belongsToTicketFolder(REAL, '2925'), false);
  assert.equal(belongsToTicketFolder(REAL, '42'), false);
});

test('belongsToTicketFolder requires the /tickets/ root and a following segment', () => {
  assert.equal(belongsToTicketFolder('/web/projop/filestorage/projects/fsa/442925/x.pdf', '442925'), false);
  assert.equal(belongsToTicketFolder('/web/projop/filestorage/tickets/442925', '442925'), false);
  assert.equal(belongsToTicketFolder('/web/projop/filestorage/tickets/fsa/442925', '442925'), false);
  assert.equal(belongsToTicketFolder('/x/tickets/a/b/442925/f.pdf', '442925'), true);
  assert.equal(belongsToTicketFolder(REAL, ''), false);
  assert.equal(belongsToTicketFolder(REAL, undefined), false);
});

test('getDisplayName strips a leading upload stamp only', () => {
  assert.equal(getDisplayName('20261222-192929-1-Monitor.pdf'), 'Monitor.pdf');
  assert.equal(getDisplayName('20261222-192929-12-a-b.pdf'), 'a-b.pdf');
  assert.equal(getDisplayName('Monitor.pdf'), 'Monitor.pdf');
  assert.equal(getDisplayName('20261222-192929-1-'), '20261222-192929-1-');
  assert.equal(getDisplayName('2026-1-x.pdf'), '2026-1-x.pdf');
});

test('buildAttachmentList dedupes by name keeping latest, newest first', () => {
  const rows = [
    { file_name: '/x/tickets/fsa/9//a.pdf/a.pdf', action_date: new Date('2026-01-01T00:00:00Z') },
    { file_name: '/x/tickets/fsa/9//a.pdf/a.pdf', action_date: new Date('2026-01-03T00:00:00Z') },
    { file_name: '/x/tickets/fsa/9//20260102-101010-0-b.PNG/20260102-101010-0-b.PNG', action_date: new Date('2026-01-02T00:00:00Z') },
    { file_name: '/x/tickets/fsa/8//other.pdf/other.pdf', action_date: new Date('2026-01-04T00:00:00Z') },
    { file_name: '/x/tickets/fsa/9//noext/noext', action_date: new Date('2026-01-01T12:00:00Z') },
  ];
  const out = buildAttachmentList(rows, '9');
  assert.deepEqual(out.map((a) => a.name), ['a.pdf', '20260102-101010-0-b.PNG', 'noext']);
  assert.deepEqual(out[0], {
    name: 'a.pdf',
    displayName: 'a.pdf',
    extension: 'pdf',
    uploadedAt: '2026-01-03T00:00:00.000Z',
  });
  assert.equal(out[1].displayName, 'b.PNG');
  assert.equal(out[1].extension, 'png');
  assert.equal(out[2].extension, '');
});

test('isSafeFileName rejects separators, traversal, NUL and control chars', () => {
  assert.equal(isSafeFileName('ok-file_1.pdf'), true);
  assert.equal(isSafeFileName('a/b.pdf'), false);
  assert.equal(isSafeFileName('a\\b.pdf'), false);
  assert.equal(isSafeFileName('..'), false);
  assert.equal(isSafeFileName('a..b.pdf'), false);
  assert.equal(isSafeFileName('a\u0000.pdf'), false);
  assert.equal(isSafeFileName('a\n.pdf'), false);
  assert.equal(isSafeFileName('a\u007f.pdf'), false);
  assert.equal(isSafeFileName(''), false);
  assert.equal(isSafeFileName(123), false);
});

test('contentTypeFor uses an allowlist and falls back to octet-stream', () => {
  assert.equal(contentTypeFor('pdf'), 'application/pdf');
  assert.equal(contentTypeFor('PNG'), 'image/png');
  assert.equal(contentTypeFor('jpg'), 'image/jpeg');
  assert.equal(contentTypeFor('jpeg'), 'image/jpeg');
  assert.equal(contentTypeFor('docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(contentTypeFor('txt'), 'text/plain; charset=utf-8');
  assert.equal(contentTypeFor('html'), 'application/octet-stream');
  assert.equal(contentTypeFor('svg'), 'application/octet-stream');
  assert.equal(contentTypeFor(''), 'application/octet-stream');
});

test('isInlineExtension only allows safe previewable types', () => {
  for (const e of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf']) assert.equal(isInlineExtension(e), true);
  for (const e of ['docx', 'txt', 'zip', 'html', 'svg', '']) assert.equal(isInlineExtension(e), false);
});

test('buildContentDisposition has ASCII fallback and RFC 5987 filename*', () => {
  const v = buildContentDisposition('Informe ñandú "x".pdf', 'pdf');
  assert.ok(v.startsWith('inline; '));
  assert.match(v, /filename="Informe _and_ _x_\.pdf"/);
  assert.match(v, /filename\*=UTF-8''Informe%20%C3%B1and%C3%BA%20%22x%22\.pdf/);
  assert.ok(buildContentDisposition('a.docx', 'docx').startsWith('attachment; '));
  assert.ok(!/[\r\n]/.test(buildContentDisposition('a\r\nb.pdf', 'pdf')));
});

test('escapeLike escapes wildcards and the escape char', () => {
  assert.equal(escapeLike('a%b_c\\d'), 'a\\%b\\_c\\\\d');
});

test('MAX_DOWNLOAD_BYTES is 25 MB', () => {
  assert.equal(MAX_DOWNLOAD_BYTES, 25 * 1024 * 1024);
});
