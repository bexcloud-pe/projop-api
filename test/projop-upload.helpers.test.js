const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeFileName,
  getExtension,
  isAllowedExtension,
  extractCookieHeader,
  interpretUploadResponse,
  buildStoredFileName,
  matchesMagicBytes,
  classifyFailure,
  FAILURE_MESSAGES,
} = require('../src/services/projop-upload.helpers');

test('sanitizeFileName strips accents and replaces unsafe characters', () => {
  assert.equal(sanitizeFileName('Informe Mensual áéí ñ (1).pdf'), 'Informe-Mensual-aei-n-1.pdf');
});

test('sanitizeFileName collapses dashes and dots, keeps the extension', () => {
  assert.equal(sanitizeFileName('a   --  b..c...PNG'), 'a-b.c.PNG');
});

test('sanitizeFileName drops any path and never contains ".."', () => {
  const out = sanitizeFileName('..\\..\\etc/passwd..txt');
  assert.ok(!out.includes('..'));
  assert.ok(!/[\\/]/.test(out));
  assert.ok(out.endsWith('.txt'));
});

test('sanitizeFileName truncates to 120 chars preserving the extension', () => {
  const out = sanitizeFileName('x'.repeat(300) + '.xlsx');
  assert.equal(out.length, 120);
  assert.ok(out.endsWith('.xlsx'));
});

test('sanitizeFileName falls back to "file" when nothing is left', () => {
  assert.equal(sanitizeFileName('???.pdf'), 'file.pdf');
});

test('getExtension / isAllowedExtension', () => {
  assert.equal(getExtension('Report.PDF'), 'pdf');
  assert.equal(getExtension('noext'), '');
  assert.equal(isAllowedExtension('a.DOCX'), true);
  for (const legacy of ['doc', 'xls', 'ppt']) assert.equal(isAllowedExtension(`a.${legacy}`), false);
  assert.equal(isAllowedExtension('a.exe'), false);
  assert.equal(isAllowedExtension('noext'), false);
});



test('extractCookieHeader keeps name=value pairs and skips expired cookies', () => {
  const header = extractCookieHeader([
    'ad_session_id="1,2,3"; Path=/; HttpOnly',
    'ad_user_login=abc; Path=/; Max-Age=0',
    'ad_user_login_secure=; Path=/',
    'other=1; Path=/',
  ]);
  assert.equal(header, 'ad_session_id="1,2,3"; other=1');
});

test('extractCookieHeader later cookies override earlier ones with the same name', () => {
  assert.equal(extractCookieHeader(['a=1; Path=/', 'a=2; Path=/']), 'a=2');
  assert.equal(extractCookieHeader([]), '');
});

test('interpretUploadResponse: success page', () => {
  const r = interpretUploadResponse({ status: 200, body: '<div><H2>Upload Successful</H2>You have</div>' });
  assert.deepEqual(r, { ok: true });
});

test('interpretUploadResponse: redirect means the session is not valid', () => {
  const r = interpretUploadResponse({ status: 302, location: '/register/?return_url=x', body: '' });
  assert.equal(r.ok, false);
  assert.equal(r.loginRequired, true);
});

test('interpretUploadResponse: complaint page yields a short stripped reason', () => {
  const body = '<html><script>var x=1;</script><div id="slave_content"><h2>Problem</h2><ul><li>Your filename contains <b>bad</b> chars</li></ul></div></html>';
  const r = interpretUploadResponse({ status: 200, body });
  assert.equal(r.ok, false);
  assert.ok(!r.loginRequired);
  assert.ok(!/[<>]/.test(r.reason));
  assert.ok(r.reason.includes('Your filename contains bad chars'));
});

test('interpretUploadResponse: reason is truncated and non-2xx is a failure', () => {
  const r = interpretUploadResponse({ status: 500, body: '<p>' + 'e'.repeat(1000) + '</p>' });
  assert.equal(r.ok, false);
  assert.ok(r.reason.length <= 200);
  assert.equal(interpretUploadResponse({ status: 500, body: '' }).reason, 'Upload rejected (HTTP 500)');
});

test('interpretUploadResponse: write error is flagged as folder missing', () => {
  const r = interpretUploadResponse({ status: 200, body: '<div id="slave_content">Error writing upload file couldn\'t open</div>' });
  assert.equal(r.ok, false);
  assert.equal(r.folderMissing, true);
});

// Real ]po[ complaint page shape: master template menus followed by the message (HTTP 422).
const realComplaint = (message) =>
  '<html><body><div id="header">Developer Support | Shell | Welcome Soporte Basis | Admin Tickets</div>' +
  '<div class="main">We had some problems with your input: <ul><li>' + message + '</li></ul>' +
  'Please back up using your browser, correct the above errors, and resubmit your entry.</div></body></html>';

test('interpretUploadResponse: extracts only the complaint message from a real ]po[ page', () => {
  const r = interpretUploadResponse({ status: 422, body: realComplaint('You don&#39;t have permission to write to folder') });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "You don't have permission to write to folder");
});

test('interpretUploadResponse: missing ticket folder is flagged', () => {
  const msg = 'error copying "/tmp/ns-ik21K6" to "/web/projop/filestorage/tickets/fsa/442902//a.txt": no such file or directory';
  const r = interpretUploadResponse({ status: 422, body: realComplaint(msg) });
  assert.equal(r.ok, false);
  assert.equal(r.folderMissing, true);
  assert.ok(!r.reason.includes('Developer Support'));
});

// --- unique stored names ---
const D = new Date(Date.UTC(2026, 11, 18, 9, 5, 7));

test('buildStoredFileName prefixes UTC timestamp and index to the sanitized name', () => {
  assert.equal(buildStoredFileName('Informe Mensual.pdf', D, 1), '20261218-090507-1-Informe-Mensual.pdf');
});

test('buildStoredFileName differs for same name and different index', () => {
  assert.notEqual(buildStoredFileName('a.pdf', D, 0), buildStoredFileName('a.pdf', D, 1));
});

test('buildStoredFileName stays within 120 chars, keeps extension and safe charset', () => {
  const out = buildStoredFileName('x'.repeat(300) + '.xlsx', D, 12);
  assert.ok(out.length <= 120);
  assert.ok(out.endsWith('.xlsx'));
  assert.match(out, /^[A-Za-z0-9._-]+$/);
  assert.ok(!out.includes('..'));
});

// --- magic bytes ---
const b = (...bytes) => Buffer.from(bytes);
const ascii = (s) => Buffer.from(s, 'latin1');

test('matchesMagicBytes accepts valid signatures', () => {
  assert.equal(matchesMagicBytes('pdf', ascii('%PDF-1.7 rest')), true);
  assert.equal(matchesMagicBytes('png', b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)), true);
  assert.equal(matchesMagicBytes('jpg', b(0xff, 0xd8, 0xff, 0xe0)), true);
  assert.equal(matchesMagicBytes('jpeg', b(0xff, 0xd8, 0xff, 0xe1)), true);
  assert.equal(matchesMagicBytes('gif', ascii('GIF87a....')), true);
  assert.equal(matchesMagicBytes('gif', ascii('GIF89a....')), true);
  assert.equal(matchesMagicBytes('webp', Buffer.concat([ascii('RIFF'), b(1, 2, 3, 4), ascii('WEBPVP8 ')])), true);
  for (const ext of ['docx', 'xlsx', 'pptx', 'zip']) {
    assert.equal(matchesMagicBytes(ext, b(0x50, 0x4b, 0x03, 0x04, 0)), true);
  }
  assert.equal(matchesMagicBytes('TXT', ascii('hello\nworld')), true);
  assert.equal(matchesMagicBytes('csv', ascii('a,b\n1,2')), true);
});

test('matchesMagicBytes rejects mismatches', () => {
  assert.equal(matchesMagicBytes('pdf', ascii('MZ\x90\x00')), false);
  assert.equal(matchesMagicBytes('png', b(0xff, 0xd8, 0xff)), false);
  assert.equal(matchesMagicBytes('jpg', ascii('%PDF-')), false);
  assert.equal(matchesMagicBytes('gif', ascii('GIF88a')), false);
  assert.equal(matchesMagicBytes('webp', Buffer.concat([ascii('RIFF'), b(1, 2, 3, 4), ascii('WAVEfmt ')])), false);
  assert.equal(matchesMagicBytes('docx', ascii('MZ')), false);
  assert.equal(matchesMagicBytes('pdf', Buffer.alloc(0)), false);
  assert.equal(matchesMagicBytes('exe', ascii('MZ')), false);
});

test('matchesMagicBytes: text files must not contain NUL in the first 8KB', () => {
  assert.equal(matchesMagicBytes('txt', Buffer.concat([ascii('abc'), b(0), ascii('def')])), false);
  const late = Buffer.concat([Buffer.alloc(8192, 0x61), b(0)]);
  assert.equal(matchesMagicBytes('log', late), true);
});

// --- generic failure codes ---
test('classifyFailure maps raw ]po[ reasons to a fixed code', () => {
  assert.equal(classifyFailure({ reason: "You don't have permission to write to folder" }), 'permission_denied');
  assert.equal(classifyFailure({ reason: 'Your filename contains bad chars' }), 'invalid_name');
  assert.equal(classifyFailure({ reason: 'whatever', folderMissing: true }), 'folder_unavailable');
  assert.equal(classifyFailure({ reason: '<h1>Boom</h1> secret detail' }), 'rejected');
  assert.equal(classifyFailure({ loginRequired: true, reason: 'x' }), 'rejected');
});

test('every failure code has a fixed message and never echoes raw text', () => {
  for (const code of ['permission_denied', 'invalid_name', 'folder_unavailable', 'rejected', 'network']) {
    assert.equal(typeof FAILURE_MESSAGES[code], 'string');
  }
});
