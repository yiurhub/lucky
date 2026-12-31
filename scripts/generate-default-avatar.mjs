/** Renders the default persona avatar from a hand-authored 32×32 pixel grid
 *  (white hair, cat ears, teal eyes and bow, ice-cyan crystals) into a crisp
 *  256×256 PNG. Pure Node — no image dependency; run with
 *  `node scripts/generate-default-avatar.mjs`. */
import { deflateSync, crc32 } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'packages', 'persona', 'persona', 'assets', 'default-avatar.png')
const GRID = 32
const SCALE = 8
const SIZE = GRID * SCALE

const PALETTE = {
  '.': [232, 246, 247],
  O: [45, 58, 69],
  W: [251, 253, 255],
  S: [201, 220, 228],
  T: [124, 207, 209],
  A: [242, 184, 185],
  P: [255, 232, 220],
  p: [243, 205, 189],
  R: [246, 180, 173],
  K: [31, 60, 69],
  L: [255, 255, 255],
  E: [91, 201, 198],
  e: [44, 143, 154],
  B: [75, 180, 182],
  b: [44, 127, 138],
  C: [159, 230, 224],
  G: [226, 253, 249],
  M: [182, 93, 95],
  F: [247, 251, 253],
  D: [58, 75, 87],
  c: [147, 217, 221],
}

const ROWS = [
  '........ ........ ........ ........',
  '........ .OO..... .....OO. ........',
  '........ OWWO.... ....OWWO ........',
  '....c..O WAAWO... ...OWAAW O.......',
  '...cGcOW AAAAWO.. ..OWAAAA WO..c...',
  '....cOWA AWWWWWWW WWWWWWWA AWOcGc..',
  '....OWWS SWWWWWWW WWWWWWWS SWWOc...',
  '...OWWWS WWWWWWWW WWWWWWWW SWWWO...',
  '..OWWWWS WWWWWWWW WWWWWWWW SWWWWO..',
  '..OWWSWW WWWWWWWW WWWWWWWW WWSWWO..',
  '..OWWSWW WWWWWWWW WWWWWWWW WWSWWO..',
  '..OWWSWW WWWWWWWW WWWWWWWW WWSWWO..',
  '..OWWSWW WWWWWWWW WWWWWWWW WWSWWO..',
  '..OWWSWW SWWPPPPP PPPPPWWS WWSWWO..',
  '..OWSSWW SPPPPPPP PPPPPPPS WWSSWO..',
  '..OWSWWW SpPPPPPP PPPPPPpS WWWSWO..',
  '..OWWSWW SpPKKKKP PKKKKPpS WWSWWO..',
  '..OWWSWW SpPKLEeP PeELKPpS WWSWWO..',
  '..OWWSWW SpPKEeeP PeeEKPpS WWSWWO..',
  '..OWWSWW SpRRPPPP PPPPRRpS WWSWWO..',
  '..OWWSWW SpPPPPPM MPPPPPpS WWSWWO..',
  '..OWSWWW SpPPPPPP PPPPPPpS WWWSWO..',
  '..OTTWWS SppPPPPP PPPPPppS SWWTTO..',
  '...OTTWS SSSSSPPP PPPSSSSS SWTTO...',
  '....OTWS SSSSSpPP PPpSSSSS SWTO....',
  '.....OTS S.OBBO.O O.OBBO.S STO.....',
  '.....OFF DOBCBODB BDOBCBOD FFO.....',
  '...OFFFF DOBCBBbG GbBBCBOD FFFFO...',
  '..OFFFFD D.OBBbOG GObBBO.D DFFFFO..',
  '..OFFFFF D..OBO.. ..OBO..D FFFFFO..',
  '..OFFFFF FFFFFDDD DDDFFFFF FFFFFO..',
  '...OFFFF FFFFFDDD DDDFFFFF FFFFO...',
]

const pixels = ROWS.map((row, y) => {
  const cells = row.replaceAll(' ', '')
  if (cells.length !== GRID) throw new Error(`row ${String(y)} has ${String(cells.length)} cells, expected ${String(GRID)}`)
  return [...cells].map((cell) => {
    const rgb = PALETTE[cell]
    if (rgb === undefined) throw new Error(`row ${String(y)}: unknown palette cell "${cell}"`)
    return rgb
  })
})

// Upscale to the nearest neighbour, then emit one filter-0 RGBA scanline per row.
const stride = SIZE * 4 + 1
const raw = Buffer.alloc(stride * SIZE)
for (let y = 0; y < SIZE; y++) {
  const row = pixels[Math.floor(y / SCALE)]
  const offset = y * stride
  raw[offset] = 0
  for (let x = 0; x < SIZE; x++) {
    const [r, g, b] = row[Math.floor(x / SCALE)]
    const p = offset + 1 + x * 4
    raw[p] = r
    raw[p + 1] = g
    raw[p + 2] = b
    raw[p + 3] = 255
  }
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(body) >>> 0)
  return Buffer.concat([len, body, sum])
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 6 // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
])

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, png)
console.log(`wrote ${OUT} (${String(png.length)} bytes, ${String(SIZE)}×${String(SIZE)})`)
