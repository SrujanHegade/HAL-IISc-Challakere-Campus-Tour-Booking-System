/**
 * Lightweight zero-dependency ISO/IEC 18004 QR Code SVG generator (Byte mode, ECC Level M, Versions 1-6).
 * Generates real scannable SVG QR codes for non-sensitive booking/pass tokens.
 */
(function (global) {
    "use strict";

    // GF(256) arithmetic with primitive polynomial 0x11D
    const EXP = new Uint8Array(512);
    const LOG = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i++) {
        EXP[i] = x;
        LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

    function gfMul(a, b) {
        if (a === 0 || b === 0) return 0;
        return EXP[LOG[a] + LOG[b]];
    }

    function rsGeneratorPoly(ecCount) {
        let poly = [1];
        for (let i = 0; i < ecCount; i++) {
            const next = new Array(poly.length + 1).fill(0);
            const factor = EXP[i];
            for (let j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= gfMul(poly[j], factor);
            }
            poly = next;
        }
        return poly;
    }

    function rsComputeEC(data, ecCount) {
        const gen = rsGeneratorPoly(ecCount);
        const res = new Uint8Array(data.length + ecCount);
        res.set(data, 0);
        for (let i = 0; i < data.length; i++) {
            const coef = res[i];
            if (coef !== 0) {
                for (let j = 0; j < gen.length; j++) {
                    res[i + j] ^= gfMul(gen[j], coef);
                }
            }
        }
        return res.slice(data.length);
    }

    // Version table for ECC Level M (single-block or 2-block):
    // [version, size, totalDataCodewords, ecPerBlock, blocks, alignmentCenters]
    const VERSIONS_M = [
        null,
        [1, 21, 16, 10, 1, []],
        [2, 25, 28, 16, 1, [6, 18]],
        [3, 29, 44, 26, 1, [6, 22]],
        [4, 33, 64, 18, 2, [6, 26]],
        [5, 37, 86, 24, 2, [6, 30]],
        [6, 41, 108, 16, 4, [6, 34]]
    ];

    function chooseVersion(byteLen) {
        for (let v = 1; v < VERSIONS_M.length; v++) {
            const capBits = VERSIONS_M[v][2] * 8;
            // 4 bits mode + 8 bits length + data + 4 bits terminator
            if (4 + 8 + byteLen * 8 <= capBits) return VERSIONS_M[v];
        }
        return VERSIONS_M[6];
    }

    function encodeData(bytes, totalDataCodewords) {
        const bits = [];
        const pushBits = (val, len) => {
            for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
        };
        pushBits(0b0100, 4); // Byte mode
        pushBits(bytes.length, 8);
        for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

        const maxBits = totalDataCodewords * 8;
        const termLen = Math.min(4, maxBits - bits.length);
        for (let i = 0; i < termLen; i++) bits.push(0);
        while (bits.length % 8 !== 0) bits.push(0);

        const data = [];
        for (let i = 0; i < bits.length; i += 8) {
            let b = 0;
            for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
            data.push(b);
        }
        const pad = [0xec, 0x11];
        let p = 0;
        while (data.length < totalDataCodewords) {
            data.push(pad[p % 2]);
            p++;
        }
        return new Uint8Array(data);
    }

    function interleaveBlocks(data, versionInfo) {
        const totalData = versionInfo[2];
        const ecPerBlock = versionInfo[3];
        const blocks = versionInfo[4];
        const baseLen = Math.floor(totalData / blocks);
        const dataBlocks = [];
        const ecBlocks = [];
        let offset = 0;
        for (let b = 0; b < blocks; b++) {
            const extra = b >= blocks - (totalData % blocks) ? 1 : 0;
            const len = baseLen + extra;
            const slice = data.slice(offset, offset + len);
            offset += len;
            dataBlocks.push(slice);
            ecBlocks.push(rsComputeEC(slice, ecPerBlock));
        }

        const out = [];
        const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
        for (let i = 0; i < maxDataLen; i++) {
            for (let b = 0; b < blocks; b++) {
                if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
            }
        }
        for (let i = 0; i < ecPerBlock; i++) {
            for (let b = 0; b < blocks; b++) {
                out.push(ecBlocks[b][i]);
            }
        }
        return out;
    }

    function buildMatrix(versionInfo, codewords) {
        const size = versionInfo[1];
        const align = versionInfo[5];
        // -1 = empty, 0 = light, 1 = dark; reserved matrix tracks function patterns
        const mat = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
        const reserved = Array.from({ length: size }, () => new Uint8Array(size));

        const setFn = (r, c, val) => {
            if (r >= 0 && r < size && c >= 0 && c < size) {
                mat[r][c] = val ? 1 : 0;
                reserved[r][c] = 1;
            }
        };

        const placeFinder = (row, col) => {
            for (let r = -1; r <= 7; r++) {
                for (let c = -1; c <= 7; c++) {
                    const rr = row + r;
                    const cc = col + c;
                    if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
                    const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6);
                    const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
                    setFn(rr, cc, inOuter || inInner);
                }
            }
        };

        placeFinder(0, 0);
        placeFinder(0, size - 7);
        placeFinder(size - 7, 0);

        // Timing patterns
        for (let i = 8; i < size - 8; i++) {
            setFn(6, i, i % 2 === 0);
            setFn(i, 6, i % 2 === 0);
        }

        // Alignment patterns
        for (const r of align) {
            for (const c of align) {
                if (reserved[r][c]) continue;
                for (let dr = -2; dr <= 2; dr++) {
                    for (let dc = -2; dc <= 2; dc++) {
                        const isDark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
                        setFn(r + dr, c + dc, isDark);
                    }
                }
            }
        }

        // Dark module
        setFn(size - 8, 8, 1);

        // Reserve format info cells
        for (let i = 0; i < 9; i++) {
            if (i !== 6) {
                reserved[8][i] = 1;
                reserved[i][8] = 1;
            }
        }
        for (let i = 0; i < 8; i++) {
            reserved[8][size - 1 - i] = 1;
            if (i < 7) reserved[size - 1 - i][8] = 1;
        }

        // Place data bits (zigzag) with mask 0 ((r + c) % 2 === 0)
        const bitStream = [];
        for (const cw of codewords) {
            for (let b = 7; b >= 0; b--) bitStream.push((cw >> b) & 1);
        }

        let bitIdx = 0;
        let up = true;
        for (let col = size - 1; col > 0; col -= 2) {
            if (col === 6) col--;
            for (let rowStep = 0; rowStep < size; rowStep++) {
                const r = up ? size - 1 - rowStep : rowStep;
                for (let dc = 0; dc < 2; dc++) {
                    const c = col - dc;
                    if (reserved[r][c]) continue;
                    const bit = bitIdx < bitStream.length ? bitStream[bitIdx++] : 0;
                    const mask = (r + c) % 2 === 0 ? 1 : 0;
                    mat[r][c] = bit ^ mask;
                }
            }
            up = !up;
        }

        // Format information for ECC M (00) + Mask 0 (000) -> 5-bit data 00000 -> BCH + XOR 101010000010010 = 0x5412
        const fmt = 0x5412;
        for (let i = 0; i < 6; i++) {
            const b = (fmt >> i) & 1;
            mat[8][size - 1 - i] = b;
            mat[i][8] = b;
        }
        mat[8][size - 7] = (fmt >> 6) & 1;
        mat[7][8] = (fmt >> 6) & 1;
        mat[8][size - 8] = (fmt >> 7) & 1;
        mat[8][8] = (fmt >> 7) & 1;
        mat[8][7] = (fmt >> 8) & 1;
        mat[8][5] = (fmt >> 9) & 1;
        mat[8][4] = (fmt >> 10) & 1;
        mat[8][3] = (fmt >> 11) & 1;
        mat[8][2] = (fmt >> 12) & 1;
        mat[8][1] = (fmt >> 13) & 1;
        mat[8][0] = (fmt >> 14) & 1;
        for (let i = 8; i < 15; i++) {
            mat[size - 15 + i][8] = (fmt >> i) & 1;
        }

        return mat;
    }

    function renderQrSvg(text, pixelSize) {
        const encoder = new TextEncoder();
        const bytes = encoder.encode(String(text || ""));
        const vInfo = chooseVersion(bytes.length);
        const data = encodeData(bytes, vInfo[2]);
        const codewords = interleaveBlocks(data, vInfo);
        const mat = buildMatrix(vInfo, codewords);
        const n = mat.length;
        const quiet = 3;
        const dim = n + quiet * 2;
        const sizePx = pixelSize || 180;

        let paths = "";
        for (let r = 0; r < n; r++) {
            for (let c = 0; c < n; c++) {
                if (mat[r][c] === 1) {
                    paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
                }
            }
        }

        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${paths}" fill="#111827"/></svg>`;
    }

    global.CampusQR = {
        renderSvg: renderQrSvg
    };
})(window);
