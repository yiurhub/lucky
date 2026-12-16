// Self-check for the outbound media partition. Run from apps/server:
//   pnpm selfcheck
//
// Which sender a reply's attachment routes to is the whole reason a link in a
// model answer arrives as a playable voice note on one platform and a file on
// another. The rules are hermes' (base.py:43-48 ext sets, base.py:186 the
// telegram exception, scheduler_delivery.py:1144 the partition), so each one
// gets a case here: a drift means a format silently starts shipping through
// the wrong endpoint.
import { test } from 'node:test'
import assert from 'node:assert/strict'

// The module graph reaches the ffmpeg resolver, and that one reads the config
// store and builds the process logger. Send the logger to stdout at silent
// level — the real ~/.lucky log sink never opens, and its flush-on-exit (which
// cannot run under `--test-force-exit`) is never armed.
process.env.LUCKY_LOG_STDOUT = '1'
process.env.LUCKY_LOG_LEVEL = 'silent'

const { describeAttachments, extractOutboundMedia, fileTurnInputs, mediaCaptionSplit, mediaKindOf, shouldSendMediaAsAudio } =
  await import('./media.js')

void test('a file with bytes rides the turn, not the prompt text', () => {
  // dsh commits it verbatim and projects the saved path back to the model —
  // a description here would be the gateway guessing at bytes it never opens.
  const bytes = Buffer.from('clip').toString('base64')
  const files = fileTurnInputs([
    { kind: 'video', name: 'clip.mp4', mediaType: 'video/mp4', data: bytes },
    { kind: 'image', mediaType: 'image/png', data: bytes },
  ])
  assert.deepEqual(files?.map(f => f.name), ['clip.mp4'])
  assert.equal(describeAttachments([{ kind: 'video', name: 'clip.mp4', data: bytes }]), '')
})

void test('an opaque platform key gains the media type extension', () => {
  const key = Buffer.from('x').toString('base64')
  const files = fileTurnInputs([{ kind: 'voice', name: 'file_v3_abc', mediaType: 'audio/ogg; codecs=opus', data: key }])
  assert.deepEqual(files?.map(f => f.name), ['file_v3_abc.ogg'])
})

void test('an attachment whose bytes never arrived is named in the prompt', () => {
  assert.equal(
    describeAttachments([{ kind: 'file', name: 'report.pdf' }]),
    '\n\n[file: report.pdf could not be downloaded]',
  )
})

void test('the reply text rides a lone captionable file', () => {
  // send_message_senders.py:25 — the media bubble carries the text.
  const split = mediaCaptionSplit('今天的图表', [{ source: 'chart.png', isImage: true }], 1024)
  assert.deepEqual(split, { caption: '今天的图表', text: '' })
})

void test('a voice note never takes a caption, and neither do two files', () => {
  // A caption on a voice bubble reads as a separate label, and with several
  // files which one the text belongs to is ambiguous.
  assert.deepEqual(mediaCaptionSplit('听一下', [{ source: 'note.ogg', isImage: false, isVoice: true }], 1024), {
    text: '听一下',
  })
  assert.deepEqual(
    mediaCaptionSplit('两张图', [{ source: 'a.png', isImage: true }, { source: 'b.png', isImage: true }], 1024),
    { text: '两张图' },
  )
})

void test('text past the platform cap stays its own message', () => {
  const long = 'x'.repeat(1025)
  assert.deepEqual(mediaCaptionSplit(long, [{ source: 'chart.png', isImage: true }], 1024), { text: long })
  assert.deepEqual(mediaCaptionSplit(long, [{ source: 'chart.png', isImage: true }], 4096), {
    caption: long,
    text: '',
  })
})

void test('empty text never becomes a media caption', () => {
  // A streamed reply already showed its text; passing '' keeps the caption off
  // the media bubble instead of repeating it.
  assert.deepEqual(mediaCaptionSplit('', [{ source: 'chart.png', isImage: true }], 1024), { text: '' })
})

void test('a reply routes each attachment by extension', () => {
  // scheduler_delivery.py:1144 — audio→voice, video→video, raster→image, else document.
  assert.equal(mediaKindOf('discord', 'note.mp3'), 'voice')
  assert.equal(mediaKindOf('discord', 'clip.mp4'), 'video')
  assert.equal(mediaKindOf('discord', 'shot.png'), 'image')
  assert.equal(mediaKindOf('discord', 'report.pdf'), 'document')
  // A mime the ext set does not know still ships, as a document.
  assert.equal(mediaKindOf('discord', 'archive.7z'), 'document')
})

void test('telegram takes only its own audio formats as a voice bubble', () => {
  // base.py:186 — sendAudio accepts MP3/M4A; other audio is a document unless
  // the reply asked for a voice bubble.
  assert.equal(shouldSendMediaAsAudio('telegram', 'song.mp3'), true)
  assert.equal(shouldSendMediaAsAudio('telegram', 'song.m4a'), true)
  assert.equal(shouldSendMediaAsAudio('telegram', 'clip.wav'), false)
  assert.equal(mediaKindOf('telegram', 'clip.wav'), 'document')
  // The marker routes any format to the voice sender (the adapter transcodes).
  assert.equal(shouldSendMediaAsAudio('telegram', 'clip.wav', true), true)
  assert.equal(mediaKindOf('telegram', 'clip.wav', true), 'voice')
  // Every other platform takes any audio ext.
  assert.equal(shouldSendMediaAsAudio('discord', 'clip.wav'), true)
})

void test('[[as_document]] wins over the audio sender', () => {
  assert.equal(mediaKindOf('discord', 'note.ogg', false, true), 'document')
})

void test('the routing markers are stripped from the reply text', () => {
  const { media, remainder } = extractOutboundMedia('here it is [[audio_as_voice]]\n![v](https://x/a.mp3)')
  assert.equal(media.length, 1)
  assert.equal(media[0]?.source, 'https://x/a.mp3')
  assert.equal(media[0]?.isVoice, true)
  // The marker must never render to the user.
  assert.equal(remainder.includes('[[audio_as_voice]]'), false)

  const plain = extractOutboundMedia('[doc](https://x/r.pdf)')
  assert.equal(plain.media[0]?.asDocument, undefined)
  assert.equal(plain.media[0]?.isVoice, undefined)
})

void test('a MEDIA tag delivers its path regardless of cosmetic markup', () => {
  // base.py:1235 — the tag is hermes' primary outbound contract; models wrap
  // it in the emphasis/quote markers the pattern tolerates.
  const plain = extractOutboundMedia('here it is MEDIA:/tmp/shot.png')
  assert.deepEqual(plain.media.map(m => m.source), ['/tmp/shot.png'])
  assert.equal(plain.media[0]?.isImage, true)
  for (const wrapped of ['**MEDIA:/tmp/a.pdf**', '`MEDIA:/tmp/a.pdf`', '"MEDIA:/tmp/a.pdf"']) {
    const { media, remainder } = extractOutboundMedia(wrapped)
    assert.deepEqual(media.map(m => m.source), ['/tmp/a.pdf'])
    // A directive never renders to the user.
    assert.equal(remainder.includes('MEDIA:'), false)
  }
  // base.py:1237 — a quoted path is captured whole, spaces and inner
  // punctuation included; normalization trims the quotes and the trailing dot.
  assert.equal(extractOutboundMedia('MEDIA:`/tmp/a.pdf.`').media[0]?.source, '/tmp/a.pdf')
  assert.equal(extractOutboundMedia('MEDIA:"/tmp/My Report.pdf"').media[0]?.source, '/tmp/My Report.pdf')
})

void test('sentence punctuation ends the path, not the extension', () => {
  // base.py:1215 — ``data.csv.`` extracts data.csv; a bracket is a boundary too.
  assert.equal(extractOutboundMedia('done MEDIA:/tmp/data.csv.').media[0]?.source, '/tmp/data.csv')
  assert.equal(extractOutboundMedia('done (MEDIA:/tmp/data.csv)').media[0]?.source, '/tmp/data.csv')
})

void test('a drive-letter path anchors like any other', () => {
  // base.py:1219 — ``X:\`` and ``X:/`` are the Windows path anchors (#34632).
  assert.equal(extractOutboundMedia('MEDIA:C:\\Users\\a\\shot.png').media[0]?.source, 'C:\\Users\\a\\shot.png')
  assert.equal(extractOutboundMedia('MEDIA:C:/Users/a/shot.png').media[0]?.source, 'C:/Users/a/shot.png')
})

void test('an unknown extension leaves the tag in the text', () => {
  // base.py:1187 — stripping a tag whose file we cannot deliver is the
  // silent-black-hole bug class (#34517); the path stays visible instead.
  const { media, remainder } = extractOutboundMedia('script MEDIA:/tmp/notes.py done')
  assert.equal(media.length, 0)
  assert.equal(remainder, 'script MEDIA:/tmp/notes.py done')
})

void test('audio, video and archive tags extract too', () => {
  // base.py:1196 — one deliverable list: a format the tag cannot capture
  // leaves mediaKindOf's voice/video routing unreachable.
  assert.equal(extractOutboundMedia('MEDIA:/tmp/note.ogg').media[0]?.source, '/tmp/note.ogg')
  assert.equal(extractOutboundMedia('MEDIA:/tmp/note.mp3').media[0]?.source, '/tmp/note.mp3')
  assert.equal(extractOutboundMedia('MEDIA:/tmp/clip.mp4').media[0]?.source, '/tmp/clip.mp4')
  // The marker reaches the item, so an audio tag ships as a voice note.
  assert.equal(extractOutboundMedia('[[audio_as_voice]] MEDIA:/tmp/note.ogg').media[0]?.isVoice, true)
})

void test('a multi-part extension is not truncated', () => {
  // base.py:1228 — ``.tar`` is followed by ``g``, so the match extends to
  // ``.gz`` instead of stopping early at ``.tar``.
  const { media } = extractOutboundMedia('MEDIA:/tmp/archive.tar.gz')
  assert.deepEqual(media.map(m => m.source), ['/tmp/archive.tar.gz'])
})

void test('glued tags never merge into one path', () => {
  // base.py:1226 — ``MEDIA:`` in the lookahead is the boundary (#68773).
  const { media } = extractOutboundMedia('MEDIA:/a.pngMEDIA:/b.png')
  assert.deepEqual(media.map(m => m.source), ['/a.png', '/b.png'])
})

void test('the same path twice delivers one item', () => {
  // base.py:3188 — dedupe on the path, and both tags still leave the text.
  const { media, remainder } = extractOutboundMedia('MEDIA:/a.png and again MEDIA:/a.png')
  assert.equal(media.length, 1)
  assert.equal(remainder.includes('MEDIA:'), false)
})

void test('full-width punctuation terminates a path', () => {
  // base.py:1233 — Chinese-language output ends the path with a full-width
  // mark, which the ASCII-only terminator set dropped (#88038).
  const { media } = extractOutboundMedia('交付 MEDIA:D:/out/早报.pdf（782.6 KB）')
  assert.deepEqual(media.map(m => m.source), ['D:/out/早报.pdf'])
})

void test('prose without a media reference stays text', () => {
  const { media, remainder } = extractOutboundMedia('no attachment here, just words')
  assert.equal(media.length, 0)
  assert.equal(remainder, 'no attachment here, just words')
})
