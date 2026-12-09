const { createCanvas, loadImage } = require('@napi-rs/canvas');
const fs = require('fs');
(async () => {
  const buf = fs.readFileSync('uploads/anpr/anpr-1796753138274-3f031844.jpg');
  const img = await loadImage(buf);
  console.log('loadImage OK width=' + img.width + ' height=' + img.height);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, img.width, img.height);
  console.log('getImageData OK bytes=' + d.data.length);
  const small = createCanvas(200, 60);
  const sctx = small.getContext('2d');
  sctx.drawImage(img, 0, 0, img.width, img.height, 0, 0, 200, 60);
  const out = await small.encode('jpeg', 85);
  console.log('encode jpeg OK bytes=' + out.length);
})().catch(e => { console.error('FAIL: ' + e.message); process.exit(1); });
