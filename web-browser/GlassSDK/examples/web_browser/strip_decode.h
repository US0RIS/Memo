/* Decoder for page strips: 4-bit gray pictures up to 600 wide, coded losslessly with an
 * adaptive range coder. Contexts come from the pixels to the left and above, which suits
 * text on a plain background. Encoder: PhoneSDK/examples/web-browser/strip.js */
#ifndef STRIP_DECODE_H
#define STRIP_DECODE_H
#include <stdbool.h>
#include <stdint.h>
#define STRIP_MAX_WIDTH 600U
#define STRIP_LEFT 2U
#define STRIP_UP (STRIP_LEFT + 128U)
#define STRIP_THIRD (STRIP_UP + 512U)
#define STRIP_TREE (STRIP_THIRD + 32U)
#define STRIP_CONTEXTS (STRIP_TREE + 128U)

typedef struct {
    const uint8_t *in, *end;
    uint32_t range, code, over;
    uint16_t p[STRIP_CONTEXTS];
    /* The row above and the current one, with two zero pixels before and one after. */
    uint8_t rows[2][STRIP_MAX_WIDTH + 3U];
} strip_t;

static uint32_t strip_bit(strip_t *s, uint32_t context)
{
    const uint32_t p = s->p[context], bound = (s->range >> 12) * p;
    uint32_t bit;
    if (s->code < bound) { s->range = bound; s->p[context] = (uint16_t)(p + ((4096U - p) >> 4)); bit = 0; }
    else { s->code -= bound; s->range -= bound; s->p[context] = (uint16_t)(p - (p >> 4)); bit = 1; }
    while (s->range < (UINT32_C(1) << 24)) {
        s->range <<= 8; s->code <<= 8;
        if (s->in < s->end) s->code |= *s->in++; else s->over++;
    }
    return bit;
}

/* Writes packed rows (even x in the high nibble). Returns false if the data is damaged. */
static bool strip_decode(strip_t *s, const uint8_t *data, uint32_t length, uint8_t *out, uint32_t width, uint32_t height)
{
    const uint32_t stride = (width + 1U) / 2U;
    uint32_t last = 0;
    if (length < 4U || width == 0U || width > STRIP_MAX_WIDTH) return false;
    s->in = data; s->end = data + length; s->range = UINT32_MAX; s->code = 0; s->over = 0;
    for (uint32_t i = 0; i < 4U; ++i) s->code = s->code << 8 | *s->in++;
    for (uint32_t i = 0; i < STRIP_CONTEXTS; ++i) s->p[i] = 2048U;
    for (uint32_t i = 0; i < width + 3U; ++i) s->rows[0][i] = s->rows[1][i] = 0;
    for (uint32_t y = 0; y < height; ++y, out += stride) {
        uint8_t *row = s->rows[y & 1U] + 2;
        const uint8_t *above = s->rows[(y & 1U) ^ 1U] + 2;
        if ((last = strip_bit(s, last)) != 0U) {
            for (uint32_t x = 0; x < width; ++x) row[x] = above[x];
        } else for (uint32_t x = 0; x < width; ++x) {
            const uint32_t w = row[(int32_t)x - 1], n = above[x], nw = above[(int32_t)x - 1], ne = above[x + 1U], ww = row[(int32_t)x - 2];
            const uint32_t c = (w == n ? 1U : 0U) | (w == nw ? 2U : 0U) | (n == ne ? 4U : 0U) | (n == nw ? 8U : 0U) | (w == ww ? 16U : 0U);
            uint32_t v;
            if (w == n ? strip_bit(s, STRIP_LEFT + c * 4U + (w >> 2)) : strip_bit(s, STRIP_UP + c * 16U + (w >> 2) * 4U + (n >> 2))) v = n;
            else if (w != n && strip_bit(s, STRIP_THIRD + c)) v = w;
            else {
                const uint32_t tree = STRIP_TREE + ((w + n) >> 2) * 16U;
                v = 1;
                for (uint32_t i = 0; i < 4U; ++i) v = v << 1 | strip_bit(s, tree + v);
                v &= 15U;
            }
            row[x] = (uint8_t)v;
        }
        for (uint32_t x = 0; x + 1U < width; x += 2U) out[x >> 1] = (uint8_t)(row[x] << 4 | row[x + 1U]);
        if ((width & 1U) != 0U) out[width >> 1] = (uint8_t)(row[width - 1U] << 4);
        if (s->over > 4U) return false;
    }
    return true;
}
#endif
