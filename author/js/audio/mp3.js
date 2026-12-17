// Checks that a file is an MP3 before it is committed, and measures it.
// Readers' pages and the site's R2 copy serve every clip as audio/mpeg.

/** Where the audio starts: after an ID3v2 tag, if there is one. */
function audioStart(bytes) {
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    return 10 + size + (bytes[5] & 0x10 ? 10 : 0);
  }
  return 0;
}

/**
 * True when the bytes look like MP3: an MPEG audio frame header right after
 * any ID3 tag. WAV ("RIFF"), Ogg and M4A files fail.
 * @param {ArrayBuffer} buffer
 */
export function looksLikeMp3(buffer) {
  const bytes = new Uint8Array(buffer);
  const start = audioStart(bytes);
  if (start + 4 > bytes.length) return false;
  const b1 = bytes[start + 1];
  const layer = (b1 >> 1) & 0x03;
  return bytes[start] === 0xff && (b1 & 0xe0) === 0xe0 && layer !== 0;
}

let context = null;

/**
 * The clip's length in milliseconds, or null if the browser can't decode it.
 * @param {ArrayBuffer} buffer
 */
export async function durationMs(buffer) {
  try {
    context ??= new (window.AudioContext || window.webkitAudioContext)();
    const decoded = await context.decodeAudioData(buffer.slice(0));
    return Math.round(decoded.duration * 1000);
  } catch {
    return null;
  }
}

// ----- Reading and padding MP3 frames (moved from the narration extensions' background/audio.js) ------------
//
// Clips made by a voice service end only ~0.1 s after the last word, and some decoders drop the final frame or
// two, which clips that word. padMp3 adds silent frames to the end so the whole word is heard. mp3DurationMs
// reads the length from the frames, without decoding, so a clip far too short for its words can be noticed.

const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], // MPEG-1 Layer III
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], // MPEG-2/2.5 Layer III
};
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** The Layer III frame header at `offset`, or null. */
function frameAt(bytes, offset) {
  if (offset + 4 > bytes.length) return null;
  const [b0, b1, b2, b3] = bytes.subarray(offset, offset + 4);
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;
  const version = (b1 >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const layer = (b1 >> 1) & 3; // 1 = Layer III
  if (version === 1 || layer !== 1) return null;
  const mpeg1 = version === 3;
  const bitrate = BITRATES[mpeg1 ? 1 : 2][b2 >> 4];
  const sampleRate = SAMPLE_RATES[version][(b2 >> 2) & 3];
  if (!bitrate || !sampleRate) return null;
  const padding = (b2 >> 1) & 1;
  const mono = b3 >> 6 === 3;
  return {
    header: [b0, b1, b2, b3],
    length: Math.floor(((mpeg1 ? 144000 : 72000) * bitrate) / sampleRate) + padding,
    samples: mpeg1 ? 1152 : 576,
    sampleRate,
    sideInfo: mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17,
  };
}

/** Every frame's offset and header, in order. */
function frames(bytes) {
  const list = [];
  let offset = audioStart(bytes);
  // Skip any junk before the first frame.
  while (offset < bytes.length && !frameAt(bytes, offset)) offset++;
  for (let frame = frameAt(bytes, offset); frame; frame = frameAt(bytes, offset)) {
    list.push({ offset, ...frame });
    offset += frame.length;
  }
  return list;
}

/**
 * How long an MP3 plays, in milliseconds, from its frames (0 when it can't be read).
 * @param {ArrayBuffer | Uint8Array} buffer
 */
export function mp3DurationMs(buffer) {
  const list = frames(new Uint8Array(buffer));
  if (!list.length) return 0;
  const samples = list.reduce((sum, frame) => sum + frame.samples, 0);
  return Math.round((samples / list[0].sampleRate) * 1000);
}

/**
 * The clip with `ms` of silence added to the end. Silent frames copy the first frame's header (no CRC, no
 * padding byte) and leave the side info zero, which decodes as silence. A Xing/Info header's frame and byte
 * counts are updated to match. Returns the clip unchanged when it can't be parsed.
 * @param {ArrayBuffer | Uint8Array} buffer
 * @param {number} [ms]
 * @returns {Uint8Array}
 */
export function padMp3(buffer, ms = 500) {
  const bytes = new Uint8Array(buffer);
  const list = frames(bytes);
  if (!list.length) return bytes;
  const first = list[0];
  const end = list[list.length - 1].offset + list[list.length - 1].length;

  const header = [first.header[0], first.header[1] | 1, first.header[2] & ~2, first.header[3]];
  const silent = frameAt(Uint8Array.from(header), 0);
  const count = Math.ceil((ms / 1000) * (silent.sampleRate / silent.samples));
  const frame = new Uint8Array(silent.length);
  frame.set(header);

  const out = new Uint8Array(bytes.length + count * frame.length);
  out.set(bytes.subarray(0, end));
  for (let i = 0; i < count; i++) out.set(frame, end + i * frame.length);
  out.set(bytes.subarray(end), end + count * frame.length); // e.g. an ID3v1 tag

  // Xing/Info header (VBR or LAME): frames and bytes it declares.
  const tagAt = first.offset + 4 + first.sideInfo;
  const tag = String.fromCharCode(...out.subarray(tagAt, tagAt + 4));
  if (tag === "Xing" || tag === "Info") {
    const view = new DataView(out.buffer);
    const flags = view.getUint32(tagAt + 4);
    let field = tagAt + 8;
    if (flags & 1) {
      view.setUint32(field, view.getUint32(field) + count);
      field += 4;
    }
    if (flags & 2) view.setUint32(field, view.getUint32(field) + count * frame.length);
  }
  return out;
}
