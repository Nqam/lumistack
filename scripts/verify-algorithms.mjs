import assert from 'node:assert/strict';
import { createServer } from 'vite';

function laplacianVariance(rgba, width, height, x0, y0, w, h) {
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = Math.max(1, y0); y < Math.min(height - 1, y0 + h); y++) {
    for (let x = Math.max(1, x0); x < Math.min(width - 1, x0 + w); x++) {
      const lum = (px, py) => {
        const o = (py * width + px) * 4;
        return 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2];
      };
      const lap =
        lum(x - 1, y) + lum(x + 1, y) + lum(x, y - 1) + lum(x, y + 1) - 4 * lum(x, y);
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  const mean = sum / Math.max(1, count);
  return sumSq / Math.max(1, count) - mean * mean;
}

function makeSharpScene(width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Macro object shapes (low-frequency structure preserved under defocus) + fine 1px hairs & micro-texture
      const macro =
        Math.sin(x * 0.045) * Math.cos(y * 0.055) * 45 +
        (Math.hypot(x - width * 0.5, y - height * 0.5) < Math.min(width, height) * 0.28 ? 30 : -15);
      const fine = Math.sin(x * 0.9) * Math.cos(y * 0.85) * 50;
      const hair = Math.abs(((x * 3 + y) % 29) - 14) < 1.2 ? 65 : 0;
      const r = Math.max(10, Math.min(245, Math.round(125 + macro + fine + hair * 0.5)));
      const g = Math.max(10, Math.min(245, Math.round(115 + macro * 0.7 + fine * 0.8 + (y / height) * 40)));
      const b = Math.max(10, Math.min(245, Math.round(120 - macro * 0.5 - fine * 0.6 + (x / width) * 35)));
      const o = (y * width + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

function boxBlurRegion(rgba, width, height, radius) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sr = 0, sg = 0, sb = 0, c = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = Math.max(0, Math.min(height - 1, y + dy));
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = Math.max(0, Math.min(width - 1, x + dx));
          const o = (ny * width + nx) * 4;
          sr += rgba[o];
          sg += rgba[o + 1];
          sb += rgba[o + 2];
          c++;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = Math.round(sr / c);
      out[o + 1] = Math.round(sg / c);
      out[o + 2] = Math.round(sb / c);
      out[o + 3] = 255;
    }
  }
  return out;
}

function makeFocusStackDataset(frameCount, width, height, withShift = true) {
  const sharp = makeSharpScene(width, height);
  const blurred = boxBlurRegion(sharp, width, height, 4);
  const frames = [];

  for (let i = 0; i < frameCount; i++) {
    const buf = new Uint8ClampedArray(width * height * 4);
    const zoneStart = Math.floor((i / frameCount) * width);
    const zoneEnd = Math.floor(((i + 1) / frameCount) * width);
    const dx = withShift ? Math.round((i - frameCount / 2) * 0.8) : 0;
    const dy = withShift ? Math.round((i - frameCount / 2) * 0.5) : 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sx = Math.max(0, Math.min(width - 1, x - dx));
        const sy = Math.max(0, Math.min(height - 1, y - dy));
        const src = sx >= zoneStart && sx < zoneEnd ? sharp : blurred;
        const so = (sy * width + sx) * 4;
        const doff = (y * width + x) * 4;
        buf[doff] = src[so];
        buf[doff + 1] = src[so + 1];
        buf[doff + 2] = src[so + 2];
        buf[doff + 3] = 255;
      }
    }

    frames.push({
      width,
      height,
      rgba: buf,
      bitDepth: 8,
      format: 'TEST',
      exif: {},
    });
  }
  return { frames, sharp };
}

function makeHdrDataset(evs, width, height) {
  // Base linear radiance scene: left third deep shadows (0.004), middle midtones (0.28), right third clipped highlights (3.0)
  const rad = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tex = 0.72 + 0.28 * Math.sin(x * 0.28) * Math.cos(y * 0.25);
      let base = 0.28;
      if (x < width / 3) base = 0.004;
      else if (x > (2 * width) / 3) base = 3.0;
      const o = (y * width + x) * 3;
      rad[o] = base * tex;
      rad[o + 1] = base * tex * 0.95;
      rad[o + 2] = base * tex * 0.9;
    }
  }

  const frames = evs.map((ev, idx) => {
    const rgba = new Uint8ClampedArray(width * height * 4);
    const mult = Math.pow(2, ev);
    // Add a small translation shift + moving ghost patch in non-reference frame
    const dx = ev < 0 ? 3 : ev > 0 ? -2 : 0;
    const dy = ev < 0 ? 2 : 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sx = Math.max(0, Math.min(width - 1, x - dx));
        const sy = Math.max(0, Math.min(height - 1, y - dy));
        const o3 = (sy * width + sx) * 3;
        const o4 = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) {
          let lin = rad[o3 + c] * mult;
          // Inject moving ghost rectangle in darkest frame (off-reference)
          if (idx === 0 && x > width * 0.44 && x < width * 0.56 && y > height * 0.4 && y < height * 0.6) {
            lin = 0.95 * mult;
          }
          const srgb = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(Math.min(1, lin), 1 / 2.4) - 0.055;
          rgba[o4 + c] = Math.max(0, Math.min(255, Math.round(srgb * 255)));
        }
        rgba[o4 + 3] = 255;
      }
    }

    return {
      width,
      height,
      rgba,
      bitDepth: 8,
      format: 'TEST',
      exif: {
        exposureBias: ev,
        computedEv: ev,
      },
    };
  });

  return frames;
}

async function main() {
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { runFocusStack } = await vite.ssrLoadModule('/src/engine/focusStack.ts');
    const { runHdrMerge } = await vite.ssrLoadModule('/src/engine/hdrMerge.ts');
    const { encodeTiff16Rgb } = await vite.ssrLoadModule('/src/engine/tiff16.ts');
    const { buildOutputBaseName } = await vite.ssrLoadModule('/src/engine/exporter.ts');

    console.log('=== 1. Focus Stacking Tests (3, 5, 10, 20 frames) ===');
    for (const count of [3, 5, 10, 20]) {
      const W = 240;
      const H = 160;
      const { frames } = makeFocusStackDataset(count, W, H, true);
      const alg = count === 5 ? 'dmap' : 'pyramid';
      const res = await runFocusStack(
        count,
        async (i) => frames[i],
        {
          algorithm: alg,
          alignment: 'affine',
          quality: 'full',
        }
      );

      assert.ok(res.width > W * 0.85 && res.height > H * 0.85, `ROI too small (${res.width}x${res.height}) for ${count} frames`);
      assert.equal(res.rgba.length, res.width * res.height * 4);
      assert.ok(res.focusMapRgba && res.focusMapRgba.length === res.rgba.length, 'Missing focus map');

      const outVar = laplacianVariance(res.rgba, res.width, res.height, 10, 10, res.width - 20, res.height - 20);
      const inputVars = frames.map((f) =>
        laplacianVariance(f.rgba, W, H, 10, 10, W - 20, H - 20)
      );
      const maxSingleInputVar = Math.max(...inputVars);
      console.log(
        `  [${count} frames, ${alg}] output=${res.width}x${res.height} sharpVar=${outVar.toFixed(1)} vs bestSingle=${maxSingleInputVar.toFixed(1)} (${res.elapsedMs}ms)`
      );
      assert.ok(
        outVar > maxSingleInputVar * 1.4,
        `Expected fused sharpness (${outVar}) to exceed best single frame (${maxSingleInputVar})`
      );
    }

    console.log('=== 2. Exposure Bracketing / HDR Tests (3, 5, 7 frames) ===');
    for (const evList of [
      [2, -2, 0], // Scrambled 3-frame order to verify auto-sorting!
      [-2, -1, 0, 1, 2],
      [-3, -2, -1, 0, 1, 2, 3],
    ]) {
      const W = 240;
      const H = 160;
      const frames = makeHdrDataset(evList, W, H);
      for (const mode of ['natural', 'extended']) {
        const res = await runHdrMerge(
          frames.length,
          async (i) => frames[i],
          {
            mode,
            autoSortByEv: true,
            align: true,
            ghostRemoval: true,
            toneStrength: 0.7,
            saturation: 1.1,
            quality: 'full',
          }
        );

        assert.ok(res.sortedOrder, 'Expected sortedOrder');
        const sortedEvs = res.evValues;
        for (let k = 1; k < sortedEvs.length; k++) {
          assert.ok(sortedEvs[k] >= sortedEvs[k - 1], 'EVs must be sorted ascending');
        }

        // Verify shadow + highlight detail vs 0 EV reference frame (safely inside shadow/highlight zones, away from step edges)
        const shadowX0 = Math.max(8, 12 - res.cropInfo.roi.x);
        const shadowW = Math.max(16, Math.floor(W / 3) - res.cropInfo.roi.x - shadowX0 - 10);
        const highX0 = Math.max(16, Math.floor((2 * W) / 3) - res.cropInfo.roi.x + 10);
        const highW = Math.max(16, res.width - highX0 - 10);
        const shadowVarOut = laplacianVariance(res.rgba, res.width, res.height, shadowX0, 10, shadowW, res.height - 20);
        const shadowVarRef = laplacianVariance(res.referenceRgba, res.width, res.height, shadowX0, 10, shadowW, res.height - 20);
        const highVarOut = laplacianVariance(res.rgba, res.width, res.height, highX0, 10, highW, res.height - 20);
        const highVarRef = laplacianVariance(res.referenceRgba, res.width, res.height, highX0, 10, highW, res.height - 20);

        console.log(
          `  [${frames.length} frames, ${mode}] shadowVar ${shadowVarRef.toFixed(1)}->${shadowVarOut.toFixed(1)}, highlightVar ${highVarRef.toFixed(1)}->${highVarOut.toFixed(1)} (${res.elapsedMs}ms)`
        );
        assert.ok(shadowVarOut > shadowVarRef * 1.2, 'Shadow detail should improve over 0 EV');
        assert.ok(highVarOut > highVarRef * 1.2, 'Highlight detail should improve over 0 EV');
      }
    }

    console.log('=== 3. Tiled Processing Seam Continuity Test ===');
    const tileW = 480;
    const tileH = 360;
    const { frames: tileFrames } = makeFocusStackDataset(4, tileW, tileH, false);
    const nonTiledRes = await runFocusStack(
      4,
      async (i) => tileFrames[i],
      { algorithm: 'pyramid', alignment: 'none', quality: 'full' }
    );
    const tiledRes = await runFocusStack(
      4,
      async (i) => tileFrames[i],
      { algorithm: 'pyramid', alignment: 'none', quality: 'full', forceTileSize: 200 }
    );
    assert.equal(tiledRes.tiled, true, 'Expected tiled=true');
    // Compare tiled vs non-tiled right across tile boundary x=200 and y=200
    let boundaryDiff = 0;
    let count = 0;
    for (let y = 10; y < tileH - 10; y++) {
      for (let x = 196; x <= 204; x++) {
        const o = (y * tileW + x) * 4;
        boundaryDiff += Math.abs(tiledRes.rgba[o] - nonTiledRes.rgba[o]);
        count++;
      }
    }
    const meanBoundaryDiff = boundaryDiff / count;
    console.log(`  [Tiled 480x360 vs Non-Tiled] boundaryMAE=${meanBoundaryDiff.toFixed(2)} / 255`);
    assert.ok(meanBoundaryDiff < 3.0, `Tile boundary MAE too high: ${meanBoundaryDiff}`);

    // 10-frame streaming tiled stack test (simulates multi-frame high-res batching)
    const bigW = 640;
    const bigH = 480;
    const { frames: tenFrames } = makeFocusStackDataset(10, bigW, bigH, true);
    const tenRes = await runFocusStack(
      10,
      async (i) => tenFrames[i],
      { algorithm: 'pyramid', alignment: 'affine', quality: 'full', forceTileSize: 240 }
    );
    assert.equal(tenRes.tiled, true);
    assert.ok(tenRes.width > bigW * 0.85 && tenRes.height > bigH * 0.85);
    console.log(`  [10-frame Tiled Streaming] output=${tenRes.width}x${tenRes.height} (${tenRes.elapsedMs}ms) OK`);

    // Tiled Extended HDR (interior scene: dark walls + bright window) seam consistency test
    const hdrTileFrames = makeHdrDataset([-2, 0, 2], 420, 320);
    const hdrNonTiled = await runHdrMerge(
      3,
      async (i) => hdrTileFrames[i],
      { mode: 'extended', autoSortByEv: true, align: false, ghostRemoval: true, toneStrength: 0.45, saturation: 1.0, quality: 'full' }
    );
    const hdrTiled = await runHdrMerge(
      3,
      async (i) => hdrTileFrames[i],
      { mode: 'extended', autoSortByEv: true, align: false, ghostRemoval: true, toneStrength: 0.45, saturation: 1.0, quality: 'full', forceTileSize: 180 }
    );
    let hdrBoundaryDiff = 0;
    let hdrBoundaryCount = 0;
    for (let y = 10; y < 310; y++) {
      for (let x = 176; x <= 184; x++) {
        const o = (y * 420 + x) * 4;
        hdrBoundaryDiff += Math.abs(hdrTiled.rgba[o] - hdrNonTiled.rgba[o]);
        hdrBoundaryCount++;
      }
    }
    const hdrBoundaryMae = hdrBoundaryDiff / hdrBoundaryCount;
    console.log(`  [Tiled Extended HDR vs Non-Tiled] boundaryMAE=${hdrBoundaryMae.toFixed(2)} / 255`);
    assert.ok(hdrBoundaryMae < 4.0, `Tiled HDR boundary MAE too high: ${hdrBoundaryMae}`);

    // Dark Room + Small Bright Lamp test (verifies small lamp isn't blown out to 255)
    const lrW = 240, lrH = 160;
    const lampEvs = [-3, -1, 0, 2, 3];
    const lampFrames = lampEvs.map((ev) => {
      const rgba = new Uint8ClampedArray(lrW * lrH * 4);
      const mult = Math.pow(2, ev);
      for (let y = 0; y < lrH; y++) {
        for (let x = 0; x < lrW; x++) {
          const dist = Math.hypot(x - 120, y - 80);
          const isLamp = dist < 14; // small bright lamp (~1.5% area) inside dark room
          const tex = 0.72 + 0.28 * Math.sin(x * 0.45) * Math.cos(y * 0.45);
          const rad = (isLamp ? 6.5 : 0.015) * tex;
          const lin = rad * mult;
          const srgb = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(Math.min(1, lin), 1 / 2.4) - 0.055;
          const v = Math.max(0, Math.min(255, Math.round(srgb * 255)));
          const o = (y * lrW + x) * 4;
          rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
        }
      }
      return { width: lrW, height: lrH, rgba, bitDepth: 8, format: 'TEST', exif: { exposureBias: ev, computedEv: ev } };
    });
    const lampRes = await runHdrMerge(
      lampFrames.length,
      async (i) => lampFrames[i],
      { mode: 'extended', autoSortByEv: true, align: false, ghostRemoval: true, toneStrength: 0.45, saturation: 1.0, quality: 'full' }
    );
    const lampVarOut = laplacianVariance(lampRes.rgba, lrW, lrH, 114, 74, 12, 12);
    const lampVarRef = laplacianVariance(lampRes.referenceRgba, lrW, lrH, 114, 74, 12, 12);
    console.log(`  [Dark Room + Bright Lamp] lampInteriorVar 0EV=${lampVarRef.toFixed(1)} -> HDR=${lampVarOut.toFixed(1)}`);
    assert.ok(lampVarOut > lampVarRef + 1.0, `Expected bright lamp interior detail to be recovered (got ${lampVarOut})`);

    console.log('=== 4. 16-bit TIFF Encoder Verification ===');
    const fRgb = new Float32Array([0.0, 0.5, 1.0, 0.25, 0.75, 0.125]);
    const tiffBytes = encodeTiff16Rgb(2, 1, fRgb);
    const dv = new DataView(tiffBytes.buffer, tiffBytes.byteOffset, tiffBytes.byteLength);
    assert.equal(String.fromCharCode(tiffBytes[0], tiffBytes[1]), 'II');
    assert.equal(dv.getUint16(2, true), 42);
    assert.equal(dv.getUint16(8, true), 13);
    const pixelOffset = dv.getUint32(10 + 5 * 12 + 8, true); // StripOffsets tag #273 at index 5
    assert.equal(dv.getUint16(pixelOffset, true), 0);
    assert.equal(dv.getUint16(pixelOffset + 2, true), 32768);
    assert.equal(dv.getUint16(pixelOffset + 4, true), 65535);
    console.log(`  [TIFF 16-bit] header=II42, tags=13, totalBytes=${tiffBytes.length}, samples=[0, 32768, 65535] OK`);

    console.log('=== 5. FlashRaw & libheif-js Runtime Smoke Check ===');
    const { FlashRaw } = await import('flashraw');
    const buildInfo = await FlashRaw.init();
    console.log(`  [FlashRaw] version=${buildInfo.version} variant=${buildInfo.variant} threads=${buildInfo.threads}`);
    const heifMod = await import('libheif-js/libheif-wasm/libheif-bundle.mjs');
    const libheif = typeof heifMod.default === 'function' ? heifMod.default() : heifMod.default;
    const dec = new libheif.HeifDecoder();
    assert.ok(typeof dec.decode === 'function');
    console.log('  [libheif-js] HeifDecoder initialized OK');

    console.log('=== 6. Export Filename Range Builder Verification ===');
    assert.equal(
      buildOutputBaseName(['DSCF0101.JPG', 'DSCF0105.JPG', 'DSCF0110.JPG'], 'focus'),
      'DSCF0101-0110_focus_stacked'
    );
    assert.equal(
      buildOutputBaseName(['IMG_1.jpg', 'IMG_10.jpg'], 'focus'),
      'IMG_1-10_focus_stacked'
    );
    assert.equal(
      buildOutputBaseName(['DSC00450.ARW', 'DSC00454.ARW'], 'hdr'),
      'DSC00450-00454_hdr'
    );
    assert.equal(
      buildOutputBaseName(['sceneA.jpg', 'sceneB.jpg'], 'focus'),
      'sceneA_focus_stacked'
    );
    console.log('  [Filename Builder] range & suffix cases OK');

    console.log('\nALL ALGORITHMIC & RUNTIME VERIFICATIONS PASSED!');
  } finally {
    await vite.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
