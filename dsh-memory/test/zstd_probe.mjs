/**
 * Decompress concatenated zstd frames — a measurement tool, and the reason the
 * production reader is written the way it is.
 *
 * The question this file settles: given `<sessions>/…/session.v4.jsonl.zstd`,
 * how many characters does it hold?
 *
 * On this machine, a 144,584-byte log holds **461,651 characters**, and every
 * obvious implementation loses almost all of it:
 *
 *   · `zstdDecompressSync(wholeBuffer)` → **225 characters**, and it does not
 *     throw. It decodes the first frame and silently stops, so "it worked" is a
 *     lie that looks like data.
 *   · Scanning for the 4-byte magic to find the next frame → 1,452 characters.
 *     The magic also occurs inside compressed content (15 hits in this file,
 *     several false), so following it walks into the middle of a frame.
 *   · Binary-searching the shortest decodable prefix → 0. Node's decoder
 *     returns partial output for a truncated frame instead of throwing, so
 *     "decodes" is not monotonic and the search has no invariant.
 *
 * ## What works
 *
 * A **stream**. `zlib.createZstdDecompress()` emits the decompressed bytes for
 * every frame it is fed, so concatenated frames come out as one continuous text.
 * That is the whole trick: the sync API has no notion of "the rest", the stream
 * does. The stream is also what the production reader uses, so this probe and
 * the shipped path cannot drift apart.
 *
 * Usage: node test/zstd_probe.mjs <file>
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

/**
 * Decompress a buffer of concatenated zstd frames.
 *
 * Returns `{ text, bytesIn, bytesOut }`. The stream is consumed to completion,
 * so a concatenated file yields everything rather than the first frame.
 */
export function decodeFrames(buf) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytesOut = 0
    const stream = zlib.createZstdDecompress()
    stream.on('data', (chunk) => {
      chunks.push(chunk)
      bytesOut += chunk.length
    })
    stream.on('error', reject)
    stream.on('end', () => {
      resolve({
        text: Buffer.concat(chunks).toString('utf8'),
        bytesIn: buf.length,
        bytesOut,
      })
    })
    stream.end(buf)
  })
}

if (process.argv[1] && process.argv[1].endsWith('zstd_probe.mjs')) {
  const file = process.argv[2]
  if (!file) {
    console.error('usage: node test/zstd_probe.mjs <file>')
    process.exit(2)
  }
  const buf = fs.readFileSync(file)
  const got = await decodeFrames(buf)
  const lines = got.text.split('\n').filter(Boolean).length

  let single = 0
  try { single = zlib.zstdDecompressSync(buf).length } catch { single = 0 }

  console.log(`file                       : ${file}`)
  console.log(`bytes in                   : ${got.bytesIn}`)
  console.log(`bytes out                  : ${got.bytesOut}`)
  console.log(`characters                 : ${got.text.length}`)
  console.log(`lines                      : ${lines}`)
  console.log('')
  console.log(`sync whole-buffer           : ${single} characters (first frame only, no error)`)
  console.log(`stream                      : ${got.text.length} characters`)
  console.log(`recovered by streaming      : ${got.text.length - single}`)
}
