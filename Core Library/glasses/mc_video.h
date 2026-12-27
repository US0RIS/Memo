#ifndef GSV_DECODE_H
#define GSV_DECODE_H

/* GSV2 video decoder. Format and encoder: phone/compression/video.js;
 * both sides must do the same arithmetic. The picture has 8 bits per pixel and is
 * dithered to 16 levels only while it is drawn.
 *
 * The picture is kept once, as bands of 16 rows. Three spare bands hold what later
 * rows may still predict from, which is why vectors reach at most 31 rows up.
 * The input is untrusted: reads stop at the end, vectors and sizes are checked. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define GSV_MAX_WIDTH 512U
#define GSV_MAX_BANDS 22U
#define GSV_SPARE 3U
#define GSV_BW (GSV_MAX_WIDTH / 8U)
/* Estimated RV32 instructions, see gsv_row. */
enum { GSV_WORK_BYTE = 670, GSV_WORK_MOVED = 8200, GSV_WORK_BLOCK = 700 };
enum { GSV_C_SKIP = 0, GSV_C_STAY = 3, GSV_C_INTRA = 4, GSV_C_SPLIT = 7, GSV_C_CBP = 8, GSV_C_SMALL = 11, GSV_C_WAY = 14,
       GSV_C_PART = 18, GSV_C_FINE = 20, GSV_C_MVD = 21, GSV_C_COEF = 49, GSV_LAST = 0, GSV_SIG = 64, GSV_GT1 = 82, GSV_GT2 = 88,
       GSV_REST = 94, GSV_SPAN = 104, GSV_CONTEXTS = GSV_C_COEF + 3 * GSV_SPAN };

/* Decoding is the hot path and small: speed matters more than size here. */
#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC push_options
#pragma GCC optimize("O2", "no-tree-loop-distribute-patterns") /* there is no libc for memset */
#endif
typedef uint32_t __attribute__((may_alias)) gsv_word_t; /* moves four pixels */

typedef struct { int16_t x, y; uint8_t kind; } gsv_info_t; /* kind: 0 nothing coded, 1 coded, 2 intra */

typedef struct { const uint8_t *in, *end; uint32_t range, code; } gsv_range_t;

typedef struct {
    uint16_t width, height; /* padded to 16 */
    uint8_t *band[GSV_MAX_BANDS], *spare[GSV_SPARE]; /* set by the caller, aligned to 4 */
    gsv_range_t range;
    bool bad;
    uint16_t fast[GSV_CONTEXTS], slow[GSV_CONTEXTS];
    /* one row of macroblocks and the row above it */
    gsv_info_t info[3][GSV_BW];
    uint8_t skipped[GSV_BW / 2U], quant[2][GSV_BW / 2U];
    const uint8_t *old[2]; /* previous picture, one and two bands up */
    uint32_t row;
    bool key;
    uint8_t coarse, fine; /* quantisers of this frame */
    uint32_t moved; /* macroblocks changed in this row */
    uint32_t changed[GSV_MAX_BANDS]; /* macroblocks changed since they were drawn, one bit each */
    int32_t coef[64]; /* all zero between blocks */
    uint8_t pred[256] __attribute__((aligned(4))), edge[24 * 19];
} gsv_t;

static const uint16_t gsv_step[48] = {
    32, 36, 40, 45, 51, 57, 64, 72, 81, 91, 102, 114, 128, 144, 161, 181, 203, 228, 256, 287, 323, 362, 406, 456, 512, 575, 645, 724, 813, 912, 1024, 1149, 1290, 1448, 1625, 1825, 2048, 2299, 2580, 2896, 3251, 3649, 4096, 4598, 5161, 5793, 6502, 7298};
static const uint8_t gsv_scan8[64] = {
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63};
static const uint8_t gsv_scan4[16] = {0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15};
static const uint8_t gsv_start[GSV_CONTEXTS] = {
    157, 101, 48, 128, 184, 131, 127, 185, 148, 106, 110, 127, 149, 128, 136, 99, 144, 115, 134, 63,
    128, 108, 156, 130, 128, 127, 129, 129, 128, 128, 128, 128, 128, 128, 128, 121, 153, 133, 129, 128,
    129, 128, 128, 128, 128, 128, 128, 128, 128, 128, 168, 157, 139, 152, 129, 138, 129, 143, 129, 122,
    128, 130, 127, 128, 128, 130, 135, 129, 127, 127, 131, 126, 131, 124, 130, 128, 128, 128, 128, 128,
    128, 134, 128, 128, 130, 127, 129, 129, 128, 128, 128, 128, 128, 128, 125, 131, 128, 128, 125, 129,
    128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 132, 136, 128, 144, 149, 134, 157,
    158, 132, 186, 166, 136, 194, 158, 134, 178, 156, 131, 190, 133, 131, 175, 132, 129, 137, 131, 129,
    132, 130, 129, 131, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 177, 159, 140, 147, 132, 145,
    127, 142, 136, 120, 131, 136, 128, 132, 124, 130, 137, 132, 126, 123, 136, 122, 132, 119, 131, 128,
    128, 131, 128, 128, 125, 134, 135, 122, 131, 126, 131, 131, 129, 126, 128, 129, 126, 129, 122, 133,
    129, 128, 117, 127, 131, 127, 130, 127, 127, 130, 127, 128, 128, 128, 128, 128, 127, 114, 96, 86,
    130, 115, 94, 154, 133, 103, 182, 145, 115, 199, 157, 133, 197, 167, 135, 205, 152, 110, 174, 130,
    83, 167, 143, 110, 148, 129, 89, 102, 132, 153, 142, 133, 130, 128, 128, 128, 128, 128, 162, 150,
    148, 131, 136, 154, 135, 157, 130, 127, 142, 105, 129, 139, 125, 128, 128, 128, 128, 128, 128, 128,
    128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
    128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
    128, 127, 111, 62, 147, 136, 90, 167, 150, 118, 178, 170, 120, 139, 162, 123, 128, 128, 128, 224,
    133, 107, 213, 112, 57, 172, 135, 117, 152, 115, 67, 106, 127, 153, 158, 136, 132, 128, 128, 128,
    128};
static const uint8_t gsv_taps[4][4] = {{0, 64, 0, 0}, {4, 54, 16, 2}, {4, 36, 36, 4}, {2, 16, 54, 4}}; /* - + + - */

static inline uint8_t gsv_clip(int32_t v) { return (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v); }
static inline int32_t gsv_abs(int32_t v) { return v < 0 ? -v : v; }
static inline int32_t gsv_clamp(int32_t v, int32_t lo, int32_t hi) { return v < lo ? lo : v > hi ? hi : v; }

/* ---- range decoder ---- */
#define GSV_INLINE static inline __attribute__((always_inline))
GSV_INLINE void gsv_fill(gsv_range_t *r)
{
    while (r->range < 0x1000000U) {
        r->range <<= 8;
        r->code = r->code << 8 | (r->in < r->end ? *r->in : 0U);
        ++r->in; /* zeros follow the end; the frame check notices a cut */
    }
}
GSV_INLINE uint32_t gsv_take(gsv_t *g, gsv_range_t *r, uint32_t c)
{
    const uint32_t f = g->fast[c], s = g->slow[c], bound = (r->range >> 12) * ((f + s) >> 4 | 1U);
    uint32_t v;
    if (r->code < bound) { r->range = bound; g->fast[c] = (uint16_t)(f + ((32768U - f) >> 4)); g->slow[c] = (uint16_t)(s + ((32768U - s) >> 7)); v = 0; }
    else { r->code -= bound; r->range -= bound; g->fast[c] = (uint16_t)(f - (f >> 4)); g->slow[c] = (uint16_t)(s - (s >> 7)); v = 1; }
    gsv_fill(r);
    return v;
}
GSV_INLINE uint32_t gsv_take_raw(gsv_range_t *r)
{
    uint32_t v = 0;
    r->range >>= 1;
    if (r->code >= r->range) { r->code -= r->range; v = 1; }
    gsv_fill(r);
    return v;
}
static uint32_t gsv_bit(gsv_t *g, uint32_t c) { return gsv_take(g, &g->range, c); }
static uint32_t gsv_raw(gsv_t *g) { return gsv_take_raw(&g->range); }
static uint32_t gsv_golomb(gsv_t *g, uint32_t base, uint32_t contexts)
{
    uint32_t n = 0, v = 1;
    while (gsv_bit(g, base + (n < contexts ? n : contexts - 1U)) != 0U) if (++n > 12U) { g->bad = true; return 0; }
    while (n-- != 0U) v = v << 1 | gsv_raw(g);
    return v - 1U;
}

/* ---- prediction ---- */
static const uint8_t *gsv_old_row(const gsv_t *g, int32_t y)
{
    const uint32_t line = (uint32_t)gsv_clamp(y, 0, g->height - 1), b = line >> 4;
    const uint8_t *band = b >= g->row ? g->band[b] : g->old[g->row - b - 1U];
    return band + (line & 15U) * g->width;
}
static inline void gsv_copy16(uint8_t *to, uint32_t to_step, const uint8_t *from, uint32_t from_step)
{
    for (uint32_t j = 0; j < 16U; ++j, to += to_step, from += from_step) {
        gsv_word_t *d = (gsv_word_t *)(void *)to;
        const gsv_word_t *s = (const gsv_word_t *)(const void *)from;
        d[0] = s[0]; d[1] = s[1]; d[2] = s[2]; d[3] = s[3];
    }
}
/* Four pixels from any address, with aligned reads of the words they are in. */
GSV_INLINE uint32_t gsv_four(const uint8_t *p)
{
    const uint32_t a = (uint32_t)((uintptr_t)p & 3U) * 8U;
    const gsv_word_t *w = (const gsv_word_t *)(const void *)(p - a / 8U);
    return a == 0U ? w[0] : w[0] >> a | w[1] << (32U - a);
}
/* Interpolates two pixels at once, in the halves of a word. The sum is kept
 * positive with an offset of 32; results outside 0..255 are rare. */
#define GSV_PAIR 0x00FF00FFU
GSV_INLINE uint32_t gsv_mix(uint32_t a, uint32_t b, uint32_t c, uint32_t d, const uint32_t h[4])
{
    const uint32_t u = ((b * h[1] + c * h[2] + 0x08200820U - a * h[0] - d * h[3]) >> 6 & 0x03FF03FFU) + 0x00E000E0U;
    if ((u & 0x03000300U) == 0x01000100U) return u & GSV_PAIR;
    return (uint32_t)gsv_clip((int32_t)(u & 0xFFFFU) - 256) | (uint32_t)gsv_clip((int32_t)(u >> 16) - 256) << 16;
}
static void gsv_predict(gsv_t *g, uint32_t at, int32_t x0, int32_t y0, int32_t n, int32_t mx, int32_t my)
{
    const int32_t x = x0 + (mx >> 2), y = y0 + (my >> 2), last = g->width - 1;
    const uint32_t fx = (uint32_t)mx & 3U, fy = (uint32_t)my & 3U;
    const bool inside = x >= 1 && x + n + 3 <= g->width;
    const int32_t first = fy != 0U && fx == 0U ? -1 : 0, rows = fy == 0U ? n : fx == 0U ? n + 3 : n + 1;
    const uint8_t *k = gsv_taps[fx != 0U ? fx : fy], *row[19];
    const uint32_t h[4] = {k[0], k[1], k[2], k[3]};
    uint8_t *o = g->pred + at;
    for (int32_t j = 0; j < rows; ++j) {
        const uint8_t *p = gsv_old_row(g, y + first + j);
        if (inside) row[j] = p + x;
        else {
            uint8_t *e = g->edge + j * 24;
            for (int32_t i = 0; i < n + 4; ++i) e[i] = p[gsv_clamp(x + i - 1, 0, last)];
            row[j] = e + 1;
        }
    }
    if (fx == 0U && fy == 0U) {
        for (int32_t j = 0; j < n; ++j, o += 16) for (int32_t i = 0; i < n; i += 4) *(gsv_word_t *)(void *)(o + i) = gsv_four(row[j] + i);
    } else if (fy == 0U) {
        for (int32_t j = 0; j < n; ++j, o += 16) {
            const uint8_t *p = row[j];
            for (int32_t i = 0; i < n; i += 4, p += 4) {
                const uint32_t a = gsv_four(p - 1), b = gsv_four(p + 1), v4 = gsv_four(p + 3) & GSV_PAIR;
                const uint32_t v0 = a & GSV_PAIR, v1 = a >> 8 & GSV_PAIR, v2 = b & GSV_PAIR, v3 = b >> 8 & GSV_PAIR;
                *(gsv_word_t *)(void *)(o + i) = gsv_mix(v0, v1, v2, v3, h) | gsv_mix(v1, v2, v3, v4, h) << 8;
            }
        }
    } else if (fx == 0U) {
        for (int32_t i = 0; i < n; i += 4) {
            uint32_t a = gsv_four(row[0] + i), b = gsv_four(row[1] + i), c = gsv_four(row[2] + i);
            uint32_t a1 = a >> 8 & GSV_PAIR, b1 = b >> 8 & GSV_PAIR, c1 = c >> 8 & GSV_PAIR;
            uint8_t *to = o + i;
            a &= GSV_PAIR; b &= GSV_PAIR; c &= GSV_PAIR;
            for (int32_t j = 3; j < n + 3; ++j, to += 16) {
                const uint32_t w = gsv_four(row[j] + i), d = w & GSV_PAIR, d1 = w >> 8 & GSV_PAIR;
                *(gsv_word_t *)(void *)to = gsv_mix(a, b, c, d, h) | gsv_mix(a1, b1, c1, d1, h) << 8;
                a = b; b = c; c = d; a1 = b1; b1 = c1; c1 = d1;
            }
        }
    } else { /* bilinear, never out of range */
        for (int32_t i = 0; i < n; i += 4) {
            uint8_t *to = o + i;
            uint32_t e0 = 0, o0 = 0;
            for (int32_t j = 0; j <= n; ++j) {
                const uint32_t a = gsv_four(row[j] + i), b = gsv_four(row[j] + i + 1);
                const uint32_t e1 = (a & GSV_PAIR) * (4U - fx) + (b & GSV_PAIR) * fx, o1 = (a >> 8 & GSV_PAIR) * (4U - fx) + (b >> 8 & GSV_PAIR) * fx;
                if (j != 0) {
                    *(gsv_word_t *)(void *)to = ((e0 * (4U - fy) + e1 * fy + 0x00080008U) >> 4 & GSV_PAIR) | ((o0 * (4U - fy) + o1 * fy + 0x00080008U) >> 4 & GSV_PAIR) << 8;
                    to += 16;
                }
                e0 = e1; o0 = o1;
            }
        }
    }
}
/* Intra prediction reads the picture being made: above may lie in the band before. */
static void gsv_intra(gsv_t *g, uint32_t at, const uint8_t *cur, const uint8_t *above, bool left, uint32_t way)
{
    const uint32_t w = g->width;
    uint8_t top[8], side[8];
    const int32_t corner = left && above != NULL ? above[-1] : 128;
    int32_t dc = 128;
    for (uint32_t i = 0; i < 8U; ++i) { top[i] = above != NULL ? above[i] : 128U; side[i] = left ? cur[(int32_t)(i * w) - 1] : 128U; }
    if (above != NULL || left) {
        dc = 8;
        for (uint32_t i = 0; i < 8U; ++i) dc += (above != NULL ? top[i] : side[i]) + (left ? side[i] : top[i]);
        dc >>= 4;
    }
    for (int32_t y = 0; y < 8; ++y) {
        uint8_t *o = g->pred + at + (uint32_t)y * 16U;
        for (int32_t x = 0; x < 8; ++x)
            o[x] = (uint8_t)(way == 0U ? dc : way == 1U ? top[x] : way == 2U ? side[y] : way == 3U ? gsv_clip(top[x] + side[y] - corner) :
                ((7 - x) * side[y] + (x + 1) * top[7] + (7 - y) * top[x] + (y + 1) * side[7] + 8) >> 4);
    }
}

/* ---- residual ---- */
static void gsv_line8(const int32_t *s, uint32_t d, int32_t half, uint32_t shift, int32_t *o)
{
    const int32_t a = s[0], b = s[d], c = s[2U * d], e = s[3U * d], f = s[4U * d], i = s[5U * d], k = s[6U * d], l = s[7U * d];
    const int32_t p = 64 * (a + f) + half, q = 64 * (a - f) + half, r = 83 * c + 36 * k, t = 36 * c - 83 * k;
    const int32_t e0 = p + r, e3 = p - r, e1 = q + t, e2 = q - t;
    const int32_t o0 = 89 * b + 75 * e + 50 * i + 18 * l, o1 = 75 * b - 18 * e - 89 * i - 50 * l;
    const int32_t o2 = 50 * b - 89 * e + 18 * i + 75 * l, o3 = 18 * b - 50 * e + 75 * i - 89 * l;
    o[0] = (e0 + o0) >> shift; o[7U * d] = (e0 - o0) >> shift; o[d] = (e1 + o1) >> shift; o[6U * d] = (e1 - o1) >> shift;
    o[2U * d] = (e2 + o2) >> shift; o[5U * d] = (e2 - o2) >> shift; o[3U * d] = (e3 + o3) >> shift; o[4U * d] = (e3 - o3) >> shift;
}
static void gsv_line4(const int32_t *s, uint32_t d, int32_t half, uint32_t shift, int32_t *o)
{
    const int32_t a = s[0], b = s[d], c = s[2U * d], e = s[3U * d];
    const int32_t p = 64 * (a + c) + half, q = 64 * (a - c) + half, r = 83 * b + 36 * e, t = 36 * b - 83 * e;
    o[0] = (p + r) >> shift; o[3U * d] = (p - r) >> shift; o[d] = (q + t) >> shift; o[2U * d] = (q - t) >> shift;
}
/* Reads the levels of one n x n block and adds the result to the prediction. */
static void gsv_block(gsv_t *g, uint32_t at, uint32_t n, uint32_t type, uint32_t step)
{
    const uint32_t base = GSV_C_COEF + type * GSV_SPAN, depth = n == 8U ? 6U : 4U;
    const uint8_t *scan = n == 8U ? gsv_scan8 : gsv_scan4;
    int32_t *k = g->coef;
    gsv_range_t range = g->range; /* a local copy stays in registers */
    uint32_t last = 1, near = 0, big = 0, columns = 0;
    for (uint32_t i = 0; i < depth; ++i) last = last << 1 | gsv_take(g, &range, base + GSV_LAST + last);
    last -= 1U << depth;
    for (uint32_t i = last + 1U; i-- != 0U;) {
        uint32_t on = 1, level = 1, c;
        if (i < last) {
            const uint32_t bucket = n == 8U ? (i < 1U ? 0U : i < 3U ? 1U : i < 6U ? 2U : i < 15U ? 3U : i < 28U ? 4U : 5U)
                                            : (i < 1U ? 0U : i < 3U ? 1U : i < 6U ? 2U : i < 10U ? 3U : 4U);
            on = gsv_take(g, &range, base + GSV_SIG + bucket * 3U + (near & 1U) + (near >> 1 & 1U));
        }
        near = near << 1 | on;
        if (on == 0U) continue;
        c = (big < 2U ? big : 2U) + (i < 3U ? 3U : 0U);
        if (gsv_take(g, &range, base + GSV_GT1 + c) != 0U) {
            ++big; level = 2;
            if (gsv_take(g, &range, base + GSV_GT2 + c) != 0U) { g->range = range; level = 3U + gsv_golomb(g, base + GSV_REST, 10U); range = g->range; }
        }
        {
            const uint32_t p = scan[i], u = p % n, w = 16U + (u + p / n) * (n == 4U ? 2U : 1U);
            int32_t v;
            if (level > 2047U) { g->bad = true; level = 0; }
            v = (int32_t)(level * (step * w >> 4));
            if (gsv_take_raw(&range) != 0U) { v = -v; if (v < -32768) v = -32768; }
            else if (v > 32767) v = 32767;
            k[p] = v; columns |= 1U << u;
        }
    }
    g->range = range;
    for (uint32_t c = 0; c < n; ++c) if ((columns >> c & 1U) != 0U) {
        if (n == 8U) gsv_line8(k + c, 8U, 64, 7U, k + c); else gsv_line4(k + c, 4U, 64, 7U, k + c);
    }
    for (uint32_t j = 0; j < n; ++j) {
        uint8_t *o = g->pred + at + j * 16U;
        int32_t *line = k + j * n;
        if ((columns & ~1U) == 0U) { /* only the first column: a flat line */
            const int32_t flat = (64 * line[0] + (n == 8U ? 1024 : 512)) >> (n == 8U ? 11 : 10);
            if (flat != 0) for (uint32_t i = 0; i < n; ++i) o[i] = gsv_clip(o[i] + flat);
            line[0] = 0;
            continue;
        }
        if (n == 8U) gsv_line8(line, 1U, 1024, 11U, line); else gsv_line4(line, 1U, 512, 10U, line);
        for (uint32_t i = 0; i < n; ++i) { o[i] = gsv_clip(o[i] + line[i]); line[i] = 0; }
    }
}
static void gsv_quarter(gsv_t *g, uint32_t at, uint32_t type, uint32_t step)
{
    if (gsv_bit(g, GSV_C_SMALL + type) == 0U) { gsv_block(g, at, 8U, type, step); return; }
    for (uint32_t i = 0; i < 4U; ++i)
        if (gsv_bit(g, GSV_C_PART + type) != 0U) gsv_block(g, at + (i >> 1) * 64U + (i & 1U) * 4U, 4U, 2U, step);
}

/* ---- deblocking ---- */
static inline uint32_t gsv_strength(const gsv_info_t *a, const gsv_info_t *b)
{
    if (a->kind == 2U || b->kind == 2U) return 2;
    return a->kind != 0U || b->kind != 0U || gsv_abs(a->x - b->x) >= 4 || gsv_abs(a->y - b->y) >= 4 ? 1 : 0;
}
/* Eight samples of one edge. p points at the last sample before it, going back by
 * back; q at the first after it, going on by on. */
static void gsv_edge(uint8_t *p, uint8_t *q, int32_t d, int32_t along, uint32_t strength, uint32_t quant)
{
    const int32_t step = gsv_step[quant] >> 3, alpha = step * 2 < 80 ? step * 2 : 80, beta = 2 + (step >> 2) < 18 ? 2 + (step >> 2) : 18;
    const int32_t t = (1 + (step >> 3)) * (int32_t)strength;
    for (uint32_t i = 0; i < 8U; ++i, p += along, q += along) {
        const int32_t p0 = p[0], q0 = q[0], p1 = p[-d], q1 = q[d];
        int32_t p2, q2, v;
        if (gsv_abs(p0 - q0) >= alpha || gsv_abs(p1 - p0) >= beta || gsv_abs(q1 - q0) >= beta) continue;
        p2 = p[-2 * d]; q2 = q[2 * d];
        if (strength == 2U && gsv_abs(p2 - p0) < beta && gsv_abs(q2 - q0) < beta) {
            p[0] = (uint8_t)((p2 + 2 * p1 + 2 * p0 + 2 * q0 + q1 + 4) >> 3); q[0] = (uint8_t)((q2 + 2 * q1 + 2 * q0 + 2 * p0 + p1 + 4) >> 3);
            p[-d] = (uint8_t)((p2 + p1 + p0 + q0 + 2) >> 2); q[d] = (uint8_t)((q2 + q1 + q0 + p0 + 2) >> 2);
            continue;
        }
        v = gsv_clamp(((q0 - p0) * 4 + (p1 - q1) + 4) >> 3, -t, t);
        p[0] = gsv_clip(p0 + v); q[0] = gsv_clip(q0 - v);
    }
}
static void gsv_deblock(gsv_t *g, uint8_t *cur, uint8_t *above)
{
    const uint32_t w = g->width, bw = w / 8U;
    const uint8_t *here = g->quant[1], *up = g->quant[0];
    for (uint32_t r = 0; r < 2U; ++r) for (uint32_t x = 1; x < bw; ++x) {
        const uint32_t s = gsv_strength(&g->info[r + 1U][x - 1U], &g->info[r + 1U][x]);
        const uint32_t a = here[(x - 1U) >> 1], b = here[x >> 1];
        uint8_t *q = cur + r * 8U * w + x * 8U;
        if (s != 0U) gsv_edge(q - 1, q, 1, (int32_t)w, s, a < b ? a : b);
    }
    for (uint32_t r = above != NULL ? 0U : 1U; r < 2U; ++r) for (uint32_t x = 0; x < bw; ++x) {
        const uint32_t s = gsv_strength(&g->info[r][x], &g->info[r + 1U][x]);
        const uint32_t a = r != 0U ? here[x >> 1] : up[x >> 1], b = here[x >> 1];
        uint8_t *q = cur + r * 8U * w + x * 8U, *p = r != 0U ? q - w : above + 15U * w + x * 8U;
        if (s != 0U) gsv_edge(p, q, (int32_t)w, 1, s, a < b ? a : b);
    }
}

/* ---- frame ---- */
static inline int32_t gsv_median(int32_t a, int32_t b, int32_t c) { return a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b); }
static void gsv_predictor(const gsv_t *g, uint32_t x, int32_t *px, int32_t *py)
{
    static const gsv_info_t none = {0, 0, 0};
    const gsv_info_t *a = x != 0U ? &g->info[1][x - 1U] : &none, *b, *c;
    if (g->row == 0U) { *px = a->x; *py = a->y; }
    else {
        b = &g->info[0][x]; c = &g->info[0][x + 1U]; /* macroblocks start at even x */
        *px = gsv_median(a->x, b->x, c->x); *py = gsv_median(a->y, b->y, c->y);
    }
    *py = gsv_clamp(*py, -124, 124);
}
static bool gsv_vector(gsv_t *g, int32_t *x, int32_t *y)
{
    int32_t v = (int32_t)gsv_golomb(g, GSV_C_MVD, 13U);
    if (v != 0 && gsv_raw(g) != 0U) v = -v;
    *x += v;
    v = (int32_t)gsv_golomb(g, GSV_C_MVD + 14U, 13U);
    if (v != 0 && gsv_raw(g) != 0U) v = -v;
    *y += v;
    return !g->bad && gsv_abs(*x) <= 2048 && *y >= -124 && *y <= 2048;
}
static void gsv_note(gsv_t *g, uint32_t x, uint32_t k, int32_t mx, int32_t my, uint32_t kind)
{
    gsv_info_t *i = &g->info[1U + (k >> 1)][x + (k & 1U)];
    i->x = (int16_t)mx; i->y = (int16_t)my; i->kind = (uint8_t)kind;
}

/* Decodes one macroblock into cur. Returns 0 on bad input, 1 if nothing moved, 2 otherwise. */
static uint32_t gsv_macroblock(gsv_t *g, uint8_t *cur, const uint8_t *above, uint32_t mx, bool key, uint32_t q, uint32_t fine)
{
    const uint32_t w = g->width, x = mx * 2U;
    const int32_t x0 = (int32_t)mx * 16, y0 = (int32_t)g->row * 16;
    uint8_t *to = cur + x0;
    int32_t px, py;
    bool intra = key;
    g->quant[1][mx] = (uint8_t)q;
    if (!key) {
        const uint32_t skip = gsv_bit(g, GSV_C_SKIP + (mx != 0U ? g->skipped[mx - 1U] : 0U) + (g->row != 0U ? g->skipped[mx] : 0U));
        uint32_t c = GSV_C_INTRA;
        gsv_predictor(g, x, &px, &py);
        g->skipped[mx] = (uint8_t)skip;
        if (skip != 0U) {
            const bool follow = (px != 0 || py != 0) && gsv_bit(g, GSV_C_STAY) != 0U;
            if (!follow) {
                const uint8_t *from = g->band[g->row] + x0;
                px = py = 0;
                gsv_copy16(to, w, from, w);
            } else gsv_predict(g, 0, x0, y0, 16, px, py);
            for (uint32_t k = 0; k < 4U; ++k) gsv_note(g, x, k, px, py, 0);
            if (!follow) return 1;
            goto copy;
        }
        if (mx != 0U && g->info[1][x - 1U].kind == 2U) ++c;
        if (g->row != 0U && g->info[0][x].kind == 2U) ++c;
        if (fine != q && gsv_bit(g, GSV_C_FINE) != 0U) { q = fine; g->quant[1][mx] = (uint8_t)q; }
        intra = gsv_bit(g, c) != 0U;
    } else g->skipped[mx] = 0;
    {
        const uint32_t step = gsv_step[q];
        uint8_t ways[4];
        uint32_t seen = 0;
        if (intra) {
            for (uint32_t k = 0; k < 4U; ++k) {
                uint32_t v = 0;
                while (v < 4U && gsv_bit(g, GSV_C_WAY + v) != 0U) ++v;
                ways[k] = (uint8_t)v; gsv_note(g, x, k, 0, 0, 2);
            }
        } else if (gsv_bit(g, GSV_C_SPLIT) == 0U) {
            if (!gsv_vector(g, &px, &py)) return 0;
            gsv_predict(g, 0, x0, y0, 16, px, py);
            for (uint32_t k = 0; k < 4U; ++k) gsv_note(g, x, k, px, py, 0);
        } else for (uint32_t k = 0; k < 4U; ++k) {
            if (!gsv_vector(g, &px, &py)) return 0;
            gsv_predict(g, (k >> 1) * 128U + (k & 1U) * 8U, x0 + (int32_t)(k & 1U) * 8, y0 + (int32_t)(k >> 1) * 8, 8, px, py);
            gsv_note(g, x, k, px, py, 0);
        }
        for (uint32_t k = 0; k < 4U; ++k) {
            const uint32_t at = (k >> 1) * 128U + (k & 1U) * 8U, on = gsv_bit(g, GSV_C_CBP + (seen < 2U ? seen : 2U));
            uint8_t *d = to + (k >> 1) * 8U * w + (k & 1U) * 8U;
            if (intra) gsv_intra(g, at, d, k >= 2U ? d - w : above != NULL ? above + 15U * w + x0 + (k & 1U) * 8U : NULL, mx != 0U || (k & 1U) != 0U, ways[k]);
            if (on != 0U) {
                ++seen; gsv_quarter(g, at, intra ? 1U : 0U, step);
                if (!intra) g->info[1U + (k >> 1)][x + (k & 1U)].kind = 1;
            }
            if (g->bad) return 0;
            if (intra) for (uint32_t j = 0; j < 8U; ++j, d += w) for (uint32_t i = 0; i < 8U; ++i) d[i] = g->pred[at + j * 16U + i];
        }
        if (intra) return 2;
    }
copy:
    gsv_copy16(to, w, g->pred, 16U);
    return 2;
}

/* A frame is decoded in place, one row of macroblocks at a time, so that the caller
 * can spread the work. After a refusal the picture is undefined and the caller must
 * wait for a key frame. */
typedef enum { GSV_REFUSED, GSV_STARTED, GSV_SAME } gsv_start_t;
static gsv_start_t gsv_begin(gsv_t *g, const uint8_t *data, uint32_t size, bool key)
{
    if (size == 1U && data[0] == 128U && !key) return GSV_SAME; /* the same picture again */
    if (size < 3U || data[0] >= 48U || data[1] > data[0]) return GSV_REFUSED;
    if (key) for (uint32_t i = 0; i < GSV_CONTEXTS; ++i) g->fast[i] = g->slow[i] = (uint16_t)(gsv_start[i] << 7);
    g->range.in = data + 2; g->range.end = data + size; g->range.code = 0; g->bad = false;
    for (uint32_t i = 0; i < 64U; ++i) g->coef[i] = 0; /* a refused frame may have left some */
    for (uint32_t i = 0; i < 4U; ++i) { g->range.code = g->range.code << 8 | (g->range.in < g->range.end ? *g->range.in : 0U); ++g->range.in; }
    g->range.range = 0xFFFFFFFFU;
    g->old[0] = g->old[1] = NULL; g->row = 0;
    g->key = key; g->coarse = data[0]; g->fine = data[1];
    return GSV_STARTED;
}
/* Returns the approximate work done in RV32 instructions, 0 when refused. The frame
 * is complete when row reaches the number of bands. The estimate was fitted to
 * counts of the compiled code: per byte, per changed and per unchanged macroblock. */
static uint32_t gsv_row(gsv_t *g)
{
    const uint32_t mw = g->width / 16U, bands = g->height / 16U, row = g->row;
    const uint8_t *const from = g->range.in;
    uint8_t *const cur = g->spare[0], *const before = g->band[row], *const above = row != 0U ? g->band[row - 1U] : NULL;
    g->moved = 0;
    for (uint32_t mx = 0; mx < mw; ++mx) {
        const uint32_t r = gsv_macroblock(g, cur, above, mx, g->key, g->coarse, g->fine);
        if (r == 0U) return 0;
        if (r == 2U) { g->changed[row] |= 1UL << mx; ++g->moved; }
    }
    gsv_deblock(g, cur, above);
    g->band[row] = cur;
    g->spare[0] = g->spare[1]; g->spare[1] = g->spare[2]; g->spare[2] = before;
    g->old[1] = g->old[0]; g->old[0] = before;
    for (uint32_t i = 0; i < g->width / 8U; ++i) {
        const gsv_info_t *b = &g->info[2][i];
        g->info[0][i].x = b->x; g->info[0][i].y = b->y; g->info[0][i].kind = b->kind;
    }
    for (uint32_t i = 0; i < mw; ++i) g->quant[0][i] = g->quant[1][i];
    if (++g->row == bands) {
        uint32_t end = 0;
        for (uint32_t i = 0; i < 8U; ++i) end = end << 1 | gsv_raw(g);
        if (end != 0xA5U || g->range.in > g->range.end + 5) return 0;
    }
    return (uint32_t)(g->range.in - from) * GSV_WORK_BYTE + g->moved * GSV_WORK_MOVED + mw * GSV_WORK_BLOCK;
}

/* ---- drawing ---- */
/* Ordered dithering to 16 levels, (v * 15 + threshold) >> 8. Levels that the
 * display has (multiples of 17) stay exact. Two pixels are done at once. */
#define GSV_LEVELS(v, t) (((v) * 15U + (t)) >> 8 & 0x000F000FU)
static const uint8_t gsv_bayer[4][4] = {
    {15, 143, 47, 175}, {207, 79, 239, 111}, {63, 191, 31, 159}, {255, 127, 223, 95}};

/* Draws pixels x0..x1 (multiples of 4) of one picture row in full size. */
static inline void gsv_draw(const gsv_t *g, uint16_t *d, uint32_t y, uint32_t x0, uint32_t x1)
{
    const gsv_word_t *p = (const gsv_word_t *)(const void *)(g->band[y >> 4] + (y & 15U) * g->width + x0);
    const uint8_t *t = gsv_bayer[y & 3U];
    const uint32_t te = t[0] | (uint32_t)t[2] << 16, to = t[1] | (uint32_t)t[3] << 16;
    for (uint32_t x = x0; x < x1; x += 4U) {
        const uint32_t v = *p++, r = GSV_LEVELS(v & GSV_PAIR, te) << 4 | GSV_LEVELS(v >> 8 & GSV_PAIR, to);
        *d++ = (uint16_t)(r | r >> 8);
    }
}
/* The same for one display row of a picture shown in double size. */
static inline void gsv_draw_double(const gsv_t *g, uint16_t *d, uint32_t line, uint32_t x0, uint32_t x1)
{
    const uint32_t y = line >> 1;
    const gsv_word_t *p = (const gsv_word_t *)(const void *)(g->band[y >> 4] + (y & 15U) * g->width + x0);
    const uint8_t *t = gsv_bayer[line & 3U];
    const uint32_t t0 = t[0] * 0x10001U, t1 = t[1] * 0x10001U, t2 = t[2] * 0x10001U, t3 = t[3] * 0x10001U;
    for (uint32_t x = x0; x < x1; x += 4U, d += 2) {
        const uint32_t v = *p++, e = v & GSV_PAIR, o = v >> 8 & GSV_PAIR;
        const uint32_t r = GSV_LEVELS(e, t0) << 4 | GSV_LEVELS(e, t1) | (GSV_LEVELS(o, t2) << 4 | GSV_LEVELS(o, t3)) << 8;
        d[0] = (uint16_t)r; d[1] = (uint16_t)(r >> 16);
    }
}
/* Double size, interpolated: weights 9 3 3 1 of the four nearest pixels. The sums
 * have 4 more bits, which go into the dithering without rounding. */
#define GSV_LEVELS16(v, t) (((v) * 15U + (t)) >> 12 & 0x000F000FU)
static inline void gsv_draw_smooth(const gsv_t *g, uint16_t *d, uint32_t line, uint32_t x0, uint32_t x1, uint32_t width, uint32_t height)
{
    const uint32_t y = line >> 1, near = (line & 1U) != 0U ? (y + 1U < height ? y + 1U : y) : y != 0U ? y - 1U : 0U;
    const uint8_t *row = g->band[y >> 4] + (y & 15U) * g->width, *next = g->band[near >> 4] + (near & 15U) * g->width;
    const gsv_word_t *p = (const gsv_word_t *)(const void *)(row + x0), *q = (const gsv_word_t *)(const void *)(next + x0);
    const uint8_t *t = gsv_bayer[line & 3U];
    const uint32_t t0 = t[0] * 0x100010U, t1 = t[1] * 0x100010U, t2 = t[2] * 0x100010U, t3 = t[3] * 0x100010U;
    uint32_t a = x0 != 0U ? x0 - 1U : 0U, left = 3U * row[a] + next[a], v = *p++, w = *q++;
    uint32_t e = 3U * (v & GSV_PAIR) + (w & GSV_PAIR), o = 3U * (v >> 8 & GSV_PAIR) + (w >> 8 & GSV_PAIR);
    for (uint32_t x = x0; x < x1; x += 4U, d += 2) {
        uint32_t e2, o2, r;
        if (x + 4U < width) { v = *p++; w = *q++; e2 = 3U * (v & GSV_PAIR) + (w & GSV_PAIR); o2 = 3U * (v >> 8 & GSV_PAIR) + (w >> 8 & GSV_PAIR); }
        else e2 = o2 = o >> 16; /* the last pixel repeats */
        r = GSV_LEVELS16(3U * e + (o << 16 | left), t0) << 4 | GSV_LEVELS16(3U * e + o, t1)
          | (GSV_LEVELS16(3U * o + e, t2) << 4 | GSV_LEVELS16(3U * o + (e >> 16 | e2 << 16), t3)) << 8;
        d[0] = (uint16_t)r; d[1] = (uint16_t)(r >> 16);
        left = o >> 16; e = e2; o = o2;
    }
}

#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC pop_options
#endif
#endif
