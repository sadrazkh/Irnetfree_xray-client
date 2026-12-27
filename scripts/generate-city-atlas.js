'use strict';
// With kotlinc and a JDK on PATH, from the repo root:
// node scripts/generate-city-atlas.js
// The Kotlin renderer is the source of truth. Compress scenes separately to
// read a single illustration on demand, without decoding an entire atlas.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const cp = require('node:child_process');
const cityDir = 'android/app/src/main/java/com/irnetfree/vpn/ui/city';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-atlas-'));
try {
  const jar = path.join(tmp, 'atlas.jar');
  cp.execFileSync('kotlinc', [cityDir + '/CityArt.kt', cityDir + '/CityAtlas.kt', 'scripts/CityExport.kt',
    '-include-runtime', '-d', jar], { stdio: 'inherit', shell: process.platform === 'win32' });
  cp.execFileSync('java', ['-jar', jar, tmp], { stdio: 'inherit' });
  pack(tmp);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function pack(dir) {
  const lines = fs.readFileSync(cityDir + '/CityAtlas.kt', 'utf8').split('"""')[1].trim().split(/\r?\n/);
  const scenes = [];
  const chunks = [];
  let offset = 0;
  for (let i = 0; i < lines.length + 8; i++) {
    const [country, name, fa, , at, ...aliases] = i < lines.length ? lines[i].split('|') : ['', '', ''];
    const entry = { country, name, fa, aliases, ...(at && { at: at.split(',').map(Number) }), offsets: [offset] };
    for (const night of [false, true]) {
      const svg = fs.readFileSync(path.join(dir, i + '-' + night + '.svg'), 'utf8')
        .replace(/(\d+\.\d{2})\d+/g, '$1').replace(/ opacity="1"| rx="0"/g, '')
        .replace(/ stroke="none" stroke-width="1" stroke-linejoin="round" stroke-linecap="round"/g, '');
      const bytes = zlib.brotliCompressSync(svg, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 7 } });
      chunks.push(bytes);
      offset += bytes.length;
      entry.offsets.push(offset);
    }
    scenes.push(entry);
  }
  fs.writeFileSync('assets/windows-city.bin', Buffer.concat(chunks));
  fs.writeFileSync('assets/windows-city.json', JSON.stringify(scenes, null, 2) + '\n');
}
