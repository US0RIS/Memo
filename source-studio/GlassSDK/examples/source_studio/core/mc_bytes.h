/* Bytes, numbers and the message frame. Phone side: phone/transport/message.js
 * version:u8 op:u8 epoch:u16 sequence:u32 body, little endian. */
#ifndef MC_BYTES_H
#define MC_BYTES_H
#include "gm_plugin.h"
#include <stdbool.h>
#include <stdint.h>
#define MC_VERSION 1U
#define MC_HEADER 8U

static inline uint16_t mc_get16(const uint8_t *p) { return (uint16_t)(p[0] | (uint16_t)p[1] << 8); }
static inline uint32_t mc_get32(const uint8_t *p) { return (uint32_t)mc_get16(p) | (uint32_t)mc_get16(p + 2) << 16; }
static inline void mc_put16(uint8_t *p, uint32_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static inline void mc_put32(uint8_t *p, uint32_t v) { mc_put16(p, v); mc_put16(p + 2, v >> 16); }
static inline int32_t mc_clamp(int32_t v, int32_t low, int32_t high) { return v < low ? low : v > high ? high : v; }

/* part * room / whole without 64-bit division, which the glasses do not provide.
 * For part <= whole and room <= 2047. */
static inline uint32_t mc_portion(uint32_t part, uint32_t whole, uint32_t room)
{
    while (whole >= (UINT32_C(1) << 21)) { whole >>= 1; part >>= 1; }
    return whole != 0U ? part * room / whole : 0U;
}

/* Copies text, drops control characters except new lines and never cuts a UTF-8
 * character. room includes the final zero and must not be 0. Returns the length. */
static inline uint32_t mc_copy_text(char *to, uint32_t room, const uint8_t *from, uint32_t n)
{
    uint32_t used = 0;
    if (n >= room) { n = room - 1U; while (n > 0U && (from[n] & 0xC0U) == 0x80U) --n; }
    for (uint32_t i = 0; i < n; ++i) if (from[i] >= 32U || from[i] == '\n') to[used++] = (char)from[i];
    to[used] = 0;
    return used;
}

typedef struct { uint8_t op; uint16_t epoch; uint32_t sequence, size; const uint8_t *body; } mc_message_t;

/* False for anything that is not one of these messages. Check size before reading the body. */
static inline bool mc_parse(mc_message_t *out, const uint8_t *data, uint32_t length)
{
    if (data == NULL || length < MC_HEADER || data[0] != MC_VERSION) return false;
    out->op = data[1]; out->epoch = mc_get16(data + 2); out->sequence = mc_get32(data + 4);
    out->size = length - MC_HEADER; out->body = data + MC_HEADER;
    return true;
}

/* bytes: room for the header, followed by the body; length counts both. */
static inline bool mc_send(const gm_plugin_host_api_t *host, gm_plugin_bt_channel_t channel, uint8_t op, uint16_t epoch, uint32_t sequence, uint8_t *bytes, uint32_t length)
{
    bytes[0] = MC_VERSION; bytes[1] = op; mc_put16(bytes + 2, epoch); mc_put32(bytes + 4, sequence);
    return host->bt_send(channel, bytes, length) == GM_PLUGIN_OK;
}
#endif
